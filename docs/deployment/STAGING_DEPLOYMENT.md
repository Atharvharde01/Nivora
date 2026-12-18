# NIVORA — Staging Deployment Runbook

## 1. Prerequisites Before First Hosted Demo Deploy (Single-Origin)

1. **No Custom Domain Required:** Both React apps are served from one Vercel project (e.g. `https://nivora-demo.vercel.app/` for the frontend and `https://nivora-demo.vercel.app/dashboard` for the dashboard). Root `vercel.json` reverse-proxies `/auth/*`, `/api/*`, and `/health*` internally to Render (`https://nivora-3it1.onrender.com`).
2. **Existing MongoDB Atlas DB (`Nivora`):** Reuse the existing populated `Nivora` database (`nivora_app`, `readWrite@Nivora`). **Do NOT** run `db:init`, `seed-instruments`, or `seed-market-history`, and leave `nivora_staging` unused (do not delete). Back up `Nivora` before sharing the hosted demo publicly, and allowlist Render's outbound IPs (`Connect -> Outbound`) in Atlas **Network Access**.
3. **Render Backend Web Service:** Create `nivora-backend` (`rootDir: backend`, `branch: dashboard`, `autoDeploy: false`, build `MONGOMS_DISABLE_POSTINSTALL=1 npm ci --include=dev && npm run build`, start `npm start`, health check `/health/ready`, `1` instance), and set both `FRONTEND_URL` and `DASHBOARD_URL` to `https://nivora-demo.vercel.app` (no `/dashboard` path), plus the remaining runtime variables from [ENVIRONMENT_MATRIX.md](./ENVIRONMENT_MATRIX.md) (`TRUST_PROXY=false` initially, `COOKIE_SAME_SITE=lax`, `COOKIE_SECURE=true`, `COOKIE_DOMAIN` unset). If the Render hostname differs from `https://nivora-3it1.onrender.com`, update the 4 destinations in root `vercel.json`.
4. **Single Vercel Project (Vercel Services, Repo Root `.`):** Import `Atharvharde01/Nivora` once with Root Directory `.`, Framework Preset **`Services`**, Node.js `22.x`, and Production Branch **`main`**. Root `vercel.json` builds `frontend` (`/`) and `dashboard` (`/dashboard/*`) independently. Leave `REACT_APP_*` unset in Vercel so both apps use their relative same-origin defaults.
5. **GitHub Environment `staging` (Optional Automation):** Restrict deployment branch to `dashboard`, add `RENDER_STAGING_DEPLOY_HOOK_URL` under Secrets, and configure environment URL variables if invoking `staging-deploy.yml`.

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
2. **Single-Origin Proxy, Cookie & CSRF Verification (CRITICAL — Test with Third-Party Cookies Blocked):**
   - Open Chrome with **third-party cookies blocked** and visit `https://nivora-demo.vercel.app/signup`.
   - Complete one real Email OTP sign-in and confirm all browser requests go to `https://nivora-demo.vercel.app/auth/*` and `/api/*` (zero requests to `*.onrender.com`).
   - In Chrome DevTools (Application -> Cookies & Network -> `Set-Cookie`), confirm Vercel preserved **both** `Set-Cookie` headers on `POST /auth/otp/verify` and `POST /auth/refresh`: `__Host-refresh_token` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, **no `Domain`**) and `XSRF-TOKEN` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, **no `Domain`**) scoped to `nivora-demo.vercel.app`.
   - Verify redirect lands cleanly on `https://nivora-demo.vercel.app/dashboard` without tokens in the URL, loads `/dashboard/static/js/*` and `/dashboard/nivora-logo.svg` with HTTP `200`, calls `GET /auth/csrf` (`Cache-Control: no-store`, `Vary: Origin`), then completes `POST /auth/refresh` with `X-CSRF-Token` and restores the registered `displayName`.
   - Reload directly on `/dashboard/holdings`, `/dashboard/orders`, `/dashboard/markets`, and `/dashboard/apps`, and verify full browser restart while the session is valid.
   - Confirm `localStorage` and `sessionStorage` contain zero access/refresh/CSRF tokens, `document.cookie` does not expose `HttpOnly` auth cookies, and `Public Website` navigates cleanly back to `/`.
3. **Simulated Trading & Profile Check:** Place one simulated BUY order on the staging test account, confirm portfolio/orders/trades update and cash balance reconciles, update display name in My Profile, and sign out via the profile dropdown.
4. **Market Simulation Check:** Confirm prices tick every ~5 seconds and only **one** simulation scheduler is active.
