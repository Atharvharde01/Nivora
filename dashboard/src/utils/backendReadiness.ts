/**
 * NIVORA Dashboard — Shared Single-Flight Backend Readiness Gate
 *
 * Coordinates warm-up checks against `/health/ready` so Render Free-tier cold starts
 * (up to ~60-90s after 15 minutes of inactivity) are handled cleanly:
 * - Concurrent dashboard API requests share a single readiness probe loop.
 * - Uses short per-probe timeouts (10s) with `cache: "no-store"` so individual proxied
 *   requests do not stall past reverse-proxy timeouts and stale 503s are never cached.
 * - Supports per-waiter AbortSignal cancellation without aborting other active callers.
 * - Emits user-facing status transitions:
 *     1. "Connecting to NIVORA servers..."
 *     2. "Waking up NIVORA servers. This may take up to a minute."
 * - Tracks warm backend activity so active sessions skip redundant health probes.
 * - Does NOT run any background keep-alive ping loop.
 */

import { useEffect, useState } from "react";

export const BACKEND_READINESS_PATH = "/health/ready";
export const BACKEND_READINESS_MAX_WAIT_MS = 90_000;
export const BACKEND_READINESS_PROBE_TIMEOUT_MS = 10_000;
export const BACKEND_READINESS_WAKING_THRESHOLD_MS = 5_000;
export const BACKEND_READINESS_INITIAL_RETRY_DELAY_MS = 2_000;
export const BACKEND_READINESS_MAX_RETRY_DELAY_MS = 5_000;
export const BACKEND_READINESS_IDLE_TTL_MS = 12 * 60 * 1000;

export const BACKEND_CONNECTING_MESSAGE = "Connecting to NIVORA servers...";
export const BACKEND_WAKING_MESSAGE =
  "Waking up NIVORA servers. This may take up to a minute.";
export const BACKEND_UNAVAILABLE_MESSAGE =
  "NIVORA servers are taking longer than expected to wake up. Please try again.";

export type BackendReadinessStatus =
  | "idle"
  | "ready"
  | "connecting"
  | "waking"
  | "unavailable";

export interface BackendReadinessSnapshot {
  status: BackendReadinessStatus;
  message: string | null;
  startedAtMs: number | null;
  lastReadyAtMs: number | null;
  attempts: number;
}

export type BackendReadinessListener = (
  snapshot: BackendReadinessSnapshot
) => void;

export type BackendReadinessProbeFn = (
  url: string,
  signal: AbortSignal
) => Promise<boolean>;

export class BackendUnavailableError extends Error {
  public readonly code = "BACKEND_UNAVAILABLE";
  public readonly isTransient = true;

  constructor(message: string = BACKEND_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "BackendUnavailableError";
    Object.setPrototypeOf(this, BackendUnavailableError.prototype);
  }
}

export function isBackendUnavailableError(
  err: unknown
): err is BackendUnavailableError {
  if (err instanceof BackendUnavailableError) {
    return true;
  }
  return Boolean(
    err &&
      typeof err === "object" &&
      (err as { code?: unknown }).code === "BACKEND_UNAVAILABLE"
  );
}

function createCanceledError(): Error {
  const err = new Error("canceled");
  err.name = "CanceledError";
  (err as Error & { code?: string }).code = "ERR_CANCELED";
  return err;
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(createCanceledError());
  }
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(createCanceledError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function defaultReadinessProbe(
  url: string,
  signal: AbortSignal
): Promise<boolean> {
  if (typeof fetch !== "function") {
    return true;
  }

  // Use `credentials: "omit"` and no custom headers so local cross-origin dev probes
  // stay simple CORS requests without triggering OPTIONS preflights.
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    credentials: "omit",
    signal,
  });

  if (response.status !== 200) {
    return false;
  }

  try {
    const payload = (await response.json()) as {
      status?: unknown;
      database?: unknown;
    } | null;
    return payload?.database === "connected";
  } catch {
    return false;
  }
}

export interface BackendReadinessControllerOptions {
  getBaseUrl: () => string;
  probeFn?: BackendReadinessProbeFn;
  nowFn?: () => number;
  maxWaitMs?: number;
  probeTimeoutMs?: number;
  wakingThresholdMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  idleTtlMs?: number;
  assumeReadyByDefault?: boolean;
}

export interface BackendReadinessResetOptions {
  assumeReady?: boolean;
  probeFn?: BackendReadinessProbeFn;
  nowFn?: () => number;
  maxWaitMs?: number;
  probeTimeoutMs?: number;
  wakingThresholdMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  idleTtlMs?: number;
}

export class BackendReadinessController {
  private readonly getBaseUrl: () => string;
  private probeFn: BackendReadinessProbeFn;
  private nowFn: () => number;
  private maxWaitMs: number;
  private probeTimeoutMs: number;
  private wakingThresholdMs: number;
  private initialRetryDelayMs: number;
  private maxRetryDelayMs: number;
  private idleTtlMs: number;
  private readonly defaultAssumeReady: boolean;
  private assumeReady: boolean;

  private snapshot: BackendReadinessSnapshot;
  private readonly listeners = new Set<BackendReadinessListener>();

  private inFlightPromise: Promise<void> | null = null;
  private sharedController: AbortController | null = null;
  private wakingTimer: ReturnType<typeof setTimeout> | null = null;
  private waiters = 0;

  constructor(options: BackendReadinessControllerOptions) {
    this.getBaseUrl = options.getBaseUrl;
    this.probeFn = options.probeFn ?? defaultReadinessProbe;
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.maxWaitMs = options.maxWaitMs ?? BACKEND_READINESS_MAX_WAIT_MS;
    this.probeTimeoutMs =
      options.probeTimeoutMs ?? BACKEND_READINESS_PROBE_TIMEOUT_MS;
    this.wakingThresholdMs =
      options.wakingThresholdMs ?? BACKEND_READINESS_WAKING_THRESHOLD_MS;
    this.initialRetryDelayMs =
      options.initialRetryDelayMs ?? BACKEND_READINESS_INITIAL_RETRY_DELAY_MS;
    this.maxRetryDelayMs =
      options.maxRetryDelayMs ?? BACKEND_READINESS_MAX_RETRY_DELAY_MS;
    this.idleTtlMs = options.idleTtlMs ?? BACKEND_READINESS_IDLE_TTL_MS;
    this.defaultAssumeReady = Boolean(options.assumeReadyByDefault);
    this.assumeReady = this.defaultAssumeReady;

    this.snapshot = this.buildInitialSnapshot(this.assumeReady);
  }

  private buildInitialSnapshot(assumeReady: boolean): BackendReadinessSnapshot {
    if (assumeReady) {
      return {
        status: "ready",
        message: null,
        startedAtMs: null,
        lastReadyAtMs: this.nowFn(),
        attempts: 0,
      };
    }
    return {
      status: "idle",
      message: null,
      startedAtMs: null,
      lastReadyAtMs: null,
      attempts: 0,
    };
  }

  private emit(next: BackendReadinessSnapshot): void {
    this.snapshot = next;
    this.listeners.forEach((listener) => {
      try {
        listener(next);
      } catch {
        // Isolate subscriber errors from readiness resolution
      }
    });
  }

  private clearWakingTimer(): void {
    if (this.wakingTimer !== null) {
      clearTimeout(this.wakingTimer);
      this.wakingTimer = null;
    }
  }

  private resolveReadinessUrl(): string {
    const rawBase = (this.getBaseUrl() || "").trim().replace(/\/+$/, "");
    return rawBase
      ? `${rawBase}${BACKEND_READINESS_PATH}`
      : BACKEND_READINESS_PATH;
  }

  public getSnapshot(): BackendReadinessSnapshot {
    return this.snapshot;
  }

  public isRecentlyReady(): boolean {
    if (this.assumeReady) {
      return true;
    }
    if (this.snapshot.status !== "ready" || this.snapshot.lastReadyAtMs === null) {
      return false;
    }
    return this.nowFn() - this.snapshot.lastReadyAtMs < this.idleTtlMs;
  }

  public subscribe(listener: BackendReadinessListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Records a successful response from the backend to keep the warm window current
   * without issuing redundant health checks during active use.
   */
  public markActivity(): void {
    const now = this.nowFn();
    if (
      this.snapshot.status === "ready" &&
      this.snapshot.message === null &&
      this.snapshot.lastReadyAtMs !== null &&
      now - this.snapshot.lastReadyAtMs < 5_000
    ) {
      this.snapshot = { ...this.snapshot, lastReadyAtMs: now };
      return;
    }
    this.emit({
      status: "ready",
      message: null,
      startedAtMs: null,
      lastReadyAtMs: now,
      attempts: 0,
    });
  }

  /**
   * Invalidates the cached warm timestamp after a transient timeout, network error,
   * or gateway error (502/503/504) so the next request confirms backend readiness.
   */
  public markPossiblySleeping(): void {
    if (this.assumeReady || this.inFlightPromise) {
      return;
    }
    if (this.snapshot.lastReadyAtMs === null && this.snapshot.status === "idle") {
      return;
    }
    this.emit({
      status: "idle",
      message: null,
      startedAtMs: null,
      lastReadyAtMs: null,
      attempts: 0,
    });
  }

  private async runProbeOnce(
    url: string,
    parentSignal: AbortSignal
  ): Promise<boolean> {
    if (parentSignal.aborted) {
      throw createCanceledError();
    }

    const probeController = new AbortController();
    const onParentAbort = () => probeController.abort();
    parentSignal.addEventListener("abort", onParentAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      probeController.abort();
    }, this.probeTimeoutMs);

    try {
      return await this.probeFn(url, probeController.signal);
    } catch {
      if (parentSignal.aborted) {
        throw createCanceledError();
      }
      return false;
    } finally {
      clearTimeout(timeoutTimer);
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  private startSharedReadinessLoop(): Promise<void> {
    const controller = new AbortController();
    this.sharedController = controller;
    const startedAtMs = this.nowFn();
    const deadlineMs = startedAtMs + this.maxWaitMs;
    const url = this.resolveReadinessUrl();

    this.emit({
      status: "connecting",
      message: BACKEND_CONNECTING_MESSAGE,
      startedAtMs,
      lastReadyAtMs: null,
      attempts: 0,
    });

    this.clearWakingTimer();
    this.wakingTimer = setTimeout(() => {
      if (
        this.sharedController === controller &&
        !controller.signal.aborted &&
        this.snapshot.status === "connecting"
      ) {
        this.emit({
          ...this.snapshot,
          status: "waking",
          message: BACKEND_WAKING_MESSAGE,
        });
      }
    }, this.wakingThresholdMs);

    const loopPromise = (async (): Promise<void> => {
      let attempts = 0;
      let retryDelayMs = this.initialRetryDelayMs;

      try {
        while (!controller.signal.aborted) {
          attempts += 1;
          const elapsed = this.nowFn() - startedAtMs;
          const shouldBeWaking = elapsed >= this.wakingThresholdMs;
          const targetStatus: BackendReadinessStatus = shouldBeWaking
            ? "waking"
            : "connecting";
          const targetMessage = shouldBeWaking
            ? BACKEND_WAKING_MESSAGE
            : BACKEND_CONNECTING_MESSAGE;

          if (
            this.snapshot.status !== targetStatus ||
            this.snapshot.attempts !== attempts
          ) {
            this.emit({
              status: targetStatus,
              message: targetMessage,
              startedAtMs,
              lastReadyAtMs: null,
              attempts,
            });
          }

          const isReady = await this.runProbeOnce(url, controller.signal);
          if (controller.signal.aborted) {
            throw createCanceledError();
          }

          if (isReady) {
            this.emit({
              status: "ready",
              message: null,
              startedAtMs: null,
              lastReadyAtMs: this.nowFn(),
              attempts: 0,
            });
            return;
          }

          const remainingMs = deadlineMs - this.nowFn();
          if (remainingMs <= 0) {
            this.emit({
              status: "unavailable",
              message: BACKEND_UNAVAILABLE_MESSAGE,
              startedAtMs,
              lastReadyAtMs: null,
              attempts,
            });
            throw new BackendUnavailableError(BACKEND_UNAVAILABLE_MESSAGE);
          }

          const waitMs = Math.min(retryDelayMs, remainingMs);
          await sleepAbortable(waitMs, controller.signal);
          retryDelayMs = Math.min(
            this.maxRetryDelayMs,
            Math.round(retryDelayMs * 1.5)
          );
        }

        throw createCanceledError();
      } catch (err) {
        if (controller.signal.aborted && this.snapshot.status !== "ready") {
          this.emit({
            status: "idle",
            message: null,
            startedAtMs: null,
            lastReadyAtMs: null,
            attempts: 0,
          });
        }
        throw err;
      } finally {
        this.clearWakingTimer();
        if (this.sharedController === controller) {
          this.sharedController = null;
          this.inFlightPromise = null;
        }
      }
    })();

    // Prevent unhandled rejection when all waiters abort before the loop settles
    loopPromise.catch(() => {});

    this.inFlightPromise = loopPromise;
    return loopPromise;
  }

  /**
   * Ensures the backend reports HTTP 200 and `database: "connected"` before sending
   * a business API request. Concurrent callers share one in-flight readiness promise.
   */
  public ensureReady(options?: {
    signal?: AbortSignal;
    force?: boolean;
  }): Promise<void> {
    const callerSignal = options?.signal;
    if (callerSignal?.aborted) {
      return Promise.reject(createCanceledError());
    }

    if (!options?.force && this.isRecentlyReady()) {
      return Promise.resolve();
    }

    if (options?.force && this.assumeReady) {
      this.assumeReady = false;
    }

    const sharedPromise =
      this.inFlightPromise ?? this.startSharedReadinessLoop();

    this.waiters += 1;

    if (!callerSignal) {
      return sharedPromise.finally(() => {
        this.waiters = Math.max(0, this.waiters - 1);
      });
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      const cleanup = () => {
        callerSignal.removeEventListener("abort", onAbort);
      };

      const onAbort = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        this.waiters = Math.max(0, this.waiters - 1);
        if (this.waiters === 0 && this.inFlightPromise === sharedPromise) {
          this.sharedController?.abort();
          this.inFlightPromise = null;
        }
        reject(createCanceledError());
      };

      callerSignal.addEventListener("abort", onAbort, { once: true });

      sharedPromise.then(
        () => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          this.waiters = Math.max(0, this.waiters - 1);
          resolve();
        },
        (err) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          this.waiters = Math.max(0, this.waiters - 1);
          reject(err);
        }
      );
    });
  }

  public reset(options?: BackendReadinessResetOptions): void {
    this.clearWakingTimer();
    if (this.sharedController) {
      this.sharedController.abort();
      this.sharedController = null;
    }
    this.inFlightPromise = null;
    this.waiters = 0;

    if (options?.probeFn !== undefined) {
      this.probeFn = options.probeFn;
    } else if (!options) {
      this.probeFn = defaultReadinessProbe;
    }
    if (options?.nowFn !== undefined) {
      this.nowFn = options.nowFn;
    } else if (!options) {
      this.nowFn = () => Date.now();
    }
    if (options?.maxWaitMs !== undefined) {
      this.maxWaitMs = options.maxWaitMs;
    } else if (!options) {
      this.maxWaitMs = BACKEND_READINESS_MAX_WAIT_MS;
    }
    if (options?.probeTimeoutMs !== undefined) {
      this.probeTimeoutMs = options.probeTimeoutMs;
    } else if (!options) {
      this.probeTimeoutMs = BACKEND_READINESS_PROBE_TIMEOUT_MS;
    }
    if (options?.wakingThresholdMs !== undefined) {
      this.wakingThresholdMs = options.wakingThresholdMs;
    } else if (!options) {
      this.wakingThresholdMs = BACKEND_READINESS_WAKING_THRESHOLD_MS;
    }
    if (options?.initialRetryDelayMs !== undefined) {
      this.initialRetryDelayMs = options.initialRetryDelayMs;
    } else if (!options) {
      this.initialRetryDelayMs = BACKEND_READINESS_INITIAL_RETRY_DELAY_MS;
    }
    if (options?.maxRetryDelayMs !== undefined) {
      this.maxRetryDelayMs = options.maxRetryDelayMs;
    } else if (!options) {
      this.maxRetryDelayMs = BACKEND_READINESS_MAX_RETRY_DELAY_MS;
    }
    if (options?.idleTtlMs !== undefined) {
      this.idleTtlMs = options.idleTtlMs;
    } else if (!options) {
      this.idleTtlMs = BACKEND_READINESS_IDLE_TTL_MS;
    }

    this.assumeReady =
      options?.assumeReady !== undefined
        ? options.assumeReady
        : this.defaultAssumeReady;

    const nextSnapshot = this.buildInitialSnapshot(this.assumeReady);
    if (
      this.snapshot.status !== nextSnapshot.status ||
      this.snapshot.message !== nextSnapshot.message
    ) {
      this.emit(nextSnapshot);
    } else {
      this.snapshot = nextSnapshot;
    }
  }
}

let configuredBaseUrl = "";

export function configureBackendReadinessBaseUrl(baseUrl: string): void {
  configuredBaseUrl = baseUrl;
}

export const backendReadiness = new BackendReadinessController({
  getBaseUrl: () => configuredBaseUrl,
  assumeReadyByDefault: process.env.NODE_ENV === "test",
});

export function ensureBackendReady(options?: {
  signal?: AbortSignal;
  force?: boolean;
}): Promise<void> {
  return backendReadiness.ensureReady(options);
}

export function isBackendReadyFresh(): boolean {
  return backendReadiness.isRecentlyReady();
}

export function markBackendActivity(): void {
  backendReadiness.markActivity();
}

export function markBackendPossiblySleeping(): void {
  backendReadiness.markPossiblySleeping();
}

export function getBackendReadinessSnapshot(): BackendReadinessSnapshot {
  return backendReadiness.getSnapshot();
}

export function subscribeBackendReadiness(
  listener: BackendReadinessListener
): () => void {
  return backendReadiness.subscribe(listener);
}

export function resetBackendReadinessForTesting(
  options?: BackendReadinessResetOptions
): void {
  backendReadiness.reset(options);
}

export function useBackendReadiness(): BackendReadinessSnapshot {
  const [snapshot, setSnapshot] = useState<BackendReadinessSnapshot>(() =>
    backendReadiness.getSnapshot()
  );

  useEffect(() => {
    setSnapshot(backendReadiness.getSnapshot());
    return backendReadiness.subscribe(setSnapshot);
  }, []);

  return snapshot;
}
