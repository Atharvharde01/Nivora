# NIVORA — Vercel Single-Origin Deployment Setup

NIVORA deploys **one unified Vercel project** from the GitHub repository (`https://github.com/Atharvharde01/Nivora`) using the repository root (`.`), root [`vercel.json`](../../vercel.json), and [`scripts/build-vercel.mjs`](../../scripts/build-vercel.mjs).

Both React apps share one Vercel origin (no custom domain purchase required for the hosted demo, e.g. `https://nivora-demo.vercel.app`), while API requests are reverse-proxied internally to the Render backend (`https://nivora-backend.onrender.com`):

- **Public Frontend (`frontend/`):** `/` -> `dist/index.html`, `dist/static/*`
- **Trading Dashboard (`dashboard/`):** `/dashboard` -> `dist/dashboard/index.html`, `dist/dashboard/static/*`
- **Backend API (Render proxy):** `/auth/*`, `/api/*`, `/health`, `/health/*` -> `https://nivora-backend.onrender.com/...`

---

## 1. Vercel Project Settings (Single Project)

| Setting | Verified Value |
|---|---|
| **Git Repository** | `Atharvharde01/Nivora` |
| **Project Name** | `nivora-demo` *(or another available `*.vercel.app` name)* |
| **Root Directory** | `.` *(repository root — do NOT set to `frontend` or `dashboard`)* |
| **Framework Preset** | `Other` (`"framework": null` in root `vercel.json`) |
| **Node.js Version** | `22.x` |
| **Install Command** | `node scripts/build-vercel.mjs --install-only` |
| **Build Command** | `node scripts/build-vercel.mjs --skip-install` |
| **Output Directory** | `dist` |
| **Production Branch** | `main` *(preview/staging builds run from `dashboard`)* |

> **Match Your Render Hostname:** Vercel declarative `rewrites` cannot interpolate environment variables. If your Render service hostname differs from `https://nivora-backend.onrender.com`, update the 4 external rewrite `destination` URLs in root `vercel.json` before deploying.

---

## 2. How `scripts/build-vercel.mjs` Assembles `dist/`

1. Installs `frontend/` and `dashboard/` dependencies with `npm ci` (`--install-only`).
2. Builds `frontend/` with `CI=true`, `NODE_ENV=production`, `PUBLIC_URL=""`, `REACT_APP_API_URL="/"`, and `REACT_APP_DASHBOARD_URL="/dashboard"`.
3. Builds `dashboard/` with `CI=true`, `NODE_ENV=production`, `PUBLIC_URL="/dashboard"`, `REACT_APP_API_URL="/"`, and `REACT_APP_FRONTEND_URL="/"` (`dashboard/src/index.tsx` derives React Router `basename` from `PUBLIC_URL`, and `ProtectedRoute.tsx`/`TopBar.tsx` scope `nivora-logo.svg` via `PUBLIC_URL`).
4. Copies `frontend/build` into `dist/` and `dashboard/build` into `dist/dashboard/`.
5. Fails closed if `dist/index.html`, `dist/dashboard/index.html` (`/dashboard/static/js/main.*` and `/dashboard/nivora-logo.svg`), main JS bundles, or any compiled `.js`/`.html`/`.css`/`.json` (excluding `.map`) contains `localhost:`, `127.0.0.1:`, `*.onrender.com`, `mongodb+srv://`, `xkeysib-`, or backend secret env-var names.

---

## 3. Rewrites, Routing & Headers (Root `vercel.json`)

Vercel checks static files in `dist/` before evaluating `rewrites`, so `/static/*`, `/dashboard/static/*`, and `/dashboard/nivora-logo.svg` are served directly with `cleanUrls: false` and `trailingSlash: false`:

1. `/auth/:path*` -> `https://nivora-backend.onrender.com/auth/:path*`
2. `/api/:path*` -> `https://nivora-backend.onrender.com/api/:path*`
3. `/health` -> `https://nivora-backend.onrender.com/health`
4. `/health/:path*` -> `https://nivora-backend.onrender.com/health/:path*`
5. `/dashboard` -> `/dashboard/index.html`
6. `/dashboard/:path*` -> `/dashboard/index.html`
7. `/(.*)` -> `/index.html`

Headers configured in root `vercel.json`:
- **Global security headers (`/(.*)`):** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`.
- **No-store API/auth responses:** `/auth/(.*)` and `/api/(.*)` send `Cache-Control: no-store, no-cache, must-revalidate, private`.
- **Asset caching:** `immutable` 1-year caching on `/static/(.*)` and `/dashboard/static/(.*)`; `no-cache, no-store, must-revalidate` on `/index.html` and `/dashboard/index.html`.

---

## 4. Environment Variables in Vercel

No Vercel `REACT_APP_*` environment variables are required for the single-origin proxy build because `scripts/build-vercel.mjs` explicitly injects `REACT_APP_API_URL="/"`, `REACT_APP_DASHBOARD_URL="/dashboard"`, and `REACT_APP_FRONTEND_URL="/"` (overriding any local `.env` files).

> **Zero Secrets Rule:** Never add MongoDB URIs, JWT secrets, OTP secrets, CSRF secrets, or Brevo API keys to Vercel `REACT_APP_*` variables.

---

## 5. Single-Origin Authentication Cookie & CSRF Architecture

Because the browser communicates exclusively with the Vercel origin (`https://nivora-demo.vercel.app`), API requests are **same-origin** and never rely on third-party cookies:

- **Host-only Refresh Cookie (`__Host-refresh_token` in production, `refresh_token` in local dev):** `HttpOnly=true`, `Secure=true`, `SameSite=Lax`, `Path=/`, **no `Domain` attribute** (`COOKIE_DOMAIN` is rejected at startup).
- **Host-only Session-Bound HMAC CSRF (`XSRF-TOKEN` + `GET /auth/csrf`):** Signed `<32-hex-salt>.<64-hex-hmac>` bound to `sessionId`, verified in constant time. On dashboard load/reload, `dashboard/src/api/client.ts` calls `GET /auth/csrf` (same-origin `Referer` accepted under `strict-origin-when-cross-origin`, `Cache-Control: no-store`, `Vary: Origin`), stores the token only in React memory, and sends `X-CSRF-Token` on `POST /auth/refresh` and `POST /auth/logout`.
- **Backend Origins:** Set **both** `FRONTEND_URL` and `DASHBOARD_URL` on Render to the exact Vercel origin (e.g. `https://nivora-demo.vercel.app`, **never** with `/dashboard`). `backend/src/config/env.ts` deduplicates them into a single `allowedOrigins` entry.
- **Post-Deploy Proxy Check:** Immediately after first deploy, verify in Chrome DevTools (with third-party cookies blocked) that Vercel preserves both `Set-Cookie` headers (`__Host-refresh_token` and `XSRF-TOKEN`) and forwards `Origin`/`Referer` accurately. If Vercel ever drops/merges a `Set-Cookie` header or strips `Origin`/`Referer`, replace the rewrite with a Vercel Edge/Serverless proxy using `response.headers.getSetCookie()` — **never** weaken to `SameSite=None`.

> **Legacy Templates:** `frontend/vercel.json` and `dashboard/vercel.json` remain in the repository for optional split-project deployments using same-site HTTPS custom subdomains (`www.`, `app.`, `api.<owned-domain>`).
