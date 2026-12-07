/**
 * NIVORA Dashboard — Request Lifecycle, Visibility, Deduplication & Backoff Utilities
 *
 * Provides:
 * - HTTP 429 / Retry-After & 5xx bounded exponential backoff with jitter
 * - Per-resource cooldown tracking so polling and manual Retry buttons respect server Retry-After
 * - Page Visibility API subscription to pause nonessential polling in hidden tabs
 * - Ref-counted in-flight GET request deduplication scoped by session token
 */

export const DEFAULT_BACKOFF_BASE_MS = 2000;
export const DEFAULT_BACKOFF_MAX_MS = 60000;
export const DEFAULT_BACKOFF_JITTER_RATIO = 0.2;
export const MAX_BACKOFF_EXPONENT = 5;

export interface HttpRetryInfo {
  status: number | null;
  isRateLimited: boolean;
  isServerError: boolean;
  retryAfterMs: number | null;
  message: string;
}

/**
 * Checks whether an error represents an intentional AbortController / Axios cancellation.
 */
export function isAbortError(err: unknown): boolean {
  if (!err || typeof err !== "object") {
    return false;
  }
  const maybeErr = err as { name?: string; code?: string; message?: string };
  if (
    maybeErr.name === "AbortError" ||
    maybeErr.name === "CanceledError" ||
    maybeErr.code === "ERR_CANCELED"
  ) {
    return true;
  }
  if (
    typeof maybeErr.message === "string" &&
    (maybeErr.message.toLowerCase().includes("canceled") ||
      maybeErr.message.toLowerCase().includes("aborted"))
  ) {
    return true;
  }
  return false;
}

/**
 * Parses an HTTP `Retry-After` header value (delta-seconds or HTTP-date) into milliseconds.
 * Returns null if the header is missing or malformed.
 */
export function parseRetryAfterHeader(
  headerValue: unknown,
  nowMs: number = Date.now()
): number | null {
  if (typeof headerValue === "number" && Number.isFinite(headerValue) && headerValue > 0) {
    return Math.ceil(headerValue * 1000);
  }
  if (typeof headerValue !== "string") {
    return null;
  }

  const trimmed = headerValue.trim();
  if (!trimmed) {
    return null;
  }

  // Delta-seconds format (e.g. "15")
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds > 0) {
      return Math.ceil(seconds * 1000);
    }
    return null;
  }

  // HTTP-date format (e.g. "Wed, 21 Oct 2026 07:28:00 GMT")
  const parsedDateMs = Date.parse(trimmed);
  if (!Number.isNaN(parsedDateMs)) {
    const diffMs = parsedDateMs - nowMs;
    return diffMs > 0 ? diffMs : 1000;
  }

  return null;
}

/**
 * Extracts HTTP status, Retry-After delay, and user-facing message from Axios or standard errors.
 */
export function extractHttpRetryInfo(
  err: unknown,
  fallbackMessage: string = "Request failed",
  nowMs: number = Date.now()
): HttpRetryInfo {
  const axiosLike = err as {
    message?: string;
    response?: {
      status?: number;
      headers?: Record<string, unknown> & { get?: (name: string) => unknown };
      data?: {
        message?: string;
        error?:
          | string
          | {
              code?: string;
              message?: string;
              retryAfterSeconds?: number;
            };
      };
    };
  };

  const status =
    typeof axiosLike?.response?.status === "number"
      ? axiosLike.response.status
      : null;

  const isRateLimited = status === 429;
  const isServerError = status !== null && status >= 500 && status < 600;

  let rawRetryAfter: unknown = undefined;
  const headers = axiosLike?.response?.headers;
  if (headers) {
    if (typeof headers.get === "function") {
      rawRetryAfter = headers.get("retry-after") ?? headers.get("Retry-After");
    } else {
      rawRetryAfter = headers["retry-after"] ?? headers["Retry-After"];
    }
  }

  let retryAfterMs = parseRetryAfterHeader(rawRetryAfter, nowMs);

  const bodyError = axiosLike?.response?.data?.error;
  if (
    retryAfterMs === null &&
    bodyError &&
    typeof bodyError === "object" &&
    typeof bodyError.retryAfterSeconds === "number" &&
    bodyError.retryAfterSeconds > 0
  ) {
    retryAfterMs = Math.ceil(bodyError.retryAfterSeconds * 1000);
  }

  let message = fallbackMessage;
  if (bodyError && typeof bodyError === "object" && typeof bodyError.message === "string" && bodyError.message.trim()) {
    message = bodyError.message.trim();
  } else if (typeof bodyError === "string" && bodyError.trim()) {
    message = bodyError.trim();
  } else if (
    typeof axiosLike?.response?.data?.message === "string" &&
    axiosLike.response.data.message.trim()
  ) {
    message = axiosLike.response.data.message.trim();
  } else if (err instanceof Error && err.message.trim()) {
    message = err.message.trim();
  }

  return {
    status,
    isRateLimited,
    isServerError,
    retryAfterMs,
    message,
  };
}

export interface BackoffOptions {
  retryAfterMs?: number | null;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  randomFn?: () => number;
}

/**
 * Computes the next retry delay in milliseconds.
 * - When `retryAfterMs` is supplied by the server, it is strictly respected (never shorter).
 * - Otherwise uses bounded exponential backoff with bounded positive jitter.
 */
export function computeBackoffDelayMs(
  attempt: number,
  options: BackoffOptions = {}
): number {
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BACKOFF_BASE_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_BACKOFF_MAX_MS;
  const jitterRatio = options.jitterRatio ?? DEFAULT_BACKOFF_JITTER_RATIO;
  const randomFn = options.randomFn ?? Math.random;

  if (
    typeof options.retryAfterMs === "number" &&
    Number.isFinite(options.retryAfterMs) &&
    options.retryAfterMs > 0
  ) {
    return Math.ceil(options.retryAfterMs);
  }

  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const exponent = Math.min(normalizedAttempt - 1, MAX_BACKOFF_EXPONENT);
  const expDelay = Math.min(maxDelayMs, baseDelayMs * Math.pow(2, exponent));
  const maxJitter = Math.floor(expDelay * Math.max(0, Math.min(0.5, jitterRatio)));
  const jitter = maxJitter > 0 ? Math.floor(randomFn() * (maxJitter + 1)) : 0;

  return Math.min(maxDelayMs, expDelay + jitter);
}

/**
 * Tracks active rate-limit cooldown timestamps per resource key so both polling loops
 * and manual Retry buttons respect server Retry-After windows without retry storms.
 */
class RateLimitCooldownRegistry {
  private readonly cooldowns = new Map<string, number>();

  public setCooldown(resourceKey: string, delayMs: number, nowMs: number = Date.now()): number {
    const safeDelay = Math.max(1000, Math.ceil(delayMs));
    const until = nowMs + safeDelay;
    const existing = this.cooldowns.get(resourceKey) ?? 0;
    const effectiveUntil = Math.max(existing, until);
    this.cooldowns.set(resourceKey, effectiveUntil);
    return effectiveUntil;
  }

  public getRemainingMs(resourceKey: string, nowMs: number = Date.now()): number {
    const until = this.cooldowns.get(resourceKey);
    if (!until) {
      return 0;
    }
    const remaining = until - nowMs;
    if (remaining <= 0) {
      this.cooldowns.delete(resourceKey);
      return 0;
    }
    return remaining;
  }

  public getBlockedUntil(resourceKey: string, nowMs: number = Date.now()): number | null {
    return this.getRemainingMs(resourceKey, nowMs) > 0
      ? this.cooldowns.get(resourceKey) ?? null
      : null;
  }

  public isBlocked(resourceKey: string, nowMs: number = Date.now()): boolean {
    return this.getRemainingMs(resourceKey, nowMs) > 0;
  }

  public clear(resourceKey: string): void {
    this.cooldowns.delete(resourceKey);
  }

  public clearAll(): void {
    this.cooldowns.clear();
  }
}

export const rateLimitCooldowns = new RateLimitCooldownRegistry();

export function resetRateLimitCooldownsForTesting(): void {
  rateLimitCooldowns.clearAll();
}

/**
 * Returns true when the browser tab is currently hidden via the Page Visibility API.
 */
export function isDocumentHidden(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  return document.visibilityState === "hidden" || document.hidden === true;
}

/**
 * Subscribes to Page Visibility API changes.
 */
export function subscribeVisibilityChange(
  onChange: (isVisible: boolean) => void
): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }
  const handler = () => {
    onChange(!isDocumentHidden());
  };
  document.addEventListener("visibilitychange", handler);
  return () => {
    document.removeEventListener("visibilitychange", handler);
  };
}

interface InFlightEntry<T> {
  promise: Promise<T>;
  controller: AbortController;
  waiters: number;
}

function createAbortDomError(): Error {
  const err = new Error("canceled");
  err.name = "CanceledError";
  (err as Error & { code?: string }).code = "ERR_CANCELED";
  return err;
}

/**
 * Ref-counted in-flight GET request deduplicator.
 * - Coalesces simultaneous identical GET requests into a single network call.
 * - Supports per-waiter AbortSignal cancellation without aborting other active waiters.
 * - Aborts the underlying HTTP request only if every waiter aborts.
 */
class InFlightGetDeduplicator {
  private readonly entries = new Map<string, InFlightEntry<unknown>>();

  public run<T>(
    key: string,
    fetcher: (signal: AbortSignal) => Promise<T>,
    callerSignal?: AbortSignal
  ): Promise<T> {
    if (callerSignal?.aborted) {
      return Promise.reject(createAbortDomError());
    }

    let entry = this.entries.get(key) as InFlightEntry<T> | undefined;
    if (!entry) {
      const controller = new AbortController();
      const promise = fetcher(controller.signal).finally(() => {
        if (this.entries.get(key)?.promise === promise) {
          this.entries.delete(key);
        }
      });
      entry = {
        promise,
        controller,
        waiters: 0,
      };
      this.entries.set(key, entry as InFlightEntry<unknown>);
    }

    entry.waiters += 1;

    if (!callerSignal) {
      return entry.promise.finally(() => {
        if (entry) {
          entry.waiters = Math.max(0, entry.waiters - 1);
        }
      });
    }

    const activeEntry = entry;
    return new Promise<T>((resolve, reject) => {
      let settled = false;

      const cleanupAbortListener = () => {
        callerSignal.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanupAbortListener();
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
        if (activeEntry.waiters === 0) {
          if (this.entries.get(key)?.promise === activeEntry.promise) {
            this.entries.delete(key);
          }
          activeEntry.controller.abort();
        }
        reject(createAbortDomError());
      };

      callerSignal.addEventListener("abort", onAbort, { once: true });

      activeEntry.promise.then(
        (value) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupAbortListener();
          activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
          resolve(value);
        },
        (error) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanupAbortListener();
          activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
          reject(error);
        }
      );
    });
  }

  public clear(): void {
    this.entries.forEach((entry) => {
      entry.controller.abort();
    });
    this.entries.clear();
  }
}

export const inFlightGetDeduplicator = new InFlightGetDeduplicator();

export function resetInFlightGetCacheForTesting(): void {
  inFlightGetDeduplicator.clear();
}

/**
 * Deterministically serializes query parameters for deduplication keys.
 */
export function buildDedupKey(
  tokenScope: string | null | undefined,
  url: string,
  params?: Record<string, unknown>
): string {
  const scope = tokenScope && tokenScope.trim() ? tokenScope.trim() : "anon";
  if (!params) {
    return `${scope}|GET|${url}`;
  }
  const sortedKeys = Object.keys(params)
    .filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== "")
    .sort();
  if (sortedKeys.length === 0) {
    return `${scope}|GET|${url}`;
  }
  const queryStr = sortedKeys
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(String(params[k]))}`)
    .join("&");
  return `${scope}|GET|${url}?${queryStr}`;
}
