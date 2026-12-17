import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import http from "node:http";
import express, { Request, Response, Router } from "express";
import { Types } from "mongoose";
import { createApp } from "../../app";
import { createAppRouter } from "../../routes";
import { JwtService } from "../../modules/auth/jwt.service";
import { AuthController } from "../../modules/auth/auth.controller";
import { OtpService } from "../../modules/auth/otp.service";
import { AuthService } from "../../modules/auth/auth.service";
import { MockEmailService } from "../../modules/auth/email.service";
import { SessionModel } from "../../modules/auth/session.model";
import { RefreshTokenModel } from "../../modules/auth/refresh-token.model";
import { OtpChallengeModel } from "../../modules/auth/otp-challenge.model";
import { InstrumentQuoteService } from "../../modules/instruments/instrument-quote.service";
import { InstrumentController } from "../../modules/instruments/instrument.controller";
import { WatchlistService } from "../../modules/watchlist/watchlist.service";
import { WatchlistController } from "../../modules/watchlist/watchlist.controller";
import { PracticeAccountService } from "../../modules/practice-accounts/account.service";
import { AccountController } from "../../modules/practice-accounts/account.controller";
import { PracticeAccountModel } from "../../modules/practice-accounts/account.model";
import {
  MongooseOrderExecutionRepository,
  OrderExecutionService,
} from "../../modules/orders/order-execution.service";
import { OrderController } from "../../modules/orders/order.controller";
import { OrderModel } from "../../modules/orders/order.model";
import { PortfolioService } from "../../modules/portfolio/portfolio.service";
import { PortfolioController } from "../../modules/portfolio/portfolio.controller";
import { TradeController } from "../../modules/trades/trade.controller";
import { TradeModel } from "../../modules/trades/trade.model";
import { LedgerEntryModel } from "../../modules/ledger/ledger.model";
import { HoldingModel } from "../../modules/holdings/holding.model";
import { UserController } from "../../modules/users/user.controller";
import { UserService } from "../../modules/users/user.service";
import { UserModel } from "../../modules/users/user.model";
import {
  createStandardRateLimiter,
  sanitizeForLogging,
  sanitizeLogString,
} from "../../shared/security";
import { ShortLivedTtlCache } from "../../shared/cache/ttl-cache";
import {
  clearDatabase,
  createTestAccount,
  createTestInstrument,
  createTestUser,
  setupIntegrationTestDb,
  teardownIntegrationTestDb,
} from "./test-db-harness";

const ALLOWED_ORIGIN = "http://localhost:3000";
const DISALLOWED_ORIGIN = "https://evil-attacker.example";
const DEFAULT_CONSENTS = {
  acceptTerms: true,
  acceptPrivacy: true,
  acceptSimulationDisclosure: true,
  termsVersion: "1.0",
  privacyVersion: "1.0",
};

function parseSetCookies(res: globalThis.Response): Record<string, string> {
  const cookies: Record<string, string> = {};
  const setCookieList =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : [];
  for (const raw of setCookieList) {
    const firstPart = raw.split(";")[0];
    const eqIdx = firstPart.indexOf("=");
    if (eqIdx > 0) {
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      cookies[name] = val;
    }
  }
  return cookies;
}

describe("Phase 6.3 — Security, Authorization, Validation & Financial Integrity Audit (Integration)", () => {
  const TEST_HMAC_SECRET =
    "phase63_audit_otp_hmac_secret_minimum_32_characters_ok";
  const TEST_JWT_SECRET =
    "phase63_audit_jwt_access_secret_minimum_32_characters_ok";

  let server: http.Server;
  let baseUrl: string;
  let mockEmailService: MockEmailService;
  let otpService: OtpService;
  let jwtService: JwtService;
  let authService: AuthService;
  let quoteService: InstrumentQuoteService;
  let portfolioService: PortfolioService;
  let watchlistService: WatchlistService;

  before(async () => {
    await setupIntegrationTestDb();
    await clearDatabase();

    mockEmailService = new MockEmailService();
    otpService = new OtpService({
      hmacSecret: TEST_HMAC_SECRET,
      emailService: mockEmailService,
      resendCooldownMs: 1000,
      ipRateLimit: 10,
      emailRateLimit: 10,
    });
    jwtService = new JwtService({ accessSecret: TEST_JWT_SECRET });
    authService = new AuthService({ otpService, jwtService });
    const authController = new AuthController({
      otpService,
      authService,
      jwtService,
      cookieConfig: { isProduction: false },
      allowedOrigins: [ALLOWED_ORIGIN],
    });

    quoteService = new InstrumentQuoteService();
    const instrumentController = new InstrumentController({ quoteService });
    watchlistService = new WatchlistService();
    const watchlistController = new WatchlistController({ watchlistService });
    const practiceAccountService = new PracticeAccountService();
    const accountController = new AccountController({ practiceAccountService });
    const orderExecutionService = new OrderExecutionService({ quoteService });
    const orderController = new OrderController({
      orderExecutionService,
      practiceAccountService,
    });
    portfolioService = new PortfolioService({
      quoteService,
      accountService: practiceAccountService,
    });
    const portfolioController = new PortfolioController({ portfolioService });
    const tradeController = new TradeController();
    const userController = new UserController({ userService: new UserService() });

    const router = createAppRouter({
      authDependencies: { authController, jwtService },
      instrumentController,
      watchlistController,
      orderController,
      portfolioController,
      tradeController,
      accountController,
      userController,
    });

    const app = createApp({
      isProduction: false,
      allowedOrigins: [ALLOWED_ORIGIN],
      trustProxy: false,
      router,
    });

    server = app.listen(0);
    const addr = server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Failed to bind integration test server.");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    server?.close();
    await teardownIntegrationTestDb();
  });

  describe("1. Authentication, Session Hardening & IP Spoofing Defense", () => {
    it("rejects invalid OTP, enforces max attempt lockout, rejects expired OTP, and prevents OTP replay", async () => {
      await clearDatabase();
      mockEmailService.sentEmails.length = 0;

      // A. Attempt limit & invalid OTP
      const emailA = "otp.attempts@nivora.test";
      await otpService.requestOtp(emailA, "127.0.0.1");
      const validOtpA = mockEmailService.sentEmails.at(-1)!.otp;
      const wrongOtp = validOtpA === "000000" ? "111111" : "000000";

      for (let i = 1; i <= 4; i++) {
        await assert.rejects(
          () => otpService.verifyOtp(emailA, wrongOtp),
          (err: any) => err?.code === "INVALID_OTP"
        );
      }
      await assert.rejects(
        () => otpService.verifyOtp(emailA, wrongOtp),
        (err: any) => err?.code === "OTP_EXHAUSTED"
      );
      // Even the originally valid OTP must fail after exhaustion
      await assert.rejects(
        () => otpService.verifyOtp(emailA, validOtpA),
        (err: any) => err?.code === "CHALLENGE_NOT_FOUND"
      );

      // B. Expired OTP
      const emailB = "otp.expired@nivora.test";
      const t0 = new Date("2026-01-01T10:00:00.000Z");
      await otpService.requestOtp(emailB, "127.0.0.1", t0);
      const validOtpB = mockEmailService.sentEmails.at(-1)!.otp;
      const tExpired = new Date(t0.getTime() + 10 * 60 * 1000);
      await assert.rejects(
        () => otpService.verifyOtp(emailB, validOtpB, tExpired),
        (err: any) => err?.code === "OTP_EXPIRED"
      );

      // C. Single-use OTP replay protection
      const emailC = "otp.replay@nivora.test";
      await otpService.requestOtp(emailC, "127.0.0.1");
      const validOtpC = mockEmailService.sentEmails.at(-1)!.otp;

      const loginRes = await fetch(`${baseUrl}/auth/otp/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
        },
        body: JSON.stringify({
          email: emailC,
          otp: validOtpC,
          displayName: "Replay Guard",
          consents: DEFAULT_CONSENTS,
        }),
      });
      assert.equal(loginRes.status, 200);
      assert.ok(
        loginRes.headers.get("cache-control")?.includes("no-store"),
        "Auth verify response must include Cache-Control: no-store"
      );

      const replayRes = await fetch(`${baseUrl}/auth/otp/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
        },
        body: JSON.stringify({
          email: emailC,
          otp: validOtpC,
        }),
      });
      assert.equal(replayRes.status, 404);
      const replayBody = await replayRes.json();
      assert.equal(replayBody.error.code, "CHALLENGE_NOT_FOUND");
    });

    it("ignores forged X-Forwarded-For headers in AuthController.getClientIp so DB OTP IP rate limit cannot be bypassed", async () => {
      await clearDatabase();
      mockEmailService.sentEmails.length = 0;

      // Dedicated app with DB ipRateLimit = 2 (no route-level rate limiter) to prove AuthController.getClientIp itself ignores forged headers
      const strictOtpService = new OtpService({
        hmacSecret: TEST_HMAC_SECRET,
        emailService: mockEmailService,
        ipRateLimit: 2,
        emailRateLimit: 10,
      });
      const strictAuthService = new AuthService({
        otpService: strictOtpService,
        jwtService,
      });
      const strictController = new AuthController({
        otpService: strictOtpService,
        authService: strictAuthService,
        cookieConfig: { isProduction: false },
        allowedOrigins: [ALLOWED_ORIGIN],
      });

      const testApp = express();
      testApp.set("trust proxy", false);
      testApp.use(express.json());
      testApp.post("/auth/otp/request", strictController.requestOtp);
      testApp.post("/auth/otp/verify", strictController.verifyOtp);

      const testServer = testApp.listen(0);
      const addr = testServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        // Send 2 OTP requests to distinct emails with DIFFERENT forged X-Forwarded-For headers
        const r1 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "203.0.113.10",
          },
          body: JSON.stringify({ email: "spoof1@nivora.test" }),
        });
        assert.equal(r1.status, 200);

        const r2 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "198.51.100.22",
          },
          body: JSON.stringify({ email: "spoof2@nivora.test" }),
        });
        assert.equal(r2.status, 200);

        // 3rd request with a brand-new forged IP MUST hit OtpService DB IP limit (429)
        const r3 = await fetch(`${url}/auth/otp/request`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Forwarded-For": "192.0.2.99",
          },
          body: JSON.stringify({ email: "spoof3@nivora.test" }),
        });
        assert.equal(r3.status, 429);
        const r3Body = await r3.json();
        assert.equal(r3Body.error.code, "RATE_LIMIT_EXCEEDED");

        // Verify persisted OtpChallenge requestIp recorded real loopback address, never forged IP
        const challenges = await OtpChallengeModel.find({})
          .select("+requestIp")
          .lean();
        assert.equal(challenges.length, 2);
        for (const ch of challenges) {
          assert.equal(ch.requestIp, "127.0.0.1");
        }
      } finally {
        testServer.close();
      }
    });

    it("enforces refresh rotation, replay family revocation, logout-all Origin+CSRF, and session-user binding", async () => {
      await clearDatabase();
      mockEmailService.sentEmails.length = 0;

      const email = "session.lifecycle@nivora.test";
      await otpService.requestOtp(email, "127.0.0.1");
      const otp1 = mockEmailService.sentEmails.at(-1)!.otp;

      const verifyRes = await fetch(`${baseUrl}/auth/otp/verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: ALLOWED_ORIGIN,
        },
        body: JSON.stringify({
          email,
          otp: otp1,
          displayName: "Session Owner",
          consents: DEFAULT_CONSENTS,
        }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyBody = await verifyRes.json();
      const cookies1 = parseSetCookies(verifyRes);
      const token1 = cookies1["refresh_token"];
      const csrf1 = cookies1["XSRF-TOKEN"];
      assert.ok(token1 && csrf1);

      // 1. Missing CSRF on /auth/refresh -> 403
      const noCsrfRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: ALLOWED_ORIGIN,
          Cookie: `refresh_token=${token1}; XSRF-TOKEN=${csrf1}`,
        },
      });
      assert.equal(noCsrfRes.status, 403);

      // 2. Invalid CSRF on /auth/refresh -> 403
      const badCsrfRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: ALLOWED_ORIGIN,
          Cookie: `refresh_token=${token1}; XSRF-TOKEN=${csrf1}`,
          "X-CSRF-Token": "0".repeat(64),
        },
      });
      assert.equal(badCsrfRes.status, 403);

      // 3. Invalid Origin on /auth/refresh -> 403
      const badOriginRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: DISALLOWED_ORIGIN,
          Cookie: `refresh_token=${token1}; XSRF-TOKEN=${csrf1}`,
          "X-CSRF-Token": csrf1,
        },
      });
      assert.equal(badOriginRes.status, 403);

      // 4. Valid refresh rotates token and emits no-store header
      const refreshRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: ALLOWED_ORIGIN,
          Cookie: `refresh_token=${token1}; XSRF-TOKEN=${csrf1}`,
          "X-CSRF-Token": csrf1,
        },
      });
      assert.equal(refreshRes.status, 200);
      assert.ok(refreshRes.headers.get("cache-control")?.includes("no-store"));
      const cookies2 = parseSetCookies(refreshRes);
      const token2 = cookies2["refresh_token"];
      const csrf2 = cookies2["XSRF-TOKEN"];
      assert.ok(token2 && token2 !== token1);

      // 5. Replaying OLD rotated refresh token triggers family revocation (401 REFRESH_TOKEN_REUSE_DETECTED)
      const replayRefreshRes = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: ALLOWED_ORIGIN,
          Cookie: `refresh_token=${token1}; XSRF-TOKEN=${csrf2}`,
          "X-CSRF-Token": csrf2,
        },
      });
      assert.equal(replayRefreshRes.status, 401);
      const replayRefreshBody = await replayRefreshRes.json();
      assert.equal(replayRefreshBody.error.code, "REFRESH_TOKEN_REUSE_DETECTED");

      // 6. Previously fresh token2 is now ALSO rejected because entire family was revoked
      const postRevokeRefresh = await fetch(`${baseUrl}/auth/refresh`, {
        method: "POST",
        headers: {
          Origin: ALLOWED_ORIGIN,
          Cookie: `refresh_token=${token2}; XSRF-TOKEN=${csrf2}`,
          "X-CSRF-Token": csrf2,
        },
      });
      assert.equal(postRevokeRefresh.status, 401);

      // 7. Revoked session access token rejected on /auth/me
      const revokedMeRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${verifyBody.accessToken}` },
      });
      assert.equal(revokedMeRes.status, 401);
      const revokedMeBody = await revokedMeRes.json();
      assert.equal(revokedMeBody.error.code, "SESSION_REVOKED");

      // 8. Mismatched JWT sub vs session.userId rejected by authMiddleware
      const userX = await createTestUser({ email: "mismatch.x@nivora.test" });
      const userY = await createTestUser({ email: "mismatch.y@nivora.test" });
      const now = new Date();
      const sessionX = await new SessionModel({
        userId: userX._id,
        currentRefreshTokenHash: "c".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "TestAgent",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();

      const forgedSubJwt = jwtService.generateAccessToken({
        userId: userY._id.toString(),
        sessionId: sessionX._id.toString(),
      });
      const mismatchRes = await fetch(`${baseUrl}/auth/me`, {
        headers: { Authorization: `Bearer ${forgedSubJwt}` },
      });
      assert.equal(mismatchRes.status, 401);

      // 9. Logout-all enforces Origin + session-bound CSRF and revokes all user sessions
      const validJwtX = jwtService.generateAccessToken({
        userId: userX._id.toString(),
        sessionId: sessionX._id.toString(),
      });
      const badOriginLogoutAll = await fetch(`${baseUrl}/auth/logout-all`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validJwtX}`,
          Origin: DISALLOWED_ORIGIN,
          Cookie: `XSRF-TOKEN=${csrf2}`,
          "X-CSRF-Token": csrf2,
        },
      });
      assert.equal(badOriginLogoutAll.status, 403);

      // Cross-session CSRF token (from User A's session) must be rejected for User X's session
      const crossSessionCsrfLogoutAll = await fetch(`${baseUrl}/auth/logout-all`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validJwtX}`,
          Origin: ALLOWED_ORIGIN,
          Cookie: `XSRF-TOKEN=${csrf2}`,
          "X-CSRF-Token": csrf2,
        },
      });
      assert.equal(crossSessionCsrfLogoutAll.status, 403);

      // Bootstrap User X's own session-bound CSRF token via GET /auth/csrf
      const csrfBootXRes = await fetch(`${baseUrl}/auth/csrf`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${validJwtX}`,
          Origin: ALLOWED_ORIGIN,
        },
      });
      assert.equal(csrfBootXRes.status, 200);
      const csrfBootXBody = await csrfBootXRes.json();
      const csrfBootXCookies = parseSetCookies(csrfBootXRes);
      const csrfX = csrfBootXBody.csrfToken;
      assert.ok(csrfX && csrfX === csrfBootXCookies["XSRF-TOKEN"]);

      const goodLogoutAll = await fetch(`${baseUrl}/auth/logout-all`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${validJwtX}`,
          Origin: ALLOWED_ORIGIN,
          Cookie: `XSRF-TOKEN=${csrfX}`,
          "X-CSRF-Token": csrfX,
        },
      });
      assert.equal(goodLogoutAll.status, 200);
      const updatedSessionX = await SessionModel.findById(sessionX._id).lean();
      assert.equal(updatedSessionX?.status, "REVOKED");
    });

    it("prevents concurrent logout from leaving an active refresh token minted on a revoked session", async () => {
      await clearDatabase();
      mockEmailService.sentEmails.length = 0;

      const email = "race.logout.refresh@nivora.test";
      await otpService.requestOtp(email, "127.0.0.1");
      const otp = mockEmailService.sentEmails.at(-1)!.otp;
      const login = await authService.verifyOtpAndLogin({
        email,
        otp,
        displayName: "Race Guard",
        consents: DEFAULT_CONSENTS,
        ipAddress: "127.0.0.1",
        userAgent: "RaceAgent",
      });

      // Revoke session directly (simulating logout race just before transaction commit)
      await SessionModel.updateOne(
        { _id: login.session.id },
        {
          $set: {
            status: "REVOKED",
            revokedReason: "USER_LOGOUT",
            revokedAt: new Date(),
          },
        }
      );

      await assert.rejects(
        () =>
          authService.rotateRefreshToken({
            rawRefreshToken: login.refreshToken,
            ipAddress: "127.0.0.1",
            userAgent: "RaceAgent",
          }),
        (err: any) => err?.code === "SESSION_REVOKED"
      );

      // No generation-2 refresh token may exist
      const gen2Tokens = await RefreshTokenModel.find({
        sessionId: login.session.id,
        generation: 2,
      }).lean();
      assert.equal(gen2Tokens.length, 0);
    });
  });

  describe("2. Multi-User Authorization & IDOR Isolation (User A vs User B)", () => {
    it("blocks User A from accessing or mutating ANY resource belonging to User B", async () => {
      await clearDatabase();

      const userA = await createTestUser({
        email: "idor.a@nivora.test",
        displayName: "Alice Owner",
      });
      const userB = await createTestUser({
        email: "idor.b@nivora.test",
        displayName: "Bob Owner",
      });
      const accA = await createTestAccount(userA._id);
      const accB = await createTestAccount(userB._id);
      const inst = await createTestInstrument({
        symbol: "INFY",
        name: "Infosys Limited",
        lastPricePaise: 150_000,
        bidPricePaise: 149_950,
        askPricePaise: 150_050,
      });

      const now = new Date();
      const sessA = await new SessionModel({
        userId: userA._id,
        currentRefreshTokenHash: "1".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "AgentA",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();
      const sessB = await new SessionModel({
        userId: userB._id,
        currentRefreshTokenHash: "2".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "AgentB",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();

      const tokenA = jwtService.generateAccessToken({
        userId: userA._id.toString(),
        sessionId: sessA._id.toString(),
      });
      const tokenB = jwtService.generateAccessToken({
        userId: userB._id.toString(),
        sessionId: sessB._id.toString(),
      });

      // User B adds instrument to watchlist & places a BUY order
      const addB = await fetch(`${baseUrl}/api/v1/watchlist/items`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenB}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ instrumentId: inst._id.toString() }),
      });
      assert.equal(addB.status, 201);

      const buyB = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenB}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "bob-buy-idor-0001",
        },
        body: JSON.stringify({
          instrumentId: inst._id.toString(),
          side: "BUY",
          quantity: 5,
        }),
      });
      assert.equal(buyB.status, 201);
      const buyBData = (await buyB.json()).data;
      const bobOrderId = buyBData.order._id;
      const bobTradeId = buyBData.trade._id;

      // Cross-user checks by User A against User B's resources:
      const bAccountId = accB._id.toString();

      // 1. Portfolio & Position
      const crossPortfolio = await fetch(
        `${baseUrl}/api/v1/portfolio?practiceAccountId=${bAccountId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossPortfolio.status, 403);

      const crossPosition = await fetch(
        `${baseUrl}/api/v1/portfolio/positions/${inst._id.toString()}?practiceAccountId=${bAccountId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossPosition.status, 403);

      // 2. Account, Balance, Ledger, Reset
      const crossAccount = await fetch(
        `${baseUrl}/api/v1/accounts/${bAccountId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossAccount.status, 403);

      const crossBalance = await fetch(
        `${baseUrl}/api/v1/accounts/${bAccountId}/balance`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossBalance.status, 403);

      const crossLedger = await fetch(
        `${baseUrl}/api/v1/accounts/${bAccountId}/ledger`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossLedger.status, 403);

      const crossReset = await fetch(`${baseUrl}/api/v1/accounts/reset`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenA}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "alice-cross-reset-0001",
        },
        body: JSON.stringify({
          confirmation: "RESET_PRACTICE_ACCOUNT",
          expectedActiveAccountId: bAccountId,
        }),
      });
      assert.equal(crossReset.status, 409);

      // 3. Orders & Trades (both read and write)
      const crossOrderPlace = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenA}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "alice-cross-order-0001",
        },
        body: JSON.stringify({
          instrumentId: inst._id.toString(),
          side: "BUY",
          quantity: 1,
          practiceAccountId: bAccountId,
        }),
      });
      assert.equal(crossOrderPlace.status, 403);

      const crossOrderById = await fetch(
        `${baseUrl}/api/v1/orders/${bobOrderId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossOrderById.status, 404);

      const crossOrdersList = await fetch(
        `${baseUrl}/api/v1/orders?practiceAccountId=${bAccountId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossOrdersList.status, 200);
      assert.equal((await crossOrdersList.json()).data.items.length, 0);

      const crossTradeById = await fetch(
        `${baseUrl}/api/v1/trades/${bobTradeId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossTradeById.status, 404);

      const crossTradesList = await fetch(
        `${baseUrl}/api/v1/trades?practiceAccountId=${bAccountId}`,
        { headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossTradesList.status, 200);
      assert.equal((await crossTradesList.json()).data.items.length, 0);

      // 4. Watchlist isolation
      const crossWatchlistRemove = await fetch(
        `${baseUrl}/api/v1/watchlist/items/${inst._id.toString()}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${tokenA}` } }
      );
      assert.equal(crossWatchlistRemove.status, 404);

      // 5. Profile mass-assignment blocked & only updates User A
      const massAssignProfile = await fetch(
        `${baseUrl}/api/v1/users/me/profile`,
        {
          method: "PATCH",
          headers: {
            Authorization: `Bearer ${tokenA}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            displayName: "Alice Renamed",
            userId: userB._id.toString(),
            status: "SUSPENDED",
          }),
        }
      );
      assert.equal(massAssignProfile.status, 400);

      // 6. Cross-user session revocation blocked
      const crossRevokeSess = await fetch(
        `${baseUrl}/auth/sessions/${sessB._id.toString()}`,
        {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenA}` },
        }
      );
      assert.equal(crossRevokeSess.status, 404);

      // Confirm User B's account, profile, session, and watchlist remain completely intact
      const bobAccAfter = await PracticeAccountModel.findById(accB._id).lean();
      assert.equal(bobAccAfter?.status, "ACTIVE");
      assert.equal(
        bobAccAfter?.cashBalancePaise,
        accB.initialBalancePaise - 5 * 150_050
      );
      const bobUserAfter = await UserModel.findById(userB._id).lean();
      assert.equal(bobUserAfter?.displayName, "Bob Owner");
      const bobSessAfter = await SessionModel.findById(sessB._id).lean();
      assert.equal(bobSessAfter?.status, "ACTIVE");
      assert.equal((await watchlistService.getUserWatchlist(userB._id)).length, 1);
      assert.equal(accA._id.toString() !== accB._id.toString(), true);
    });
  });

  describe("3. Input Validation, Injection, Prototype Pollution & Pagination Fix", () => {
    it("blocks NoSQL injection, prototype pollution, nested price injection, invalid entryType, and excessive page", async () => {
      await clearDatabase();
      const user = await createTestUser({ email: "val.test@nivora.test" });
      const acc = await createTestAccount(user._id);
      const inst = await createTestInstrument({ symbol: "TCS" });
      const now = new Date();
      const sess = await new SessionModel({
        userId: user._id,
        currentRefreshTokenHash: "3".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "ValAgent",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();
      const token = jwtService.generateAccessToken({
        userId: user._id.toString(),
        sessionId: sess._id.toString(),
      });

      // 1. NoSQL operator injection in body & query
      const nosqlBodyRes = await fetch(`${baseUrl}/auth/otp/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: { $gt: "" } }),
      });
      assert.equal(nosqlBodyRes.status, 400);
      assert.equal((await nosqlBodyRes.json()).error.code, "INVALID_REQUEST_PARAMETERS");

      // 2. Prototype pollution payloads (__proto__, constructor, prototype)
      const protoPayload = '{"email":"a@b.com","__proto__":{"pollutedPhase63":true}}';
      const protoRes = await fetch(`${baseUrl}/auth/otp/request`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: protoPayload,
      });
      assert.equal(protoRes.status, 400);
      assert.equal((await protoRes.json()).error.code, "INVALID_REQUEST_PARAMETERS");
      assert.equal(({} as Record<string, unknown>).pollutedPhase63, undefined);

      const ctorRes = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "ctor-test-key-0001",
        },
        body: JSON.stringify({
          instrumentId: inst._id.toString(),
          side: "BUY",
          quantity: 1,
          constructor: { prototype: { hacked: true } },
        }),
      });
      assert.equal(ctorRes.status, 400);
      assert.equal((await ctorRes.json()).error.code, "INVALID_REQUEST_PARAMETERS");

      // 3. Nested client price injection blocked
      const nestedPriceRes = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "nested-price-key-0001",
        },
        body: JSON.stringify({
          instrumentId: inst._id.toString(),
          side: "BUY",
          quantity: 1,
          extra: { executionPricePaise: 1 },
        }),
      });
      assert.equal(nestedPriceRes.status, 400);
      assert.equal((await nestedPriceRes.json()).error.code, "CLIENT_PRICE_NOT_ALLOWED");

      // 4. Invalid quantities (negative, zero, float)
      for (const badQty of [0, -10, 2.5]) {
        const res = await fetch(`${baseUrl}/api/v1/orders`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `bad-qty-key-${String(badQty).replace(".", "_")}-0001`,
          },
          body: JSON.stringify({
            instrumentId: inst._id.toString(),
            side: "BUY",
            quantity: badQty,
          }),
        });
        assert.equal(res.status, 400);
      }

      // 5. Invalid ledger entryType rejected strictly by enum
      const badEntryTypeRes = await fetch(
        `${baseUrl}/api/v1/accounts/${acc._id.toString()}/ledger?entryType=ARBITRARY_BOGUS`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      assert.equal(badEntryTypeRes.status, 400);

      // 6. Excessive page number rejected (prevents deep-skip DoS)
      const hugePageRes = await fetch(
        `${baseUrl}/api/v1/orders?page=999999&limit=20`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      assert.equal(hugePageRes.status, 400);
    });

    it("correctly honors page and limit query params across orders, trades, instruments, and ledger endpoints", async () => {
      await clearDatabase();
      const user = await createTestUser({ email: "paging.test@nivora.test" });
      const acc = await createTestAccount(user._id);
      const instruments: Array<Awaited<ReturnType<typeof createTestInstrument>>> = [];
      for (let i = 1; i <= 5; i++) {
        instruments.push(
          await createTestInstrument({
            symbol: `PG0${i}`,
            name: `Paging Stock ${i}`,
            lastPricePaise: 10_000,
            bidPricePaise: 9_950,
            askPricePaise: 10_050,
          })
        );
      }

      const now = new Date();
      const sess = await new SessionModel({
        userId: user._id,
        currentRefreshTokenHash: "4".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "PageAgent",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();
      const token = jwtService.generateAccessToken({
        userId: user._id.toString(),
        sessionId: sess._id.toString(),
      });

      // Place 5 sequential orders so orders, trades, and ledger all have >= 5 entries
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${baseUrl}/api/v1/orders`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Idempotency-Key": `page-order-000${i + 1}`,
          },
          body: JSON.stringify({
            instrumentId: instruments[i]._id.toString(),
            side: "BUY",
            quantity: 1,
          }),
        });
        assert.equal(res.status, 201);
      }

      // Instruments page=2&limit=2
      const instP1 = (
        await (
          await fetch(`${baseUrl}/api/v1/instruments?page=1&limit=2`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json()
      ).data;
      const instP2 = (
        await (
          await fetch(`${baseUrl}/api/v1/instruments?page=2&limit=2`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json()
      ).data;
      assert.equal(instP2.pagination.page, 2);
      assert.equal(instP2.pagination.limit, 2);
      assert.equal(instP2.items.length, 2);
      assert.notEqual(instP1.items[0]._id, instP2.items[0]._id);

      // Orders page=2&limit=2
      const ordP2 = (
        await (
          await fetch(`${baseUrl}/api/v1/orders?page=2&limit=2`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json()
      ).data;
      assert.equal(ordP2.pagination.page, 2);
      assert.equal(ordP2.pagination.limit, 2);
      assert.equal(ordP2.items.length, 2);

      // Trades page=2&limit=2
      const trdP2 = (
        await (
          await fetch(`${baseUrl}/api/v1/trades?page=2&limit=2`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json()
      ).data;
      assert.equal(trdP2.pagination.page, 2);
      assert.equal(trdP2.pagination.limit, 2);
      assert.equal(trdP2.items.length, 2);

      // Ledger page=2&limit=2
      const ledP2 = (
        await (
          await fetch(
            `${baseUrl}/api/v1/accounts/${acc._id.toString()}/ledger?page=2&limit=2`,
            { headers: { Authorization: `Bearer ${token}` } }
          )
        ).json()
      ).data;
      assert.equal(ledP2.pagination.page, 2);
      assert.equal(ledP2.pagination.limit, 2);
      assert.equal(ledP2.items.length, 2);
    });
  });

  describe("4. Financial Data Integrity, Concurrency, Rollback & Batched Reconciliation", () => {
    it("reconciles cash balance, ledger chain, holdings, trades, and batched portfolio valuations exactly in integer paise", async () => {
      await clearDatabase();
      const user = await createTestUser({ email: "finance.audit@nivora.test" });
      const acc = await createTestAccount(user._id, {
        initialBalancePaise: 500_000,
        cashBalancePaise: 500_000,
      });
      const inst1 = await createTestInstrument({
        symbol: "HDFCBANK",
        lastPricePaise: 100_000,
        bidPricePaise: 99_500,
        askPricePaise: 100_000,
      });
      const inst2 = await createTestInstrument({
        symbol: "ICICIBANK",
        lastPricePaise: 50_000,
        bidPricePaise: 49_800,
        askPricePaise: 50_000,
      });

      const now = new Date();
      const sess = await new SessionModel({
        userId: user._id,
        currentRefreshTokenHash: "5".repeat(64),
        ipAddress: "127.0.0.1",
        userAgent: "FinAgent",
        status: "ACTIVE",
        lastActiveAt: now,
        idleExpiresAt: new Date(now.getTime() + 86400000),
        absoluteExpiresAt: new Date(now.getTime() + 86400000 * 7),
      }).save();
      const token = jwtService.generateAccessToken({
        userId: user._id.toString(),
        sessionId: sess._id.toString(),
      });

      // 1. Concurrent BUY orders where balance (500,000) can ONLY afford ONE 4-share order (400,000)
      const [c1, c2] = await Promise.all([
        fetch(`${baseUrl}/api/v1/orders`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Idempotency-Key": "concurrent-buy-a-0001",
          },
          body: JSON.stringify({
            instrumentId: inst1._id.toString(),
            side: "BUY",
            quantity: 4,
          }),
        }),
        fetch(`${baseUrl}/api/v1/orders`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "Idempotency-Key": "concurrent-buy-b-0002",
          },
          body: JSON.stringify({
            instrumentId: inst1._id.toString(),
            side: "BUY",
            quantity: 4,
          }),
        }),
      ]);
      const b1 = await c1.json();
      const b2 = await c2.json();
      const executedCount = [b1, b2].filter(
        (b) => b.success && b.data?.status === "EXECUTED"
      ).length;
      assert.equal(executedCount, 1, "Exactly one concurrent BUY must execute");

      // 2. Buy inst2 so portfolio has 2 active positions (verifies batched quote lookup)
      const buy2 = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "buy-inst2-0003",
        },
        body: JSON.stringify({
          instrumentId: inst2._id.toString(),
          side: "BUY",
          quantity: 1,
        }),
      });
      assert.equal(buy2.status, 201);

      // 3. Duplicate idempotency key replay returns 200 without double-debiting
      const replayBuy2 = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "buy-inst2-0003",
        },
        body: JSON.stringify({
          instrumentId: inst2._id.toString(),
          side: "BUY",
          quantity: 1,
        }),
      });
      assert.equal(replayBuy2.status, 200);
      assert.equal((await replayBuy2.json()).data.wasIdempotentReplay, true);

      // 4. Insufficient holdings SELL rejected cleanly with zero mutations
      const badSell = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "sell-too-much-0004",
        },
        body: JSON.stringify({
          instrumentId: inst1._id.toString(),
          side: "SELL",
          quantity: 99,
        }),
      });
      assert.equal(badSell.status, 201);
      const badSellBody = await badSell.json();
      assert.equal(badSellBody.data.status, "REJECTED");
      assert.equal(badSellBody.data.rejectionCode, "INSUFFICIENT_QUANTITY");
      assert.equal(badSellBody.data.trade, null);

      // 5. Partial SELL of 2 shares of inst1 (at bid 99,500)
      const partialSell = await fetch(`${baseUrl}/api/v1/orders`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          "Idempotency-Key": "partial-sell-0005",
        },
        body: JSON.stringify({
          instrumentId: inst1._id.toString(),
          side: "SELL",
          quantity: 2,
        }),
      });
      assert.equal(partialSell.status, 201);
      assert.equal((await partialSell.json()).data.status, "EXECUTED");

      // 6. Full Ledger-to-Balance Reconciliation
      const finalAccount = await PracticeAccountModel.findById(acc._id).lean();
      assert.ok(finalAccount);
      assert.ok(Number.isSafeInteger(finalAccount.cashBalancePaise));
      assert.ok(finalAccount.cashBalancePaise >= 0);

      const ledgers = await LedgerEntryModel.find({
        practiceAccountId: acc._id,
      })
        .sort({ createdAt: 1, _id: 1 })
        .lean();

      let runningBalance = 0;
      for (const entry of ledgers) {
        assert.equal(entry.balanceBeforePaise, runningBalance);
        if (entry.direction === "CREDIT") {
          runningBalance += entry.amountPaise;
        } else {
          runningBalance -= entry.amountPaise;
        }
        assert.equal(entry.balanceAfterPaise, runningBalance);
      }
      assert.equal(runningBalance, finalAccount.cashBalancePaise);

      // 7. Holdings & Portfolio Reconciliation (including batched quote query)
      const trades = await TradeModel.find({ practiceAccountId: acc._id }).lean();
      const totalTradeRealizedPnl = trades.reduce(
        (sum, t) => sum + t.realizedPnlPaise,
        0
      );
      const portfolio = await portfolioService.getPortfolioForUser(user._id);
      assert.equal(portfolio.summary.cashBalancePaise, finalAccount.cashBalancePaise);
      assert.equal(portfolio.summary.realizedPnlPaise, totalTradeRealizedPnl);
      assert.equal(portfolio.positions.length, 2);

      // 8. Watchlist batched quote validation (zero N+1)
      await watchlistService.addWatchlistItem(user._id, inst1._id);
      await watchlistService.addWatchlistItem(user._id, inst2._id);
      const wl = await watchlistService.getUserWatchlist(user._id);
      assert.equal(wl.length, 2);
      assert.equal(wl[0].quote?.lastPricePaise, 100_000);
      assert.equal(wl[1].quote?.lastPricePaise, 50_000);

      // 9. Failed transaction rollback leaves ZERO partial mutations
      const cashBeforeRollback = finalAccount.cashBalancePaise;
      const ordersBeforeRollback = await OrderModel.countDocuments({
        practiceAccountId: acc._id,
      });
      const tradesBeforeRollback = await TradeModel.countDocuments({
        practiceAccountId: acc._id,
      });
      const holdingsBeforeRollback = await HoldingModel.find({
        practiceAccountId: acc._id,
      }).lean();

      const realRepo = new MongooseOrderExecutionRepository();
      const failingRepo = Object.assign(
        Object.create(Object.getPrototypeOf(realRepo)),
        realRepo,
        {
          createLedgerEntry: async () => {
            throw new Error("Simulated ledger persistence crash");
          },
        }
      );
      const failingExecService = new OrderExecutionService({
        repository: failingRepo,
        quoteService,
      });

      await assert.rejects(
        () =>
          failingExecService.executeMarketOrder({
            userId: user._id,
            practiceAccountId: acc._id,
            instrumentId: inst2._id,
            side: "BUY",
            quantity: 1,
            idempotencyKey: "rollback-failure-0006",
          }),
        (err: any) => err?.code === "EXECUTION_FAILED"
      );

      const cashAfterRollback = (
        await PracticeAccountModel.findById(acc._id).lean()
      )?.cashBalancePaise;
      assert.equal(cashAfterRollback, cashBeforeRollback);
      assert.equal(
        await OrderModel.countDocuments({ practiceAccountId: acc._id }),
        ordersBeforeRollback
      );
      assert.equal(
        await TradeModel.countDocuments({ practiceAccountId: acc._id }),
        tradesBeforeRollback
      );
      const holdingsAfterRollback = await HoldingModel.find({
        practiceAccountId: acc._id,
      }).lean();
      assert.equal(holdingsAfterRollback.length, holdingsBeforeRollback.length);
    });
  });

  describe("5. Security Config, Logging Redaction, Error Sanitization & Cache Pruning", () => {
    it("redacts MongoDB URI credentials, Bearer JWTs, cookies, and hashes from logs", () => {
      const scrubbed = sanitizeLogString(
        "Failed connecting mongodb+srv://admin:SuperSecretPass@cluster0.mongodb.net/nivora with Bearer aaa.bbb.ccc and refresh_token=deadbeef"
      );
      assert.ok(!scrubbed.includes("SuperSecretPass"));
      assert.ok(!scrubbed.includes("aaa.bbb.ccc"));
      assert.ok(!scrubbed.includes("deadbeef"));

      const sanitizedObj = sanitizeForLogging({
        mongoUrl: "mongodb+srv://u:p@host/db",
        otpHash: "a".repeat(64),
        currentRefreshTokenHash: "b".repeat(64),
        nested: {
          note: "Authorization Bearer header.payload.signature",
        },
      }) as Record<string, any>;
      assert.equal(sanitizedObj.mongoUrl, "[REDACTED]");
      assert.equal(sanitizedObj.otpHash, "[REDACTED]");
      assert.equal(sanitizedObj.currentRefreshTokenHash, "[REDACTED]");
      assert.ok(!sanitizedObj.nested.note.includes("header.payload.signature"));
    });

    it("sanitizes Mongoose ValidationError and attaches requestId on 500 in production", async () => {
      const customRouter = Router();
      customRouter.get("/trigger-validation-err", () => {
        const err = new Error("Internal schema path secret details") as any;
        err.name = "ValidationError";
        err.errors = { email: { message: "Invalid email." } };
        throw err;
      });
      customRouter.get("/trigger-500", () => {
        throw new Error("Sensitive internal stack detail");
      });

      const prodApp = createApp({
        isProduction: true,
        allowedOrigins: [ALLOWED_ORIGIN],
        router: customRouter,
      });
      const prodServer = prodApp.listen(0);
      const addr = prodServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const url = `http://127.0.0.1:${addr.port}`;

      try {
        const valRes = await fetch(`${url}/trigger-validation-err`);
        assert.equal(valRes.status, 400);
        const valBody = await valRes.json();
        assert.equal(valBody.error.message, "Request validation failed.");
        assert.ok(valBody.error.requestId);

        const errRes = await fetch(`${url}/trigger-500`);
        assert.equal(errRes.status, 500);
        const errBody = await errRes.json();
        assert.equal(errBody.error, "Internal Server Error");
        assert.ok(errBody.requestId);
      } finally {
        prodServer.close();
      }
    });

    it("enforces CORS rejection, rate-limit Retry-After, and TTL cache expired-entry pruning", async () => {
      // 1. CORS rejection
      const corsRes = await fetch(`${baseUrl}/health/live`, {
        headers: { Origin: DISALLOWED_ORIGIN },
      });
      assert.equal(corsRes.status, 403);

      // 2. Rate-limit Retry-After header
      const rlApp = express();
      rlApp.get(
        "/rl-probe",
        createStandardRateLimiter({ windowMs: 30_000, max: 1 }),
        (_req: Request, res: Response) => res.status(200).json({ ok: true })
      );
      const rlServer = rlApp.listen(0);
      const addr = rlServer.address();
      if (!addr || typeof addr === "string") throw new Error("Addr failed");
      const rlUrl = `http://127.0.0.1:${addr.port}`;
      try {
        assert.equal((await fetch(`${rlUrl}/rl-probe`)).status, 200);
        const blocked = await fetch(`${rlUrl}/rl-probe`);
        assert.equal(blocked.status, 429);
        assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
      } finally {
        rlServer.close();
      }

      // 3. TTL Cache actively prunes expired entries before evicting live entries
      const cache = new ShortLivedTtlCache<string>({
        defaultTtlMs: 1000,
        maxEntries: 2,
      });
      cache.set("expired-key", "old", 500, 1000);
      cache.set("fresh-key", "live", 5000, 1000);
      // At t=2000, expired-key is stale while fresh-key is live; inserting a 3rd key should prune expired-key and retain fresh-key
      cache.set("third-key", "new", 5000, 2000);
      assert.equal(cache.size, 2);
      assert.equal(cache.get("expired-key", 2000), undefined);
      assert.equal(cache.get("fresh-key", 2000), "live");
      assert.equal(cache.get("third-key", 2000), "new");
    });
  });
});
