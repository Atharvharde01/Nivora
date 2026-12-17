import { isIP } from "node:net";
import { Request, Response, NextFunction } from "express";
import { OtpService } from "./otp.service";
import { AuthService } from "./auth.service";
import { AuthError } from "./auth.errors";
import {
  deriveCsrfSecret,
  extractCsrfCookieFromRequest,
  generateCsrfToken,
  isValidSignedCsrfToken,
  validateCsrfProtection,
  validateRequestOrigin,
} from "./csrf.utils";
import {
  clearAuthCookies,
  CookieConfig,
  extractRefreshTokenFromRequest,
  setAuthCookies,
  setCsrfCookie,
} from "./cookie.utils";
import { JwtService } from "./jwt.service";
import { logError } from "../../shared/security/logger";

const FALLBACK_TEST_CSRF_SECRET = deriveCsrfSecret(
  "nivora-default-test-csrf-signing-secret-key-32-chars"
);

export interface AuthControllerDependencies {
  otpService: OtpService;
  authService?: AuthService;
  jwtService?: JwtService;
  cookieConfig?: CookieConfig;
  allowedOrigins?: readonly string[];
  csrfSecret?: string;
}

export class AuthController {
  private readonly otpService: OtpService;
  private readonly authService?: AuthService;
  private readonly jwtService?: JwtService;
  private readonly cookieConfig: CookieConfig;
  private readonly allowedOrigins: readonly string[];
  private readonly csrfSecret: string;

  constructor(dependencies: AuthControllerDependencies) {
    this.otpService = dependencies.otpService;
    this.authService = dependencies.authService;
    this.jwtService = dependencies.jwtService;
    this.cookieConfig = dependencies.cookieConfig ?? { isProduction: false };
    this.allowedOrigins = dependencies.allowedOrigins ?? [];
    this.csrfSecret =
      dependencies.csrfSecret && dependencies.csrfSecret.trim().length >= 16
        ? dependencies.csrfSecret.trim()
        : process.env.JWT_ACCESS_SECRET &&
          process.env.JWT_ACCESS_SECRET.trim().length >= 16
        ? deriveCsrfSecret(process.env.JWT_ACCESS_SECRET)
        : FALLBACK_TEST_CSRF_SECRET;
  }

  /**
   * Helper to safely extract client IP strictly honoring Express `trust proxy`.
   * Never manually trusts arbitrary client-supplied X-Forwarded-For headers.
   */
  private getClientIp(req: Request): string {
    const rawIp = req.ip || req.socket?.remoteAddress || "127.0.0.1";
    const normalized = rawIp.startsWith("::ffff:") ? rawIp.slice(7) : rawIp;
    if (isIP(normalized) !== 0) {
      return normalized;
    }
    return "127.0.0.1";
  }

  /**
   * Prevents browsers and intermediate proxies from caching sensitive auth payloads.
   */
  private setNoStoreHeaders(res: Response): void {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.setHeader("Pragma", "no-cache");
  }

  /**
   * POST /auth/otp/request
   */
  public requestOtp = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      const email = req.body?.email;
      if (!email || typeof email !== "string") {
        res.status(400).json({
          success: false,
          error: {
            code: "INVALID_EMAIL",
            message: "Email address is required in request body.",
          },
        });
        return;
      }

      const clientIp = this.getClientIp(req);
      const result = await this.otpService.requestOtp(email, clientIp);
      this.setNoStoreHeaders(res);
      res.status(200).json(result);
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * POST /auth/otp/verify
   */
  public verifyOtp = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }

      const { email, otp, displayName, consents } = req.body ?? {};
      if (!email || typeof email !== "string") {
        throw new AuthError("INVALID_EMAIL", "Email address is required.", 400);
      }
      if (!otp || typeof otp !== "string") {
        throw new AuthError("INVALID_OTP", "Verification code is required.", 400);
      }

      const clientIp = this.getClientIp(req);
      const userAgent = (req.headers["user-agent"] || "unknown").slice(0, 512);

      const loginResult = await this.authService.verifyOtpAndLogin({
        email,
        otp,
        ipAddress: clientIp,
        userAgent,
        displayName: typeof displayName === "string" ? displayName : undefined,
        consents,
      });

      // Issue session-bound HMAC-signed CSRF token and set host-only auth cookies
      const csrfToken = generateCsrfToken(
        loginResult.session.id,
        this.csrfSecret
      );
      setAuthCookies(
        res,
        loginResult.refreshToken,
        csrfToken,
        this.cookieConfig
      );

      // Return user, session, 15m access token, and session-bound CSRF token in no-store JSON
      // (raw refresh token remains exclusively in HttpOnly cookie)
      res.vary("Origin");
      this.setNoStoreHeaders(res);
      res.status(200).json({
        success: true,
        isNewUser: loginResult.isNewUser,
        user: loginResult.user,
        session: loginResult.session,
        accessToken: loginResult.accessToken,
        csrfToken,
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * GET /auth/csrf
   * Authorized cross-origin CSRF bootstrap for separately hosted frontends/dashboards.
   *
   * Security properties:
   * - Requires an exact allowlisted Origin (or Referer) when allowedOrigins is configured.
   * - Requires an active server-verified refresh session cookie (or valid Bearer session).
   * - Read-only with respect to session/refresh token state (never rotates or mutates sessions).
   * - Returns only the session-bound HMAC-signed `csrfToken` in a `Cache-Control: no-store` JSON response.
   * - Never returns refresh tokens, user PII, or internal session identifiers.
   */
  public getCsrfToken = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      res.vary("Origin");
      this.setNoStoreHeaders(res);

      if (!this.authService) {
        throw new AuthError(
          "ACCOUNT_PROVISIONING_FAILED",
          "AuthService is not configured.",
          500
        );
      }

      // 1. Strictly validate Origin / Referer on cross-origin CSRF bootstrap
      if (this.allowedOrigins.length > 0) {
        validateRequestOrigin(req, this.allowedOrigins, {
          requireOriginOrReferer: true,
        });
      }

      // 2. Resolve active session strictly read-only from HttpOnly refresh cookie (or valid Bearer JWT)
      const rawRefreshToken = extractRefreshTokenFromRequest(
        req,
        this.cookieConfig.isProduction
      );

      let activeSession: { sessionId: string; userId: string } | null = null;
      if (rawRefreshToken) {
        activeSession =
          await this.authService.resolveActiveSessionForCsrfBootstrap(
            rawRefreshToken
          );
      } else if (
        this.jwtService &&
        typeof req.headers.authorization === "string" &&
        req.headers.authorization.startsWith("Bearer ")
      ) {
        const bearerToken = req.headers.authorization.slice(7).trim();
        if (bearerToken) {
          const claims = this.jwtService.verifyAccessToken(bearerToken);
          activeSession = await this.authService.resolveActiveSessionById(
            claims.sid,
            claims.sub
          );
        }
      }

      if (!activeSession) {
        throw new AuthError(
          "UNAUTHORIZED",
          "An active session is required to obtain a CSRF token.",
          401
        );
      }

      // 3. Reuse existing valid session-bound host-only CSRF cookie if present;
      //    otherwise issue a fresh session-bound HMAC token and sync the host-only cookie.
      const existingCsrfCookie = extractCsrfCookieFromRequest(req);
      let csrfToken: string;

      if (
        existingCsrfCookie &&
        isValidSignedCsrfToken(
          existingCsrfCookie,
          activeSession.sessionId,
          this.csrfSecret
        )
      ) {
        csrfToken = existingCsrfCookie;
      } else {
        csrfToken = generateCsrfToken(activeSession.sessionId, this.csrfSecret);
        setCsrfCookie(res, csrfToken, this.cookieConfig);
      }

      res.status(200).json({
        success: true,
        csrfToken,
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * POST /auth/refresh
   * Rotates refresh token, sets replacement cookie, issues new access token.
   */
  public refresh = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      res.vary("Origin");
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }

      // 1. Origin and double-submit CSRF presence/equality validation
      if (this.allowedOrigins.length > 0) {
        validateRequestOrigin(req, this.allowedOrigins);
      }
      validateCsrfProtection(req);

      // 2. Extract refresh token from HttpOnly cookie
      const rawRefreshToken = extractRefreshTokenFromRequest(
        req,
        this.cookieConfig.isProduction
      );
      if (!rawRefreshToken) {
        throw new AuthError(
          "INVALID_REFRESH_TOKEN",
          "Refresh token cookie is missing.",
          401
        );
      }

      // 3. Enforce cryptographic session binding of CSRF token against this refresh token's session
      const targetSessionId =
        await this.authService.resolveSessionIdForRefreshToken(rawRefreshToken);
      if (targetSessionId) {
        validateCsrfProtection(req, targetSessionId, this.csrfSecret);
      }

      const clientIp = this.getClientIp(req);
      const userAgent = (req.headers["user-agent"] || "unknown").slice(0, 512);

      // 4. Rotate refresh token (with multi-generation reuse detection)
      const rotationResult = await this.authService.rotateRefreshToken({
        rawRefreshToken,
        ipAddress: clientIp,
        userAgent,
      });

      // 5. Set replacement host-only cookies with fresh session-bound HMAC CSRF token
      const newCsrfToken = generateCsrfToken(
        rotationResult.session.id,
        this.csrfSecret
      );
      setAuthCookies(
        res,
        rotationResult.newRefreshToken,
        newCsrfToken,
        this.cookieConfig
      );

      this.setNoStoreHeaders(res);
      res.status(200).json({
        success: true,
        accessToken: rotationResult.accessToken,
        csrfToken: newCsrfToken,
        session: rotationResult.session,
        user: rotationResult.user,
      });
    } catch (err: unknown) {
      if (
        err instanceof AuthError &&
        (err.code === "REFRESH_TOKEN_REUSE_DETECTED" ||
          err.code === "SESSION_REVOKED" ||
          err.code === "SESSION_EXPIRED")
      ) {
        clearAuthCookies(res, this.cookieConfig);
      }
      this.handleError(err, req, res);
    }
  };

  /**
   * POST /auth/logout
   * Logs out current session, revokes refresh token family, clears cookies.
   */
  public logout = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      res.vary("Origin");
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }

      // Origin and session-bound CSRF validation for cookie-authenticated state-changing operation
      if (this.allowedOrigins.length > 0) {
        validateRequestOrigin(req, this.allowedOrigins);
      }

      const rawRefreshToken = extractRefreshTokenFromRequest(
        req,
        this.cookieConfig.isProduction
      );
      const resolvedFromCookie = rawRefreshToken
        ? await this.authService.resolveSessionIdForRefreshToken(rawRefreshToken)
        : null;
      const sessionId = resolvedFromCookie ?? req.session?._id?.toString();

      validateCsrfProtection(
        req,
        sessionId,
        sessionId ? this.csrfSecret : undefined
      );

      await this.authService.logoutCurrentSession({
        rawRefreshToken,
        sessionId,
      });

      clearAuthCookies(res, this.cookieConfig);
      this.setNoStoreHeaders(res);

      res.status(200).json({
        success: true,
        message: "Logged out successfully.",
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * POST /auth/logout-all
   * Logs out all active sessions belonging to the user.
   */
  public logoutAll = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      res.vary("Origin");
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }

      if (!req.user) {
        throw new AuthError("UNAUTHORIZED", "Authentication required.", 401);
      }

      if (this.allowedOrigins.length > 0) {
        validateRequestOrigin(req, this.allowedOrigins);
      }
      const activeSessionId = req.session?._id?.toString();
      validateCsrfProtection(
        req,
        activeSessionId,
        activeSessionId ? this.csrfSecret : undefined
      );

      await this.authService.logoutAllSessions(req.user._id);

      clearAuthCookies(res, this.cookieConfig);
      this.setNoStoreHeaders(res);

      res.status(200).json({
        success: true,
        message: "All sessions logged out successfully.",
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * GET /auth/me
   */
  public getMe = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    if (!req.user || !req.session) {
      res.status(401).json({
        success: false,
        error: {
          code: "UNAUTHORIZED",
          message: "Authentication required.",
        },
      });
      return;
    }

    this.setNoStoreHeaders(res);
    res.status(200).json({
      success: true,
      user: {
        id: req.user._id.toString(),
        userId: req.user._id.toString(),
        email: req.user.email,
        emailVerifiedAt: req.user.emailVerifiedAt,
        displayName: req.user.displayName,
        status: req.user.status,
        onboardingCompleted: req.user.onboardingCompleted,
        termsAcceptedAt: req.user.termsAcceptedAt,
        termsVersion: req.user.termsVersion,
        privacyAcceptedAt: req.user.privacyAcceptedAt,
        privacyVersion: req.user.privacyVersion,
        simulationDisclosureAcceptedAt: req.user.simulationDisclosureAcceptedAt,
        createdAt: req.user.createdAt,
      },
      session: {
        id: req.session._id.toString(),
        status: req.session.status,
        lastActiveAt: req.session.lastActiveAt,
        idleExpiresAt: req.session.idleExpiresAt,
        absoluteExpiresAt: req.session.absoluteExpiresAt,
      },
    });
  };

  /**
   * GET /auth/sessions
   * Lists all sessions belonging to the current user.
   */
  public getSessions = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }
      if (!req.user) {
        throw new AuthError("UNAUTHORIZED", "Authentication required.", 401);
      }

      const sessions = await this.authService.getUserSessions(req.user._id);

      const mapped = sessions.map((s) => ({
        ...s,
        isCurrent: req.session ? s.id === req.session._id.toString() : false,
      }));

      this.setNoStoreHeaders(res);
      res.status(200).json({
        success: true,
        sessions: mapped,
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  /**
   * DELETE /auth/sessions/:sessionId
   * Revokes a specific session belonging to the user.
   */
  public revokeSession = async (
    req: Request,
    res: Response,
    _next: NextFunction
  ): Promise<void> => {
    try {
      if (!this.authService) {
        throw new AuthError("ACCOUNT_PROVISIONING_FAILED", "AuthService is not configured.", 500);
      }
      if (!req.user) {
        throw new AuthError("UNAUTHORIZED", "Authentication required.", 401);
      }

      const { sessionId } = req.params;
      if (!sessionId) {
        throw new AuthError("INVALID_EMAIL", "sessionId parameter is required.", 400);
      }

      await this.authService.revokeUserSession({
        userId: req.user._id,
        sessionId,
      });

      if (req.session && req.session._id.toString() === sessionId) {
        clearAuthCookies(res, this.cookieConfig);
      }

      this.setNoStoreHeaders(res);
      res.status(200).json({
        success: true,
        message: "Session revoked successfully.",
      });
    } catch (err: unknown) {
      this.handleError(err, req, res);
    }
  };

  private handleError(err: unknown, req: Request, res: Response): void {
    this.setNoStoreHeaders(res);
    if (err instanceof AuthError) {
      res.status(err.statusCode).json({
        success: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
          ...(req.id ? { requestId: req.id } : {}),
        },
      });
      return;
    }

    logError("[AUTH] Unexpected error", err, req);
    res.status(500).json({
      success: false,
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected error occurred.",
        ...(req.id ? { requestId: req.id } : {}),
      },
    });
  }
}
