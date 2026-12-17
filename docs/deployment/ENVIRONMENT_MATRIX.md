# NIVORA — Environment Variable Matrix

Every variable below is verified directly against source code (`backend/src/config/env.ts`, `frontend/src/api/authClient.ts`, `dashboard/src/api/client.ts`). Placeholder domains (`*.nivora.example`) are examples only — replace them with your verified staging and production domains.

---

## 1. Environment Topology Separation

| Layer | Local | Staging | Production |
|---|---|---|---|
| **Backend URL** | `http://localhost:5000` | `https://api.staging.<owned-domain>` | `https://api.<owned-domain>` |
| **Frontend URL** | `http://localhost:3000` | `https://www.staging.<owned-domain>` | `https://www.<owned-domain>` |
| **Dashboard URL** | `http://localhost:3001` | `https://app.staging.<owned-domain>` | `https://app.<owned-domain>` |
| **MongoDB Atlas DB** | Local dev DB (`Nivora`) | Dedicated `nivora_staging` DB/cluster | Dedicated `nivora_prod` DB/cluster |
| **Approval Required** | None | Manual dispatch (optional reviewer) | Manual dispatch (`main` only) + Required Reviewer |

> **Hard Isolation Rule:** Never share the development or production MongoDB database with staging, and never reuse JWT/OTP signing secrets across environments.

---

## 2. Backend Variables (`backend/src/config/env.ts` — Render Runtime Only)

| Variable | Secret? | Local Value | Staging Value | Production Value | Validation Rule |
|---|---|---|---|---|---|
| `NODE_ENV` | No | `development` | `production` | `production` | Must be `development`, `test`, or `production` |
| `PORT` | No | `5000` | Auto-injected by Render | Auto-injected by Render | Integer `1–65535` (defaults to `5000`) |
| `MONGO_URL` | **YES** | Dev Atlas URI | Staging Atlas URI (dedicated user) | Prod Atlas URI (dedicated user) | Valid `mongodb://` or `mongodb+srv://`, replica-set required |
| `FRONTEND_URL` | No | `http://localhost:3000` | `https://<staging-frontend>` | `https://<prod-frontend>` | HTTPS non-localhost origin in production; no path/trailing slash |
| `DASHBOARD_URL` | No | `http://localhost:3001` | `https://<staging-dashboard>` | `https://<prod-dashboard>` | HTTPS non-localhost origin in production; no path/trailing slash |
| `OTP_HMAC_SECRET` | **YES** | Dev 32+ char key | Unique random 64-hex key | Unique random 64-hex key | Required `>= 32` chars when `NODE_ENV=production` |
| `JWT_ACCESS_SECRET` | **YES** | Dev 32+ char key | Unique random 64-hex key | Unique random 64-hex key | Required `>= 32` chars when `NODE_ENV=production` |
| `JWT_ISSUER` | No | `nivora-api` | `nivora-api` | `nivora-api` | Optional (defaults to `nivora-api`) |
| `JWT_AUDIENCE` | No | `nivora-client` | `nivora-client` | `nivora-client` | Optional (defaults to `nivora-client`) |
| `CSRF_SECRET` | **YES** | Optional (derived from JWT secret if omitted) | Optional 64-hex random key (recommended) | Optional 64-hex random key (recommended) | If set in prod, must be `>= 32` chars; defaults to HMAC domain-separated key from `JWT_ACCESS_SECRET` |
| `COOKIE_SAME_SITE` | No | `lax` | `lax` | `lax` | Optional: `lax` (recommended same-site custom subdomains), `strict`, or `none` (requires `COOKIE_SECURE=true`) |
| `COOKIE_SECURE` | No | `false` | `true` (default in prod) | `true` (default in prod) | Production startup rejects `COOKIE_SECURE=false`; `SameSite=none` rejects `COOKIE_SECURE=false` |
| `COOKIE_DOMAIN` | No | *(do not set)* | *(do not set)* | *(do not set)* | **Strictly rejected if non-empty** to preserve `__Host-refresh_token` host-only invariant |
| `BREVO_API_KEY` | **YES** | Dev/sandbox key | Staging Brevo API key | Production Brevo API key | Required when `NODE_ENV=production` |
| `BREVO_SENDER_EMAIL` | No | Verified sender | Verified staging sender | Verified prod sender | Valid email (`<= 254` chars), required in prod |
| `BREVO_SENDER_NAME` | No | `NIVORA` | `NIVORA Staging` | `NIVORA` | Optional (defaults to `NIVORA`) |
| `ENABLE_SWAGGER_UI` | No | `true` (auto) | `false` | `false` | Disabled by default in production (`false`) |
| `TRUST_PROXY` | No | `false` | Verify empirically (`1` or `2`) | Exact verified Render hop count | Defaults to `false`; verify `X-Forwarded-For` on staging first |
| `MARKET_SIMULATION_ENABLED` | No | `true` | `true` (single instance ONLY) | `true` (single instance ONLY) | Defaults to `false` in production; enable on **one** process only |
| `MARKET_SIMULATION_INTERVAL_MS` | No | `5000` | `5000` | `5000` | Integer `500–300000` (default `5000`) |
| `MARKET_SIMULATION_MAX_MOVE_BPS` | No | `75` | `75` | `75` | Integer `5–500` (default `75` = 0.75%) |

---

## 3. Public Frontend Variables (`frontend/src/api/authClient.ts` — Vercel Build-Time Public)

| Variable | Secret? | Local Value | Vercel Preview (Staging) | Vercel Production |
|---|---|---|---|---|
| `PORT` | No | `3000` | *(not used by Vercel)* | *(not used by Vercel)* |
| `REACT_APP_API_URL` | No (Public) | `http://localhost:5000` | `https://<staging-api-origin>` | `https://<prod-api-origin>` |
| `REACT_APP_DASHBOARD_URL` | No (Public) | `http://localhost:3001` | `https://<staging-dashboard-origin>` | `https://<prod-dashboard-origin>` |

---

## 4. Trading Dashboard Variables (`dashboard/src/api/client.ts` — Vercel Build-Time Public)

| Variable | Secret? | Local Value | Vercel Preview (Staging) | Vercel Production |
|---|---|---|---|---|
| `PORT` | No | `3001` | *(not used by Vercel)* | *(not used by Vercel)* |
| `REACT_APP_API_URL` | No (Public) | `http://localhost:5000` | `https://<staging-api-origin>` | `https://<prod-api-origin>` |
| `REACT_APP_FRONTEND_URL` | No (Public) | `http://localhost:3000` | `https://<staging-frontend-origin>` | `https://<prod-frontend-origin>` |

> **Security Rule:** Never store `MONGO_URL`, `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `BREVO_API_KEY`, or deploy hook URLs in `REACT_APP_*` or `VITE_*` variables — React embeds them verbatim into client JavaScript bundles.
