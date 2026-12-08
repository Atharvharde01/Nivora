import { describe, it } from "node:test";
import assert from "node:assert/strict";
import zlib from "node:zlib";
import http from "node:http";
import express from "express";
import { Types } from "mongoose";
import {
  acceptsGzipEncoding,
  responseCompressionMiddleware,
} from "../../shared/security/compression.middleware";
import { InstrumentQuoteService } from "../../modules/instruments/instrument-quote.service";
import { MarketSimulationEngine } from "../../modules/market-simulation/market-simulation.engine";
import { MarketSimulationService } from "../../modules/market-simulation/market-simulation.service";
import { MarketSimulationScheduler } from "../../modules/market-simulation/market-simulation.scheduler";
import { MarketSimulationError } from "../../modules/market-simulation/market-simulation.types";

async function startTempServer(app: express.Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return await new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

function rawGet(
  url: string,
  headers: Record<string, string> = {}
): Promise<{
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
      res.on("end", () =>
        resolve({
          statusCode: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks),
        })
      );
    });
    req.on("error", reject);
  });
}

describe("Phase 6.4 — Performance, Compression, Quote Validation & Scheduler Safety", () => {
  it("parses Accept-Encoding gzip directives accurately including q=0 opt-outs", () => {
    assert.equal(acceptsGzipEncoding("gzip, deflate, br"), true);
    assert.equal(acceptsGzipEncoding("deflate, gzip;q=0.8"), true);
    assert.equal(acceptsGzipEncoding("x-gzip"), true);
    assert.equal(acceptsGzipEncoding("gzip;q=0"), false);
    assert.equal(acceptsGzipEncoding("br, deflate"), false);
    assert.equal(acceptsGzipEncoding(undefined), false);
  });

  it("compresses JSON responses >= 1 KB, sets Vary header, skips small payloads and /auth routes", async () => {
    const app = express();
    app.use(responseCompressionMiddleware({ thresholdBytes: 512 }));

    const largeItems = Array.from({ length: 40 }, (_, i) => ({
      symbol: `SYM${i}`,
      name: `Simulated Equity Instrument ${i}`,
      lastPricePaise: 125000 + i * 50,
    }));

    app.get("/api/v1/market/large", (_req, res) => {
      res.status(200).json({ success: true, data: { items: largeItems } });
    });

    app.get("/api/v1/market/small", (_req, res) => {
      res.status(200).json({ success: true, data: { ok: true } });
    });

    app.get("/auth/session-check", (_req, res) => {
      res.status(200).json({ success: true, data: { items: largeItems } });
    });

    const { baseUrl, close } = await startTempServer(app);
    try {
      // 1. Large JSON response with gzip accepted -> compressed & strictly smaller
      const gzRes = await rawGet(`${baseUrl}/api/v1/market/large`, {
        "Accept-Encoding": "gzip, deflate",
      });
      assert.equal(gzRes.statusCode, 200);
      assert.equal(gzRes.headers["content-encoding"], "gzip");
      assert.ok(
        String(gzRes.headers["vary"] ?? "").toLowerCase().includes("accept-encoding"),
        "Vary header must include Accept-Encoding"
      );
      const decompressed = JSON.parse(zlib.gunzipSync(gzRes.body).toString("utf8"));
      assert.equal(decompressed.data.items.length, 40);
      assert.ok(gzRes.body.byteLength < 1024, "Expected >70% gzip size reduction on repeated JSON");

      // 2. Large JSON response when client opts out (gzip;q=0) -> uncompressed
      const plainRes = await rawGet(`${baseUrl}/api/v1/market/large`, {
        "Accept-Encoding": "gzip;q=0",
      });
      assert.equal(plainRes.statusCode, 200);
      assert.equal(plainRes.headers["content-encoding"], undefined);
      assert.ok(plainRes.body.byteLength > gzRes.body.byteLength);

      // 3. Small payload (< threshold) -> uncompressed
      const smallRes = await rawGet(`${baseUrl}/api/v1/market/small`, {
        "Accept-Encoding": "gzip",
      });
      assert.equal(smallRes.statusCode, 200);
      assert.equal(smallRes.headers["content-encoding"], undefined);

      // 4. /auth routes -> NEVER compressed (BREACH defense-in-depth)
      const authRes = await rawGet(`${baseUrl}/auth/session-check`, {
        "Accept-Encoding": "gzip",
      });
      assert.equal(authRes.statusCode, 200);
      assert.equal(authRes.headers["content-encoding"], undefined);
    } finally {
      await close();
    }
  });

  it("validates instrument quote records inline without issuing redundant repository lookups", () => {
    let repoCalls = 0;
    const fixedNow = new Date("2026-12-08T10:00:05.000Z");
    const quoteService = new InstrumentQuoteService({
      nowProvider: () => fixedNow,
      defaultMaxQuoteAgeMs: 60_000,
      repository: {
        findById: async () => {
          repoCalls += 1;
          return null;
        },
        findByIds: async () => {
          repoCalls += 1;
          return [];
        },
      },
    });

    const id = new Types.ObjectId();
    const snapshot = quoteService.validateQuoteRecord(
      {
        _id: id,
        symbol: "INFY",
        exchange: "NSE",
        isTradable: true,
        lastPricePaise: 160000,
        bidPricePaise: 159950,
        askPricePaise: 160050,
        previousClosePaise: 158500,
        priceUpdatedAt: new Date("2026-12-08T10:00:00.000Z"),
      },
      { requireFresh: true, requireTradable: true }
    );

    assert.equal(repoCalls, 0);
    assert.equal(snapshot.symbol, "INFY");
    assert.equal(snapshot.lastPricePaise, 160000);
    assert.equal(snapshot.isStale, false);
    assert.equal(snapshot.quoteAgeMs, 5000);
  });

  it("prevents duplicate MarketSimulationScheduler instances in the same process and releases lock on stop()", async () => {
    const mockRepo = {
      findAllInstruments: async () => [
        {
          _id: new Types.ObjectId(),
          symbol: "RELIANCE",
          name: "Reliance Industries",
          exchange: "NSE" as const,
          isTradable: true,
          lastPricePaise: 250000,
          bidPricePaise: 249900,
          askPricePaise: 250100,
          previousClosePaise: 249000,
          isStarterWatchlist: true,
          priceUpdatedAt: new Date(),
        },
      ],
      applyBulkQuoteUpdates: async (updates: readonly unknown[]) => ({
        matchedCount: updates.length,
        modifiedCount: updates.length,
      }),
    };

    const serviceA = new MarketSimulationService({
      engine: new MarketSimulationEngine(),
      repository: mockRepo,
      runInTransaction: async (fn) => fn(undefined),
    });
    const serviceB = new MarketSimulationService({
      engine: new MarketSimulationEngine(),
      repository: mockRepo,
      runInTransaction: async (fn) => fn(undefined),
    });

    const schedulerA = new MarketSimulationScheduler({
      service: serviceA,
      enabled: true,
      intervalMs: 500,
      unrefTimer: true,
    });
    const schedulerB = new MarketSimulationScheduler({
      service: serviceB,
      enabled: true,
      intervalMs: 500,
      unrefTimer: true,
    });

    try {
      assert.equal(schedulerA.start(), true);
      assert.equal(schedulerA.start(), true); // idempotent on same instance
      assert.equal(MarketSimulationScheduler.hasActiveProcessScheduler(), true);

      // Starting a second scheduler in the same process must fail loudly
      assert.throws(
        () => schedulerB.start(),
        (err: unknown) =>
          err instanceof MarketSimulationError &&
          err.code === "DUPLICATE_SCHEDULER_ACTIVE"
      );

      // Stopping schedulerA releases the process-wide lock
      await schedulerA.stop();
      assert.equal(MarketSimulationScheduler.hasActiveProcessScheduler(), false);

      // schedulerB can now start cleanly and record tick duration telemetry
      assert.equal(schedulerB.start(), true);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const status = schedulerB.getStatus();
      assert.ok(status.completedTicks >= 1);
      assert.ok(
        status.lastTickDurationMs !== null && status.lastTickDurationMs >= 0,
        "Expected non-negative lastTickDurationMs telemetry"
      );
      assert.ok(status.maxTickDurationMs >= status.lastTickDurationMs);
    } finally {
      await schedulerA.stop();
      await schedulerB.stop();
      assert.equal(MarketSimulationScheduler.hasActiveProcessScheduler(), false);
    }
  });
});
