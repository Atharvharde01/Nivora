import { NextFunction, Request, RequestHandler, Response } from "express";
import { sanitizeLogString } from "./logger";

const MAX_LOGGED_ROUTE_LENGTH = 160;
const OBJECT_ID_SEGMENT_REGEX = /^[0-9a-fA-F]{24}$/;
const UUID_SEGMENT_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const JWT_SEGMENT_REGEX =
  /^[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+$/;
const NUMERIC_ID_SEGMENT_REGEX = /^\d{4,}$/;
const LONG_OPAQUE_SEGMENT_REGEX = /^[A-Za-z0-9\-_.~%]{24,}$/;

function sanitizePathSegment(segment: string): string {
  if (!segment) {
    return segment;
  }
  let decoded = segment;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    decoded = segment;
  }
  if (decoded.includes("@")) {
    return ":email";
  }
  if (JWT_SEGMENT_REGEX.test(decoded)) {
    return ":token";
  }
  if (OBJECT_ID_SEGMENT_REGEX.test(decoded)) {
    return ":id";
  }
  if (UUID_SEGMENT_REGEX.test(decoded)) {
    return ":uuid";
  }
  if (NUMERIC_ID_SEGMENT_REGEX.test(decoded)) {
    return ":id";
  }
  if (LONG_OPAQUE_SEGMENT_REGEX.test(decoded)) {
    return ":token";
  }
  return segment;
}

/**
 * Returns a query-free, PII-free route identifier for structured request timing logs.
 * Prefers the matched Express route pattern (`baseUrl + route.path`) and falls back to
 * `req.path` (never `req.originalUrl`) with emails, JWTs, IDs, and long tokens redacted.
 */
export function sanitizeRequestRoute(
  req: Request,
  initialPathname?: string
): string {
  const matchedRoutePath =
    req.route && typeof (req.route as { path?: unknown }).path === "string"
      ? ((req.route as { path: string }).path as string)
      : null;

  const fallbackPathname =
    (initialPathname ?? (req.baseUrl ? `${req.baseUrl}${req.path || ""}` : req.path) ?? "/")
      .split("?")[0] || "/";

  let rawRoute: string | null = null;
  if (matchedRoutePath !== null) {
    const combined = `${req.baseUrl || ""}${matchedRoutePath}`;
    const normalized = combined.length > 1 ? combined.replace(/\/+$/, "") : combined || "/";
    // Guard against Express resetting req.baseUrl to "" when a nested router calls next(err)
    // while leaving a sub-router's relative route.path (e.g. "/" or "/:orderId").
    if (req.baseUrl || normalized === fallbackPathname || matchedRoutePath.startsWith(fallbackPathname)) {
      rawRoute = normalized;
    }
  }

  if (rawRoute === null) {
    rawRoute =
      fallbackPathname
        .split("/")
        .map(sanitizePathSegment)
        .join("/") || "/";
  }

  const scrubbed = sanitizeLogString(rawRoute).replace(/[\r\n\t]+/g, "");
  if (scrubbed.length > MAX_LOGGED_ROUTE_LENGTH) {
    return `${scrubbed.slice(0, MAX_LOGGED_ROUTE_LENGTH)}...`;
  }
  return scrubbed;
}

export interface RequestTimingLogEntry {
  event: "http_request";
  requestId: string | null;
  method: string;
  route: string;
  status: number;
  durationMs: number;
}

export interface RequestTimingMiddlewareOptions {
  enabled?: boolean;
  sink?: (line: string) => void;
}

/**
 * Lightweight structured HTTP request timing middleware.
 * Logs strictly method, sanitized route (no query string), HTTP status, duration in ms,
 * and correlation requestId as a single JSON line when the response finishes.
 * Never logs headers, cookies, tokens, OTPs, emails, request bodies, or connection strings.
 */
export function createRequestTimingMiddleware(
  options: RequestTimingMiddlewareOptions = {}
): RequestHandler {
  const enabled = options.enabled ?? process.env.NODE_ENV !== "test";
  const sink = options.sink ?? ((line: string) => console.log(line));

  if (!enabled) {
    return (_req: Request, _res: Response, next: NextFunction) => next();
  }

  return (req: Request, res: Response, next: NextFunction): void => {
    const startNs = process.hrtime.bigint();
    // Capture query-free pathname before nested Express routers mutate/strip req.baseUrl/req.path
    const initialPathname = (req.originalUrl || req.url || "/").split("?")[0] || "/";

    res.once("finish", () => {
      const elapsedMs = Number(process.hrtime.bigint() - startNs) / 1_000_000;
      const entry: RequestTimingLogEntry = {
        event: "http_request",
        requestId: typeof req.id === "string" && req.id ? req.id : null,
        method: req.method,
        route: sanitizeRequestRoute(req, initialPathname),
        status: res.statusCode,
        durationMs: Math.round(elapsedMs * 100) / 100,
      };
      sink(JSON.stringify(entry));
    });

    next();
  };
}

export const requestTimingMiddleware: RequestHandler =
  createRequestTimingMiddleware();
