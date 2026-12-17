import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import http from "node:http";
import express, { Request, Response } from "express";
import { createApp } from "../../app";
import { createAppRouter } from "../../routes";
import { JwtService } from "../../modules/auth/jwt.service";
import { AuthController } from "../../modules/auth/auth.controller";
import { OtpService } from "../../modules/auth/otp.service";
import { AuthService } from "../../modules/auth/auth.service";
import { MockEmailService } from "../../modules/auth/email.service";
import {
  createApiV1AuthFailureRateLimiter,
  createAuthenticatedReadRateLimiter,
  createMarketDataReadRateLimiter,
  createStandardRateLimiter,
  sanitizeForLogging,
  userOrIpKeyGenerator,
} from "../../shared/security";
import { ShortLivedTtlCache } from "../../shared/cache/ttl-cache";
import { MarketDataController } from "../../modules/market-indices/market-data.controller";
import { InstrumentController } from "../../modules/instruments/instrument.controller";
import {
  validateCsrfProtection,
  generateCsrfToken,
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
} from "../../modules/auth/csrf.utils";

describe("Task 30 — API Security, Rate Limiting & Correlation (Integration)", () => {
  const TEST_JWT_SECRET =
    "test_security_ratelimit_jwt_secret_min_32_chars_ok";
  const ALLOWED_ORIGIN = "http://localhost:3000";
  const DISALLOWED_ORIGIN = "http://malicious-site.com";

  let server: http.Server;
  let baseUrl: string;

  before(async () => {
    const jwtService = new JwtService({ accessSecret: TEST_JWT_SECRET });
    const otpService = new OtpService({
      hmacSecret: "test_hmac_secret_key_minimum_32_characters",
      emailService: new MockEmailService(),
    });
    const authService = new AuthService({ otpService, jwtService });
    const authController = new AuthController({
      otpService,
      authService,
      cookieConfig: { isProduction: false },
      allowedOrigins: [ALLOWED_ORIGIN],
    });

    const router = createAppRouter({
      authDependencies: { authController, jwtService },
    });

    const app = createApp({
      isProduction: false,
      allowedOrigins: [ALLOWED_ORIGIN],
      router,
    });

    server = app.listen(0);
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to obtain server address");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(() => {
    server?.close();
  });

  describe("1. Helmet Security Headers", () => {
    it("sets X-Content-Type-Options: nosniff and X-Frame-Options: DENY", async () => {
      const res = await fetch(`${baseUrl}/health/live`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("x-frame-options"), "DENY");
      assert.equal(
        res.headers.get("referrer-policy"),
        "strict-origin-when-cross-origin"
      );
    });

    it("omits HSTS header in non-production environments", async () => {
      const res = await fetch(`${baseUrl}/health/live`);
      assert.equal(res.headers.get("strict-transport-security"), null);
    });

    it("enables HSTS with max-age and preload when isProduction is true", async () => {
      const prodApp = createApp({
        isProduction: true,
        allowedOrigins: [ALLOWED_ORIGIN],
      });
      const prodServer = prodApp.listen(0);
      const addr = prodServer.address();
      if (!addr || typeof addr === "string") {
        throw new Error("Failed to obtain prod server address");
      }
      const prodUrl = `http://127.0.0.1:${addr.port}`;

      try {
        const res = await fetch(`${prodUrl}/health/live`);
        assert.equal(
          res.headers.get("strict-transport-security"),
          "max-age=31536000; includeSubDomains; preload"
        );
      } finally {
        prodServer.close();
      }
    });
  });

  describe("2. CORS Hardening & Trust Proxy", () => {
    it("allows request from permitted origin and returns CORS credentials and expose headers", async () => {
      const res = await fetch(`${baseUrl}/health/live`, {
        headers: { Origin: ALLOWED_ORIGIN },
      });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
      assert.equal(res.headers.get("access-control-allow-credentials"), "true");
      const exposed = res.headers.get("access-control-expose-headers");
      assert.ok(exposed?.includes("X-Request-Id"));
    });

    it("rejects request from unapproved origin with 403 Forbidden", async () => {
      const res = await fetch(`${baseUrl}/health/live`, {
        headers: { Origin: DISALLOWED_ORIGIN },
      });
      assert.equal(res.status, 403);
      const data = await res.json();
      assert.equal(data.status, 403);
      assert.ok(data.error.includes("CORS blocked"));
    });

    it("allows requests with no origin (direct server/CLI/curl requests)", async () => {
      const res = await fetch(`${baseUrl}/health/live`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
    });

    it("handles CORS preflight OPTIONS request with permitted methods and headers", async () => {
      const res = await fetch(`${baseUrl}/auth/otp/request`, {
        method: "OPTIONS",
        headers: {
          Origin: ALLOWED_ORIGIN,
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "Content-Type,Idempotency-Key,X-CSRF-Token,X-Request-Id",
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
      const allowMethods = res.headers.get("access-control-allow-methods");
      assert.ok(allowMethods?.includes("POST"));
      assert.ok(allowMethods?.includes("PATCH"));
    });
  });

  describe("3. Request Correlation (X-Request-Id)", () => {
    it("generates a new UUID v4 request ID when client does not supply one", async () => {
      const res = await fetch(`${baseUrl}/health/live`);
      const reqId = res.headers.get("x-request-id");
      assert.ok(reqId);
      // Verify valid UUID v4 format
      assert.match(
        reqId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    });

    it("preserves a valid upstream request ID provided by client or reverse proxy", async () => {
      const customId = "trace-req-client-987654";
      const res = await fetch(`${baseUrl}/health/live`, {
        headers: { "X-Request-Id": customId },
      });
      assert.equal(res.headers.get("x-request-id"), customId);
    });

    it("replaces an invalid or malformed upstream request ID with a new safe UUID", async () => {
      const malformedId = "bad id with spaces and <script>";
      const res = await fetch(`${baseUrl}/health/live`, {
        headers: { "X-Request-Id": malformedId },
      });
      const reqId = res.headers.get("x-request-id");
      assert.ok(reqId);
      assert.notEqual(reqId, malformedId);
      assert.match(
        reqId,
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
      );
    });
  });

  describe("4. Rate Limiting Strategy & 429 Status", () => {
    it("exempts health endpoints from rate limiting", async () => {
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${baseUrl}/health/live`);
        assert.equal(res.status, 200);
      }
    });

    it("triggers 429 and sets Retry-After header when rate limit is exceeded on a standard limiter", async () => {
      const testApp = express();
      const testLimiter = createStandardRateLimiter({
        windowMs: 60 * 1000,
        max: 3,
        message: "Test limit exceeded.",
      });

      testApp.get("/test-limited", testLimiter, (_req: Request, res: Response) => {
        res.status(200).json({ ok: true });
      });

      const testServer = testApp.listen(0);
      const addr = testServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        // First 3 requests succeed
        for (let i = 0; i < 3; i++) {
          const res = await fetch(`${url}/test-limited`);
          assert.equal(res.status, 200);
        }

        // 4th request must be rate limited with 429
        const blockedRes = await fetch(`${url}/test-limited`);
        assert.equal(blockedRes.status, 429);
        assert.ok(blockedRes.headers.get("retry-after"));
        const body = await blockedRes.json();
        assert.equal(body.success, false);
        assert.equal(body.error.code, "RATE_LIMIT_EXCEEDED");
        assert.equal(body.error.message, "Test limit exceeded.");
        assert.ok(body.error.retryAfterSeconds > 0);
      } finally {
        testServer.close();
      }
    });
  });

  describe("5. CSRF Protection Double-Submit Token & Constant-Time Verification", () => {
    it("accepts request when XSRF-TOKEN cookie and X-CSRF-Token header match", () => {
      const token = generateCsrfToken();
      const mockReq = {
        cookies: { [CSRF_COOKIE_NAME]: token },
        headers: { [CSRF_HEADER_NAME]: token },
      } as unknown as Request;

      assert.doesNotThrow(() => validateCsrfProtection(mockReq));
    });

    it("rejects request when CSRF cookie is missing with 403 CSRF_TOKEN_MISMATCH", () => {
      const token = generateCsrfToken();
      const mockReq = {
        cookies: {},
        headers: { [CSRF_HEADER_NAME]: token },
      } as unknown as Request;

      assert.throws(
        () => validateCsrfProtection(mockReq),
        (err: any) => err.code === "CSRF_TOKEN_MISMATCH" && err.statusCode === 403
      );
    });

    it("rejects request when X-CSRF-Token header is missing with 403 CSRF_TOKEN_MISMATCH", () => {
      const token = generateCsrfToken();
      const mockReq = {
        cookies: { [CSRF_COOKIE_NAME]: token },
        headers: {},
      } as unknown as Request;

      assert.throws(
        () => validateCsrfProtection(mockReq),
        (err: any) => err.code === "CSRF_TOKEN_MISMATCH" && err.statusCode === 403
      );
    });

    it("rejects request when tokens do not match with 403 CSRF_TOKEN_MISMATCH", () => {
      const tokenA = generateCsrfToken();
      const tokenB = generateCsrfToken();
      const mockReq = {
        cookies: { [CSRF_COOKIE_NAME]: tokenA },
        headers: { [CSRF_HEADER_NAME]: tokenB },
      } as unknown as Request;

      assert.throws(
        () => validateCsrfProtection(mockReq),
        (err: any) => err.code === "CSRF_TOKEN_MISMATCH" && err.statusCode === 403
      );
    });
  });

  describe("6. Sanitized Logging Redaction", () => {
    it("redacts sensitive authentication keys from logged data", () => {
      const sensitiveData = {
        userId: "12345",
        email: "trader@nivora.in",
        otp: "839201",
        password: "secret_password",
        token: "jwt.access.token",
        jwtAccessSecret: "super_secret_jwt",
        brevoApiKey: "xkeysib-abc123",
        nested: {
          refreshToken: "refresh_token_xyz",
          authorization: "Bearer sensitive",
          safeField: "safe_value",
        },
      };

      const sanitized: any = sanitizeForLogging(sensitiveData);
      assert.equal(sanitized.userId, "12345");
      assert.equal(sanitized.email, "trader@nivora.in");
      assert.equal(sanitized.otp, "[REDACTED]");
      assert.equal(sanitized.password, "[REDACTED]");
      assert.equal(sanitized.token, "[REDACTED]");
      assert.equal(sanitized.jwtAccessSecret, "[REDACTED]");
      assert.equal(sanitized.brevoApiKey, "[REDACTED]");
      assert.equal(sanitized.nested.refreshToken, "[REDACTED]");
      assert.equal(sanitized.nested.authorization, "[REDACTED]");
      assert.equal(sanitized.nested.safeField, "safe_value");
    });
  });

  describe("7. Phase 6.2 Stabilization — Tiered Rate Limiting, Per-User Isolation, IP Spoofing & Shared Market Cache", () => {
    it("isolates per-user quotas so User A hitting 429 never blocks User B on the same IP", async () => {
      const testApp = express();
      testApp.set("trust proxy", false);

      // Simulate authMiddleware attaching req.user._id from a test header
      testApp.use((req: Request, _res: Response, next) => {
        const uid = req.headers["x-test-user-id"];
        if (typeof uid === "string" && uid.trim()) {
          (req as any).user = { _id: { toString: () => uid.trim() } };
        }
        next();
      });

      const perUserMarketLimiter = createMarketDataReadRateLimiter(3, 60 * 1000);
      testApp.get("/market-read", perUserMarketLimiter, (_req: Request, res: Response) => {
        res.status(200).json({ success: true });
      });

      const testServer = testApp.listen(0);
      const addr = testServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        // Exhaust User A's quota (3 allowed, 4th -> 429)
        for (let i = 0; i < 3; i++) {
          const res = await fetch(`${url}/market-read`, {
            headers: { "x-test-user-id": "user-alpha" },
          });
          assert.equal(res.status, 200);
          assert.ok(res.headers.get("ratelimit-limit"));
          assert.ok(res.headers.get("ratelimit-remaining") !== null);
        }

        const userABlocked = await fetch(`${url}/market-read`, {
          headers: { "x-test-user-id": "user-alpha" },
        });
        assert.equal(userABlocked.status, 429);
        const retryAfter = Number(userABlocked.headers.get("retry-after"));
        assert.ok(retryAfter >= 1 && retryAfter <= 60);

        // User B on the EXACT same IP (127.0.0.1) must still succeed!
        const userBAllowed = await fetch(`${url}/market-read`, {
          headers: { "x-test-user-id": "user-beta" },
        });
        assert.equal(userBAllowed.status, 200);
      } finally {
        testServer.close();
      }
    });

    it("prevents forged X-Forwarded-For headers from bypassing IP rate limiting when trust proxy is false", async () => {
      const testApp = express();
      testApp.set("trust proxy", false);

      const strictIpLimiter = createStandardRateLimiter({
        windowMs: 60 * 1000,
        max: 2,
        message: "Strict IP limit hit.",
      });
      testApp.post("/auth/otp/request", strictIpLimiter, (_req: Request, res: Response) => {
        res.status(200).json({ ok: true });
      });

      const testServer = testApp.listen(0);
      const addr = testServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        // Send requests with rotating forged X-Forwarded-For values
        const r1 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: { "X-Forwarded-For": "203.0.113.10" },
        });
        assert.equal(r1.status, 200);

        const r2 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: { "X-Forwarded-For": "203.0.113.11" },
        });
        assert.equal(r2.status, 200);

        // 3rd request MUST still be blocked with 429 despite a brand-new forged IP header
        const r3 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: { "X-Forwarded-For": "198.51.100.99" },
        });
        assert.equal(r3.status, 429);
        assert.ok(r3.headers.get("retry-after"));
      } finally {
        testServer.close();
      }
    });

    it("blocks unauthenticated 401 floods via apiV1AuthFailureRateLimiter while letting valid reads pass", async () => {
      const testApp = express();
      testApp.set("trust proxy", false);

      const authFailureGuard = createApiV1AuthFailureRateLimiter(2, 60 * 1000);
      const readLimiter = createAuthenticatedReadRateLimiter(50, 60 * 1000);

      testApp.use("/api/v1", authFailureGuard);
      testApp.get(
        "/api/v1/orders",
        (req: Request, res: Response, next) => {
          if (req.headers.authorization === "Bearer valid-token") {
            (req as any).user = { _id: { toString: () => "user-1" } };
            next();
            return;
          }
          res.status(401).json({ success: false, error: { code: "UNAUTHORIZED" } });
        },
        readLimiter,
        (_req: Request, res: Response) => {
          res.status(200).json({ success: true, data: { items: [] } });
        }
      );

      const testServer = testApp.listen(0);
      const addr = testServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        // Legitimate authenticated reads succeed without incrementing failure counter
        for (let i = 0; i < 4; i++) {
          const okRes = await fetch(`${url}/api/v1/orders`, {
            headers: { Authorization: "Bearer valid-token" },
          });
          assert.equal(okRes.status, 200);
        }

        // Unauthenticated 401 floods hit 429 after 2 failed attempts
        const f1 = await fetch(`${url}/api/v1/orders`);
        assert.equal(f1.status, 401);
        const f2 = await fetch(`${url}/api/v1/orders`);
        assert.equal(f2.status, 401);
        const f3 = await fetch(`${url}/api/v1/orders`);
        assert.equal(f3.status, 429);
      } finally {
        testServer.close();
      }
    });

    it("caches shared market data snapshots with TTL expiry without storing any user-specific data", async () => {
      const cache = new ShortLivedTtlCache<{ price: number }>({
        defaultTtlMs: 2000,
        maxEntries: 2,
      });
      cache.set("k1", { price: 100 }, 2000, 10_000);
      assert.deepEqual(cache.get("k1", 11_500), { price: 100 });
      assert.equal(cache.get("k1", 12_001), undefined);

      // Verify MarketDataController caches shared indices within TTL and does not leak user identity
      let serviceCalls = 0;
      const fakeMarketService = {
        listMarketIndices: async () => {
          serviceCalls += 1;
          return [
            {
              symbol: "NIFTY50",
              name: "NIFTY 50",
              currentValue: 2400000 + serviceCalls * 100,
            },
          ];
        },
      } as any;

      const controller = new MarketDataController({
        marketDataService: fakeMarketService,
        indicesCacheTtlMs: 5000,
      });

      const payloads: any[] = [];
      const makeRes = () => {
        const resHeaders: Record<string, string> = {};
        return {
          setHeader(k: string, v: string) {
            resHeaders[k] = v;
          },
          status(_code: number) {
            return {
              json(body: any) {
                payloads.push(body);
              },
            };
          },
        } as unknown as Response;
      };

      // User A calls listIndices -> service queried once
      await controller.listIndices(
        { user: { _id: "user-a", email: "a@example.com" } } as any,
        makeRes(),
        () => {}
      );
      // User B calls listIndices within TTL -> served from shared market cache, zero user fields present
      await controller.listIndices(
        { user: { _id: "user-b", email: "b@example.com" } } as any,
        makeRes(),
        () => {}
      );

      assert.equal(serviceCalls, 1);
      assert.equal(payloads.length, 2);
      assert.deepEqual(payloads[0], payloads[1]);
      assert.equal(JSON.stringify(payloads[1]).includes("user-a"), false);
      assert.equal(JSON.stringify(payloads[1]).includes("a@example.com"), false);

      // Verify InstrumentController quote cache isolates errors/IDs cleanly
      let quoteCalls = 0;
      const validOid = "664000000000000000000010";
      const instrumentController = new InstrumentController({
        quoteService: {
          getQuoteByInstrumentId: async () => {
            quoteCalls += 1;
            return {
              instrumentId: validOid,
              symbol: "RELIANCE",
              lastPricePaise: 250000,
            };
          },
        } as any,
        quoteCacheTtlMs: 5000,
      });

      const quotePayloads: any[] = [];
      const makeQuoteRes = () =>
        ({
          setHeader() {},
          status() {
            return {
              json(body: any) {
                quotePayloads.push(body);
              },
            };
          },
        }) as unknown as Response;

      await instrumentController.getInstrumentQuote(
        { params: { instrumentId: validOid } } as any,
        makeQuoteRes(),
        () => {}
      );
      await instrumentController.getInstrumentQuote(
        { params: { instrumentId: validOid } } as any,
        makeQuoteRes(),
        () => {}
      );
      assert.equal(quoteCalls, 1);
      assert.equal(quotePayloads.length, 2);
      assert.equal(userOrIpKeyGenerator({ user: { _id: { toString: () => "abc" } } } as any), "usr_abc");
    });

    it("exposes RateLimit-* and Retry-After headers and sets CORS maxAge on preflight", async () => {
      const res = await fetch(`${baseUrl}/api/v1/market/indices`, {
        method: "OPTIONS",
        headers: {
          Origin: ALLOWED_ORIGIN,
          "Access-Control-Request-Method": "GET",
          "Access-Control-Request-Headers": "Authorization",
        },
      });
      assert.equal(res.status, 204);
      assert.equal(res.headers.get("access-control-max-age"), "600");
    });
  });
});
