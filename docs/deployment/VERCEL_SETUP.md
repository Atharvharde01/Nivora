# NIVORA — Vercel Frontend & Dashboard Deployment Setup

NIVORA deploys **two separate Vercel projects** from the same GitHub repository (`https://github.com/Atharvharde01/Nivora`): one for the Public Frontend (`frontend/`) and one for the Trading Dashboard (`dashboard/`).

---

## 1. Project Settings Matrix

| Setting | Public Frontend Project | Trading Dashboard Project |
|---|---|---|
| **Git Repository** | `Atharvharde01/Nivora` | `Atharvharde01/Nivora` |
| **Root Directory** | `frontend` | `dashboard` |
| **Framework Preset** | Create React App | Create React App |
| **Install Command** | `npm ci` | `npm ci` |
| **Build Command** | `npm run build` | `npm run build` |
| **Output Directory** | `build` | `build` |
| **Production Branch** | `main` *(never change to `dashboard`)* | `main` *(never change to `dashboard`)* |
| **Preview Branch (`dashboard`)** | Generates Staging Preview URL | Generates Staging Preview URL |
| **SPA Fallback & Headers** | `frontend/vercel.json` | `dashboard/vercel.json` |

---

## 2. SPA Routing & Security Headers (`vercel.json`)

Both `frontend/vercel.json` and `dashboard/vercel.json` configure:
- **SPA fallback rewrites:** `{ "source": "/(.*)", "destination": "/index.html" }` (Vercel serves static files first, so `/static/*` and `/media/*` resolve directly while client routes such as `/signup`, `/markets`, `/orders`, `/trades`, `/holdings`, `/positions`, `/funds`, and `/apps` return HTTP `200` with `index.html` instead of a 404).
- **Security headers:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`.
- **Cache policy:** `immutable` 1-year caching on hashed `/static/*` bundles and `no-cache, no-store, must-revalidate` on `/index.html`.

---

## 3. Environment Variables in Vercel

Configure **Preview** (for `dashboard` branch staging) and **Production** (for `main` branch) separately:

### Public Frontend (`frontend`)
- `REACT_APP_API_URL`: Backend origin (Preview -> Staging Render URL; Production -> Production API origin).
- `REACT_APP_DASHBOARD_URL`: Dashboard origin (Preview -> Staging Dashboard URL; Production -> Production Dashboard origin).

### Trading Dashboard (`dashboard`)
- `REACT_APP_API_URL`: Backend origin (Preview -> `https://api.staging.<owned-domain>`; Production -> `https://api.<owned-domain>`).
- `REACT_APP_FRONTEND_URL`: Public Frontend origin (Preview -> `https://www.staging.<owned-domain>`; Production -> `https://www.<owned-domain>`).

> **Zero Secrets Rule:** Never add MongoDB URIs, JWT secrets, OTP secrets, CSRF secrets, or Brevo API keys to Vercel `REACT_APP_*` variables.

### Branch-Specific Custom Staging Domains (Keep Production Branch = `main`)
In each Vercel project under **Settings -> Domains**:
1. **Public Frontend (`frontend/`):** Add `www.staging.<owned-domain>` and set **Git Branch** = **`dashboard`** (Production domain `www.<owned-domain>` stays pinned to **`main`**).
2. **Trading Dashboard (`dashboard/`):** Add `app.staging.<owned-domain>` and set **Git Branch** = **`dashboard`** (Production domain `app.<owned-domain>` stays pinned to **`main`**).
3. Configure the exact DNS records shown in Vercel's domain verification screen (do not copy generic records from tutorials) and wait for automatic TLS issuance before testing staging cookies.

---

## 4. Native Git Integration vs. Deploy Hooks

- **Preferred:** Use Vercel's native GitHub integration so pushes to `dashboard` create Preview builds and merges to `main` create Production builds without duplicate CI deployments.
- **Optional:** If you want `staging-deploy.yml` to explicitly re-trigger preview rebuilds after backend deploys, create Vercel Deploy Hooks targeting branch `dashboard` and add them to GitHub Environment `staging` secrets `VERCEL_STAGING_FRONTEND_DEPLOY_HOOK_URL` and `VERCEL_STAGING_DASHBOARD_DEPLOY_HOOK_URL`.

---

## 5. Production Authentication Cookie & Custom Domain Architecture (Phase 6.5.1 Implemented)

NIVORA enforces a strict **host-only refresh cookie + session-bound HMAC-signed double-submit CSRF** architecture designed for same-site HTTPS custom subdomains (`backend/src/modules/auth/cookie.utils.ts`, `csrf.utils.ts`, `auth.controller.ts`, `dashboard/src/api/client.ts`):

- **Host-only Refresh Cookie (`__Host-refresh_token` in production, `refresh_token` in local dev):**
  - `HttpOnly: true`, `Secure: true` (prod), `Path: /`, `SameSite=Lax`, **no `Domain` attribute** (`COOKIE_DOMAIN` is rejected at startup so the `__Host-` browser invariant is never weakened).
- **Host-only Session-Bound HMAC CSRF Token (`XSRF-TOKEN` + `GET /auth/csrf`):**
  - Every issued CSRF token has the format `<32-hex-salt>.<64-hex-hmac>` signed with a server-side secret (`CSRF_SECRET` or domain-separated derivation from `JWT_ACCESS_SECRET`) bound to the active `sessionId`, verified in constant time.
  - In production (`NODE_ENV=production`), `XSRF-TOKEN` is **host-only and `HttpOnly: true`** on the API host — browser JavaScript on `app.<owned-domain>` never reads `document.cookie`.
  - On dashboard startup, reload, redirect from `/signup`, or browser restart, `dashboard/src/api/client.ts` calls `GET /auth/csrf` (credentialed, strict allowlisted `Origin`, `Cache-Control: no-store`, `Vary: Origin`), stores the returned token strictly in React memory, attaches `X-CSRF-Token` to `POST /auth/refresh` and `POST /auth/logout`, rotates the in-memory CSRF token on every refresh, and clears it on logout/expiration.
- **Why Same-Site Custom Subdomains Are Mandatory for Production:**
  - Default `*.vercel.app` and `*.onrender.com` hostnames are on the Public Suffix List (genuinely cross-site). Browsers block `SameSite=Lax` cookies on cross-site `POST` requests, and Safari ITP / strict tracking protection blocks third-party `SameSite=None` cookies.

### Recommended Topologies (Verify in Real Browser on Staging Before Production)

1. **Recommended Production & Staging Topology — Same-Site HTTPS Custom Subdomains under One Registrable Domain:**
   - **Production example:** `https://www.<owned-domain>` (frontend), `https://app.<owned-domain>` (dashboard), `https://api.<owned-domain>` (Render backend).
   - **Staging example:** `https://www.staging.<owned-domain>`, `https://app.staging.<owned-domain>`, `https://api.staging.<owned-domain>`.
   - All three share one registrable domain (`eTLD+1`), so browsers classify API requests as **same-site** and reliably send `__Host-refresh_token` and `XSRF-TOKEN` with `SameSite=Lax; Secure; HttpOnly; Path=/` across Chrome, Safari, Firefox, and mobile browsers.
   - Configure exact origins in `FRONTEND_URL` and `DASHBOARD_URL` (no wildcards, no localhost in production, no arbitrary Vercel preview reflection).
2. **Alternative (Optional) — Same-Origin Reverse Proxy:**
   - Routing `/auth/*` and `/api/*` through a same-origin proxy on the app origin also works seamlessly with the same host-only cookie + `GET /auth/csrf` implementation.
3. **Do NOT Use for Production:** Default `*.vercel.app` + `*.onrender.com` cross-site hostnames without custom subdomains (do not weaken `SameSite` to `None` just to pair unrelated default hostnames).
