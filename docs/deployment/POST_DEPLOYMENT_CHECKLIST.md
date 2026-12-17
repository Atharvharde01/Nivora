# NIVORA — Post-Deployment Monitoring & Verification Checklist

## 1. Immediate Post-Deploy Verification (Run Within 5 Minutes)

- [ ] **Backend Liveness:** `GET <API_URL>/health/live` returns HTTP `200` with `{"status":"OK","uptime":...}`.
- [ ] **Backend Readiness:** `GET <API_URL>/health/ready` returns HTTP `200` with `{"status":"OK","database":"connected"}` and zero sensitive fields.
- [ ] **CORS & Origin Enforcement:** Requests from configured `FRONTEND_URL` and `DASHBOARD_URL` receive matching `Access-Control-Allow-Origin`, `Access-Control-Allow-Credentials: true`, and `Vary: Origin`; untrusted origins receive HTTP `403` on both CORS and `GET /auth/csrf` / `POST /auth/refresh`.
- [ ] **Host-Only Cookie & CSRF Flow:** Sign-in on `/signup` -> dashboard redirect -> `GET /auth/csrf` (`Cache-Control: no-store`) -> `POST /auth/refresh` succeeds with host-only `__Host-refresh_token` and `XSRF-TOKEN` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`); reload and logout clear cookies cleanly.
- [ ] **Request Correlation & Sanitization:** Responses include `X-Request-Id`; simulated 404/error responses do not expose stack traces or MongoDB URIs.
- [ ] **Public Frontend:** `/`, `/signup`, `/about`, `/products`, `/pricing`, `/support` return `200 OK`; NIVORA brand logo and hero SVG render; zero browser console errors.
- [ ] **Trading Dashboard:** Direct navigation/refresh on `/`, `/markets`, `/orders`, `/trades`, `/holdings`, `/positions`, `/funds`, and `/apps` returns `200 OK` (no hosting 404); `/apps` displays only **Market Simulation Engine** and **NIVORA Platform**.
- [ ] **Zero Client Secret Leakage:** Confirm `scripts/deployment-smoke-test.mjs` scanned client JS bundles with zero matches for `MONGO_URL`, `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, or `BREVO_API_KEY`.
- [ ] **Market Simulation (Single Instance):** Confirm Render logs show exactly one simulation scheduler running (no `DUPLICATE_SCHEDULER_ACTIVE` errors) and live quotes update cleanly.

---

## 2. Monitoring & Alerting Setup (UptimeRobot + Render + Atlas)

Configure external health monitoring using your real deployed URLs (do not point monitors at placeholder `.example` URLs):

### UptimeRobot Monitors (5-Minute Interval)
1. **Backend Readiness Probe:** `GET https://<your-api-domain>/health/ready` — Alert on non-`200` or missing keyword `"connected"`. *(Also prevents idle cold-starts on free/starter Render tiers while verifying Atlas connectivity.)*
2. **Public Frontend Probe:** `GET https://<your-frontend-domain>/` — Alert on non-`200`.
3. **Trading Dashboard Probe:** `GET https://<your-dashboard-domain>/` — Alert on non-`200`.

### Operational Log & Metric Checks
- **Render Logs:** Monitor for unexpected `5xx` responses, `RATE_LIMIT_EXCEEDED` (`429`) spikes, `DatabaseConnectionError` categories (`AUTHENTICATION`, `NETWORK`, `TIMEOUT`, `SERVER_SELECTION` — sanitized with zero URI leaks), and `[MarketSimulation] Tick execution error`.
- **Log Redaction Check:** Periodically confirm Render logs never print raw `Authorization` headers, `refresh_token` / `__Host-refresh_token` cookies, `X-CSRF-Token`, OTP codes, or `MONGO_URL`.
- **MongoDB Atlas Alerts:** Enable alerts for Connections > 75% of tier limit, Disk/Storage utilization > 80%, and Replication lag / Primary election changes.
- **Brevo Dashboard:** Monitor transactional OTP email delivery rate, bounces, and daily quota usage.
