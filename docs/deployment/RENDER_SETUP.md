# NIVORA — Render Backend Deployment Setup

## 1. Service Configuration (Hosted Demo & Future Separate Production)

For the **current single-origin hosted demo**, create one Render Web Service:
- **Hosted Demo Backend:** `nivora-backend` -> `https://nivora-3it1.onrender.com` (branch: `dashboard`, **Auto-Deploy: Off** — triggered manually or via GitHub Actions after CI passes).
- **Future Dedicated Production:** Create a separate Render Web Service (e.g. `nivora-backend-production`, branch `main`, **Auto-Deploy: Off**) with its own dedicated production database and secrets before serving external production traffic.

| Setting | Verified Value |
|---|---|
| **Runtime** | Node (`22.x` LTS; set `NODE_VERSION=22` if needed) |
| **Root Directory** | `backend` |
| **Build Command** | `MONGOMS_DISABLE_POSTINSTALL=1 npm ci --include=dev && npm run build` |
| **Start Command** | `npm start` (`node dist/index.js`) |
| **Health Check Path** | `/health/ready` |
| **Instance Count** | **1** (single-instance MVP; required while market simulation runs in-process) |
| **Region** | Same cloud region as MongoDB Atlas cluster (recommended: `Singapore` / `Mumbai`-nearest to minimize Atlas RTT) |

> **Important:**
> - Never run `npm run dev` (`tsx watch`) in staging or production.
> - Because `NODE_ENV=production` causes `npm ci` to skip `devDependencies` (including the locked `typescript@5.4.5` compiler and `@types/*`), keep `--include=dev` in the Render Build Command (so Render never falls back to a mismatched global `tsc`) and keep `MONGOMS_DISABLE_POSTINSTALL=1` so `mongodb-memory-server` does not download a test `mongod` binary during build.
> - Never run `npm run db:init` automatically in the Render build or start command.
> - Backend binds explicitly to `0.0.0.0` and listens on `process.env.PORT` automatically injected by Render (local development port remains `5000`).
> - Set **both** `FRONTEND_URL` and `DASHBOARD_URL` to the exact Vercel origin (e.g. `https://nivora-demo.vercel.app`) with **no trailing slash and no `/dashboard` path**.
> - `MONGO_URL` **must** include an explicit database path (e.g. `/Nivora?retryWrites=true&w=majority`). In production, startup rejects an empty database path (which would silently default to `test`) or `/test`, and forwards `dbName` explicitly to Mongoose.
> - If your Render hostname differs from `https://nivora-3it1.onrender.com`, update the 4 external rewrite `destination` URLs in root `vercel.json` to match.
> - Copy the service's static outbound IP ranges from Render -> **Connect -> Outbound** and add them to MongoDB Atlas **Network Access** instead of permanently using `0.0.0.0/0`.

---

## 2. Deploy Hook Integration

1. In Render Dashboard -> Select Service -> **Settings -> Deploy Hook**.
2. Copy the secret Deploy Hook URL:
   - Store the staging hook in GitHub Environment `staging` secret **`RENDER_STAGING_DEPLOY_HOOK_URL`**.
   - Store the production hook in GitHub Environment `production` secret **`RENDER_PRODUCTION_DEPLOY_HOOK_URL`**.
3. Never hardcode deploy hooks in YAML, scripts, or documentation.

---

## 3. Reverse Proxy & `TRUST_PROXY` Staging Verification (Mandatory)

Render (and the upstream Vercel reverse proxy) routes inbound traffic through Vercel edge, Cloudflare edge servers, and Render load balancers before Express receives the request (`backend/src/app.ts` defaults `trust proxy` to `false`).

Before setting `TRUST_PROXY` to a non-false value:
1. Deploy the backend with `TRUST_PROXY=false`.
2. Send a test request through the Vercel URL from a known client IP and inspect Render request headers (`x-forwarded-for`, `cf-connecting-ip`).
3. Determine the exact hop count added by Vercel + Cloudflare + Render.
4. Set `TRUST_PROXY=<exact_hop_count>`, verify rate limiting keys by client IP and rejects spoofed `X-Forwarded-For` values, then mirror the verified hop count to any future production service.

---

## 4. Market Simulation Engine Deployment Rule

`backend/src/modules/market-simulation/market-simulation.scheduler.ts` enforces a process-wide duplicate-scheduler lock (`DUPLICATE_SCHEDULER_ACTIVE`), preventing multiple timers inside one Node.js process.

- **Single-Instance MVP (Current):** Keep Render instance count at `1` and set `MARKET_SIMULATION_ENABLED=true`.
- **Future Multi-Instance Scaling (>1 API replica):** Set `MARKET_SIMULATION_ENABLED=false` on all HTTP API instances and run **exactly one** dedicated Render Background Worker service owning the market simulation scheduler (or add a MongoDB TTL leader-election lease).

---

## 5. Graceful Shutdown & Readiness

- `backend/index.ts` handles `SIGTERM` and `SIGINT` emitted by Render during zero-downtime rolling deploys: stops the market simulation scheduler cleanly (draining any active tick), closes the HTTP server, disconnects Mongoose cleanly, and enforces a 10-second unreferenced drain timeout.
- `/health/ready` pings MongoDB (`db.command({ ping: 1 })`) and returns `{ "status": "OK", "database": "connected" }` (`200`) or `{ "status": "ERROR", "database": "disconnected" }` (`503`) without exposing connection URIs or internals.

---

## 6. Reference Blueprint (For Review Only)

A non-active Blueprint reference template is provided at [render.blueprint.example.yaml](./render.blueprint.example.yaml). Do **not** rename it to root `render.yaml` or apply it if Render services already exist, as applying a Blueprint can provision duplicate services.
