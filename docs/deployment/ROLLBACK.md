# NIVORA — Rollback & Disaster Recovery Runbook

> **Financial Integrity Rule:** Never automatically delete or revert `orders`, `trades`, `holdings`, or `ledger_entries`. Always preserve backward-compatible database schemas so application rollbacks do not require destructive database changes.

---

## 1. Backend Rollback (Render Web Service)

1. Open **Render Dashboard -> `nivora-backend-production` -> Deploys**.
2. Locate the most recent **Live / Succeeded** deploy prior to the faulty release and confirm its Git commit SHA.
3. Click **Rollback to this deploy**.
4. Verify:
   - Render marks the rolled-back deploy as **Live**.
   - `GET <PRODUCTION_API_URL>/health/ready` returns `200 OK` (`{"status":"OK","database":"connected"}`).
   - Run read-only smoke verification:
     ```bash
     SMOKE_MODE=production SMOKE_BACKEND_URL=<prod-api> SMOKE_FRONTEND_URL=<prod-fe> SMOKE_DASHBOARD_URL=<prod-db> node scripts/deployment-smoke-test.mjs
     ```
5. Check Render logs to confirm only one market simulation scheduler started and zero startup validation errors occurred.

---

## 2. Public Frontend Rollback (Vercel `frontend`)

1. Open **Vercel Dashboard -> Frontend Project -> Deployments**.
2. Filter by **Production** deployments and identify the previous known-good deployment.
3. Click the deployment menu (**...**) -> **Instant Rollback**.
4. Confirm homepage (`/`), `/signup`, and static logo/SVG assets load (`200 OK`).

---

## 3. Trading Dashboard Rollback (Vercel `dashboard`)

Rollback the dashboard independently from the public frontend, ensuring API contract compatibility with the active backend version:
1. Open **Vercel Dashboard -> Dashboard Project -> Deployments**.
2. Filter by **Production** deployments and select the previous known-good deployment.
3. Click **... -> Instant Rollback**.
4. Verify direct navigation to `/`, `/markets`, `/orders`, `/holdings`, `/positions`, `/funds`, and `/apps` returns `200 OK` and authenticates cleanly against the active backend.

---

## 4. Database Recovery (MongoDB Atlas — Explicit Approval Required)

**Only initiate a database restore for catastrophic data corruption or accidental data loss — never for routine application bugs.**

1. **Assess Data-Loss Window (RPO):**
   - With Continuous Cloud Backup (PITR): data loss window is up to ~1 minute prior to the chosen restore timestamp.
   - With Scheduled Snapshots only: data loss window equals the elapsed time since the last completed snapshot (up to 1–24 hours).
2. **Obtain Explicit Written Approval** from the project owner before modifying production database state.
3. **Safe Recovery Procedure:**
   - First restore the chosen snapshot or PITR timestamp to a **new isolated cluster** (never overwrite live production blindly) and verify `users`, `practice_accounts`, `orders`, `trades`, `holdings`, and `ledger_entries` counts and mathematical ledger invariants.
   - Put the Render backend into maintenance / temporarily pause writes before cutting `MONGO_URL` over to the verified restored cluster.
   - After cutover, verify `/health/ready` returns `200 OK` and monitor error logs closely.
