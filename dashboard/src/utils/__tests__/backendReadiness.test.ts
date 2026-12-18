import { apiClient } from "../../api/client";
import {
  BACKEND_CONNECTING_MESSAGE,
  BACKEND_UNAVAILABLE_MESSAGE,
  BACKEND_WAKING_MESSAGE,
  backendReadiness,
  BackendReadinessController,
  BackendUnavailableError,
  defaultReadinessProbe,
  isBackendUnavailableError,
  resetBackendReadinessForTesting,
} from "../backendReadiness";

async function advanceAndFlush(ms: number, ticks = 8): Promise<void> {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

async function flushMicrotasks(ticks = 12): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

function trackAbortSignalListeners() {
  const active = new Map<EventTarget, Set<EventListenerOrEventListenerObject>>();
  const origAdd = AbortSignal.prototype.addEventListener;
  const origRemove = AbortSignal.prototype.removeEventListener;

  AbortSignal.prototype.addEventListener = function (
    this: AbortSignal,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions
  ) {
    if (type === "abort" && listener) {
      let set = active.get(this);
      if (!set) {
        set = new Set();
        active.set(this, set);
      }
      set.add(listener);
    }
    return origAdd.call(this, type, listener, options);
  };

  AbortSignal.prototype.removeEventListener = function (
    this: AbortSignal,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions
  ) {
    if (type === "abort" && listener) {
      const set = active.get(this);
      if (set) {
        set.delete(listener);
        if (set.size === 0) {
          active.delete(this);
        }
      }
    }
    return origRemove.call(this, type, listener, options);
  };

  return {
    activeCountFor(target: EventTarget): number {
      return active.get(target)?.size ?? 0;
    },
    totalActiveCount(): number {
      let total = 0;
      active.forEach((set) => {
        total += set.size;
      });
      return total;
    },
    restore(): void {
      AbortSignal.prototype.addEventListener = origAdd;
      AbortSignal.prototype.removeEventListener = origRemove;
    },
  };
}

describe("BackendReadinessController", () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test("coalesces 20 concurrent callers into one single-flight probe loop and escalates connecting -> waking -> ready", async () => {
    let now = 1_000_000;
    let probeCalls = 0;
    const seenMessages: Array<string | null> = [];

    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      nowFn: () => now,
      maxWaitMs: 90_000,
      probeTimeoutMs: 5_000,
      wakingThresholdMs: 5_000,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 5_000,
      assumeReadyByDefault: false,
      probeFn: async (url) => {
        expect(url).toBe("/health/ready");
        probeCalls += 1;
        // Succeed on the 4th probe (~7s elapsed: 0s -> 2s -> 5s -> 9.5s)
        return probeCalls >= 4;
      },
    });

    const unsubscribe = controller.subscribe((snap) => {
      if (snap.message !== seenMessages[seenMessages.length - 1]) {
        seenMessages.push(snap.message);
      }
    });

    // Launch 20 concurrent waiters simultaneously
    const waiters = Array.from({ length: 20 }, () => controller.ensureReady());

    // Attempt 1 runs immediately (0ms) -> connecting
    await advanceAndFlush(0);
    expect(probeCalls).toBe(1);
    expect(controller.getSnapshot().status).toBe("connecting");
    expect(controller.getSnapshot().message).toBe(BACKEND_CONNECTING_MESSAGE);

    // Advance 2s -> attempt 2
    now += 2_000;
    await advanceAndFlush(2_000);
    expect(probeCalls).toBe(2);
    expect(controller.getSnapshot().status).toBe("connecting");

    // Advance 3s (total 5s) -> waking threshold fires & attempt 3 runs
    now += 3_000;
    await advanceAndFlush(3_000);
    expect(probeCalls).toBe(3);
    expect(controller.getSnapshot().status).toBe("waking");
    expect(controller.getSnapshot().message).toBe(BACKEND_WAKING_MESSAGE);

    // Advance 4.5s -> attempt 4 succeeds and resolves all 20 callers
    now += 4_500;
    await advanceAndFlush(4_500);

    await expect(Promise.all(waiters)).resolves.toHaveLength(20);
    expect(probeCalls).toBe(4);
    expect(controller.getSnapshot().status).toBe("ready");
    expect(controller.getSnapshot().message).toBeNull();
    expect(seenMessages).toContain(BACKEND_CONNECTING_MESSAGE);
    expect(seenMessages).toContain(BACKEND_WAKING_MESSAGE);

    // Subsequent call within idle TTL returns immediately with zero new probes
    await controller.ensureReady();
    expect(probeCalls).toBe(4);

    // After 12-minute idle TTL expires, a new probe is triggered
    now += 12 * 60 * 1000 + 1;
    await controller.ensureReady();
    expect(probeCalls).toBe(5);

    // markPossiblySleeping invalidates readiness immediately
    controller.markPossiblySleeping();
    expect(controller.isRecentlyReady()).toBe(false);
    await controller.ensureReady();
    expect(probeCalls).toBe(6);

    unsubscribe();
  });

  test("rejects with BackendUnavailableError after exhausting 90s wake-up budget", async () => {
    let now = 2_000_000;
    let probeCalls = 0;

    const controller = new BackendReadinessController({
      getBaseUrl: () => "http://localhost:5000",
      nowFn: () => now,
      maxWaitMs: 90_000,
      probeTimeoutMs: 10_000,
      wakingThresholdMs: 5_000,
      initialRetryDelayMs: 5_000,
      maxRetryDelayMs: 5_000,
      assumeReadyByDefault: false,
      probeFn: async () => {
        probeCalls += 1;
        return false;
      },
    });

    const waitPromise = controller.ensureReady();
    let caughtError: unknown;
    waitPromise.catch((err) => {
      caughtError = err;
    });

    for (let step = 0; step < 20; step += 1) {
      now += 5_000;
      await advanceAndFlush(5_000);
    }

    await expect(waitPromise).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(isBackendUnavailableError(caughtError)).toBe(true);
    expect((caughtError as Error).message).toBe(BACKEND_UNAVAILABLE_MESSAGE);
    expect(controller.getSnapshot().status).toBe("unavailable");
    expect(probeCalls).toBeGreaterThanOrEqual(15);
    expect(probeCalls).toBeLessThanOrEqual(20);
  });

  test("supports per-waiter AbortSignal without canceling shared probe until the last waiter aborts", async () => {
    let probeSignal: AbortSignal | null = null as AbortSignal | null;
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      maxWaitMs: 30_000,
      probeTimeoutMs: 10_000,
      assumeReadyByDefault: false,
      probeFn: async (_url, signal) => {
        probeSignal = signal;
        return new Promise<boolean>((resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
          setTimeout(() => resolve(true), 1_000);
        });
      },
    });

    const abortA = new AbortController();
    const abortB = new AbortController();

    const pA = controller.ensureReady({ signal: abortA.signal });
    const pB = controller.ensureReady({ signal: abortB.signal });

    abortA.abort();
    await expect(pA).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(probeSignal?.aborted).toBe(false);

    abortB.abort();
    await expect(pB).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(probeSignal?.aborted).toBe(true);
  });

  test("defaultReadinessProbe requires both HTTP 200 and database === 'connected'", async () => {
    const originalFetch = global.fetch;
    try {
      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({
          status: 503,
          json: async () => ({ status: "ERROR", database: "disconnected" }),
        })
        .mockResolvedValueOnce({
          status: 200,
          json: async () => ({ status: "OK", database: "disconnected" }),
        })
        .mockResolvedValueOnce({
          status: 200,
          json: async () => ({ status: "OK", database: "connected" }),
        });
      global.fetch = fetchMock as unknown as typeof fetch;

      const signal = new AbortController().signal;
      await expect(defaultReadinessProbe("/health/ready", signal)).resolves.toBe(false);
      await expect(defaultReadinessProbe("/health/ready", signal)).resolves.toBe(false);
      await expect(defaultReadinessProbe("/health/ready", signal)).resolves.toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "/health/ready",
        expect.objectContaining({ method: "GET", cache: "no-store", credentials: "omit" })
      );
    } finally {
      global.fetch = originalFetch;
    }
  });

  test("rejects immediately without calling probeFn when caller signal is aborted before start", async () => {
    const probeFn = jest.fn(async () => true);
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      assumeReadyByDefault: false,
      probeFn,
    });

    const preAborted = new AbortController();
    preAborted.abort();

    await expect(
      controller.ensureReady({ signal: preAborted.signal })
    ).rejects.toMatchObject({ name: "CanceledError", code: "ERR_CANCELED" });
    expect(probeFn).not.toHaveBeenCalled();
    expect(controller.getSnapshot().status).toBe("idle");
  });

  test("aborts cleanly during an active pending probe and while sleeping between retries", async () => {
    let probeSignal: AbortSignal | null = null as AbortSignal | null;
    const pendingController = new BackendReadinessController({
      getBaseUrl: () => "",
      maxWaitMs: 30_000,
      probeTimeoutMs: 10_000,
      assumeReadyByDefault: false,
      probeFn: (_url, signal) => {
        probeSignal = signal;
        return new Promise<boolean>((_resolve, reject) => {
          const onAbort = () => {
            signal.removeEventListener("abort", onAbort);
            reject(new Error("aborted"));
          };
          signal.addEventListener("abort", onAbort, { once: true });
        });
      },
    });

    const caller1 = new AbortController();
    const p1 = pendingController.ensureReady({ signal: caller1.signal });
    await advanceAndFlush(0);
    expect(pendingController.getSnapshot().status).toBe("connecting");
    caller1.abort();
    await expect(p1).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(probeSignal?.aborted).toBe(true);
    expect(pendingController.getSnapshot().status).toBe("idle");

    let sleepProbeCalls = 0;
    const sleepController = new BackendReadinessController({
      getBaseUrl: () => "",
      maxWaitMs: 30_000,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 2_000,
      assumeReadyByDefault: false,
      probeFn: async () => {
        sleepProbeCalls += 1;
        return false;
      },
    });

    const caller2 = new AbortController();
    const p2 = sleepController.ensureReady({ signal: caller2.signal });
    await advanceAndFlush(0);
    expect(sleepProbeCalls).toBe(1);
    expect(sleepController.getSnapshot().status).toBe("connecting");

    caller2.abort();
    await expect(p2).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(sleepController.getSnapshot().status).toBe("idle");

    // Advancing past the old retry timer must not launch another probe
    await advanceAndFlush(10_000);
    expect(sleepProbeCalls).toBe(1);
  });

  test("lets a continuing waiter succeed when a sibling waiter aborts, then cancels probe when all waiters abort", async () => {
    let resolveProbe!: (value: boolean) => void;
    let probeCalls = 0;
    let probeSignal: AbortSignal | null = null as AbortSignal | null;
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      maxWaitMs: 30_000,
      probeTimeoutMs: 10_000,
      assumeReadyByDefault: false,
      probeFn: (_url, signal) => {
        probeCalls += 1;
        probeSignal = signal;
        return new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        });
      },
    });

    const abortA = new AbortController();
    const abortB = new AbortController();
    const pA = controller.ensureReady({ signal: abortA.signal });
    const pB = controller.ensureReady({ signal: abortB.signal });

    abortA.abort();
    await expect(pA).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(probeSignal?.aborted).toBe(false);
    expect(controller.getSnapshot().status).toBe("connecting");

    resolveProbe(true);
    await expect(pB).resolves.toBeUndefined();
    expect(probeCalls).toBe(1);
    expect(controller.getSnapshot().status).toBe("ready");

    // Next cycle: all waiters abort -> probe aborted & controller returns to idle
    controller.markPossiblySleeping();
    const abortC = new AbortController();
    const abortD = new AbortController();
    const pC = controller.ensureReady({ signal: abortC.signal });
    const pD = controller.ensureReady({ signal: abortD.signal });
    abortC.abort();
    abortD.abort();
    await expect(pC).rejects.toMatchObject({ code: "ERR_CANCELED" });
    await expect(pD).rejects.toMatchObject({ code: "ERR_CANCELED" });
    expect(probeSignal?.aborted).toBe(true);
    expect(controller.getSnapshot().status).toBe("idle");
  });

  test("handles controller reset during active probe and retry sleep without stale-state overwrites or waking-timer leaks", async () => {
    let now = 100_000;
    let resolveStaleProbe!: (value: boolean) => void;
    let staleSignal: AbortSignal | null = null as AbortSignal | null;
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      nowFn: () => now,
      wakingThresholdMs: 5_000,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 2_000,
      maxWaitMs: 30_000,
      assumeReadyByDefault: false,
      probeFn: (_url, signal) => {
        staleSignal = signal;
        return new Promise<boolean>((resolve) => {
          resolveStaleProbe = resolve;
        });
      },
    });

    let staleResolved = false;
    let staleRejected = false;
    const caller = new AbortController();
    controller
      .ensureReady({ signal: caller.signal })
      .then(
        () => {
          staleResolved = true;
        },
        () => {
          staleRejected = true;
        }
      );

    await advanceAndFlush(0);
    expect(controller.getSnapshot().status).toBe("connecting");

    // Reset mid-probe and immediately start a fresh run with a new probeFn
    let resolveFreshProbe!: (value: boolean) => void;
    controller.reset({
      assumeReady: false,
      nowFn: () => now,
      wakingThresholdMs: 5_000,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 2_000,
      maxWaitMs: 30_000,
      probeFn: () =>
        new Promise<boolean>((resolve) => {
          resolveFreshProbe = resolve;
        }),
    });

    expect(staleSignal?.aborted).toBe(true);
    expect(controller.getSnapshot().status).toBe("idle");

    const freshPromise = controller.ensureReady();
    await advanceAndFlush(0);
    expect(controller.getSnapshot().status).toBe("connecting");

    // Stale probe resolving `true` afterwards must NOT overwrite the fresh connecting state
    // or clear the fresh run's waking timer
    resolveStaleProbe(true);
    await advanceAndFlush(0);
    expect(controller.getSnapshot().status).toBe("connecting");
    expect(staleResolved).toBe(false);
    expect(staleRejected).toBe(false);

    // Fresh run's waking timer still fires on schedule
    now += 5_000;
    await advanceAndFlush(5_000);
    expect(controller.getSnapshot().status).toBe("waking");
    expect(controller.getSnapshot().message).toBe(BACKEND_WAKING_MESSAGE);

    // Fresh probe succeeds
    resolveFreshProbe(true);
    await expect(freshPromise).resolves.toBeUndefined();
    expect(controller.getSnapshot().status).toBe("ready");

    // Aborting the old detached caller signal later produces no rejection
    caller.abort();
    await flushMicrotasks();
    expect(staleResolved).toBe(false);
    expect(staleRejected).toBe(false);

    // Reset while sleeping between retries
    let sleepCalls = 0;
    controller.reset({
      assumeReady: false,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 2_000,
      probeFn: async () => {
        sleepCalls += 1;
        return false;
      },
    });
    void controller.ensureReady();
    await advanceAndFlush(0);
    expect(sleepCalls).toBe(1);
    controller.reset({ assumeReady: true });
    expect(controller.getSnapshot().status).toBe("ready");
    await advanceAndFlush(10_000);
    expect(sleepCalls).toBe(1);
  });

  test("handles repeated controller resets idempotently with and without active probes", async () => {
    let calls = 0;
    const probeFn = async () => {
      calls += 1;
      return false;
    };
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      assumeReadyByDefault: true,
      probeFn,
    });

    controller.reset();
    controller.reset({ assumeReady: false, probeFn });
    void controller.ensureReady();
    await advanceAndFlush(0);
    controller.reset({ assumeReady: false, probeFn });
    void controller.ensureReady();
    await advanceAndFlush(0);
    controller.reset();
    controller.reset();

    expect(calls).toBe(2);
    expect(controller.getSnapshot().status).toBe("ready");
    await advanceAndFlush(15_000);
    expect(calls).toBe(2);
  });

  test("succeeds on a new readiness request after both caller abort and controller reset", async () => {
    let allowReady = false;
    let calls = 0;
    const controller = new BackendReadinessController({
      getBaseUrl: () => "",
      assumeReadyByDefault: false,
      initialRetryDelayMs: 2_000,
      maxRetryDelayMs: 2_000,
      probeFn: async () => {
        calls += 1;
        return allowReady;
      },
    });

    const abort1 = new AbortController();
    const first = controller.ensureReady({ signal: abort1.signal });
    await advanceAndFlush(0);
    abort1.abort();
    await expect(first).rejects.toMatchObject({ code: "ERR_CANCELED" });

    allowReady = true;
    await expect(controller.ensureReady()).resolves.toBeUndefined();
    expect(controller.getSnapshot().status).toBe("ready");
    expect(calls).toBe(2);

    allowReady = false;
    controller.reset({ assumeReady: false });
    void controller.ensureReady();
    await advanceAndFlush(0);
    controller.reset({ assumeReady: false });

    allowReady = true;
    await expect(controller.ensureReady()).resolves.toBeUndefined();
    expect(controller.getSnapshot().status).toBe("ready");
    expect(calls).toBe(4);
  });

  test("emits zero unhandled promise rejections after reset cleanup under real timers", async () => {
    jest.useRealTimers();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);

    try {
      // Unawaited ensureReady (with and without AbortSignal) while sleeping between retries
      resetBackendReadinessForTesting({
        assumeReady: false,
        initialRetryDelayMs: 5_000,
        maxRetryDelayMs: 5_000,
        wakingThresholdMs: 5_000,
        probeFn: async () => false,
      });

      const caller = new AbortController();
      void backendReadiness.ensureReady();
      void backendReadiness.ensureReady({ signal: caller.signal });
      await flushMicrotasks();

      resetBackendReadinessForTesting();
      await flushMicrotasks();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(unhandled).toHaveLength(0);
      expect(backendReadiness.getSnapshot().status).toBe("ready");
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
      resetBackendReadinessForTesting();
    }
  });

  test("does not leak AbortSignal event listeners on resolve, unavailable, caller abort, or reset", async () => {
    const tracker = trackAbortSignalListeners();
    try {
      // 1. Resolve path
      let now = 0;
      const controller = new BackendReadinessController({
        getBaseUrl: () => "",
        nowFn: () => now,
        maxWaitMs: 6_000,
        initialRetryDelayMs: 2_000,
        maxRetryDelayMs: 2_000,
        wakingThresholdMs: 4_000,
        assumeReadyByDefault: false,
        probeFn: async () => true,
      });
      const sigResolve = new AbortController();
      await controller.ensureReady({ signal: sigResolve.signal });
      await advanceAndFlush(0);
      expect(tracker.activeCountFor(sigResolve.signal)).toBe(0);
      expect(tracker.totalActiveCount()).toBe(0);

      // 2. Caller abort while pending
      controller.reset({
        assumeReady: false,
        nowFn: () => now,
        probeFn: (_url, signal) =>
          new Promise<boolean>((_resolve, reject) => {
            const onAbort = () => {
              signal.removeEventListener("abort", onAbort);
              reject(new Error("aborted"));
            };
            signal.addEventListener("abort", onAbort, { once: true });
          }),
      });
      const sigAbort = new AbortController();
      const abortedPromise = controller.ensureReady({ signal: sigAbort.signal });
      await advanceAndFlush(0);
      sigAbort.abort();
      await expect(abortedPromise).rejects.toMatchObject({ code: "ERR_CANCELED" });
      await advanceAndFlush(0);
      expect(tracker.activeCountFor(sigAbort.signal)).toBe(0);
      expect(tracker.totalActiveCount()).toBe(0);

      // 3. Reset while sleeping between retries
      controller.reset({
        assumeReady: false,
        nowFn: () => now,
        initialRetryDelayMs: 2_000,
        maxRetryDelayMs: 2_000,
        probeFn: async () => false,
      });
      const sigReset = new AbortController();
      void controller.ensureReady({ signal: sigReset.signal });
      await advanceAndFlush(0);
      expect(tracker.totalActiveCount()).toBeGreaterThan(0);
      controller.reset();
      await advanceAndFlush(0);
      expect(tracker.activeCountFor(sigReset.signal)).toBe(0);
      expect(tracker.totalActiveCount()).toBe(0);

      // 4. Budget exhausted (unavailable)
      now = 0;
      controller.reset({
        assumeReady: false,
        nowFn: () => now,
        maxWaitMs: 4_000,
        initialRetryDelayMs: 2_000,
        maxRetryDelayMs: 2_000,
        probeFn: async () => false,
      });
      const sigUnavailable = new AbortController();
      const unavailablePromise = controller.ensureReady({
        signal: sigUnavailable.signal,
      });
      unavailablePromise.catch(() => {});
      for (let i = 0; i < 4; i += 1) {
        now += 2_000;
        await advanceAndFlush(2_000);
      }
      await expect(unavailablePromise).rejects.toBeInstanceOf(
        BackendUnavailableError
      );
      expect(tracker.activeCountFor(sigUnavailable.signal)).toBe(0);
      expect(tracker.totalActiveCount()).toBe(0);
    } finally {
      tracker.restore();
    }
  });

  test("isolates default test fetch and apiClient to mock /health/ready and reject unmocked URLs without hitting the network", async () => {
    const signal = new AbortController().signal;
    await expect(defaultReadinessProbe("/health/ready", signal)).resolves.toBe(
      true
    );
    await expect(
      defaultReadinessProbe("http://localhost:5000/health/ready", signal)
    ).resolves.toBe(true);
    await expect(
      global.fetch("http://localhost:5000/api/v1/unmocked-endpoint")
    ).rejects.toThrow(/Unmocked fetch request in test/);

    const readyRes = await apiClient.get("/health/ready");
    expect(readyRes.status).toBe(200);
    expect(readyRes.data).toMatchObject({ database: "connected" });

    // Genuine 401 auth failure stays rejected (never converted to success)
    await expect(apiClient.get("/auth/csrf")).rejects.toMatchObject({
      response: { status: 401 },
    });

    await expect(
      apiClient.get("/api/v1/unmocked-endpoint")
    ).rejects.toMatchObject({
      code: "ERR_NETWORK",
    });
  });
});
