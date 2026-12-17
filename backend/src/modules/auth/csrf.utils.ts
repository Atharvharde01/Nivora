import crypto from "node:crypto";
import { Request } from "express";
import { AuthError } from "./auth.errors";

export const CSRF_COOKIE_NAME = "XSRF-TOKEN";
export const CSRF_HEADER_NAME = "x-csrf-token";

const CSRF_SALT_HEX_PATTERN = /^[0-9a-f]{32}$/;
const CSRF_HMAC_HEX_PATTERN = /^[0-9a-f]{64}$/;

/**
 * Derives a domain-separated HMAC signing key for CSRF tokens from a master secret
 * so CSRF signing never shares raw key material directly with JWT signing.
 */
export function deriveCsrfSecret(masterSecret: string): string {
  if (!masterSecret || masterSecret.trim().length < 16) {
    throw new Error("Master secret must be at least 16 characters to derive CSRF secret.");
  }
  return crypto
    .createHmac("sha256", masterSecret.trim())
    .update("nivora:csrf-signing-key:v1")
    .digest("hex");
}

/**
 * Generates a cryptographically random 64-character hexadecimal CSRF token,
 * or a session-bound HMAC-SHA256 signed token (`<32-hex-salt>.<64-hex-hmac>`)
 * when `sessionId` and `secret` are provided.
 */
export function generateCsrfToken(sessionId?: string, secret?: string): string {
  if (sessionId && secret) {
    const salt = crypto.randomBytes(16).toString("hex");
    const hmac = crypto
      .createHmac("sha256", secret)
      .update(`${sessionId}:${salt}`)
      .digest("hex");
    return `${salt}.${hmac}`;
  }
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Extracts the host-only CSRF cookie value from parsed cookies or raw Cookie header.
 */
export function extractCsrfCookieFromRequest(req: Request): string | undefined {
  const fromParsed = req.cookies?.[CSRF_COOKIE_NAME];
  if (typeof fromParsed === "string" && fromParsed.trim().length > 0) {
    return fromParsed.trim();
  }

  const rawHeader = req.headers["cookie"];
  if (typeof rawHeader === "string") {
    const match = rawHeader
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(`${CSRF_COOKIE_NAME}=`));
    if (match) {
      const value = match.slice(CSRF_COOKIE_NAME.length + 1).trim();
      if (value.length > 0) {
        try {
          return decodeURIComponent(value);
        } catch {
          return value;
        }
      }
    }
  }

  return undefined;
}

/**
 * Verifies in constant time that `token` is a properly formatted HMAC-SHA256
 * session-bound CSRF token signed for `expectedSessionId` using `secret`.
 */
export function isValidSignedCsrfToken(
  token: string,
  expectedSessionId: string,
  secret: string
): boolean {
  if (
    !token ||
    !expectedSessionId ||
    !secret ||
    typeof token !== "string"
  ) {
    return false;
  }

  const parts = token.trim().split(".");
  if (parts.length !== 2) {
    return false;
  }

  const [salt, hmac] = parts;
  if (!CSRF_SALT_HEX_PATTERN.test(salt) || !CSRF_HMAC_HEX_PATTERN.test(hmac)) {
    return false;
  }

  const expectedHmac = crypto
    .createHmac("sha256", secret)
    .update(`${expectedSessionId}:${salt}`)
    .digest("hex");

  const bufHmac = Buffer.from(hmac, "utf8");
  const bufExpected = Buffer.from(expectedHmac, "utf8");

  return (
    bufHmac.length === bufExpected.length &&
    crypto.timingSafeEqual(bufHmac, bufExpected)
  );
}

export interface ValidateOriginOptions {
  /**
   * When true, requests omitting BOTH `Origin` and `Referer` are rejected with 403.
   * Used on browser-facing credentialed bootstrap endpoints like `GET /auth/csrf`.
   */
  requireOriginOrReferer?: boolean;
}

/**
 * Validates request Origin / Referer against the exact allowed-origin list.
 */
export function validateRequestOrigin(
  req: Request,
  allowedOrigins: readonly string[],
  options: ValidateOriginOptions = {}
): void {
  const origin = req.headers.origin;
  if (origin && typeof origin === "string") {
    if (!allowedOrigins.includes(origin)) {
      throw new AuthError(
        "FORBIDDEN",
        `Origin '${origin}' is not permitted.`,
        403
      );
    }
    return;
  }

  const referer = req.headers.referer;
  if (referer && typeof referer === "string") {
    let parsedReferer: URL;
    try {
      parsedReferer = new URL(referer);
    } catch {
      throw new AuthError("FORBIDDEN", "Malformed Referer header.", 403);
    }

    if (!allowedOrigins.includes(parsedReferer.origin)) {
      throw new AuthError(
        "FORBIDDEN",
        `Referer origin '${parsedReferer.origin}' is not permitted.`,
        403
      );
    }
    return;
  }

  if (options.requireOriginOrReferer) {
    throw new AuthError(
      "FORBIDDEN",
      "A trusted Origin or Referer header is required for this request.",
      403
    );
  }
}

/**
 * Validates double-submit cookie CSRF protection.
 * Requires matching XSRF-TOKEN cookie and X-CSRF-Token request header using constant-time comparison.
 * When `expectedSessionId` and `secret` are provided, strictly enforces cryptographic
 * session-bound HMAC verification (rejecting unsigned or cross-session tokens).
 */
export function validateCsrfProtection(
  req: Request,
  expectedSessionId?: string,
  secret?: string
): void {
  const cookieToken = extractCsrfCookieFromRequest(req);
  const headerToken = req.headers[CSRF_HEADER_NAME];

  if (!cookieToken || typeof cookieToken !== "string" || !cookieToken.trim()) {
    throw new AuthError(
      "CSRF_TOKEN_MISMATCH",
      "Missing required CSRF cookie.",
      403
    );
  }

  if (!headerToken || typeof headerToken !== "string" || !headerToken.trim()) {
    throw new AuthError(
      "CSRF_TOKEN_MISMATCH",
      "Missing required X-CSRF-Token header.",
      403
    );
  }

  const cleanCookie = cookieToken.trim();
  const cleanHeader = headerToken.trim();

  const bufCookie = Buffer.from(cleanCookie, "utf8");
  const bufHeader = Buffer.from(cleanHeader, "utf8");

  if (
    bufCookie.length !== bufHeader.length ||
    !crypto.timingSafeEqual(bufCookie, bufHeader)
  ) {
    throw new AuthError(
      "CSRF_TOKEN_MISMATCH",
      "CSRF token mismatch. Verification failed.",
      403
    );
  }

  // Cryptographic session-binding check: strictly requires valid HMAC signature bound to sessionId
  if (expectedSessionId && secret) {
    if (!isValidSignedCsrfToken(cleanCookie, expectedSessionId, secret)) {
      throw new AuthError(
        "CSRF_TOKEN_MISMATCH",
        "CSRF token signature is invalid or not bound to the authenticated session.",
        403
      );
    }
  }
}
