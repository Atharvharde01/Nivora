import { Request } from "express";

const REDACTED_KEYS = new Set([
  "otp",
  "otphash",
  "code",
  "password",
  "passwordhash",
  "token",
  "tokenhash",
  "jwt",
  "accesstoken",
  "refreshtoken",
  "currentrefreshtokenhash",
  "previousrefreshtokenhash",
  "authorization",
  "cookie",
  "set-cookie",
  "secret",
  "jwtaccesssecret",
  "otphmacsecret",
  "brevoapikey",
  "apikey",
  "x-api-key",
  "mongourl",
  "mongo_url",
  "creditcard",
  "xsrf-token",
  "x-csrf-token",
  "csrftoken",
  "csrfsecret",
]);

/**
 * Scrubs embedded credentials, Bearer JWTs, and auth cookie values from log strings.
 */
export function sanitizeLogString(text: string): string {
  return text
    .replace(/mongodb(\+srv)?:\/\/[^/\s@]+@/gi, "mongodb$1://[REDACTED]@")
    .replace(
      /\bBearer\s+[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\b/g,
      "Bearer [REDACTED]"
    )
    .replace(
      /((?:__Host-)?refresh_token|XSRF-TOKEN)=[^;\s]+/gi,
      "$1=[REDACTED]"
    )
    .replace(/"csrfToken"\s*:\s*"[^"]+"/gi, '"csrfToken":"[REDACTED]"');
}

/**
 * Recursively redacts sensitive keys and credential patterns from objects before logging.
 */
export function sanitizeForLogging(data: unknown, depth = 0): unknown {
  if (depth > 6) return "[MAX_DEPTH_REACHED]";
  if (data === null || data === undefined) return data;
  if (typeof data === "string") return sanitizeLogString(data);
  if (typeof data !== "object") return data;

  if (Array.isArray(data)) {
    return data.map((item) => sanitizeForLogging(item, depth + 1));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
    if (REDACTED_KEYS.has(key.toLowerCase())) {
      result[key] = "[REDACTED]";
    } else if (typeof value === "string") {
      result[key] = sanitizeLogString(value);
    } else if (typeof value === "object" && value !== null) {
      result[key] = sanitizeForLogging(value, depth + 1);
    } else {
      result[key] = value;
    }
  }
  return result;
}

export function logError(
  message: string,
  err?: unknown,
  req?: Request
): void {
  const reqId = req?.id ? `[req:${req.id}] ` : "";
  const rawErrorMessage =
    err instanceof Error ? err.message : String(err || "Unknown error");
  console.error(
    `[ERROR] ${reqId}${sanitizeLogString(message)}:`,
    sanitizeLogString(rawErrorMessage)
  );
}

export function logInfo(
  message: string,
  meta?: unknown,
  req?: Request
): void {
  const reqId = req?.id ? `[req:${req.id}] ` : "";
  if (meta !== undefined) {
    console.log(`[INFO] ${reqId}${message}`, sanitizeForLogging(meta));
  } else {
    console.log(`[INFO] ${reqId}${message}`);
  }
}
