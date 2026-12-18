# NIVORA — Vercel Services Deployment Setup (Beta)

NIVORA deploys **one Vercel project** (`nivora-demo`) from `Atharvharde01/Nivora` using **Vercel Services** (currently in Beta on all plans) defined in root [`vercel.json`](../../vercel.json).

Two Create React App services build independently and deploy together under one origin (no custom domain required for the hosted demo, e.g. `https://nivora-demo.vercel.app`), while API requests are forwarded to the external Render backend (`https://nivora-3it1.onrender.com`):

| Service / Target | Hosting | Root | Build Command | Output | Public Route |
|---|---|---|---|---|---|
| `frontend` | Vercel Service | `frontend` | `npm run build` | `build` | `/` (`/(.*)`) |
| `dashboard` | Vercel Service | `dashboard` | `PUBLIC_URL=/dashboard npm run build` | `build` | `/dashboard`, `/dashboard/*` |
| Backend API | Render (external) | `backend` | *(on Render)* | *(on Render)* | `/auth/*`, `/api/*`, `/health`, `/health/*` |

*(No combined `dist/` build script is used. `scripts/build-vercel.mjs`, `frontend/vercel.json`, and `dashboard/vercel.json` were removed so root `vercel.json` is the single source of truth.)*

---

## 1. Vercel Project Settings

| Setting | Required Value |
|---|---|
| **Git Repository** | `Atharvharde01/Nivora` |
| **Project Name** | `nivora-demo` |
| **Production Branch** | `main` |
| **Root Directory** | `.` *(repository root)* |
| **Framework Preset** | **`Services`** *(Settings -> Build & Deployment -> Framework Preset -> Services)* |
| **Node.js Version** | `22.x` |
| **Install / Build / Output Overrides** | Leave **empty** in Vercel UI *(defined per service inside root `vercel.json`)* |

> **Beta note:** Vercel Services is in Beta on all plans. Ensure the **Framework Preset** is explicitly set to **Services** and your Vercel account has Services enabled.

---

## 2. Routing & Path Stripping (Root `vercel.json`)

Top-level `rewrites` are evaluated in strict order (routing into a service is final):

1. `/auth/:path*` -> `https://nivora-3it1.onrender.com/auth/:path*`
2. `/api/:path*` -> `https://nivora-3it1.onrender.com/api/:path*`
3. `/health` -> `https://nivora-3it1.onrender.com/health`
4. `/health/:path*` -> `https://nivora-3it1.onrender.com/health/:path*`
5. `/dashboard` -> `{ "service": "dashboard" }`
6. `/dashboard/:path*` -> `{ "service": "dashboard" }`
7. `/(.*)` -> `{ "service": "frontend" }`

How `dashboard` resolves `/dashboard/*` assets: Vercel Services forwards the original request path (`/dashboard/...`), while Create React App emits assets under `dashboard/build/static/` (and public files at `dashboard/build/`) when `PUBLIC_URL=/dashboard`. `services.dashboard.rewrites` maps the existing asset paths (`/dashboard/static/:path*`, `/dashboard/asset-manifest.json`, `/dashboard/nivora-logo.svg`, `/dashboard/logo.png`, `/dashboard/robots.txt`) to `/static/:path*` and `/...` **before** the SPA fallback `/((?!dashboard/static/|static/).*) -> /index.html`. That serves compiled JS/CSS/images directly, avoids serving HTML on missing `/dashboard/static/*` assets, and keeps the browser URL under `/dashboard/...` for React Router's `basename="/dashboard"`.

---

## 3. Environment Variables & Service Bindings

- **Environment variables in Vercel:** Leave `REACT_APP_API_URL`, `REACT_APP_DASHBOARD_URL`, and `REACT_APP_FRONTEND_URL` **unset** in Vercel (environment variables are shared across services). In production builds, `frontend/src/api/authClient.ts` defaults to `apiBaseURL=""` and `dashboardURL="/dashboard"`, and `dashboard/src/api/client.ts` defaults to `baseURL=""` and `frontendURL="/"`. `PUBLIC_URL=/dashboard` is scoped to `dashboard` via `services.dashboard.buildCommand`.
- **Service bindings:** None. `frontend` and `dashboard` are static client-side SPAs that navigate in the browser, and the backend runs externally on Render.
- **Zero Secrets Rule:** Never store `MONGO_URL`, `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `CSRF_SECRET`, or `BREVO_API_KEY` in Vercel `REACT_APP_*` variables.

---

## 4. Same-Origin Cookies, CSRF & Post-Deploy Check

Because both SPAs call `/auth/*` and `/api/*` on the same Vercel origin:
- `__Host-refresh_token` and `XSRF-TOKEN` remain `HttpOnly=true`, `Secure=true`, `SameSite=Lax`, `Path=/`, **no `Domain`**.
- Set **both** `FRONTEND_URL` and `DASHBOARD_URL` on Render to the exact Vercel origin (e.g. `https://nivora-demo.vercel.app`, **no** `/dashboard` path and no trailing slash).
- Immediately after deploying, verify in Chrome (with third-party cookies blocked) that `/dashboard/static/js/*` returns JavaScript (not HTML), `/dashboard/holdings` survives refresh, `POST /auth/otp/request` hits the Vercel origin (not `*.onrender.com`), and Vercel preserves **both** `Set-Cookie` headers plus `Origin`/`Referer`.
