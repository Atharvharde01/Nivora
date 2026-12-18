/**
 * NIVORA Public Website — Shared Single-Flight Backend Readiness Gate
 *
 * Self-contained inside `frontend/src` (independent CRA service build).
 * Waits for `/health/ready` to report HTTP 200 and `database: "connected"` before
 * firing OTP requests after inactivity so Render Free cold starts (~60-90s)
 * do not cause premature 12-second timeouts.
 * Never runs a background keep-alive ping loop.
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

export type FrontendBackendReadinessStatus =
  | "idle"
  | "ready"
  | "connecting"
  | "waking"
  | "unavailable";

export interface FrontendBackendReadinessSnapshot {
  status: FrontendBackendReadinessStatus;
  message: string | null;
  lastReadyAtMs: number | null;
  attempts: number;
}

export type FrontendReadinessProbeFn = (
  url: string,
  signal: AbortSignal
) => Promise<boolean>;

type Listener = (snapshot: FrontendBackendReadinessSnapshot) => void;

export class FrontendBackendUnavailableError extends Error {
  public readonly code = "BACKEND_UNAVAILABLE";

  constructor(message: string = BACKEND_UNAVAILABLE_MESSAGE) {
    super(message);
    this.name = "FrontendBackendUnavailableError";
    Object.setPrototypeOf(this, FrontendBackendUnavailableError.prototype);
  }
}

async function defaultProbe(url: string, signal: AbortSignal): Promise<boolean> {
  if (typeof fetch !== "function") {
    return true;
  }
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
    const data = (await response.json()) as { database?: unknown } | null;
    return data?.database === "connected";
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const defaultAssumeReady = process.env.NODE_ENV === "test";

let configuredBaseUrl = "";
let probeFn: FrontendReadinessProbeFn = defaultProbe;
let nowFn: () => number = () => Date.now();
let maxWaitMs = BACKEND_READINESS_MAX_WAIT_MS;
let probeTimeoutMs = BACKEND_READINESS_PROBE_TIMEOUT_MS;
let wakingThresholdMs = BACKEND_READINESS_WAKING_THRESHOLD_MS;
let initialRetryDelayMs = BACKEND_READINESS_INITIAL_RETRY_DELAY_MS;
let maxRetryDelayMs = BACKEND_READINESS_MAX_RETRY_DELAY_MS;
let idleTtlMs = BACKEND_READINESS_IDLE_TTL_MS;
let assumeReady = defaultAssumeReady;

let snapshot: FrontendBackendReadinessSnapshot = assumeReady
  ? { status: "ready", message: null, lastReadyAtMs: Date.now(), attempts: 0 }
  : { status: "idle", message: null, lastReadyAtMs: null, attempts: 0 };

let inFlightPromise: Promise<void> | null = null;
let wakingTimer: ReturnType<typeof setTimeout> | null = null;
let runGeneration = 0;
const listeners = new Set<Listener>();

function emit(next: FrontendBackendReadinessSnapshot): void {
  snapshot = next;
  listeners.forEach((listener) => {
    try {
      listener(next);
    } catch {
      // Ignore listener errors
    }
  });
}

function clearWakingTimer(): void {
  if (wakingTimer !== null) {
    clearTimeout(wakingTimer);
    wakingTimer = null;
  }
}

function resolveUrl(): string {
  const normalized = configuredBaseUrl.trim().replace(/\/+$/, "");
  return normalized
    ? `${normalized}${BACKEND_READINESS_PATH}`
    : BACKEND_READINESS_PATH;
}

export function configureFrontendBackendReadinessBaseUrl(baseUrl: string): void {
  configuredBaseUrl = baseUrl;
}

export function isFrontendBackendReadyFresh(): boolean {
  if (assumeReady) {
    return true;
  }
  if (snapshot.status !== "ready" || snapshot.lastReadyAtMs === null) {
    return false;
  }
  return nowFn() - snapshot.lastReadyAtMs < idleTtlMs;
}

export function markFrontendBackendActivity(): void {
  const now = nowFn();
  if (
    snapshot.status === "ready" &&
    snapshot.lastReadyAtMs !== null &&
    now - snapshot.lastReadyAtMs < 5_000
  ) {
    snapshot = { ...snapshot, lastReadyAtMs: now };
    return;
  }
  emit({ status: "ready", message: null, lastReadyAtMs: now, attempts: 0 });
}

export function markFrontendBackendPossiblySleeping(): void {
  if (assumeReady || inFlightPromise) {
    return;
  }
  if (snapshot.status === "idle" && snapshot.lastReadyAtMs === null) {
    return;
  }
  emit({ status: "idle", message: null, lastReadyAtMs: null, attempts: 0 });
}

export function ensureFrontendBackendReady(): Promise<void> {
  if (isFrontendBackendReadyFresh()) {
    return Promise.resolve();
  }
  if (inFlightPromise) {
    return inFlightPromise;
  }

  const generation = ++runGeneration;
  const startedAtMs = nowFn();
  const deadlineMs = startedAtMs + maxWaitMs;
  const url = resolveUrl();

  emit({
    status: "connecting",
    message: BACKEND_CONNECTING_MESSAGE,
    lastReadyAtMs: null,
    attempts: 0,
  });

  clearWakingTimer();
  wakingTimer = setTimeout(() => {
    if (runGeneration === generation && snapshot.status === "connecting") {
      emit({
        ...snapshot,
        status: "waking",
        message: BACKEND_WAKING_MESSAGE,
      });
    }
  }, wakingThresholdMs);

  const run = (async (): Promise<void> => {
    let attempts = 0;
    let retryDelayMs = initialRetryDelayMs;

    try {
      while (runGeneration === generation) {
        attempts += 1;
        const isWaking = nowFn() - startedAtMs >= wakingThresholdMs;
        emit({
          status: isWaking ? "waking" : "connecting",
          message: isWaking ? BACKEND_WAKING_MESSAGE : BACKEND_CONNECTING_MESSAGE,
          lastReadyAtMs: null,
          attempts,
        });

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
        let ready = false;
        try {
          ready = await probeFn(url, controller.signal);
        } catch {
          ready = false;
        } finally {
          clearTimeout(timer);
        }

        if (runGeneration !== generation) {
          return;
        }

        if (ready) {
          emit({
            status: "ready",
            message: null,
            lastReadyAtMs: nowFn(),
            attempts: 0,
          });
          return;
        }

        const remaining = deadlineMs - nowFn();
        if (remaining <= 0) {
          emit({
            status: "unavailable",
            message: BACKEND_UNAVAILABLE_MESSAGE,
            lastReadyAtMs: null,
            attempts,
          });
          throw new FrontendBackendUnavailableError(BACKEND_UNAVAILABLE_MESSAGE);
        }

        await sleep(Math.min(retryDelayMs, remaining));
        retryDelayMs = Math.min(maxRetryDelayMs, Math.round(retryDelayMs * 1.5));
      }
    } finally {
      clearWakingTimer();
      if (runGeneration === generation) {
        inFlightPromise = null;
      }
    }
  })();

  inFlightPromise = run;
  return run;
}

export function getFrontendBackendReadinessSnapshot(): FrontendBackendReadinessSnapshot {
  return snapshot;
}

export function subscribeFrontendBackendReadiness(
  listener: Listener
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useFrontendBackendReadiness(): FrontendBackendReadinessSnapshot {
  const [current, setCurrent] = useState<FrontendBackendReadinessSnapshot>(() =>
    getFrontendBackendReadinessSnapshot()
  );

  useEffect(() => {
    setCurrent(getFrontendBackendReadinessSnapshot());
    return subscribeFrontendBackendReadiness(setCurrent);
  }, []);

  return current;
}

export function resetFrontendBackendReadinessForTesting(options?: {
  assumeReady?: boolean;
  probeFn?: FrontendReadinessProbeFn;
  nowFn?: () => number;
  maxWaitMs?: number;
  probeTimeoutMs?: number;
  wakingThresholdMs?: number;
  initialRetryDelayMs?: number;
  maxRetryDelayMs?: number;
  idleTtlMs?: number;
}): void {
  runGeneration += 1;
  clearWakingTimer();
  inFlightPromise = null;
  probeFn = options?.probeFn ?? defaultProbe;
  nowFn = options?.nowFn ?? (() => Date.now());
  maxWaitMs = options?.maxWaitMs ?? BACKEND_READINESS_MAX_WAIT_MS;
  probeTimeoutMs = options?.probeTimeoutMs ?? BACKEND_READINESS_PROBE_TIMEOUT_MS;
  wakingThresholdMs =
    options?.wakingThresholdMs ?? BACKEND_READINESS_WAKING_THRESHOLD_MS;
  initialRetryDelayMs =
    options?.initialRetryDelayMs ?? BACKEND_READINESS_INITIAL_RETRY_DELAY_MS;
  maxRetryDelayMs = options?.maxRetryDelayMs ?? BACKEND_READINESS_MAX_RETRY_DELAY_MS;
  idleTtlMs = options?.idleTtlMs ?? BACKEND_READINESS_IDLE_TTL_MS;
  assumeReady =
    options?.assumeReady !== undefined ? options.assumeReady : defaultAssumeReady;
  emit(
    assumeReady
      ? { status: "ready", message: null, lastReadyAtMs: nowFn(), attempts: 0 }
      : { status: "idle", message: null, lastReadyAtMs: null, attempts: 0 }
  );
}
