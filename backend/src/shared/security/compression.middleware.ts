import { Request, Response, NextFunction } from "express";
import zlib from "node:zlib";

export interface CompressionMiddlewareOptions {
  /** Minimum uncompressed JSON byte length required before applying gzip (default: 1024 B). */
  readonly thresholdBytes?: number;
  /** Zlib compression level 1–9 (default: 6 — balanced CPU vs ratio for API JSON). */
  readonly level?: number;
}

const DEFAULT_THRESHOLD_BYTES = 1024;
const DEFAULT_COMPRESSION_LEVEL = 6;

/**
 * Checks whether the client Accept-Encoding header permits gzip encoding
 * while respecting explicit q=0 opt-outs (RFC 9110 §12.5.3).
 */
export function acceptsGzipEncoding(acceptEncodingHeader: unknown): boolean {
  if (typeof acceptEncodingHeader !== "string" || acceptEncodingHeader.length === 0) {
    return false;
  }

  const tokens = acceptEncodingHeader.toLowerCase().split(",");
  for (const rawToken of tokens) {
    const token = rawToken.trim();
    if (!token) {
      continue;
    }
    const [encoding, ...params] = token.split(";").map((part) => part.trim());
    if (encoding === "gzip" || encoding === "x-gzip") {
      let qValue = 1;
      for (const param of params) {
        if (param.startsWith("q=")) {
          const parsed = Number.parseFloat(param.slice(2));
          if (!Number.isNaN(parsed)) {
            qValue = parsed;
          }
        }
      }
      return qValue > 0;
    }
  }

  return false;
}

/**
 * Zero-dependency JSON gzip response compression middleware using Node's built-in `node:zlib`.
 *
 * Security & Performance Design:
 * - Skips `/auth` routes entirely as BREACH defense-in-depth so sensitive token/CSRF
 *   responses are never compressed.
 * - Compresses only JSON payloads >= `thresholdBytes` (default 1 KB) where gzip produces
 *   strictly fewer bytes than uncompressed UTF-8 JSON.
 * - Always appends `Vary: Accept-Encoding` so caches/proxies never mix compressed and
 *   uncompressed representations.
 */
export function responseCompressionMiddleware(
  options: CompressionMiddlewareOptions = {}
) {
  const thresholdBytes = Math.max(256, options.thresholdBytes ?? DEFAULT_THRESHOLD_BYTES);
  const level = Math.min(9, Math.max(1, options.level ?? DEFAULT_COMPRESSION_LEVEL));

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.method === "HEAD" || req.path.startsWith("/auth")) {
      next();
      return;
    }

    const originalJson = res.json.bind(res);

    res.json = ((body?: unknown): Response => {
      res.vary("Accept-Encoding");

      if (
        res.headersSent ||
        res.getHeader("Content-Encoding") !== undefined ||
        !acceptsGzipEncoding(req.headers["accept-encoding"])
      ) {
        return originalJson(body);
      }

      const serialized = JSON.stringify(body);
      if (typeof serialized !== "string") {
        return originalJson(body);
      }

      const rawBuffer = Buffer.from(serialized, "utf8");
      if (rawBuffer.byteLength < thresholdBytes) {
        return originalJson(body);
      }

      const compressed = zlib.gzipSync(rawBuffer, { level });
      if (compressed.byteLength >= rawBuffer.byteLength) {
        return originalJson(body);
      }

      if (!res.getHeader("Content-Type")) {
        res.setHeader("Content-Type", "application/json; charset=utf-8");
      }
      res.setHeader("Content-Encoding", "gzip");
      res.setHeader("Content-Length", String(compressed.byteLength));
      res.removeHeader("ETag");
      res.end(compressed);
      return res;
    }) as Response["json"];

    next();
  };
}
