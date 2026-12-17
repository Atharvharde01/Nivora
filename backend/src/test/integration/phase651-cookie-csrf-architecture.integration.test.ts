import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import http from "node:http";
import { createApp } from "../../app";
import { createAppRouter } from "../../routes";
import { loadEnvConfig, EnvConfigValidationError } from "../../config/env";
import { OtpService } from "../../modules/auth/otp.service";
import { JwtService } from "../../modules/auth/jwt.service";
import { AuthService } from "../../modules/auth/auth.service";
import { AuthController } from "../../modules/auth/auth.controller";
import { MockEmailService } from "../../modules/auth/email.service";
import {
  CSRF_COOKIE_NAME,
  deriveCsrfSecret,
  generateCsrfToken,
} from "../../modules/auth/csrf.utils";
import {
  DEV_REFRESH_COOKIE_NAME,
  PROD_REFRESH_COOKIE_NAME,
  resolveCookieAttributes,
} from "../../modules/auth/cookie.utils";
import { SessionModel } from "../../modules/auth/session.model";
import { sanitizeForLogging, sanitizeLogString } from "../../shared/security/logger";
import {
  clearDatabase,
  setupIntegrationTestDb,
  teardownIntegrationTestDb,
} from "./test-db-harness";

const PROD_FRONTEND_ORIGIN = "https://www.nivora.example";
const PROD_DASHBOARD_ORIGIN = "https://app.nivora.example";
const EVIL_ORIGIN = "https://attacker.invalid";

function getSetCookieHeaders(res: Response): string[] {
  return (res.headers as any).getSetCookie
    ? ((res.headers as any).getSetCookie() as string[])
    : res.headers.get("set-cookie")
    ? [res.headers.get("set-cookie") as string]
    : [];
}

function parseSetCookies(res: Response): Map<string, { value: string; raw: string }> {
  const map = new Map<string, { value: string; raw: string }>();
  for (const raw of getSetCookieHeaders(res)) {
    const firstPart = raw.split(";")[0];
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      map.set(name, { value, raw });
    }
  }
  return map;
}

describe("Phase 6.5.1 — Production Cookie Architecture & Cross-Origin Session-Bound CSRF (Integration)", () => {
  const TEST_OTP_SECRET = "phase651_otp_hmac_secret_minimum_32_characters_ok";
  const TEST_JWT_SECRET = "phase651_jwt_access_secret_minimum_32_characters_ok";
  const TEST_CSRF_SECRET = deriveCsrfSecret(TEST_JWT_SECRET);

  let server: http.Server;
  let baseUrl: string;
  let mockEmailService: MockEmailService;
  let otpService: OtpService;
  let jwtService: JwtService;
  let authService: AuthService;

  const DEFAULT_CONSENTS = {
    acceptTerms: true,
    acceptPrivacy: true,
    acceptSimulationDisclosure: true,
    termsVersion: "1.0",
    privacyVersion: "1.0",
  };

  before(async () => {
    await setupIntegrationTestDb();
    await clearDatabase();

    mockEmailService = new MockEmailService();
    otpService = new OtpService({
      hmacSecret: TEST_OTP_SECRET,
      emailService: mockEmailService,
      resendCooldownMs: 1000,
      ipRateLimit: 20,
      emailRateLimit: 20,
    });
    jwtService = new JwtService({ accessSecret: TEST_JWT_SECRET });
    authService = new AuthService({ otpService, jwtService });

    const authController = new AuthController({
      otpService,
      authService,
      jwtService,
      cookieConfig: {
        isProduction: true,
        sameSite: "lax",
        secure: true,
      },
      allowedOrigins: [PROD_FRONTEND_ORIGIN, PROD_DASHBOARD_ORIGIN],
      csrfSecret: TEST_CSRF_SECRET,
    });

    const router = createAppRouter({
      authDependencies: { authController, jwtService },
    });

    const app = createApp({
      isProduction: true,
      allowedOrigins: [PROD_FRONTEND_ORIGIN, PROD_DASHBOARD_ORIGIN],
      router,
      enableSwagger: false,
    });

    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as any).port;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  beforeEach(async () => {
    await clearDatabase();
    mockEmailService.sentEmails.length = 0;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await teardownIntegrationTestDb();
  });

  async function loginViaFrontendOrigin(email: string, displayName: string) {
    const reqRes = await fetch(`${baseUrl}/auth/otp/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: PROD_FRONTEND_ORIGIN,
      },
      body: JSON.stringify({ email }),
    });
    assert.equal(reqRes.status, 200);
    const otp = mockEmailService.sentEmails.at(-1)!.otp;

    const verifyRes = await fetch(`${baseUrl}/auth/otp/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: PROD_FRONTEND_ORIGIN,
      },
      body: JSON.stringify({
        email,
        otp,
        displayName,
        consents: DEFAULT_CONSENTS,
      }),
    });
    assert.equal(verifyRes.status, 200);
    const cookies = parseSetCookies(verifyRes);
    const body = (await verifyRes.json()) as any;
    return { verifyRes, cookies, body };
  }

  it("enforces safe production cookie & CSRF env validation and rejects unsafe settings", () => {
    const validProd = loadEnvConfig({
      NODE_ENV: "production",
      PORT: "5000",
      MONGO_URL: "mongodb+srv://user:pass@cluster.mongodb.net/nivora_prod",
      FRONTEND_URL: PROD_FRONTEND_ORIGIN,
      DASHBOARD_URL: PROD_DASHBOARD_ORIGIN,
      OTP_HMAC_SECRET: TEST_OTP_SECRET,
      JWT_ACCESS_SECRET: TEST_JWT_SECRET,
      BREVO_API_KEY: "test-brevo-key",
      BREVO_SENDER_EMAIL: "noreply@nivora.example",
    });
    assert.equal(validProd.cookieSameSite, "lax");
    assert.equal(validProd.cookieSecure, true);
    assert.equal(validProd.csrfSecret?.length, 64);

    // Reject COOKIE_SECURE=false in production
    assert.throws(
      () =>
        loadEnvConfig({
          NODE_ENV: "production",
          MONGO_URL: "mongodb+srv://user:pass@cluster.mongodb.net/nivora_prod",
          FRONTEND_URL: PROD_FRONTEND_ORIGIN,
          DASHBOARD_URL: PROD_DASHBOARD_ORIGIN,
          OTP_HMAC_SECRET: TEST_OTP_SECRET,
          JWT_ACCESS_SECRET: TEST_JWT_SECRET,
          BREVO_API_KEY: "test-brevo-key",
          BREVO_SENDER_EMAIL: "noreply@nivora.example",
          COOKIE_SECURE: "false",
        }),
      (err: unknown) =>
        err instanceof EnvConfigValidationError &&
        err.errors.some((e) => e.includes("COOKIE_SECURE"))
    );

    // Reject COOKIE_DOMAIN (forbidden for host-only __Host- cookies)
    assert.throws(
      () =>
        loadEnvConfig({
          NODE_ENV: "production",
          MONGO_URL: "mongodb+srv://user:pass@cluster.mongodb.net/nivora_prod",
          FRONTEND_URL: PROD_FRONTEND_ORIGIN,
          DASHBOARD_URL: PROD_DASHBOARD_ORIGIN,
          OTP_HMAC_SECRET: TEST_OTP_SECRET,
          JWT_ACCESS_SECRET: TEST_JWT_SECRET,
          BREVO_API_KEY: "test-brevo-key",
          BREVO_SENDER_EMAIL: "noreply@nivora.example",
          COOKIE_DOMAIN: ".nivora.example",
        }),
      (err: unknown) =>
        err instanceof EnvConfigValidationError &&
        err.errors.some((e) => e.includes("COOKIE_DOMAIN"))
    );

    // Reject SameSite=none with Secure=false at both env and cookie utility level
    assert.throws(
      () =>
        resolveCookieAttributes({
          isProduction: false,
          sameSite: "none",
          secure: false,
        }),
      /SameSite=None requires Secure=true/
    );
    assert.throws(
      () =>
        resolveCookieAttributes({
          isProduction: true,
          secure: false,
        }),
      /Secure=true/
    );
  });

  it("sets strict host-only __Host-refresh_token + HttpOnly XSRF-TOKEN cookies in production and supports full cross-origin dashboard bootstrap, reload, rotation, and logout", async () => {
    // 1. User completes OTP signup on public frontend origin (www.nivora.example)
    const { verifyRes, cookies, body } = await loginViaFrontendOrigin(
      "handoff.trader@nivora.example",
      "Atharv Harde"
    );

    // Verify exact production CORS + Vary + Cache-Control headers
    assert.equal(verifyRes.headers.get("access-control-allow-origin"), PROD_FRONTEND_ORIGIN);
    assert.equal(verifyRes.headers.get("access-control-allow-credentials"), "true");
    assert.ok(verifyRes.headers.get("cache-control")?.includes("no-store"));
    assert.ok(verifyRes.headers.get("vary")?.toLowerCase().includes("origin"));

    // Verify host-only __Host-refresh_token cookie attributes
    const refreshCookie = cookies.get(PROD_REFRESH_COOKIE_NAME);
    assert.ok(refreshCookie, "Expected __Host-refresh_token cookie in production");
    assert.match(refreshCookie.raw, /HttpOnly/i);
    assert.match(refreshCookie.raw, /Secure/i);
    assert.match(refreshCookie.raw, /Path=\//i);
    assert.match(refreshCookie.raw, /SameSite=Lax/i);
    assert.ok(!/Domain=/i.test(refreshCookie.raw), "__Host- cookie must NEVER set Domain");

    // Verify host-only session-bound XSRF-TOKEN cookie attributes (HttpOnly in prod)
    const csrfCookie = cookies.get(CSRF_COOKIE_NAME);
    assert.ok(csrfCookie, "Expected XSRF-TOKEN cookie");
    assert.match(csrfCookie.raw, /HttpOnly/i);
    assert.match(csrfCookie.raw, /Secure/i);
    assert.match(csrfCookie.raw, /Path=\//i);
    assert.match(csrfCookie.raw, /SameSite=Lax/i);
    assert.ok(!/Domain=/i.test(csrfCookie.raw), "CSRF cookie must remain host-only");
    assert.equal(body.csrfToken, csrfCookie.value);
    assert.ok(body.csrfToken.includes("."), "CSRF token must be HMAC-signed (<salt>.<hmac>)");

    // 2. Browser redirects to separate Dashboard origin (app.nivora.example) with EMPTY JS memory.
    //    Dashboard CANNOT read document.cookie for api.nivora.example — it calls GET /auth/csrf
    //    with browser-attached API-host cookies!
    const cookieJarHeader = `${PROD_REFRESH_COOKIE_NAME}=${refreshCookie.value}; ${CSRF_COOKIE_NAME}=${csrfCookie.value}`;

    const csrfBootRes = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: cookieJarHeader,
      },
    });
    assert.equal(csrfBootRes.status, 200);
    assert.equal(csrfBootRes.headers.get("access-control-allow-origin"), PROD_DASHBOARD_ORIGIN);
    assert.equal(csrfBootRes.headers.get("access-control-allow-credentials"), "true");
    assert.ok(csrfBootRes.headers.get("cache-control")?.includes("no-store"));
    assert.ok(csrfBootRes.headers.get("vary")?.toLowerCase().includes("origin"));

    const csrfBootBody = (await csrfBootRes.json()) as any;
    assert.equal(csrfBootBody.success, true);
    assert.equal(csrfBootBody.csrfToken, csrfCookie.value, "Valid host-only CSRF cookie reused read-only");
    assert.equal(csrfBootBody.refreshToken, undefined, "Never expose refresh token in JSON");
    assert.equal(csrfBootBody.user, undefined, "Never expose PII in CSRF bootstrap");
    assert.equal(getSetCookieHeaders(csrfBootRes).length, 0, "GET /auth/csrf stays read-only when cookie valid");

    // 3. If XSRF-TOKEN cookie was evicted while __Host-refresh_token stayed valid, GET /auth/csrf re-syncs it!
    const csrfResyncRes = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refreshCookie.value}`,
      },
    });
    assert.equal(csrfResyncRes.status, 200);
    const resyncedCookies = parseSetCookies(csrfResyncRes);
    const resyncedBody = (await csrfResyncRes.json()) as any;
    const syncedCsrfCookie = resyncedCookies.get(CSRF_COOKIE_NAME);
    assert.ok(syncedCsrfCookie, "Expected XSRF-TOKEN cookie re-synced");
    assert.equal(resyncedBody.csrfToken, syncedCsrfCookie.value);
    assert.equal(resyncedCookies.get(PROD_REFRESH_COOKIE_NAME), undefined, "Must NOT mutate refresh cookie on GET");

    // 4. Dashboard calls POST /auth/refresh from app.nivora.example with bootstrapped CSRF token
    const refreshRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${refreshCookie.value}; ${CSRF_COOKIE_NAME}=${resyncedBody.csrfToken}`,
        "X-CSRF-Token": resyncedBody.csrfToken,
      },
    });
    assert.equal(refreshRes.status, 200);
    const rotatedCookies = parseSetCookies(refreshRes);
    const refreshBody = (await refreshRes.json()) as any;
    assert.equal(refreshBody.success, true);
    assert.ok(refreshBody.accessToken);
    assert.equal(refreshBody.user.displayName, "Atharv Harde");
    assert.ok(refreshBody.csrfToken && refreshBody.csrfToken !== resyncedBody.csrfToken, "CSRF rotates on refresh");

    const rotatedRefresh = rotatedCookies.get(PROD_REFRESH_COOKIE_NAME);
    const rotatedCsrf = rotatedCookies.get(CSRF_COOKIE_NAME);
    assert.ok(rotatedRefresh && rotatedRefresh.value !== refreshCookie.value);
    assert.ok(rotatedCsrf && rotatedCsrf.value === refreshBody.csrfToken);

    // 5. Protected endpoint GET /auth/me succeeds with refreshed in-memory Bearer token
    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Authorization: `Bearer ${refreshBody.accessToken}`,
      },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as any;
    assert.equal(meBody.user.displayName, "Atharv Harde");

    // 6. Logout clears __Host-refresh_token, legacy refresh_token, and XSRF-TOKEN with matching attributes
    const logoutRes = await fetch(`${baseUrl}/auth/logout`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${rotatedRefresh.value}; ${CSRF_COOKIE_NAME}=${rotatedCsrf.value}`,
        "X-CSRF-Token": rotatedCsrf.value,
      },
    });
    assert.equal(logoutRes.status, 200);
    const clearedCookies = parseSetCookies(logoutRes);
    for (const name of [PROD_REFRESH_COOKIE_NAME, DEV_REFRESH_COOKIE_NAME, CSRF_COOKIE_NAME]) {
      const entry = clearedCookies.get(name);
      assert.ok(entry, `Expected ${name} to be cleared on logout`);
      assert.match(entry.raw, /Expires=Thu, 01 Jan 1970/i);
      assert.match(entry.raw, /Path=\//i);
      assert.match(entry.raw, /Secure/i);
      assert.ok(!/Domain=/i.test(entry.raw));
    }

    // 7. Post-logout GET /auth/csrf with revoked cookie is rejected (401)
    const postLogoutCsrf = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${rotatedRefresh.value}`,
      },
    });
    assert.equal(postLogoutCsrf.status, 401);
  });

  it("enforces strict Origin, unsigned/cross-session CSRF rejection, expired session rejection, and replay detection", async () => {
    const alice = await loginViaFrontendOrigin("alice@nivora.example", "Alice Trader");
    const bob = await loginViaFrontendOrigin("bob@nivora.example", "Bob Trader");

    const aliceRefresh = alice.cookies.get(PROD_REFRESH_COOKIE_NAME)!.value;
    const aliceCsrf = alice.body.csrfToken as string;
    const bobCsrf = bob.body.csrfToken as string;

    // 1. Untrusted origin rejected on GET /auth/csrf and OPTIONS preflight
    const evilCsrfRes = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: EVIL_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}`,
      },
    });
    assert.equal(evilCsrfRes.status, 403);

    const missingOriginCsrfRes = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}`,
      },
    });
    assert.equal(missingOriginCsrfRes.status, 403);

    const preflightOk = await fetch(`${baseUrl}/auth/refresh`, {
      method: "OPTIONS",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Content-Type,X-CSRF-Token",
      },
    });
    assert.equal(preflightOk.status, 204);
    assert.equal(preflightOk.headers.get("access-control-allow-origin"), PROD_DASHBOARD_ORIGIN);
    assert.equal(preflightOk.headers.get("access-control-allow-credentials"), "true");

    // 2. No refresh cookie on GET /auth/csrf -> 401
    const noCookieCsrf = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: { Origin: PROD_DASHBOARD_ORIGIN },
    });
    assert.equal(noCookieCsrf.status, 401);

    // 3. Unsigned attacker-injected cookie/header pair (no HMAC signature) -> 403 CSRF_TOKEN_MISMATCH
    const unsignedToken = generateCsrfToken();
    const unsignedRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}; ${CSRF_COOKIE_NAME}=${unsignedToken}`,
        "X-CSRF-Token": unsignedToken,
      },
    });
    assert.equal(unsignedRes.status, 403);
    assert.equal(((await unsignedRes.json()) as any).error.code, "CSRF_TOKEN_MISMATCH");

    // 4. Cross-session signed CSRF token (Bob's valid signed token sent with Alice's refresh cookie) -> 403
    const crossSessionRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}; ${CSRF_COOKIE_NAME}=${bobCsrf}`,
        "X-CSRF-Token": bobCsrf,
      },
    });
    assert.equal(crossSessionRes.status, 403);
    assert.equal(((await crossSessionRes.json()) as any).error.code, "CSRF_TOKEN_MISMATCH");

    // 5. Missing X-CSRF-Token header -> 403
    const missingHeaderRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}; ${CSRF_COOKIE_NAME}=${aliceCsrf}`,
      },
    });
    assert.equal(missingHeaderRes.status, 403);

    // 6. Refresh token replay detection still triggers after legitimate rotation
    const legitRefresh = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}; ${CSRF_COOKIE_NAME}=${aliceCsrf}`,
        "X-CSRF-Token": aliceCsrf,
      },
    });
    assert.equal(legitRefresh.status, 200);
    const legitBody = (await legitRefresh.json()) as any;
    const replayRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: "POST",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${aliceRefresh}; ${CSRF_COOKIE_NAME}=${legitBody.csrfToken}`,
        "X-CSRF-Token": legitBody.csrfToken,
      },
    });
    assert.equal(replayRes.status, 401);
    assert.equal(((await replayRes.json()) as any).error.code, "REFRESH_TOKEN_REUSE_DETECTED");

    // 7. Expired session rejected by GET /auth/csrf
    await SessionModel.updateOne(
      { _id: bob.body.session.id },
      { $set: { idleExpiresAt: new Date(Date.now() - 60_000) } }
    );
    const expiredCsrfRes = await fetch(`${baseUrl}/auth/csrf`, {
      method: "GET",
      headers: {
        Origin: PROD_DASHBOARD_ORIGIN,
        Cookie: `${PROD_REFRESH_COOKIE_NAME}=${bob.cookies.get(PROD_REFRESH_COOKIE_NAME)!.value}`,
      },
    });
    assert.equal(expiredCsrfRes.status, 401);
    assert.equal(((await expiredCsrfRes.json()) as any).error.code, "SESSION_EXPIRED");

    // 8. Logger scrubs csrfToken and auth cookies
    const redactedObj = sanitizeForLogging({
      csrfToken: aliceCsrf,
      "x-csrf-token": aliceCsrf,
      cookie: `__Host-refresh_token=${aliceRefresh}; XSRF-TOKEN=${aliceCsrf}`,
    }) as Record<string, string>;
    assert.equal(redactedObj.csrfToken, "[REDACTED]");
    assert.equal(redactedObj["x-csrf-token"], "[REDACTED]");
    assert.equal(redactedObj.cookie, "[REDACTED]");
    assert.ok(!sanitizeLogString(`{"csrfToken":"${aliceCsrf}"}`).includes(aliceCsrf));
  });
});
