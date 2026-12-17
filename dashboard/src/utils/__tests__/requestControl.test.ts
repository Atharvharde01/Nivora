import {
  buildDedupKey,
  computeBackoffDelayMs,
  extractHttpRetryInfo,
  inFlightGetDeduplicator,
  isAbortError,
  parseRetryAfterHeader,
  rateLimitCooldowns,
  resetInFlightGetCacheForTesting,
  resetRateLimitCooldownsForTesting,
} from "../requestControl";

describe("requestControl utilities", () => {
  beforeEach(() => {
    resetInFlightGetCacheForTesting();
    resetRateLimitCooldownsForTesting();
  });

  test("parseRetryAfterHeader handles delta-seconds and HTTP-date values", () => {
    const now = Date.parse("2026-12-08T10:00:00.000Z");
    expect(parseRetryAfterHeader("12", now)).toBe(12000);
    expect(parseRetryAfterHeader(5, now)).toBe(5000);
    expect(parseRetryAfterHeader("Tue, 08 Dec 2026 10:00:30 GMT", now)).toBe(30000);
    expect(parseRetryAfterHeader("", now)).toBeNull();
    expect(parseRetryAfterHeader("invalid", now)).toBeNull();
  });

  test("extractHttpRetryInfo reads 429 status, Retry-After header, and JSON fallback", () => {
    const errWithHeader = {
      response: {
        status: 429,
        headers: { "retry-after": "18" },
        data: {
          error: {
            code: "RATE_LIMIT_EXCEEDED",
            message: "Market data rate limit exceeded.",
            retryAfterSeconds: 45,
          },
        },
      },
    };
    const info = extractHttpRetryInfo(errWithHeader);
    expect(info.isRateLimited).toBe(true);
    expect(info.isServerError).toBe(false);
    expect(info.retryAfterMs).toBe(18000);
    expect(info.message).toBe("Market data rate limit exceeded.");

    const errWithBodyOnly = {
      response: {
        status: 429,
        headers: {},
        data: { error: { retryAfterSeconds: 25, message: "Slow down." } },
      },
    };
    const bodyInfo = extractHttpRetryInfo(errWithBodyOnly);
    expect(bodyInfo.retryAfterMs).toBe(25000);
    expect(bodyInfo.message).toBe("Slow down.");
  });

  test("computeBackoffDelayMs strictly respects Retry-After and bounds exponential backoff", () => {
    // Server Retry-After is respected directly
    expect(
      computeBackoffDelayMs(1, { retryAfterMs: 22000, baseDelayMs: 2000, maxDelayMs: 15000 })
    ).toBe(22000);

    // Bounded exponential backoff with deterministic jitter
    const attempt1 = computeBackoffDelayMs(1, {
      baseDelayMs: 2000,
      maxDelayMs: 30000,
      jitterRatio: 0.2,
      randomFn: () => 0.5,
    });
    const attempt2 = computeBackoffDelayMs(2, {
      baseDelayMs: 2000,
      maxDelayMs: 30000,
      jitterRatio: 0.2,
      randomFn: () => 0.5,
    });
    const attempt10 = computeBackoffDelayMs(10, {
      baseDelayMs: 2000,
      maxDelayMs: 30000,
      jitterRatio: 0.2,
      randomFn: () => 1,
    });
    expect(attempt1).toBeGreaterThanOrEqual(2000);
    expect(attempt1).toBeLessThanOrEqual(2400);
    expect(attempt2).toBeGreaterThan(attempt1);
    expect(attempt10).toBeLessThanOrEqual(30000);
  });

  test("inFlightGetDeduplicator coalesces concurrent identical GETs and isolates tokens", async () => {
    let calls = 0;
    let resolveFirst!: (v: string) => void;
    const fetcherA = () => {
      calls += 1;
      return new Promise<string>((resolve) => {
        resolveFirst = resolve;
      });
    };

    const keyA = buildDedupKey("token-user-a", "/api/v1/orders", { limit: 50 });
    const keyB = buildDedupKey("token-user-b", "/api/v1/orders", { limit: 50 });
    expect(keyA).not.toBe(keyB);

    const p1 = inFlightGetDeduplicator.run(keyA, fetcherA);
    const p2 = inFlightGetDeduplicator.run(keyA, fetcherA);
    expect(calls).toBe(1);

    resolveFirst("orders-a");
    await expect(Promise.all([p1, p2])).resolves.toEqual(["orders-a", "orders-a"]);

    // Subsequent call after settlement initiates a fresh request
    const p3 = inFlightGetDeduplicator.run(keyA, async () => {
      calls += 1;
      return "orders-a-2";
    });
    await expect(p3).resolves.toBe("orders-a-2");
    expect(calls).toBe(2);
  });

  test("inFlightGetDeduplicator only aborts underlying call when all waiters abort", async () => {
    let underlyingAborted = false;
    let resolveCall!: (v: string) => void;

    const c1 = new AbortController();
    const c2 = new AbortController();
    const key = buildDedupKey("tok", "/api/v1/market/indices");

    const p1 = inFlightGetDeduplicator.run(
      key,
      (signal) =>
        new Promise<string>((resolve) => {
          signal.addEventListener("abort", () => {
            underlyingAborted = true;
          });
          resolveCall = resolve;
        }),
      c1.signal
    );

    const p2 = inFlightGetDeduplicator.run(
      key,
      () => Promise.resolve("should-not-run"),
      c2.signal
    );

    // Abort waiter 1 only: waiter 2 must keep the underlying request alive
    c1.abort();
    let caughtErr: unknown = null;
    try {
      await p1;
    } catch (e) {
      caughtErr = e;
    }
    expect(isAbortError(caughtErr)).toBe(true);
    expect(underlyingAborted).toBe(false);

    resolveCall("ok");
    await expect(p2).resolves.toBe("ok");
  });

  test("rateLimitCooldowns tracks remaining time and clears cleanly", () => {
    const now = 1_000_000;
    rateLimitCooldowns.setCooldown("market:indices", 15000, now);
    expect(rateLimitCooldowns.isBlocked("market:indices", now + 5000)).toBe(true);
    expect(rateLimitCooldowns.getRemainingMs("market:indices", now + 5000)).toBe(10000);
    expect(rateLimitCooldowns.isBlocked("market:indices", now + 15001)).toBe(false);
  });
});
