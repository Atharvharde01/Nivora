# NIVORA — Staging Deployment Runbook

## 1. Prerequisites Before First Staging Deploy

1. **Custom Domain & DNS:** Own a domain with DNS access for same-site HTTPS staging subdomains: `www.staging.<owned-domain>`, `app.staging.<owned-domain>`, and `api.staging.<owned-domain>`.
2. **MongoDB Atlas Staging DB:** Provision a separate staging database/cluster with dedicated user `nivora_staging_app` (`readWrite@nivora_staging`), allowlist Render's outbound IPs (`Connect -> Outbound` — never permanent `0.0.0.0/0`), and run the controlled idempotent init & seed commands (`--target-db=nivora_staging`) from [MONGODB_ATLAS_SETUP.md](./MONGODB_ATLAS_SETUP.md).
3. **Render Staging Web Service:** Create `nivora-backend-staging` (`rootDir: backend`, `branch: dashboard`, `autoDeploy: false`, build `npm ci && npm run build`, start `npm start`, health check `/health/ready`, `1` instance), attach custom domain `api.staging.<owned-domain>`, and populate all staging runtime environment variables from [ENVIRONMENT_MATRIX.md](./ENVIRONMENT_MATRIX.md).
4. **Vercel Staging Projects (Two Separate Projects):** Connect `frontend/` and `dashboard/` to `Atharvharde01/Nivora` with Production Branch kept on **`main`**, assign branch-specific custom domains (`www.staging.<owned-domain>` and `app.staging.<owned-domain>`) to branch **`dashboard`**, and set Preview `REACT_APP_*` URLs to the staging HTTPS domains (never secrets).
5. **GitHub Environment `staging`:** Restrict deployment branch to `dashboard`, add `RENDER_STAGING_DEPLOY_HOOK_URL` under Secrets, and add `STAGING_API_URL`, `STAGING_FRONTEND_URL`, `STAGING_DASHBOARD_URL` under Variables.

---

## 2. Executing a Controlled Staging Deployment

1. Push reviewed code to `dashboard` and verify `NIVORA CI` (`ci.yml`) and `NIVORA Dependency & Security Audit` (`dependency-audit.yml`) are green.
2. Open **GitHub -> Actions -> `NIVORA Staging Deploy` -> Run workflow**.
3. Select branch **`dashboard`** and keep `run_smoke_tests: true`.
4. The workflow executes in strict gate order:
   - `ci-gates` (`backend`, `frontend`, `dashboard` builds + type checks + complete unit & integration test suites).
   - `security-gate` (verifies 0 blocking high/critical production runtime vulnerabilities across all 3 apps).
   - `deploy-backend-staging` (calls `RENDER_STAGING_DEPLOY_HOOK_URL` and polls `/health/ready` until `200 OK`).
   - `deploy-web-staging` (triggers optional Vercel staging hooks or relies on native Vercel Git preview deploys).
   - `staging-smoke-tests` (runs `scripts/deployment-smoke-test.mjs` against staging URLs).

---

## 3. Mandatory Manual Browser Verification on Staging (Before Any Production Promotion)

After automated smoke tests pass, perform these manual checks in Chrome and Safari against the staging URLs:
1. **Reverse Proxy / IP Check:** Verify Render `x-forwarded-for` hop count and confirm `TRUST_PROXY` setting produces accurate client IPs without allowing spoofed `X-Forwarded-For` bypasses.
2. **Cookie & CSRF Verification on Real Same-Site Custom Subdomains (CRITICAL):**
   - Verify staging uses HTTPS custom subdomains under one registrable domain (e.g. `www.staging.<owned-domain>`, `app.staging.<owned-domain>`, `api.staging.<owned-domain>`).
   - Complete one real Email OTP sign-in on `https://www.staging.<owned-domain>/signup` using a dedicated staging test email address.
   - In Chrome DevTools (Application -> Cookies & Network -> `Set-Cookie`), confirm `__Host-refresh_token` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, **no `Domain`**) and `XSRF-TOKEN` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, **no `Domain`**) are scoped strictly to the API host.
   - Verify dashboard redirect lands cleanly on `https://app.staging.<owned-domain>` without tokens in the URL, calls `GET /auth/csrf` (`Cache-Control: no-store`, `Vary: Origin`), then completes `POST /auth/refresh` with `X-CSRF-Token` header and restores the registered `displayName`.
   - Reload the dashboard directly on `/holdings` and `/orders`, and test full browser restart while the session is valid (verifies Vercel SPA fallback + `GET /auth/csrf` -> `POST /auth/refresh` recovery).
   - Confirm `localStorage` and `sessionStorage` contain zero access tokens, refresh tokens, or CSRF tokens, and `document.cookie` on the dashboard origin does not expose API cookies.
3. **Simulated Trading & Profile Check:** Place one simulated BUY order on the staging test account, confirm portfolio/orders/trades update and cash balance reconciles, update display name in My Profile, and sign out via the profile dropdown.
4. **Market Simulation Check:** Confirm prices tick every ~5 seconds and only **one** simulation scheduler is active.
