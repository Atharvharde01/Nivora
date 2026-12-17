import { Response, Request } from "express";
import { CSRF_COOKIE_NAME } from "./csrf.utils";

export const DEV_REFRESH_COOKIE_NAME = "refresh_token";
export const PROD_REFRESH_COOKIE_NAME = "__Host-refresh_token";

export type SameSiteOption = "lax" | "strict" | "none";

export interface CookieConfig {
  isProduction: boolean;
  sameSite?: SameSiteOption;
  secure?: boolean;
  /**
   * Controls HttpOnly on the host-only API CSRF cookie.
   * Defaults to `true` in production (JS never reads API-host cookies directly;
   * dashboard bootstraps CSRF tokens via `GET /auth/csrf`), and `false` in development.
   */
  csrfHttpOnly?: boolean;
}

export interface ResolvedCookieAttributes {
  readonly isProduction: boolean;
  readonly sameSite: SameSiteOption;
  readonly secure: boolean;
  readonly csrfHttpOnly: boolean;
  readonly refreshCookieName: string;
}

export function getRefreshCookieName(isProduction: boolean): string {
  return isProduction ? PROD_REFRESH_COOKIE_NAME : DEV_REFRESH_COOKIE_NAME;
}

/**
 * Validates and resolves hardened host-only cookie attributes.
 * Enforces:
 * - Production cookies MUST always have `secure: true`.
 * - `sameSite: "none"` MUST always have `secure: true`.
 * - Host-only scope (no `domain` attribute, required by `__Host-` prefix).
 */
export function resolveCookieAttributes(
  config: CookieConfig
): ResolvedCookieAttributes {
  const isProduction = Boolean(config.isProduction);
  const sameSite: SameSiteOption = config.sameSite ?? "lax";

  if (isProduction && config.secure === false) {
    throw new Error(
      "Unsafe cookie configuration: production authentication cookies must set Secure=true."
    );
  }

  const secure =
    config.secure !== undefined
      ? Boolean(config.secure)
      : isProduction || sameSite === "none";

  if (sameSite === "none" && !secure) {
    throw new Error(
      "Unsafe cookie configuration: SameSite=None requires Secure=true."
    );
  }

  const csrfHttpOnly =
    config.csrfHttpOnly !== undefined ? Boolean(config.csrfHttpOnly) : isProduction;

  return Object.freeze({
    isProduction,
    sameSite,
    secure,
    csrfHttpOnly,
    refreshCookieName: getRefreshCookieName(isProduction),
  });
}

export function extractRefreshTokenFromRequest(
  req: Request,
  isProduction: boolean
): string | undefined {
  const preferredName = getRefreshCookieName(isProduction);
  if (req.cookies?.[preferredName]) {
    return req.cookies[preferredName];
  }
  if (req.cookies?.[DEV_REFRESH_COOKIE_NAME]) {
    return req.cookies[DEV_REFRESH_COOKIE_NAME];
  }
  if (req.cookies?.[PROD_REFRESH_COOKIE_NAME]) {
    return req.cookies[PROD_REFRESH_COOKIE_NAME];
  }

  // Fallback to manual raw header parsing if cookie-parser middleware was not run
  const rawCookieHeader = req.headers["cookie"];
  if (typeof rawCookieHeader === "string") {
    const pairs = rawCookieHeader.split(";").map((p) => p.trim());
    for (const pair of pairs) {
      if (pair.startsWith(`${preferredName}=`)) {
        return pair.slice(preferredName.length + 1);
      }
      if (pair.startsWith(`${DEV_REFRESH_COOKIE_NAME}=`)) {
        return pair.slice(DEV_REFRESH_COOKIE_NAME.length + 1);
      }
      if (pair.startsWith(`${PROD_REFRESH_COOKIE_NAME}=`)) {
        return pair.slice(PROD_REFRESH_COOKIE_NAME.length + 1);
      }
    }
  }

  return undefined;
}

/**
 * Sets only the host-only session-bound CSRF cookie (used by `GET /auth/csrf` when
 * re-synchronizing an evicted CSRF cookie for an already-authenticated refresh session).
 */
export function setCsrfCookie(
  res: Response,
  csrfToken: string,
  config: CookieConfig
): void {
  const attrs = resolveCookieAttributes(config);
  const maxAge = 30 * 24 * 60 * 60 * 1000;

  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: attrs.csrfHttpOnly,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: "/",
    maxAge,
  });
}

export function setAuthCookies(
  res: Response,
  rawRefreshToken: string,
  csrfToken: string,
  config: CookieConfig
): void {
  const attrs = resolveCookieAttributes(config);

  // 30 days maxAge
  const maxAge = 30 * 24 * 60 * 60 * 1000;

  // 1. Opaque Refresh Token Cookie: HttpOnly, Secure (in prod), Host-only (no domain), Path=/
  res.cookie(attrs.refreshCookieName, rawRefreshToken, {
    httpOnly: true,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: "/",
    maxAge,
  });

  // 2. Host-only Session-Bound CSRF Cookie: Secure (in prod), Host-only (no domain), Path=/
  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: attrs.csrfHttpOnly,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: "/",
    maxAge,
  });
}

export function clearAuthCookies(res: Response, config: CookieConfig): void {
  const attrs = resolveCookieAttributes(config);

  res.clearCookie(attrs.refreshCookieName, {
    httpOnly: true,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: "/",
  });

  // Clear legacy development cookie name safely when running in production
  if (attrs.isProduction) {
    res.clearCookie(DEV_REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure: attrs.secure,
      sameSite: attrs.sameSite,
      path: "/",
    });
  }

  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: attrs.csrfHttpOnly,
    secure: attrs.secure,
    sameSite: attrs.sameSite,
    path: "/",
  });
}
