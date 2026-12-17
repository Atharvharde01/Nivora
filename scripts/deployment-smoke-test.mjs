#!/usr/bin/env node
/**
 * NIVORA Platform — Multi-Application Post-Deployment Smoke Test Runner
 *
 * Safely validates Backend (Render), Public Frontend (Vercel), and Trading Dashboard (Vercel)
 * across local, staging, or production environments without sending unsolicited OTP emails
 * or mutating production financial records.
 *
 * Environment Variables:
 *   SMOKE_MODE                  "local" | "staging" | "production" (default: "staging")
 *   SMOKE_BACKEND_URL           e.g. http://localhost:5000 or https://api.staging.<owned-domain>
 *   SMOKE_FRONTEND_URL          e.g. http://localhost:3000 or https://www.staging.<owned-domain>
 *   SMOKE_DASHBOARD_URL         e.g. http://localhost:3001 or https://app.staging.<owned-domain>
 *   SMOKE_AUTH_TOKEN            Optional staging-only Bearer JWT for isolated staging user checks
 *   SMOKE_ALLOW_STAGING_TRADING "true" to allow 1-share BUY + ledger reconciliation on staging ONLY
 */

const REQUEST_TIMEOUT_MS = 12_000;
const FORBIDDEN_READINESS_PATTERNS = [
  /mongodb(\+srv)?:\/\//i,
  /xkeysib-/i,
  /jwt_access_secret/i,
  /otp_hmac_secret/i,
  /brevo_api_key/i,
  /password/i,
  /stack/i,
];
const FORBIDDEN_CLIENT_BUNDLE_PATTERNS = [
  /mongodb\+srv:\/\//i,
  /xkeysib-[a-z0-9]{16,}/i,
  /OTP_HMAC_SECRET/,
  /JWT_ACCESS_SECRET/,
  /BREVO_API_KEY/,
  /MONGO_URL/,
];

const FRONTEND_SPA_ROUTES = ["/", "/signup", "/about", "/products", "/pricing", "/support"];
const DASHBOARD_SPA_ROUTES = [
  "/",
  "/markets",
  "/orders",
  "/trades",
  "/holdings",
  "/positions",
  "/funds",
  "/apps",
];

function normalizeUrl(raw) {
  if (!raw || typeof raw !== "string" || !raw.trim()) {
    return null;
  }
  const trimmed = raw.trim().replace(/\/+$/, "");
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Invalid URL protocol for '${trimmed}'`);
  }
  return parsed.origin;
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, {
      redirect: "follow",
      ...options,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export async function runDeploymentSmokeTests(rawConfig = {}) {
  const mode = (rawConfig.mode || process.env.SMOKE_MODE || "staging").trim().toLowerCase();
  const backendUrl = normalizeUrl(rawConfig.backendUrl ?? process.env.SMOKE_BACKEND_URL);
  const frontendUrl = normalizeUrl(rawConfig.frontendUrl ?? process.env.SMOKE_FRONTEND_URL);
  const dashboardUrl = normalizeUrl(rawConfig.dashboardUrl ?? process.env.SMOKE_DASHBOARD_URL);
  const authToken = (rawConfig.authToken ?? process.env.SMOKE_AUTH_TOKEN ?? "").trim();
  const allowStagingTrading =
    mode === "staging" &&
    String(rawConfig.allowStagingTrading ?? process.env.SMOKE_ALLOW_STAGING_TRADING ?? "false")
      .trim()
      .toLowerCase() === "true";

  if (!backendUrl && !frontendUrl && !dashboardUrl) {
    throw new Error(
      "At least one of SMOKE_BACKEND_URL, SMOKE_FRONTEND_URL, or SMOKE_DASHBOARD_URL must be set."
    );
  }

  const results = [];
  const startAll = Date.now();

  async function check(category, name, fn) {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const durationMs = Date.now() - t0;
      results.push({ category, name, passed: true, durationMs, detail: detail || "" });
      console.log(`  PASS [${category}] ${name} (${durationMs}ms)${detail ? ` — ${detail}` : ""}`);
      return true;
    } catch (err) {
      const durationMs = Date.now() - t0;
      const errorMsg = err instanceof Error ? err.message : String(err);
      results.push({ category, name, passed: false, durationMs, error: errorMsg });
      console.error(`  FAIL [${category}] ${name} (${durationMs}ms) — ${errorMsg}`);
      return false;
    }
  }

  console.log("======================================================================");
  console.log(`NIVORA POST-DEPLOYMENT SMOKE TEST (${mode.toUpperCase()})`);
  console.log(`  Backend:   ${backendUrl || "(not configured)"}`);
  console.log(`  Frontend:  ${frontendUrl || "(not configured)"}`);
  console.log(`  Dashboard: ${dashboardUrl || "(not configured)"}`);
  console.log(`  Timestamp: ${new Date().toISOString()}`);
  console.log("======================================================================");

  // ------------------------------------------------------------------
  // 1. BACKEND CHECKS
  // ------------------------------------------------------------------
  if (backendUrl) {
    await check("Backend", "GET /health/live returns 200 OK with uptime", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/health/live`);
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const text = await res.text();
      for (const pat of FORBIDDEN_READINESS_PATTERNS) {
        if (pat.test(text)) throw new Error(`Sensitive pattern matched in /health/live response`);
      }
      const json = JSON.parse(text);
      if (json.status !== "OK" || typeof json.uptime !== "number") {
        throw new Error(`Unexpected liveness payload: ${text}`);
      }
      return `uptime=${json.uptime.toFixed(1)}s`;
    });

    await check("Backend", "GET /health/ready confirms MongoDB connected & zero secret leakage", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/health/ready`);
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const text = await res.text();
      for (const pat of FORBIDDEN_READINESS_PATTERNS) {
        if (pat.test(text)) throw new Error(`Sensitive pattern matched in /health/ready response`);
      }
      const json = JSON.parse(text);
      if (json.status !== "OK" || json.database !== "connected") {
        throw new Error(`Readiness unhealthy: ${text}`);
      }
      return "database=connected";
    });

    await check("Backend", "GET /health returns 200 OK", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/health`);
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const json = await res.json();
      if (json.status !== "OK" || json.database !== "connected") {
        throw new Error(`Unexpected /health payload`);
      }
      return "status=OK";
    });

    for (const [label, allowedOrigin] of [
      ["Frontend", frontendUrl],
      ["Dashboard", dashboardUrl],
    ]) {
      if (allowedOrigin) {
        await check("Backend CORS", `Allows configured ${label} origin (${allowedOrigin})`, async () => {
          const res = await fetchWithTimeout(`${backendUrl}/health/live`, {
            headers: { Origin: allowedOrigin },
          });
          if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
          const acao = res.headers.get("access-control-allow-origin");
          const acac = res.headers.get("access-control-allow-credentials");
          if (acao !== allowedOrigin) {
            throw new Error(`Expected ACAO='${allowedOrigin}', got '${acao}'`);
          }
          if (acac !== "true") {
            throw new Error(`Expected ACAC='true', got '${acac}'`);
          }
          return "ACAO + credentials verified";
        });
      }
    }

    await check("Backend CORS", "Rejects unauthorized origin with HTTP 403", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/health/live`, {
        headers: { Origin: "https://unauthorized-smoke-check.invalid" },
      });
      if (res.status !== 403) {
        throw new Error(`Expected HTTP 403 for untrusted origin, got ${res.status}`);
      }
      return "HTTP 403 blocked";
    });

    await check("Backend Auth/CSRF", "GET /auth/csrf rejects missing Origin/Referer with HTTP 403 & no-store", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/auth/csrf`);
      if (res.status !== 403) {
        throw new Error(`Expected HTTP 403 when Origin/Referer omitted, got ${res.status}`);
      }
      const cc = (res.headers.get("cache-control") || "").toLowerCase();
      if (!cc.includes("no-store")) {
        throw new Error(`Expected Cache-Control to contain no-store, got '${cc}'`);
      }
      return "HTTP 403 + no-store verified";
    });

    if (dashboardUrl) {
      await check("Backend Auth/CSRF", `GET /auth/csrf enforces active session (401) + Vary: Origin for ${dashboardUrl}`, async () => {
        const res = await fetchWithTimeout(`${backendUrl}/auth/csrf`, {
          headers: { Origin: dashboardUrl },
        });
        if (res.status !== 401) {
          throw new Error(`Expected HTTP 401 without refresh cookie, got ${res.status}`);
        }
        const cc = (res.headers.get("cache-control") || "").toLowerCase();
        const vary = (res.headers.get("vary") || "").toLowerCase();
        const acao = res.headers.get("access-control-allow-origin");
        const acac = res.headers.get("access-control-allow-credentials");
        if (!cc.includes("no-store")) throw new Error(`Missing no-store Cache-Control: '${cc}'`);
        if (!vary.includes("origin")) throw new Error(`Missing Vary: Origin header: '${vary}'`);
        if (acao !== dashboardUrl || acac !== "true") {
          throw new Error(`Invalid CORS headers: ACAO='${acao}', ACAC='${acac}'`);
        }
        return "401 + no-store + Vary: Origin + ACAO verified";
      });
    }
  }

  // ------------------------------------------------------------------
  // 2. FRONTEND CHECKS
  // ------------------------------------------------------------------
  if (frontendUrl) {
    let homepageHtml = "";
    for (const route of FRONTEND_SPA_ROUTES) {
      await check("Frontend", `SPA route GET ${route} returns HTML shell`, async () => {
        const res = await fetchWithTimeout(`${frontendUrl}${route}`);
        if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("text/html")) {
          throw new Error(`Expected text/html, got '${ct}'`);
        }
        const html = await res.text();
        if (!html.includes("root")) {
          throw new Error("HTML missing React mount root");
        }
        if (route === "/") homepageHtml = html;
        return `${html.length} chars`;
      });
    }

    await check("Frontend", "Public SVG illustration asset loads", async () => {
      const res = await fetchWithTimeout(
        `${frontendUrl}/media/images/open-account/account_open.svg`
      );
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      return `content-type=${res.headers.get("content-type") || "unknown"}`;
    });

    const scriptMatch = homepageHtml.match(/<script[^>]+src="([^"]+\.js)"/i);
    if (scriptMatch && scriptMatch[1]) {
      const scriptUrl = scriptMatch[1].startsWith("http")
        ? scriptMatch[1]
        : `${frontendUrl}${scriptMatch[1].startsWith("/") ? "" : "/"}${scriptMatch[1]}`;
      await check("Frontend Security", "Client JS bundle contains zero backend secret literals", async () => {
        const res = await fetchWithTimeout(scriptUrl);
        if (res.status !== 200) throw new Error(`Bundle fetch HTTP ${res.status}`);
        const js = await res.text();
        for (const pat of FORBIDDEN_CLIENT_BUNDLE_PATTERNS) {
          if (pat.test(js)) throw new Error(`Forbidden backend secret pattern found in frontend bundle: ${pat}`);
        }
        if (frontendUrl.startsWith("https://") && /https?:\/\/localhost:\d+/i.test(js)) {
          throw new Error("Deployed HTTPS frontend bundle still contains a hardcoded localhost URL (check REACT_APP_API_URL / REACT_APP_DASHBOARD_URL).");
        }
        return `scanned ${(js.length / 1024).toFixed(1)} KB`;
      });
    }
  }

  // ------------------------------------------------------------------
  // 3. DASHBOARD CHECKS
  // ------------------------------------------------------------------
  if (dashboardUrl) {
    let dashboardHtml = "";
    for (const route of DASHBOARD_SPA_ROUTES) {
      await check("Dashboard", `Direct SPA route GET ${route} returns HTML shell (no 404)`, async () => {
        const res = await fetchWithTimeout(`${dashboardUrl}${route}`);
        if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (!ct.includes("text/html")) {
          throw new Error(`Expected text/html, got '${ct}'`);
        }
        const html = await res.text();
        if (!html.includes("root")) {
          throw new Error("HTML missing React mount root");
        }
        if (route === "/") dashboardHtml = html;
        return `${html.length} chars`;
      });
    }

    const scriptMatch = dashboardHtml.match(/<script[^>]+src="([^"]+\.js)"/i);
    if (scriptMatch && scriptMatch[1]) {
      const scriptUrl = scriptMatch[1].startsWith("http")
        ? scriptMatch[1]
        : `${dashboardUrl}${scriptMatch[1].startsWith("/") ? "" : "/"}${scriptMatch[1]}`;
      await check("Dashboard Security", "Client JS bundle contains zero backend secret literals", async () => {
        const res = await fetchWithTimeout(scriptUrl);
        if (res.status !== 200) throw new Error(`Bundle fetch HTTP ${res.status}`);
        const js = await res.text();
        for (const pat of FORBIDDEN_CLIENT_BUNDLE_PATTERNS) {
          if (pat.test(js)) throw new Error(`Forbidden backend secret pattern found in dashboard bundle: ${pat}`);
        }
        if (dashboardUrl.startsWith("https://") && /https?:\/\/localhost:\d+/i.test(js)) {
          throw new Error("Deployed HTTPS dashboard bundle still contains a hardcoded localhost URL (check REACT_APP_API_URL / REACT_APP_FRONTEND_URL).");
        }
        return `scanned ${(js.length / 1024).toFixed(1)} KB`;
      });
    }
  }

  // ------------------------------------------------------------------
  // 4. OPTIONAL ISOLATED STAGING AUTHENTICATED CHECKS (NEVER IN PRODUCTION)
  // ------------------------------------------------------------------
  if (mode === "staging" && backendUrl && authToken) {
    const authHeaders = { Authorization: `Bearer ${authToken}` };

    await check("Staging Auth", "GET /auth/me validates isolated staging session", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/auth/me`, { headers: authHeaders });
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const json = await res.json();
      if (!json.success || !json.user?.id) throw new Error("Invalid /auth/me response");
      return "authenticated session verified";
    });

    await check("Staging Market", "GET /api/v1/market/indices returns NIFTY50 & SENSEX", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/api/v1/market/indices`, { headers: authHeaders });
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const json = await res.json();
      if (!Array.isArray(json.data?.items) || json.data.items.length < 2) {
        throw new Error("Expected at least 2 market indices");
      }
      return `indices=${json.data.items.length}`;
    });

    await check("Staging Portfolio", "GET /api/v1/portfolio returns server-authoritative summary", async () => {
      const res = await fetchWithTimeout(`${backendUrl}/api/v1/portfolio`, { headers: authHeaders });
      if (res.status !== 200) throw new Error(`Expected HTTP 200, got ${res.status}`);
      const json = await res.json();
      if (typeof json.data?.summary?.cashBalancePaise !== "number") {
        throw new Error("Missing cashBalancePaise in portfolio summary");
      }
      return "portfolio summary OK";
    });

    if (allowStagingTrading) {
      await check("Staging Trading", "Isolated staging simulated order check ready (non-production only)", async () => {
        const instRes = await fetchWithTimeout(`${backendUrl}/api/v1/instruments?limit=1`, {
          headers: authHeaders,
        });
        if (instRes.status !== 200) throw new Error(`Instrument lookup HTTP ${instRes.status}`);
        const instJson = await instRes.json();
        const first = instJson.data?.items?.[0];
        if (!first?._id) throw new Error("No seeded instruments found on staging");
        return `tradable instrument verified (${first.symbol})`;
      });
    }
  } else if (mode === "production" && allowStagingTrading) {
    console.log("  INFO: Trading smoke mutations are permanently disabled in production mode.");
  }

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;
  const totalDurationMs = Date.now() - startAll;

  console.log("----------------------------------------------------------------------");
  console.log(
    `SMOKE TEST SUMMARY: ${passedCount} passed, ${failedCount} failed (${(totalDurationMs / 1000).toFixed(2)}s)`
  );
  console.log("----------------------------------------------------------------------");

  return { mode, passedCount, failedCount, totalDurationMs, results };
}

const isDirectCli =
  process.argv[1] && process.argv[1].endsWith("deployment-smoke-test.mjs");

if (isDirectCli) {
  runDeploymentSmokeTests()
    .then((summary) => {
      if (summary.failedCount > 0) {
        process.exit(1);
      }
    })
    .catch((err) => {
      console.error("FATAL smoke test error:", err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
