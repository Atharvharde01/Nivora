# NIVORA — Environment Variable Matrix

Every variable below is verified directly against source code (`backend/src/config/env.ts`, `frontend/src/api/authClient.ts`, `dashboard/src/api/client.ts`). Placeholder domains (`*.nivora.example`) are examples only — replace them with your verified staging and production domains.

---

## 1. Environment Topology Separation

| Layer | Local | Hosted Demo (Single-Origin Vercel + Render) | Future Isolated Production |
|---|---|---|---|
| **Backend URL** | `http://localhost:5000` | `https://nivora-3it1.onrender.com` *(proxied via Vercel)* | `https://api.<owned-domain>` *(or dedicated Render proxy)* |
| **Frontend URL** | `http://localhost:3000` | `https://nivora-demo.vercel.app` | `https://www.<owned-domain>` |
| **Dashboard URL** | `http://localhost:3001` | `https://nivora-demo.vercel.app/dashboard` | `https://app.<owned-domain>` *(or `/dashboard`)* |
| **MongoDB Atlas DB** | Existing `Nivora` DB | Existing `Nivora` DB (`nivora_app`) — *back up before sharing publicly* | Dedicated `nivora_prod` DB/cluster |
| **Approval Required** | None | Manual dispatch / deploy | Manual dispatch (`main` only) + Required Reviewer |

> **Current Demo Database Decision:** The hosted demo intentionally reuses the existing populated `Nivora` database (`nivora_app`) with **no** `db:init` or seed run. `nivora_staging` remains unused (do not delete). For future isolated production, use a separate `nivora_prod` cluster and never reuse JWT/OTP signing secrets across environments.

---

## 2. Backend Variables (`backend/src/config/env.ts` — Render Runtime Only)

| Variable | Secret? | Local Value | Staging Value | Production Value | Validation Rule |
|---|---|---|---|---|---|
| `NODE_ENV` | No | `development` | `production` | `production` | Must be `development`, `test`, or `production` |
| `PORT` | No | `5000` | Auto-injected by Render | Auto-injected by Render | Integer `1–65535` (defaults to `5000`) |
| `MONGO_URL` | **YES** | Existing `Nivora` Atlas URI | Existing `Nivora` Atlas URI (`nivora_app`) | Prod Atlas URI (dedicated user) | Valid `mongodb://` or `mongodb+srv://`, replica-set required; production requires explicit non-`test` DB path (e.g. `/Nivora`) |
| `FRONTEND_URL` | No | `http://localhost:3000` | `https://nivora-demo.vercel.app` | `https://<prod-frontend>` | HTTPS non-localhost origin in production; no path/trailing slash |
| `DASHBOARD_URL` | No | `http://localhost:3001` | `https://nivora-demo.vercel.app` *(NO `/dashboard`)* | `https://<prod-dashboard>` | HTTPS non-localhost origin in production; no path/trailing slash |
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
| `TRUST_PROXY` | No | `false` | Start `false`; verify empirically behind Vercel + Render | Exact verified hop count | Defaults to `false`; verify `X-Forwarded-For` on live Render first |
| `MARKET_SIMULATION_ENABLED` | No | `true` | `true` (single instance ONLY) | `true` (single instance ONLY) | Defaults to `false` in production; enable on **one** process only |
| `MARKET_SIMULATION_INTERVAL_MS` | No | `5000` | `5000` | `5000` | Integer `500–300000` (default `5000`) |
| `MARKET_SIMULATION_MAX_MOVE_BPS` | No | `75` | `75` | `75` | Integer `5–500` (default `75` = 0.75%) |

---

## 3. Public Frontend Variables (`frontend/src/api/authClient.ts` — Vercel Build-Time Public)

| Variable | Secret? | Local Value | Vercel Preview (Staging) | Vercel Production |
|---|---|---|---|---|
| `PORT` | No | `3000` | *(not used by Vercel)* | *(not used by Vercel)* |
| `REACT_APP_API_URL` | No (Public) | `http://localhost:5000` | `/` *(injected by `scripts/build-vercel.mjs`)* | `/` *(or custom API origin)* |
| `REACT_APP_DASHBOARD_URL` | No (Public) | `http://localhost:3001` | `/dashboard` *(injected by `scripts/build-vercel.mjs`)* | `/dashboard` *(or custom dashboard origin)* |

---

## 4. Trading Dashboard Variables (`dashboard/src/api/client.ts` — Vercel Build-Time Public)

| Variable | Secret? | Local Value | Single-Origin Vercel | Future Split Production |
|---|---|---|---|---|
| `PORT` | No | `3001` | *(not used by Vercel)* | *(not used by Vercel)* |
| `PUBLIC_URL` | No (Public) | *(unset)* | `/dashboard` *(injected by `scripts/build-vercel.mjs`)* | `/dashboard` *(or unset if root)* |
| `REACT_APP_API_URL` | No (Public) | `http://localhost:5000` | `/` *(injected by `scripts/build-vercel.mjs`)* | `/` *(or custom API origin)* |
| `REACT_APP_FRONTEND_URL` | No (Public) | `http://localhost:3000` | `/` *(injected by `scripts/build-vercel.mjs`)* | `/` *(or custom frontend origin)* |

> **Security Rule:** Never store `MONGO_URL`, `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `BREVO_API_KEY`, or deploy hook URLs in `REACT_APP_*` or `VITE_*` variables — React embeds them verbatim into client JavaScript bundles.
