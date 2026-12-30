import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import express, { Router } from "express";
import { createApp } from "../../app";
import {
  createRequestTimingMiddleware,
  requestIdMiddleware,
  RequestTimingLogEntry,
} from "../../shared/security";

async function withServer<T>(
  app: express.Express,
  fn: (baseUrl: string) => Promise<T>
): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };
  try {
    return await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("Request Timing Logging & Health Readiness Headers", () => {
  it("logs structured JSON timing with matched route template and zero query strings, headers, cookies, or tokens", async () => {
    const lines: string[] = [];
    const app = express();
    app.use(requestIdMiddleware);
    app.use(
      createRequestTimingMiddleware({
        enabled: true,
        sink: (line) => lines.push(line),
      })
    );

    const router = Router();
    router.get("/orders/:orderId", (_req, res) => {
      res.status(200).json({ ok: true });
    });
    const protectedOrders = Router();
    protectedOrders.use((_req, res) => {
      res.status(401).json({ ok: false });
    });
    router.use("/protected-orders", protectedOrders);
    const errorOrders = Router();
    errorOrders.post("/", (_req, _res, next) => {
      next(new Error("boom"));
    });
    router.use("/error-orders", errorOrders);
    app.use("/api/v1", router);
    app.use((_req, res) => {
      res.status(404).json({ ok: false });
    });
    app.use(
      (
        _err: Error,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction
      ) => {
        res.status(409).json({ ok: false });
      }
    );

    await withServer(app, async (baseUrl) => {
      // 1. Matched parameterized route with sensitive query parameters & headers
      const res1 = await fetch(
        `${baseUrl}/api/v1/orders/664000000000000000000010?otp=987654&email=secret@nivora.in&token=supersecret`,
        {
          headers: {
            "X-Request-Id": "req-timing-test-01",
            Authorization: "Bearer aaa.bbb.ccc",
            Cookie: "__Host-refresh_token=verysecrettoken; XSRF-TOKEN=csrfsecret",
            "X-CSRF-Token": "csrfheadersecret",
          },
        }
      );
      assert.equal(res1.status, 200);

      // 2. Unmatched 404 route containing email, JWT, ObjectId, and UUID
      const res2 = await fetch(
        `${baseUrl}/unknown/trader@example.com/664000000000000000000099/550e8400-e29b-41d4-a716-446655440000/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sigval?mongo=mongodb+srv://u:pass@host/db`
      );
      assert.equal(res2.status, 404);

      // 3. Nested router 401 middleware response preserves full sanitized path
      const res3 = await fetch(`${baseUrl}/api/v1/protected-orders?secret=hidden`);
      assert.equal(res3.status, 401);

      // 4. Nested router error delegated to app-level error handler does not collapse to "/"
      const res4 = await fetch(`${baseUrl}/api/v1/error-orders?secret=hidden`, {
        method: "POST",
      });
      assert.equal(res4.status, 409);
    });

    assert.equal(lines.length, 4);

    const rawAll = lines.join("\n");
    for (const forbidden of [
      "987654",
      "secret@nivora.in",
      "supersecret",
      "aaa.bbb.ccc",
      "verysecrettoken",
      "csrfsecret",
      "csrfheadersecret",
      "trader@example.com",
      "664000000000000000000010",
      "664000000000000000000099",
      "550e8400-e29b-41d4-a716-446655440000",
      "eyJhbGciOiJIUzI1NiJ9",
      "mongodb+srv",
    ]) {
      assert.ok(!rawAll.includes(forbidden), `Timing log leaked sensitive value: ${forbidden}`);
    }

    const entry1 = JSON.parse(lines[0]) as RequestTimingLogEntry;
    assert.deepEqual(Object.keys(entry1).sort(), [
      "durationMs",
      "event",
      "method",
      "requestId",
      "route",
      "status",
    ]);
    assert.equal(entry1.event, "http_request");
    assert.equal(entry1.requestId, "req-timing-test-01");
    assert.equal(entry1.method, "GET");
    assert.equal(entry1.route, "/api/v1/orders/:orderId");
    assert.equal(entry1.status, 200);
    assert.equal(typeof entry1.durationMs, "number");
    assert.ok(entry1.durationMs >= 0);

    const entry2 = JSON.parse(lines[1]) as RequestTimingLogEntry;
    assert.equal(entry2.route, "/unknown/:email/:id/:uuid/:token");
    assert.equal(entry2.status, 404);
    assert.ok(entry2.requestId && entry2.requestId.length > 0);

    const entry3 = JSON.parse(lines[2]) as RequestTimingLogEntry;
    assert.equal(entry3.route, "/api/v1/protected-orders");
    assert.equal(entry3.status, 401);

    const entry4 = JSON.parse(lines[3]) as RequestTimingLogEntry;
    assert.equal(entry4.route, "/api/v1/error-orders");
    assert.equal(entry4.status, 409);
  });

  it("sets Cache-Control: no-store on /health/live and /health/ready and returns 503 when disconnected", async () => {
    const app = createApp({
      isProduction: false,
      allowedOrigins: ["http://localhost:3000"],
    });

    await withServer(app, async (baseUrl) => {
      const liveRes = await fetch(`${baseUrl}/health/live`);
      assert.equal(liveRes.status, 200);
      assert.equal(liveRes.headers.get("cache-control"), "no-store");

      const readyRes = await fetch(`${baseUrl}/health/ready`);
      assert.equal(readyRes.status, 503);
      assert.equal(readyRes.headers.get("cache-control"), "no-store");
      const body = (await readyRes.json()) as { status: string; database: string };
      assert.deepEqual(body, { status: "ERROR", database: "disconnected" });
    });
  });

  it("serves GET / root status with 200 JSON and Cache-Control: no-store without MongoDB while preserving 404 for unknown routes", async () => {
    const app = createApp({
      isProduction: true,
      allowedOrigins: ["https://nivora-demo.vercel.app"],
    });

    await withServer(app, async (baseUrl) => {
      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.match(rootRes.headers.get("content-type") || "", /^application\/json\b/i);
      assert.equal(rootRes.headers.get("cache-control"), "no-store");

      const rawText = await rootRes.text();
      for (const forbidden of [
        "mongodb",
        "MONGO_URL",
        "JWT_ACCESS_SECRET",
        "OTP_HMAC_SECRET",
        "BREVO_API_KEY",
        "CSRF_SECRET",
      ]) {
        assert.ok(
          !rawText.toLowerCase().includes(forbidden.toLowerCase()),
          `Root endpoint leaked sensitive token: ${forbidden}`
        );
      }

      const rootBody = JSON.parse(rawText);
      assert.deepEqual(rootBody, {
        success: true,
        service: "NIVORA API",
        status: "running",
        message: "NIVORA backend is running successfully.",
        endpoints: {
          health: "/health",
          liveness: "/health/live",
          readiness: "/health/ready",
        },
      });

      const unknownGetRes = await fetch(`${baseUrl}/nonexistent-route`);
      assert.equal(unknownGetRes.status, 404);
      const unknownGetBody = await unknownGetRes.json();
      assert.deepEqual(unknownGetBody, {
        status: 404,
        error: "Route not found: GET /nonexistent-route",
      });

      const postRootRes = await fetch(`${baseUrl}/`, { method: "POST" });
      assert.equal(postRootRes.status, 404);
      const postRootBody = await postRootRes.json();
      assert.deepEqual(postRootBody, {
        status: 404,
        error: "Route not found: POST /",
      });
    });
  });
});
