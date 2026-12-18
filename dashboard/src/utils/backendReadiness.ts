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

function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) {
    return Promise.resolve(false);
  }
  if (ms <= 0) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(false);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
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

interface ReadinessWaiter {
  onReady: () => void;
  onError: (err: Error) => void;
  onReset: () => void;
}

interface ActiveReadinessRun {
  readonly id: number;
  readonly controller: AbortController;
  wakingTimer: ReturnType<typeof setTimeout> | null;
  canceledByReset: boolean;
  settled: boolean;
  readonly waiters: Set<ReadinessWaiter>;
}

interface ReadinessRunConfig {
  readonly url: string;
  readonly probeFn: BackendReadinessProbeFn;
  readonly nowFn: () => number;
  readonly maxWaitMs: number;
  readonly probeTimeoutMs: number;
  readonly wakingThresholdMs: number;
  readonly initialRetryDelayMs: number;
  readonly maxRetryDelayMs: number;
}

interface ProbeOutcome {
  readonly ready: boolean;
  readonly aborted: boolean;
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

  private activeRun: ActiveReadinessRun | null = null;
  private runSequence = 0;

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

  private clearRunWakingTimer(run: ActiveReadinessRun): void {
    if (run.wakingTimer !== null) {
      clearTimeout(run.wakingTimer);
      run.wakingTimer = null;
    }
  }

  private isCurrentRun(run: ActiveReadinessRun): boolean {
    return (
      this.activeRun === run &&
      !run.settled &&
      !run.canceledByReset &&
      !run.controller.signal.aborted
    );
  }

  private drainWaiters(
    run: ActiveReadinessRun,
    notify: (waiter: ReadinessWaiter) => void
  ): void {
    if (run.waiters.size === 0) {
      return;
    }
    const waiters = Array.from(run.waiters);
    run.waiters.clear();
    waiters.forEach((waiter) => {
      try {
        notify(waiter);
      } catch {
        // Isolate waiter callback errors from sibling waiters
      }
    });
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
    if (this.assumeReady || this.activeRun) {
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
    config: ReadinessRunConfig,
    parentSignal: AbortSignal
  ): Promise<ProbeOutcome> {
    if (parentSignal.aborted) {
      return { ready: false, aborted: true };
    }

    const probeController = new AbortController();
    const onParentAbort = () => probeController.abort();
    parentSignal.addEventListener("abort", onParentAbort, { once: true });

    const timeoutTimer = setTimeout(() => {
      probeController.abort();
    }, config.probeTimeoutMs);

    try {
      const ready = await config.probeFn(config.url, probeController.signal);
      if (parentSignal.aborted) {
        return { ready: false, aborted: true };
      }
      return { ready: Boolean(ready), aborted: false };
    } catch {
      if (parentSignal.aborted) {
        return { ready: false, aborted: true };
      }
      return { ready: false, aborted: false };
    } finally {
      clearTimeout(timeoutTimer);
      parentSignal.removeEventListener("abort", onParentAbort);
    }
  }

  private async runReadinessLoop(
    run: ActiveReadinessRun,
    config: ReadinessRunConfig,
    startedAtMs: number
  ): Promise<void> {
    const deadlineMs = startedAtMs + config.maxWaitMs;
    let attempts = 0;
    let retryDelayMs = config.initialRetryDelayMs;

    try {
      while (this.isCurrentRun(run)) {
        attempts += 1;
        const elapsed = config.nowFn() - startedAtMs;
        const shouldBeWaking = elapsed >= config.wakingThresholdMs;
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

        if (!this.isCurrentRun(run)) {
          break;
        }

        const outcome = await this.runProbeOnce(config, run.controller.signal);
        if (outcome.aborted || !this.isCurrentRun(run)) {
          break;
        }

        if (outcome.ready) {
          this.clearRunWakingTimer(run);
          run.settled = true;
          this.activeRun = null;
          this.emit({
            status: "ready",
            message: null,
            startedAtMs: null,
            lastReadyAtMs: config.nowFn(),
            attempts: 0,
          });
          this.drainWaiters(run, (waiter) => waiter.onReady());
          return;
        }

        const remainingMs = deadlineMs - config.nowFn();
        if (remainingMs <= 0) {
          this.clearRunWakingTimer(run);
          run.settled = true;
          this.activeRun = null;
          const unavailableError = new BackendUnavailableError(
            BACKEND_UNAVAILABLE_MESSAGE
          );
          this.emit({
            status: "unavailable",
            message: BACKEND_UNAVAILABLE_MESSAGE,
            startedAtMs,
            lastReadyAtMs: null,
            attempts,
          });
          this.drainWaiters(run, (waiter) => waiter.onError(unavailableError));
          return;
        }

        const waitMs = Math.min(retryDelayMs, remainingMs);
        const slept = await sleepAbortable(waitMs, run.controller.signal);
        if (!slept || !this.isCurrentRun(run)) {
          break;
        }

        retryDelayMs = Math.min(
          config.maxRetryDelayMs,
          Math.round(retryDelayMs * 1.5)
        );
      }

      if (this.activeRun === run && !run.canceledByReset && !run.settled) {
        this.clearRunWakingTimer(run);
        run.settled = true;
        this.activeRun = null;
        if (this.snapshot.status !== "ready") {
          this.emit({
            status: "idle",
            message: null,
            startedAtMs: null,
            lastReadyAtMs: null,
            attempts: 0,
          });
        }
        this.drainWaiters(run, (waiter) =>
          waiter.onError(createCanceledError())
        );
      } else if (run.canceledByReset) {
        this.drainWaiters(run, (waiter) => waiter.onReset());
      }
    } catch (err) {
      if (this.activeRun === run && !run.canceledByReset && !run.settled) {
        this.clearRunWakingTimer(run);
        run.settled = true;
        this.activeRun = null;
        const normalizedError =
          err instanceof Error ? err : new Error(String(err));
        this.emit({
          status: "unavailable",
          message: BACKEND_UNAVAILABLE_MESSAGE,
          startedAtMs,
          lastReadyAtMs: null,
          attempts,
        });
        this.drainWaiters(run, (waiter) => waiter.onError(normalizedError));
      } else if (run.canceledByReset) {
        this.drainWaiters(run, (waiter) => waiter.onReset());
      }
    } finally {
      this.clearRunWakingTimer(run);
      if (this.activeRun === run) {
        this.activeRun = null;
      }
    }
  }

  private startSharedReadinessLoop(): ActiveReadinessRun {
    const config: ReadinessRunConfig = {
      url: this.resolveReadinessUrl(),
      probeFn: this.probeFn,
      nowFn: this.nowFn,
      maxWaitMs: this.maxWaitMs,
      probeTimeoutMs: this.probeTimeoutMs,
      wakingThresholdMs: this.wakingThresholdMs,
      initialRetryDelayMs: this.initialRetryDelayMs,
      maxRetryDelayMs: this.maxRetryDelayMs,
    };

    const run: ActiveReadinessRun = {
      id: (this.runSequence += 1),
      controller: new AbortController(),
      wakingTimer: null,
      canceledByReset: false,
      settled: false,
      waiters: new Set<ReadinessWaiter>(),
    };
    this.activeRun = run;

    const startedAtMs = config.nowFn();
    this.emit({
      status: "connecting",
      message: BACKEND_CONNECTING_MESSAGE,
      startedAtMs,
      lastReadyAtMs: null,
      attempts: 0,
    });

    if (this.isCurrentRun(run)) {
      run.wakingTimer = setTimeout(() => {
        if (this.isCurrentRun(run) && this.snapshot.status === "connecting") {
          this.emit({
            ...this.snapshot,
            status: "waking",
            message: BACKEND_WAKING_MESSAGE,
          });
        }
      }, config.wakingThresholdMs);

      void this.runReadinessLoop(run, config, startedAtMs).catch(() => {});
    }

    return run;
  }

  /**
   * Ensures the backend reports HTTP 200 and `database: "connected"` before sending
   * a business API request. Concurrent callers share one in-flight readiness loop.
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

    const run = this.activeRun ?? this.startSharedReadinessLoop();
    if (!this.isCurrentRun(run)) {
      if (run.canceledByReset) {
        return new Promise<void>(() => {});
      }
      if (this.isRecentlyReady()) {
        return Promise.resolve();
      }
      return Promise.reject(createCanceledError());
    }

    return new Promise<void>((resolve, reject) => {
      let settled = false;

      const onCallerAbort = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        if (
          run.waiters.size === 0 &&
          this.activeRun === run &&
          !run.canceledByReset &&
          !run.settled
        ) {
          this.clearRunWakingTimer(run);
          run.settled = true;
          this.activeRun = null;
          run.controller.abort();
          if (
            this.activeRun === null &&
            this.runSequence === run.id &&
            this.snapshot.status !== "ready"
          ) {
            this.emit({
              status: "idle",
              message: null,
              startedAtMs: null,
              lastReadyAtMs: null,
              attempts: 0,
            });
          }
        }
        reject(createCanceledError());
      };

      const waiter: ReadinessWaiter = {
        onReady: () => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          resolve();
        },
        onError: (err: Error) => {
          if (settled) {
            return;
          }
          settled = true;
          cleanup();
          reject(err);
        },
        onReset: () => {
          if (settled) {
            return;
          }
          settled = true;
          // Detach listeners without resolving (which would falsely report readiness)
          // or rejecting (which would emit unhandled rejections during reset teardown).
          cleanup();
        },
      };

      const cleanup = () => {
        run.waiters.delete(waiter);
        if (callerSignal) {
          callerSignal.removeEventListener("abort", onCallerAbort);
        }
      };

      run.waiters.add(waiter);
      if (callerSignal) {
        callerSignal.addEventListener("abort", onCallerAbort, { once: true });
      }
    });
  }

  public reset(options?: BackendReadinessResetOptions): void {
    const previousRun = this.activeRun;
    if (previousRun) {
      this.activeRun = null;
      previousRun.canceledByReset = true;
      previousRun.settled = true;
      this.clearRunWakingTimer(previousRun);
      this.drainWaiters(previousRun, (waiter) => waiter.onReset());
      previousRun.controller.abort();
    }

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
