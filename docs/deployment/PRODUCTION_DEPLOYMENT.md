# NIVORA — Production Deployment Runbook

> **Hard Policy:** Never deploy `dashboard` directly to production. Production deploys exclusively from the protected `main` branch after staging sign-off and explicit manual approval.

---

## 1. Pre-Production Checklist (All Must Be Green)

- [ ] All staging checks in [STAGING_DEPLOYMENT.md](./STAGING_DEPLOYMENT.md) passed, including real-browser OTP login, refresh rotation, logout, SPA direct navigation, `TRUST_PROXY` hop verification, and cookie/CSRF topology confirmation.
- [ ] Dedicated Production MongoDB Atlas cluster (`M10+`, backups + PITR enabled, least-privilege `readWrite@nivora_prod` user) is provisioned and initialized via controlled migration steps.
- [ ] Dedicated Render Production Web Service (`branch: main`, `autoDeploy: false`, `instanceCount: 1`, `MARKET_SIMULATION_ENABLED=true`, `ENABLE_SWAGGER_UI=false`, verified `TRUST_PROXY`) has unique production secrets (`MONGO_URL`, `JWT_ACCESS_SECRET`, `OTP_HMAC_SECRET`, `BREVO_API_KEY`).
- [ ] Both Vercel Production projects (`frontend/` and `dashboard/`) have Production branch pinned to `main` and Production `REACT_APP_*` URLs set to verified production HTTPS domains.
- [ ] GitHub Environment `production` has Required Reviewers enabled (where supported by plan), deployment branch restricted strictly to `main`, and `RENDER_PRODUCTION_DEPLOY_HOOK_URL` + `PRODUCTION_*_URL` configured.
- [ ] Changes have been explicitly authorized and merged into `main`.

---

## 2. Executing a Production Release

1. Confirm all status checks on `main` (`CI Quality Gate`, `Audit (backend)`, `Audit (frontend)`, `Audit (dashboard)`) are green.
2. Open **GitHub -> Actions -> `NIVORA Production Deploy` -> Run workflow**.
3. Select branch **`main`** *(selecting any other branch fails immediately in `validate-release-ref`)*.
4. Type exact confirmation string: **`DEPLOY-PRODUCTION`**.
5. Wait for `ci-gates` and `security-gate` to finish.
6. When the workflow pauses at the **`production`** environment gate, the designated reviewer inspects the commit SHA and clicks **Approve and deploy**.
7. `deploy-backend-production` triggers `RENDER_PRODUCTION_DEPLOY_HOOK_URL` and waits for `/health/ready` to return `200 OK` (`database: "connected"`).
8. `production-read-only-smoke-tests` runs `scripts/deployment-smoke-test.mjs` with `SMOKE_MODE=production` and `SMOKE_ALLOW_STAGING_TRADING=false` (strictly read-only — never sends OTP emails or touches production financial records).
9. Confirm Vercel Production builds for `frontend` and `dashboard` on `main` are Ready and complete [POST_DEPLOYMENT_CHECKLIST.md](./POST_DEPLOYMENT_CHECKLIST.md).
