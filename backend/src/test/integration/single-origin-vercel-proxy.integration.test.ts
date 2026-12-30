import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createApp } from "../../app";
import {
  connectDatabase,
  DatabaseConnectionError,
  getMongoRuntimeDiagnostics,
  parseMongoConnectionDiagnostics,
} from "../../config/database";
import { EnvConfigValidationError, loadEnvConfig } from "../../config/env";
import { AuthController } from "../../modules/auth/auth.controller";
import { AuthService } from "../../modules/auth/auth.service";
import {
  DEV_REFRESH_COOKIE_NAME,
  PROD_REFRESH_COOKIE_NAME,
} from "../../modules/auth/cookie.utils";
import { CSRF_COOKIE_NAME, deriveCsrfSecret } from "../../modules/auth/csrf.utils";
import { MockEmailService } from "../../modules/auth/email.service";
import { JwtService } from "../../modules/auth/jwt.service";
import { OtpService } from "../../modules/auth/otp.service";
import { createAppRouter } from "../../routes";
import {
  clearDatabase,
  setupIntegrationTestDb,
  teardownIntegrationTestDb,
} from "./test-db-harness";

const REPO_ROOT = path.resolve(process.cwd(), "..");
const ROOT_VERCEL_JSON_PATH = path.join(REPO_ROOT, "vercel.json");
const FRONTEND_BUILD_DIR = path.join(REPO_ROOT, "frontend", "build");
const DASHBOARD_BUILD_DIR = path.join(REPO_ROOT, "dashboard", "build");

const SINGLE_ORIGIN = "https://nivora-demo.vercel.app";
const RENDER_BACKEND_ORIGIN = "https://nivora-o792.onrender.com";
const EVIL_ORIGIN = "https://evil.example";

const FORBIDDEN_DIST_PATTERNS = [
  { name: "localhost URL", re: /https?:\/\/localhost:\d+/i },
  { name: "127.0.0.1 URL", re: /https?:\/\/127\.0\.0\.1:\d+/i },
  { name: "Render backend URL", re: /https?:\/\/[a-z0-9-]+\.onrender\.com/i },
  { name: "MongoDB SRV URI", re: /mongodb\+srv:\/\//i },
  { name: "Brevo API key", re: /xkeysib-[a-z0-9_-]{16,}/i },
  { name: "OTP_HMAC_SECRET", re: /\bOTP_HMAC_SECRET\b/ },
  { name: "JWT_ACCESS_SECRET", re: /\bJWT_ACCESS_SECRET\b/ },
  { name: "CSRF_SECRET", re: /\bCSRF_SECRET\b/ },
  { name: "BREVO_API_KEY", re: /\bBREVO_API_KEY\b/ },
  { name: "MONGO_URL", re: /\bMONGO_URL\b/ },
] as const;

interface VercelHeaderRule {
  source: string;
  headers: Array<{ key: string; value: string }>;
}

interface ServiceDestination {
  type?: "service";
  service: string;
  path?: string;
}

interface VercelRewriteRule {
  source: string;
  destination: string | ServiceDestination;
}

interface VercelServiceConfig {
  root: string;
  framework?: string;
  installCommand?: string;
  buildCommand?: string;
  outputDirectory?: string;
  bindings?: unknown[];
  headers?: VercelHeaderRule[];
  rewrites?: Array<{ source: string; destination: string }>;
}

interface RootVercelConfig {
  services: Record<string, VercelServiceConfig>;
  experimentalServices?: unknown;
  cleanUrls: boolean;
  trailingSlash: boolean;
  headers: VercelHeaderRule[];
  rewrites: VercelRewriteRule[];
  [key: string]: unknown;
}

function getSetCookieHeaders(res: Response): string[] {
  const headersAny = res.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof headersAny.getSetCookie === "function") {
    return headersAny.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

function parseSetCookies(res: Response): Map<string, { value: string; raw: string }> {
  const map = new Map<string, { value: string; raw: string }>();
  for (const raw of getSetCookieHeaders(res)) {
    const firstPart = raw.split(";")[0];
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      map.set(firstPart.slice(0, eqIdx).trim(), {
        value: firstPart.slice(eqIdx + 1).trim(),
        raw,
      });
    }
  }
  return map;
}

function matchVercelHeaderSource(source: string, pathname: string): boolean {
  if (source === "/(.*)") return true;
  if (source.endsWith("/(.*)")) {
    const prefix = source.slice(0, -"(.*)".length);
    return pathname.startsWith(prefix);
  }
  return pathname === source;
}

function interpolatePathParam(template: string, rest: string): string {
  return template.replace("/:path*", rest ? `/${rest}` : "");
}

function matchVercelRewrite(
  rule: VercelRewriteRule,
  pathname: string
): { destination: string | ServiceDestination; rest: string } | null {
  if (rule.source === "/(.*)") {
    return { destination: rule.destination, rest: pathname.replace(/^\/+/, "") };
  }
  if (rule.source === "/((?!dashboard/static/|static/).*)") {
    if (pathname.startsWith("/dashboard/static/") || pathname.startsWith("/static/")) {
      return null;
    }
    return { destination: rule.destination, rest: pathname.replace(/^\/+/, "") };
  }
  if (rule.source.endsWith("/:path*")) {
    const base = rule.source.slice(0, -"/:path*".length);
    if (pathname === base || pathname.startsWith(`${base}/`)) {
      const rest = pathname === base ? "" : pathname.slice(base.length + 1);
      if (typeof rule.destination === "string") {
        return {
          destination: interpolatePathParam(rule.destination, rest),
          rest,
        };
      }
      return {
        destination: {
          ...rule.destination,
          ...(rule.destination.path
            ? { path: interpolatePathParam(rule.destination.path, rest) || "/" }
            : {}),
        },
        rest,
      };
    }
    return null;
  }
  return pathname === rule.source ? { destination: rule.destination, rest: "" } : null;
}

function contentTypeForFile(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "application/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".txt":
      return "text/plain; charset=utf-8";
    default:
      return "application/octet-stream";
  }
}

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function assertHostOnlyAuthCookie(
  entry: { value: string; raw: string } | undefined,
  name: string
): asserts entry is { value: string; raw: string } {
  assert.ok(entry && entry.value.length > 0, `Expected ${name} Set-Cookie header`);
  assert.match(entry.raw, /HttpOnly/i, `${name} must be HttpOnly`);
  assert.match(entry.raw, /Secure/i, `${name} must be Secure`);
  assert.match(entry.raw, /SameSite=Lax/i, `${name} must be SameSite=Lax`);
  assert.match(entry.raw, /Path=\//i, `${name} must use Path=/`);
  assert.ok(!/Domain=/i.test(entry.raw), `${name} must remain host-only (no Domain)`);
}

describe("Single-Origin Vercel Reverse Proxy & Unified Deployment Integration", () => {
  const TEST_OTP_SECRET = "single_origin_otp_hmac_secret_minimum_32_chars_ok";
  const TEST_JWT_SECRET = "single_origin_jwt_access_secret_minimum_32_chars_ok";
  const TEST_CSRF_SECRET = deriveCsrfSecret(TEST_JWT_SECRET);

  const DEFAULT_CONSENTS = {
    acceptTerms: true,
    acceptPrivacy: true,
    acceptSimulationDisclosure: true,
    termsVersion: "1.0",
    privacyVersion: "1.0",
  };

  let vercelConfig: RootVercelConfig;
  let backendServer: http.Server;
  let backendBaseUrl: string;
  let proxyServer: http.Server;
  let proxyBaseUrl: string;
  let mockEmailService: MockEmailService;

  before(async () => {
    vercelConfig = JSON.parse(
      fs.readFileSync(ROOT_VERCEL_JSON_PATH, "utf8")
    ) as RootVercelConfig;

    await setupIntegrationTestDb();
    await clearDatabase();

    mockEmailService = new MockEmailService();
    const otpService = new OtpService({
      hmacSecret: TEST_OTP_SECRET,
      emailService: mockEmailService,
      resendCooldownMs: 1000,
      ipRateLimit: 30,
      emailRateLimit: 30,
    });
    const jwtService = new JwtService({ accessSecret: TEST_JWT_SECRET });
    const authService = new AuthService({ otpService, jwtService });

    const authController = new AuthController({
      otpService,
      authService,
      jwtService,
      cookieConfig: {
        isProduction: true,
        sameSite: "lax",
        secure: true,
      },
      allowedOrigins: [SINGLE_ORIGIN],
      csrfSecret: TEST_CSRF_SECRET,
    });

    const router = createAppRouter({
      authDependencies: { authController, jwtService },
    });

    const app = createApp({
      isProduction: true,
      allowedOrigins: [SINGLE_ORIGIN],
      router,
      enableSwagger: false,
    });

    backendServer = http.createServer(app);
    await new Promise<void>((resolve) =>
      backendServer.listen(0, "127.0.0.1", resolve)
    );
    const backendPort = (backendServer.address() as { port: number }).port;
    backendBaseUrl = `http://127.0.0.1:${backendPort}`;

    // Local HTTP reverse-proxy simulator implementing Vercel Services semantics from root vercel.json:
    // 1) Evaluate ordered top-level rewrites (external URL -> backendBaseUrl, { service } -> service build dir).
    // 2) Inside a target service, use `destination.path ?? pathname`, check its static outputDirectory first,
    //    then apply service-scoped `rewrites` (e.g. `/(.*) -> /index.html`) and `headers`.
    // 3) Preserve multiple Set-Cookie headers via getSetCookie() and apply top-level `headers`.
    proxyServer = http.createServer(async (req, res) => {
      try {
        const parsedUrl = new URL(req.url || "/", "http://127.0.0.1");
        const pathname = parsedUrl.pathname;

        const applyHeaders = (rules: VercelHeaderRule[] | undefined, targetPath: string) => {
          for (const rule of rules || []) {
            if (matchVercelHeaderSource(rule.source, targetPath)) {
              for (const h of rule.headers) {
                res.setHeader(h.key, h.value);
              }
            }
          }
        };

        let matched: { destination: string | ServiceDestination; rest: string } | null = null;
        for (const rule of vercelConfig.rewrites) {
          matched = matchVercelRewrite(rule, pathname);
          if (matched !== null) break;
        }

        if (!matched) {
          res.statusCode = 404;
          res.end("Not Found");
          return;
        }

        const matchedDest = matched.destination;

        if (
          typeof matchedDest === "string" &&
          (matchedDest.startsWith("https://") || matchedDest.startsWith("http://"))
        ) {
          assert.ok(
            matchedDest.startsWith(RENDER_BACKEND_ORIGIN),
            `Unexpected external rewrite destination: ${matchedDest}`
          );
          const upstreamPath = matchedDest.slice(RENDER_BACKEND_ORIGIN.length);
          const upstreamUrl = `${backendBaseUrl}${upstreamPath}${parsedUrl.search}`;

          const forwardHeaders = new Headers();
          for (const headerName of [
            "origin",
            "referer",
            "cookie",
            "authorization",
            "x-csrf-token",
            "content-type",
            "accept",
          ]) {
            const val = req.headers[headerName];
            if (typeof val === "string") {
              forwardHeaders.set(headerName, val);
            }
          }

          let bodyBuf: Buffer | undefined;
          if (req.method !== "GET" && req.method !== "HEAD") {
            const chunks: Buffer[] = [];
            for await (const chunk of req) {
              chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            }
            if (chunks.length > 0) {
              bodyBuf = Buffer.concat(chunks);
            }
          }

          const upstreamRes = await fetch(upstreamUrl, {
            method: req.method,
            headers: forwardHeaders,
            body: bodyBuf,
            redirect: "manual",
          });

          upstreamRes.headers.forEach((value, key) => {
            const lower = key.toLowerCase();
            if (
              lower === "set-cookie" ||
              lower === "content-encoding" ||
              lower === "content-length" ||
              lower === "transfer-encoding" ||
              lower === "connection"
            ) {
              return;
            }
            res.setHeader(key, value);
          });

          applyHeaders(vercelConfig.headers, pathname);

          const setCookies = getSetCookieHeaders(upstreamRes);
          if (setCookies.length > 0) {
            res.setHeader("set-cookie", setCookies);
          }

          const payload = Buffer.from(await upstreamRes.arrayBuffer());
          res.statusCode = upstreamRes.status;
          res.end(payload);
          return;
        }

        if (typeof matchedDest === "object" && matchedDest.service) {
          const svc = vercelConfig.services[matchedDest.service];
          if (!svc) {
            res.statusCode = 502;
            res.end(`Unknown service: ${matchedDest.service}`);
            return;
          }
          const svcOutputDir = path.resolve(REPO_ROOT, svc.root, svc.outputDirectory || "build");
          if (!fs.existsSync(svcOutputDir)) {
            res.statusCode = 404;
            res.end(`${matchedDest.service} build not found`);
            return;
          }

          const lookupPath = matchedDest.path || pathname;
          const tryStatic = (relPath: string): string | null => {
            const normalized = relPath === "/" ? "index.html" : relPath.replace(/^\/+/, "");
            const candidate = path.resolve(svcOutputDir, normalized);
            if (
              candidate.startsWith(svcOutputDir + path.sep) &&
              fs.existsSync(candidate) &&
              fs.statSync(candidate).isFile()
            ) {
              return candidate;
            }
            return null;
          };

          let resolvedFile = tryStatic(lookupPath);
          let resolvedServicePath = lookupPath;
          if (!resolvedFile) {
            for (const svcRule of svc.rewrites || []) {
              const svcMatch = matchVercelRewrite(svcRule, lookupPath);
              if (svcMatch && typeof svcMatch.destination === "string") {
                const candidate = tryStatic(svcMatch.destination);
                if (candidate) {
                  resolvedServicePath = svcMatch.destination;
                  resolvedFile = candidate;
                  break;
                }
              }
            }
          }

          if (!resolvedFile) {
            res.statusCode = 404;
            res.end("Not Found");
            return;
          }

          applyHeaders(vercelConfig.headers, pathname);
          applyHeaders(svc.headers, resolvedServicePath);
          res.statusCode = 200;
          res.setHeader("Content-Type", contentTypeForFile(resolvedFile));
          res.end(fs.readFileSync(resolvedFile));
          return;
        }

        res.statusCode = 404;
        res.end("Not Found");
      } catch (err) {
        res.statusCode = 502;
        res.end(err instanceof Error ? err.message : "Proxy error");
      }
    });

    await new Promise<void>((resolve) =>
      proxyServer.listen(0, "127.0.0.1", resolve)
    );
    const proxyPort = (proxyServer.address() as { port: number }).port;
    proxyBaseUrl = `http://127.0.0.1:${proxyPort}`;
  });

  beforeEach(async () => {
    await clearDatabase();
    mockEmailService.sentEmails.length = 0;
  });

  after(async () => {
    await Promise.all([
      new Promise<void>((resolve) => proxyServer.close(() => resolve())),
      new Promise<void>((resolve) => backendServer.close(() => resolve())),
    ]);
    await teardownIntegrationTestDb();
  });

  it("validates root vercel.json Vercel Services schema, rewrite precedence, and security/cache headers", () => {
    assert.ok(fs.existsSync(ROOT_VERCEL_JSON_PATH), "Missing root vercel.json");
    assert.equal(vercelConfig.experimentalServices, undefined);
    for (const forbiddenTopLevel of [
      "framework",
      "installCommand",
      "buildCommand",
      "devCommand",
      "ignoreCommand",
      "outputDirectory",
      "functions",
    ]) {
      assert.equal(
        vercelConfig[forbiddenTopLevel],
        undefined,
        `Top-level '${forbiddenTopLevel}' must not be set in Services mode`
      );
    }

    assert.deepEqual(Object.keys(vercelConfig.services).sort(), [
      "dashboard",
      "frontend",
    ]);
    assert.equal(vercelConfig.services.frontend.root, "frontend");
    assert.equal(vercelConfig.services.frontend.framework, "create-react-app");
    assert.equal(vercelConfig.services.frontend.installCommand, "npm ci");
    assert.equal(vercelConfig.services.frontend.buildCommand, "npm run build");
    assert.equal(vercelConfig.services.frontend.outputDirectory, "build");
    assert.equal(vercelConfig.services.frontend.bindings, undefined);
    assert.deepEqual(vercelConfig.services.frontend.rewrites, [
      { source: "/(.*)", destination: "/index.html" },
    ]);

    assert.equal(vercelConfig.services.dashboard.root, "dashboard");
    assert.equal(vercelConfig.services.dashboard.framework, "create-react-app");
    assert.equal(vercelConfig.services.dashboard.installCommand, "npm ci");
    assert.equal(
      vercelConfig.services.dashboard.buildCommand,
      "PUBLIC_URL=/dashboard npm run build"
    );
    assert.equal(vercelConfig.services.dashboard.outputDirectory, "build");
    assert.equal(vercelConfig.services.dashboard.bindings, undefined);
    assert.deepEqual(vercelConfig.services.dashboard.rewrites, [
      { source: "/dashboard/static/:path*", destination: "/static/:path*" },
      { source: "/dashboard/asset-manifest.json", destination: "/asset-manifest.json" },
      { source: "/dashboard/nivora-logo.svg", destination: "/nivora-logo.svg" },
      { source: "/dashboard/logo.png", destination: "/logo.png" },
      { source: "/dashboard/robots.txt", destination: "/robots.txt" },
      { source: "/((?!dashboard/static/|static/).*)", destination: "/index.html" },
    ]);

    assert.equal(vercelConfig.cleanUrls, false);
    assert.equal(vercelConfig.trailingSlash, false);

    assert.deepEqual(vercelConfig.rewrites, [
      {
        source: "/auth/:path*",
        destination: `${RENDER_BACKEND_ORIGIN}/auth/:path*`,
      },
      {
        source: "/api/:path*",
        destination: `${RENDER_BACKEND_ORIGIN}/api/:path*`,
      },
      {
        source: "/health",
        destination: `${RENDER_BACKEND_ORIGIN}/health`,
      },
      {
        source: "/health/:path*",
        destination: `${RENDER_BACKEND_ORIGIN}/health/:path*`,
      },
      {
        source: "/dashboard",
        destination: { service: "dashboard" },
      },
      {
        source: "/dashboard/:path*",
        destination: { service: "dashboard" },
      },
      {
        source: "/(.*)",
        destination: { service: "frontend" },
      },
    ]);

    assert.equal(fs.existsSync(path.join(REPO_ROOT, "scripts", "build-vercel.mjs")), false);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "frontend", "vercel.json")), false);
    assert.equal(fs.existsSync(path.join(REPO_ROOT, "dashboard", "vercel.json")), false);

    const findHeader = (source: string, key: string): string | undefined =>
      vercelConfig.headers
        .find((rule) => rule.source === source)
        ?.headers.find((h) => h.key.toLowerCase() === key.toLowerCase())?.value;

    assert.equal(findHeader("/(.*)", "X-Frame-Options"), "DENY");
    assert.equal(findHeader("/(.*)", "X-Content-Type-Options"), "nosniff");
    assert.equal(
      findHeader("/(.*)", "Referrer-Policy"),
      "strict-origin-when-cross-origin"
    );
    assert.match(findHeader("/auth/(.*)", "Cache-Control") || "", /no-store/i);
    assert.match(findHeader("/api/(.*)", "Cache-Control") || "", /no-store/i);
    assert.match(findHeader("/static/(.*)", "Cache-Control") || "", /immutable/i);
    assert.match(
      findHeader("/dashboard/static/(.*)", "Cache-Control") || "",
      /immutable/i
    );
    assert.match(findHeader("/index.html", "Cache-Control") || "", /no-store/i);
    assert.match(
      findHeader("/dashboard/index.html", "Cache-Control") || "",
      /no-store/i
    );
  });

  it("deduplicates identical FRONTEND_URL/DASHBOARD_URL in loadEnvConfig and rejects paths or unsafe cookie flags", () => {
    const baseProdEnv = {
      NODE_ENV: "production",
      PORT: "10000",
      MONGO_URL: "mongodb+srv://user:pass@cluster.mongodb.net/Nivora?retryWrites=true&w=majority",
      FRONTEND_URL: SINGLE_ORIGIN,
      DASHBOARD_URL: SINGLE_ORIGIN,
      OTP_HMAC_SECRET: TEST_OTP_SECRET,
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      BREVO_API_KEY: "test-brevo-key",
      BREVO_SENDER_EMAIL: "noreply@nivora.example",
    };

    const config = loadEnvConfig(baseProdEnv);
    assert.deepEqual([...config.allowedOrigins], [SINGLE_ORIGIN]);
    assert.equal(config.cookieSameSite, "lax");
    assert.equal(config.cookieSecure, true);
    assert.equal(config.trustProxy, false);

    // Reject path segment on DASHBOARD_URL (must be exact origin, NOT /dashboard)
    assert.throws(
      () =>
        loadEnvConfig({
          ...baseProdEnv,
          DASHBOARD_URL: `${SINGLE_ORIGIN}/dashboard`,
        }),
      (err: unknown) =>
        err instanceof EnvConfigValidationError &&
        err.errors.some((e) => e.includes("DASHBOARD_URL"))
    );

    // Reject COOKIE_DOMAIN to keep __Host-refresh_token strictly host-only
    assert.throws(
      () =>
        loadEnvConfig({
          ...baseProdEnv,
          COOKIE_DOMAIN: ".vercel.app",
        }),
      (err: unknown) =>
        err instanceof EnvConfigValidationError &&
        err.errors.some((e) => e.includes("COOKIE_DOMAIN"))
    );

    // Reject COOKIE_SECURE=false in production
    assert.throws(
      () =>
        loadEnvConfig({
          ...baseProdEnv,
          COOKIE_SECURE: "false",
        }),
      (err: unknown) =>
        err instanceof EnvConfigValidationError &&
        err.errors.some((e) => e.includes("COOKIE_SECURE"))
    );

    // Reject empty database path (prevents silent MongoDB driver fallback to 'test') and explicit '/test'
    for (const badMongoUrl of [
      "mongodb+srv://user:pass@nivora.1kgkkb3.mongodb.net/?retryWrites=true&w=majority",
      "mongodb+srv://user:pass@nivora.1kgkkb3.mongodb.net/",
      "mongodb+srv://user:pass@nivora.1kgkkb3.mongodb.net",
      "mongodb+srv://user:pass@nivora.1kgkkb3.mongodb.net/test?retryWrites=true&w=majority",
      "mongodb+srv://user:pass@nivora.1kgkkb3.mongodb.net/TEST",
    ]) {
      assert.throws(
        () =>
          loadEnvConfig({
            ...baseProdEnv,
            MONGO_URL: badMongoUrl,
          }),
        (err: unknown) =>
          err instanceof EnvConfigValidationError &&
          err.errors.some((e) => e.includes("MONGO_URL"))
      );
    }
  });

  it("extracts credential-free MongoDB diagnostics, forwards explicit dbName, and blocks test/mismatched DB in production", async () => {
    const sampleUri =
      "mongodb+srv://nivora_app:SuperSecretPass123@nivora.1kgkkb3.mongodb.net/Nivora?retryWrites=true&w=majority";
    const parsed = parseMongoConnectionDiagnostics(sampleUri);
    assert.deepEqual(parsed, {
      host: "nivora.1kgkkb3.mongodb.net",
      configuredDatabaseName: "Nivora",
    });
    const serialized = JSON.stringify(parsed);
    assert.ok(!serialized.includes("SuperSecretPass123"));
    assert.ok(!serialized.includes("nivora_app"));
    assert.ok(!serialized.includes("retryWrites"));

    const emptyDbParsed = parseMongoConnectionDiagnostics(
      "mongodb+srv://nivora_app:SuperSecretPass123@nivora.1kgkkb3.mongodb.net/?retryWrites=true&w=majority"
    );
    assert.equal(emptyDbParsed.host, "nivora.1kgkkb3.mongodb.net");
    assert.equal(emptyDbParsed.configuredDatabaseName, null);

    // Explicitly passes dbName='Nivora' to connectFn and verifies connected DB matches
    let capturedOptions: Record<string, unknown> | undefined;
    const fakeConnected = {
      connection: {
        name: "Nivora",
        readyState: 1,
        db: { databaseName: "Nivora" },
      },
      disconnect: async () => {},
    } as unknown as typeof import("mongoose");

    await connectDatabase(sampleUri, true, async (_uri, options) => {
      capturedOptions = options as Record<string, unknown>;
      return fakeConnected;
    });
    assert.equal(capturedOptions?.dbName, "Nivora");
    assert.equal(capturedOptions?.autoIndex, false);
    assert.equal(capturedOptions?.autoCreate, false);

    const runtimeDiag = getMongoRuntimeDiagnostics(
      sampleUri,
      fakeConnected.connection
    );
    assert.deepEqual(runtimeDiag, {
      host: "nivora.1kgkkb3.mongodb.net",
      configuredDatabaseName: "Nivora",
      connectedDatabaseName: "Nivora",
      readyState: 1,
      ready: true,
    });

    // Rejects missing or 'test' DB in production before calling connectFn
    for (const badUri of [
      "mongodb+srv://nivora_app:SuperSecretPass123@nivora.1kgkkb3.mongodb.net/?retryWrites=true&w=majority",
      "mongodb+srv://nivora_app:SuperSecretPass123@nivora.1kgkkb3.mongodb.net/test",
    ]) {
      let called = false;
      await assert.rejects(
        () =>
          connectDatabase(badUri, true, async () => {
            called = true;
            return fakeConnected;
          }),
        (err: unknown) =>
          err instanceof DatabaseConnectionError &&
          err.category === "CONFIGURATION" &&
          !err.message.includes("SuperSecretPass123")
      );
      assert.equal(called, false);
    }

    // Disconnects and fails closed if production connects to an unexpected DB (e.g. 'test')
    let disconnected = false;
    await assert.rejects(
      () =>
        connectDatabase(sampleUri, true, async () => ({
          connection: {
            name: "test",
            readyState: 1,
            db: { databaseName: "test" },
          },
          disconnect: async () => {
            disconnected = true;
          },
        } as unknown as typeof import("mongoose"))),
      (err: unknown) =>
        err instanceof DatabaseConnectionError && err.category === "CONFIGURATION"
    );
    assert.equal(disconnected, true);

    // Public /health/ready response returns 200 OK without leaking URI/credentials/hostname
    const readyRes = await fetch(`${proxyBaseUrl}/health/ready`);
    assert.equal(readyRes.status, 200);
    const readyText = await readyRes.text();
    assert.match(readyText, /"database":"connected"/);
    assert.ok(!readyText.includes("mongodb"));
    assert.ok(!readyText.includes("127.0.0.1"));
  });

  it("executes full same-origin OTP, CSRF bootstrap, refresh rotation, portfolio API, reload, and logout through the reverse proxy", async () => {
    const email = "trader-single-origin@nivora.example";

    // Backend root status endpoint returns 200 JSON while Vercel root remains frontend-only
    const backendRootRes = await fetch(`${backendBaseUrl}/`);
    assert.equal(backendRootRes.status, 200);
    assert.match(backendRootRes.headers.get("content-type") || "", /^application\/json\b/i);
    assert.equal(backendRootRes.headers.get("cache-control"), "no-store");
    assert.deepEqual(await backendRootRes.json(), {
      success: true,
      service: "NIVORA API",
      status: "running",
      message: "NIVORA backend is running successfully.",
      endpoints: {
        health: "/health",
        liveness: "/health/live",
        readiness: "/health/ready",
      },
    });

    // Unknown backend route continues to return 404
    const unknownBackendRes = await fetch(`${backendBaseUrl}/unknown-backend-route`);
    assert.equal(unknownBackendRes.status, 404);
    assert.deepEqual(await unknownBackendRes.json(), {
      status: 404,
      error: "Route not found: GET /unknown-backend-route",
    });

    // Health endpoints through proxy
    const liveRes = await fetch(`${proxyBaseUrl}/health/live`);
    assert.equal(liveRes.status, 200);
    const readyRes = await fetch(`${proxyBaseUrl}/health/ready`);
    assert.equal(readyRes.status, 200);

    // 1. OTP request & verify from /signup (same-origin POST includes Origin)
    const otpReqRes = await fetch(`${proxyBaseUrl}/auth/otp/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: SINGLE_ORIGIN,
      },
      body: JSON.stringify({ email }),
    });
    assert.equal(otpReqRes.status, 200);
    const otp = mockEmailService.sentEmails.at(-1)!.otp;

    const verifyRes = await fetch(`${proxyBaseUrl}/auth/otp/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: SINGLE_ORIGIN,
      },
      body: JSON.stringify({
        email,
        otp,
        displayName: "Atharv Harde",
        consents: DEFAULT_CONSENTS,
      }),
    });
    assert.equal(verifyRes.status, 200);
    assert.match(verifyRes.headers.get("cache-control") || "", /no-store/i);

    const verifyCookies = parseSetCookies(verifyRes);
    const refresh1 = verifyCookies.get(PROD_REFRESH_COOKIE_NAME);
    const csrf1 = verifyCookies.get(CSRF_COOKIE_NAME);
    assertHostOnlyAuthCookie(refresh1, PROD_REFRESH_COOKIE_NAME);
    assertHostOnlyAuthCookie(csrf1, CSRF_COOKIE_NAME);

    // 2. Navigate to /dashboard with empty JS memory (same-origin GET omits Origin, sends Referer)
    const csrfBootRes = await fetch(`${proxyBaseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Referer: `${SINGLE_ORIGIN}/dashboard`,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh1.value}; ${CSRF_COOKIE_NAME}=${csrf1.value}`,
      },
    });
    assert.equal(csrfBootRes.status, 200);
    assert.match(csrfBootRes.headers.get("cache-control") || "", /no-store/i);
    assert.match(csrfBootRes.headers.get("vary") || "", /origin/i);
    const csrfBootBody = (await csrfBootRes.json()) as {
      success: boolean;
      csrfToken: string;
    };
    assert.equal(csrfBootBody.success, true);
    assert.equal(csrfBootBody.csrfToken, csrf1.value);
    assert.ok(csrfBootBody.csrfToken.includes("."));

    // 3. POST /auth/refresh rotates both cookies and returns in-memory access token
    const refreshRes1 = await fetch(`${proxyBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: SINGLE_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh1.value}; ${CSRF_COOKIE_NAME}=${csrf1.value}`,
        "X-CSRF-Token": csrfBootBody.csrfToken,
      },
    });
    assert.equal(refreshRes1.status, 200);
    const refresh1Cookies = parseSetCookies(refreshRes1);
    const refresh2 = refresh1Cookies.get(PROD_REFRESH_COOKIE_NAME);
    const csrf2 = refresh1Cookies.get(CSRF_COOKIE_NAME);
    assertHostOnlyAuthCookie(refresh2, PROD_REFRESH_COOKIE_NAME);
    assertHostOnlyAuthCookie(csrf2, CSRF_COOKIE_NAME);
    assert.notEqual(refresh2.value, refresh1.value);

    const refreshBody1 = (await refreshRes1.json()) as {
      accessToken: string;
      user: { displayName: string };
    };
    assert.ok(refreshBody1.accessToken.length > 20);
    assert.equal(refreshBody1.user.displayName, "Atharv Harde");

    // 4. Protected API calls through proxy (including query string forwarding)
    const portfolioRes = await fetch(`${proxyBaseUrl}/api/v1/portfolio`, {
      method: "GET",
      headers: {
        Referer: `${SINGLE_ORIGIN}/dashboard`,
        Authorization: `Bearer ${refreshBody1.accessToken}`,
      },
    });
    assert.equal(portfolioRes.status, 200);
    assert.match(portfolioRes.headers.get("cache-control") || "", /no-store/i);
    const portfolioBody = (await portfolioRes.json()) as {
      success: boolean;
      data: { summary: { cashBalancePaise: number } };
    };
    assert.equal(portfolioBody.success, true);
    assert.equal(typeof portfolioBody.data.summary.cashBalancePaise, "number");

    const ordersRes = await fetch(`${proxyBaseUrl}/api/v1/orders?limit=5`, {
      method: "GET",
      headers: {
        Referer: `${SINGLE_ORIGIN}/dashboard/orders`,
        Authorization: `Bearer ${refreshBody1.accessToken}`,
      },
    });
    assert.equal(ordersRes.status, 200);

    // 5. Simulated reload directly on /dashboard/holdings (Referer only on GET /auth/csrf -> refresh)
    const reloadCsrfRes = await fetch(`${proxyBaseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Referer: `${SINGLE_ORIGIN}/dashboard/holdings`,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh2.value}; ${CSRF_COOKIE_NAME}=${csrf2.value}`,
      },
    });
    assert.equal(reloadCsrfRes.status, 200);
    const reloadCsrfBody = (await reloadCsrfRes.json()) as { csrfToken: string };

    const refreshRes2 = await fetch(`${proxyBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: SINGLE_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh2.value}; ${CSRF_COOKIE_NAME}=${csrf2.value}`,
        "X-CSRF-Token": reloadCsrfBody.csrfToken,
      },
    });
    assert.equal(refreshRes2.status, 200);
    const refresh2Cookies = parseSetCookies(refreshRes2);
    const refresh3 = refresh2Cookies.get(PROD_REFRESH_COOKIE_NAME);
    const csrf3 = refresh2Cookies.get(CSRF_COOKIE_NAME);
    assertHostOnlyAuthCookie(refresh3, PROD_REFRESH_COOKIE_NAME);
    assertHostOnlyAuthCookie(csrf3, CSRF_COOKIE_NAME);

    // 6. Reject untrusted Origin and missing Origin/Referer
    const evilCsrfRes = await fetch(`${proxyBaseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: EVIL_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh3.value}`,
      },
    });
    assert.equal(evilCsrfRes.status, 403);

    const evilRefreshRes = await fetch(`${proxyBaseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: EVIL_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh3.value}; ${CSRF_COOKIE_NAME}=${csrf3.value}`,
        "X-CSRF-Token": csrf3.value,
      },
    });
    assert.equal(evilRefreshRes.status, 403);

    const missingOriginRes = await fetch(`${proxyBaseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh3.value}`,
      },
    });
    assert.equal(missingOriginRes.status, 403);

    // 7. Logout revokes session and clears all three auth cookies with host-only Secure Path=/
    const logoutRes = await fetch(`${proxyBaseUrl}/auth/logout`, {
      method: "POST",
      headers: {
        Origin: SINGLE_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh3.value}; ${CSRF_COOKIE_NAME}=${csrf3.value}`,
        "X-CSRF-Token": csrf3.value,
      },
    });
    assert.equal(logoutRes.status, 200);
    const cleared = parseSetCookies(logoutRes);
    for (const name of [
      PROD_REFRESH_COOKIE_NAME,
      DEV_REFRESH_COOKIE_NAME,
      CSRF_COOKIE_NAME,
    ]) {
      const entry = cleared.get(name);
      assert.ok(entry, `Expected ${name} cleared on logout`);
      assert.match(entry.raw, /Expires=Thu, 01 Jan 1970/i);
      assert.match(entry.raw, /Path=\//i);
      assert.match(entry.raw, /Secure/i);
      assert.ok(!/Domain=/i.test(entry.raw));
    }

    const postLogoutCsrf = await fetch(`${proxyBaseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Referer: `${SINGLE_ORIGIN}/dashboard`,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refresh3.value}`,
      },
    });
    assert.equal(postLogoutCsrf.status, 401);
  });

  it("serves independent frontend/build and dashboard/build SPA routes, assets under /dashboard/, and contains zero forbidden URLs or secrets when built", async () => {
    const feIndexPath = path.join(FRONTEND_BUILD_DIR, "index.html");
    const dbIndexPath = path.join(DASHBOARD_BUILD_DIR, "index.html");
    if (!fs.existsSync(feIndexPath) || !fs.existsSync(dbIndexPath)) {
      return; // Skipped when CI executes backend job prior to frontend/dashboard builds
    }

    const expectedFeHtml = fs.readFileSync(feIndexPath, "utf8");
    const expectedDbHtml = fs.readFileSync(dbIndexPath, "utf8");

    for (const route of ["/", "/signup", "/about", "/products", "/pricing", "/support"]) {
      const res = await fetch(`${proxyBaseUrl}${route}`);
      assert.equal(res.status, 200, `Frontend route ${route} failed`);
      assert.match(res.headers.get("content-type") || "", /text\/html/i);
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(
        res.headers.get("referrer-policy"),
        "strict-origin-when-cross-origin"
      );
      assert.equal(await res.text(), expectedFeHtml);
    }

    for (const route of [
      "/dashboard",
      "/dashboard/markets",
      "/dashboard/orders",
      "/dashboard/trades",
      "/dashboard/holdings",
      "/dashboard/positions",
      "/dashboard/funds",
      "/dashboard/apps",
    ]) {
      const res = await fetch(`${proxyBaseUrl}${route}`);
      assert.equal(res.status, 200, `Dashboard route ${route} failed`);
      assert.match(res.headers.get("content-type") || "", /text\/html/i);
      const html = await res.text();
      assert.equal(html, expectedDbHtml);
      assert.ok(
        html.includes("/dashboard/static/js/main."),
        `Expected /dashboard/static/js/main. in ${route} HTML`
      );
    }

    const feScript = expectedFeHtml.match(/<script[^>]+src="([^"]*\/static\/js\/main\.[^"]+\.js)"/i)?.[1];
    const dbScript = expectedDbHtml.match(/<script[^>]+src="([^"]*\/dashboard\/static\/js\/main\.[^"]+\.js)"/i)?.[1];
    assert.ok(feScript, "Missing frontend main JS script tag in frontend/build/index.html");
    assert.ok(dbScript, "Missing dashboard main JS script tag in dashboard/build/index.html");

    for (const assetPath of [feScript, dbScript]) {
      const res = await fetch(`${proxyBaseUrl}${assetPath}`);
      assert.equal(res.status, 200, `Expected 200 for ${assetPath}`);
      assert.match(
        res.headers.get("content-type") || "",
        /application\/javascript/i,
        `${assetPath} must serve JS, not HTML fallback`
      );
      assert.match(res.headers.get("cache-control") || "", /immutable/i);
    }

    const dbCss = expectedDbHtml.match(/<link[^>]+href="([^"]*\/dashboard\/static\/css\/main\.[^"]+\.css)"/i)?.[1];
    assert.ok(dbCss, "Missing dashboard main CSS link tag in dashboard/build/index.html");
    const dbCssRes = await fetch(`${proxyBaseUrl}${dbCss}`);
    assert.equal(dbCssRes.status, 200);
    assert.match(dbCssRes.headers.get("content-type") || "", /text\/css/i);

    for (const [pubPath, expectedType] of [
      ["/dashboard/nivora-logo.svg", /image\/svg\+xml/i],
      ["/dashboard/logo.png", /image\/png/i],
      ["/dashboard/asset-manifest.json", /application\/json/i],
      ["/dashboard/robots.txt", /text\/plain/i],
    ] as const) {
      const pubRes = await fetch(`${proxyBaseUrl}${pubPath}`);
      assert.equal(pubRes.status, 200, `Expected 200 for ${pubPath}`);
      assert.match(pubRes.headers.get("content-type") || "", expectedType);
    }

    const missingJsRes = await fetch(`${proxyBaseUrl}/dashboard/static/js/does-not-exist.js`);
    assert.equal(missingJsRes.status, 404, "Missing dashboard JS asset must not fall back to index.html");

    // Scan every compiled text artifact (excluding source maps) in both builds for forbidden URLs/secrets
    for (const buildDir of [FRONTEND_BUILD_DIR, DASHBOARD_BUILD_DIR]) {
      for (const file of listFilesRecursive(buildDir)) {
        if (!/\.(js|html|css|json)$/i.test(file) || file.endsWith(".map")) {
          continue;
        }
        const content = fs.readFileSync(file, "utf8");
        for (const { name, re } of FORBIDDEN_DIST_PATTERNS) {
          assert.ok(
            !re.test(content),
            `Forbidden ${name} detected in ${path.relative(REPO_ROOT, file)}`
          );
        }
      }
    }
  });
});
