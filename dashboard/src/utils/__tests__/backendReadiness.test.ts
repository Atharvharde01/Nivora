import {
  BACKEND_CONNECTING_MESSAGE,
  BACKEND_UNAVAILABLE_MESSAGE,
  BACKEND_WAKING_MESSAGE,
  BackendReadinessController,
  BackendUnavailableError,
  defaultReadinessProbe,
  isBackendUnavailableError,
} from "../backendReadiness";

async function advanceAndFlush(ms: number, ticks = 8): Promise<void> {
  jest.advanceTimersByTime(ms);
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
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
});
