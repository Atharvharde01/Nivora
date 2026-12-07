import { Request, Response } from "express";
import rateLimit, { RateLimitRequestHandler } from "express-rate-limit";

/**
 * ARCHITECTURAL NOTE: In-Memory Rate Limiting vs Distributed Cache
 * ================================================================
 * All rate limiters below use Express-Rate-Limit's built-in in-memory store.
 * - Suitable for single-process deployments (e.g., standard Render web services).
 * - Imposes zero latency penalty and requires no external infrastructure.
 * - State resets cleanly on application restart.
 *
 * Endpoint Policy Separation (Phase 6.2 Stabilization):
 * - Auth endpoints (/auth/*): Strict IP-scoped quotas (OTP abuse protection never weakened).
 * - Trading & sensitive mutations: Strict authenticated user-scoped quotas (order placement,
 *   account reset, profile update, watchlist mutations).
 * - Authenticated market-data reads (/api/v1/market/*, /api/v1/instruments/*): Dedicated
 *   per-user quota (180 req / 1 min) so prolonged dashboard polling and multiple users behind
 *   a shared NAT/localhost IP never collide, while still capping scraping/abuse.
 * - Authenticated account/portfolio/orders/trades/watchlist reads: Dedicated per-user quota
 *   (120 req / 1 min).
 * - Pre-auth abuse guard on /api/v1/*: Strict IP-based 401/403 failure limiter (60 / 15 min)
 *   + outer IP burst ceiling (1000 / 1 min) so unauthenticated floods cannot bypass limits.
 * - Global fallback limiter: Protects all remaining anonymous/legacy/404 routes (200 / 15 min)
 *   without double-counting routes already governed by dedicated /auth or /api/v1 limiters.
 *
 * IP Spoofing Protection:
 * Express `trust proxy` remains `false` by default in app.ts, so `req.ip` derives strictly
 * from the TCP socket remote address and ignores arbitrary client-supplied X-Forwarded-For headers.
 */

export interface CreateRateLimiterOptions {
  windowMs: number;
  max: number;
  message?: string;
  skip?: (req: Request) => boolean;
  keyGenerator?: (req: Request) => string;
  skipSuccessfulRequests?: boolean;
  requestWasSuccessful?: (req: Request, res: Response) => boolean;
}

type RequestWithRateLimit = Request & {
  user?: { _id?: { toString(): string } };
  rateLimit?: {
    resetTime?: Date;
  };
};

/**
 * Safely extracts the client IP without trusting arbitrary X-Forwarded-For headers
 * (relies on Express req.ip, which honors app.get("trust proxy")).
 */
export function clientIpKeyGenerator(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown_ip";
}

/**
 * Scopes rate limits by authenticated MongoDB user ID when `authMiddleware` has verified
 * the request; falls back to client IP for unauthenticated requests.
 */
export function userOrIpKeyGenerator(req: Request): string {
  const customUser = (req as RequestWithRateLimit).user;
  if (customUser?._id) {
    return `usr_${customUser._id.toString()}`;
  }
  return clientIpKeyGenerator(req);
}

/**
 * Computes accurate remaining Retry-After seconds from the limiter's resetTime.
 */
function computeRetryAfterSeconds(
  req: Request,
  fallbackWindowMs: number
): number {
  const resetTime = (req as RequestWithRateLimit).rateLimit?.resetTime;
  if (resetTime instanceof Date && !Number.isNaN(resetTime.getTime())) {
    const remainingMs = resetTime.getTime() - Date.now();
    if (remainingMs > 0) {
      return Math.max(1, Math.ceil(remainingMs / 1000));
    }
  }
  return Math.max(1, Math.ceil(fallbackWindowMs / 1000));
}

export function createStandardRateLimiter(
  options: CreateRateLimiterOptions
): RateLimitRequestHandler {
  const messageText = options.message || "Too many requests. Please try again later.";

  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: options.skip,
    keyGenerator: options.keyGenerator ?? clientIpKeyGenerator,
    skipSuccessfulRequests: options.skipSuccessfulRequests,
    requestWasSuccessful: options.requestWasSuccessful,
    validate: { keyGeneratorIpFallback: false },
    handler: (req: Request, res: Response, _next, limiterOptions) => {
      const retryAfter = computeRetryAfterSeconds(req, limiterOptions.windowMs);
      res.setHeader("Retry-After", String(retryAfter));
      if (req.id) {
        res.setHeader("X-Request-Id", req.id);
      }
      res.status(429).json({
        success: false,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: messageText,
          retryAfterSeconds: retryAfter,
        },
      });
    },
  });
}

// ==================== FACTORY HELPERS (FOR TESTING & ROUTER WIRING) ====================

export function createMarketDataReadRateLimiter(
  max: number = 180,
  windowMs: number = 60 * 1000
): RateLimitRequestHandler {
  return createStandardRateLimiter({
    windowMs,
    max,
    message: "Market data request rate limit exceeded. Please wait briefly before retrying.",
    keyGenerator: userOrIpKeyGenerator,
  });
}

export function createAuthenticatedReadRateLimiter(
  max: number = 120,
  windowMs: number = 60 * 1000
): RateLimitRequestHandler {
  return createStandardRateLimiter({
    windowMs,
    max,
    message: "Too many read requests. Please wait briefly before retrying.",
    keyGenerator: userOrIpKeyGenerator,
  });
}

export function createApiV1AuthFailureRateLimiter(
  max: number = 60,
  windowMs: number = 15 * 60 * 1000
): RateLimitRequestHandler {
  return createStandardRateLimiter({
    windowMs,
    max,
    message: "Too many unauthorized requests from this IP address. Please try again later.",
    keyGenerator: clientIpKeyGenerator,
    skipSuccessfulRequests: true,
    // Count only 401/403 authentication/authorization failures against this IP limiter
    requestWasSuccessful: (_req: Request, res: Response) =>
      res.statusCode !== 401 && res.statusCode !== 403,
  });
}

// ==================== STRICT MUTATION & TRADING LIMITERS ====================

// 1. Trading order placement rate limiter: 30 requests / 1 minute per authenticated user
export const tradingRateLimiter = createStandardRateLimiter({
  windowMs: 60 * 1000,
  max: 30,
  message: "Trading rate limit exceeded. You can place at most 30 orders per minute.",
  keyGenerator: userOrIpKeyGenerator,
});

// 2. Account reset rate limiter: 5 requests / 15 minutes per authenticated user
export const accountResetRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: "Account reset limit exceeded. You can reset your practice account at most 5 times per 15 minutes.",
  keyGenerator: userOrIpKeyGenerator,
});

// 3. Profile update rate limiter: 20 requests / 15 minutes per authenticated user
export const profileUpdateRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many profile update requests. Please try again later.",
  keyGenerator: userOrIpKeyGenerator,
});

// 4. Watchlist mutation rate limiter: 60 requests / 1 minute per authenticated user
export const watchlistMutationRateLimiter = createStandardRateLimiter({
  windowMs: 60 * 1000,
  max: 60,
  message: "Too many watchlist updates. Please slow down and try again shortly.",
  keyGenerator: userOrIpKeyGenerator,
});

// ==================== AUTHENTICATED READ LIMITERS (PER-USER) ====================

// 5. Authenticated market data reads (indices, quotes, candles, search): 180 req / 1 min per user
export const marketDataReadRateLimiter = createMarketDataReadRateLimiter(180, 60 * 1000);

// 6. Authenticated account/orders/trades/portfolio/watchlist reads: 120 req / 1 min per user
export const authenticatedReadRateLimiter = createAuthenticatedReadRateLimiter(120, 60 * 1000);

// ==================== PRE-AUTH / ANONYMOUS PROTECTION ====================

// 7. Pre-auth failed-request IP limiter for /api/v1/*: blocks unauthenticated brute-force (60 / 15 min)
export const apiV1AuthFailureRateLimiter = createApiV1AuthFailureRateLimiter(60, 15 * 60 * 1000);

// 8. Outer IP safety ceiling for /api/v1/*: prevents single-IP flooding even across multiple accounts (1000 / 1 min)
export const apiV1IpBurstCeilingRateLimiter = createStandardRateLimiter({
  windowMs: 60 * 1000,
  max: 1000,
  message: "Too many requests from this IP address. Please try again shortly.",
  keyGenerator: clientIpKeyGenerator,
});

// 9. Global fallback API rate limiter: 200 req / 15 min per IP
// Exempts health checks and delegates /auth/* & /api/v1/* to their dedicated category limiters
// to eliminate double-counting while keeping all uncategorized/anonymous routes strictly protected.
export const globalApiRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 200,
  message: "Too many requests. Please try again later.",
  keyGenerator: clientIpKeyGenerator,
  skip: (req: Request) =>
    req.path.startsWith("/health") ||
    req.path.startsWith("/auth") ||
    req.path.startsWith("/api/v1"),
});

// ==================== STRICT AUTHENTICATION LIMITERS ====================

// 10. OTP Request limiter: 10 requests / 15 minutes per IP (strict abuse protection preserved)
export const otpRequestRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many requests from this IP address. Please try again later.",
  keyGenerator: clientIpKeyGenerator,
});

// 11. OTP Verify limiter: 15 attempts / 15 minutes per IP (strict abuse protection preserved)
export const otpVerifyRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 15,
  message: "Too many verification attempts from this IP address. Please try again later.",
  keyGenerator: clientIpKeyGenerator,
});

// 12. Token Refresh limiter: 60 refreshes / 15 minutes per IP
export const tokenRefreshRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many token refresh requests. Please try again later.",
  keyGenerator: clientIpKeyGenerator,
});

// 13. Auth lifecycle limiter (logout, me, sessions): 60 requests / 15 minutes per user/IP
export const authLifecycleRateLimiter = createStandardRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many authentication requests. Please try again later.",
  keyGenerator: userOrIpKeyGenerator,
});
