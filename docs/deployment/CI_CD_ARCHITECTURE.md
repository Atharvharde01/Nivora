# NIVORA — CI/CD & Release Architecture

NIVORA is a three-application monorepo for simulated Indian equity trading using virtual funds (no real money, brokerage connections, or live exchange executions):

| Application | Directory | Stack | Local Port | Hosting Target |
|---|---|---|---:|---|
| **Backend API** | `backend/` | Node.js 22 LTS, Express, TypeScript, Mongoose | `5000` | Render Web Service |
| **Public Frontend** | `frontend/` | React, TypeScript (CRA 5) | `3000` | Vercel Project (`frontend`) |
| **Trading Dashboard** | `dashboard/` | React, TypeScript, MUI, Lightweight Charts | `3001` | Vercel Project (`dashboard`) |
| **Database** | Cloud | MongoDB Atlas (Replica Set required for ACID transactions) | Atlas | Separate Local / Staging / Production DBs |

---

## Release & Branch Topology

| Branch | Purpose | CI Runs | Deployment Target |
|---|---|---|---|
| `dashboard` | Active development branch | Full CI + Dependency Audit | Staging (Render manual hook + Vercel Preview) |
| `main` | Protected stable production branch | Full CI + Dependency Audit | Production (Render manual approval + Vercel Production) |

**Strict Promotion Rule:**
- Pushes to `dashboard` **never** deploy to production automatically.
- Production deployments require merging reviewed, staging-verified code to `main`, passing all CI + runtime dependency gates, typing `DEPLOY-PRODUCTION`, and completing GitHub Environment `production` manual approval.

---

## Workflow Pipeline Overview

```mermaid
flowchart LR
  Push["Push / PR / Dispatch"] --> CI["ci.yml (Parallel)"]
  CI --> BE["Backend: tsc + full unit/integration tests + prod audit"]
  CI --> FE["Frontend: tsc + full tests + strict build"]
  CI --> DB["Dashboard: tsc + full tests + strict build"]
  Push --> SEC["dependency-audit.yml (3 apps + JSON artifacts)"]

  BE & FE & DB & SEC --> Gate["All Gates Passed"]
  Gate -->|"Manual dispatch (staging)"| Stg["staging-deploy.yml -> Render Staging + Vercel Preview"]
  Stg --> StgSmoke["deployment-smoke-test.mjs (staging)"]
  StgSmoke -->|"Promote to main + Manual approval"| Prod["production-deploy.yml (main only)"]
  Prod --> ProdSmoke["deployment-smoke-test.mjs (read-only)"]
```

---

## Pipeline Security Controls

- **Minimal Token Permissions:** Every workflow declares top-level `permissions: contents: read` (and repeats it per job).
- **Verified Commit-SHA Action Pinning:** All third-party actions (`actions/checkout`, `actions/setup-node`, `actions/upload-artifact`) are pinned to verified 40-character full commit SHAs rather than mutable version tags.
- **Zero Untrusted Privilege Escalation:** No `pull_request_target` triggers; no secrets exposed to PR workflows; secrets are passed only via `env:` blocks inside protected deployment environments (`staging` and `production`) and never interpolated directly into shell scripts.
- **Concurrency Safety:** CI runs cancel obsolete in-progress runs per ref (`cancel-in-progress: true`), whereas deployment workflows (`deploy-staging`, `deploy-production`) set `cancel-in-progress: false` so active deployments are never terminated mid-flight.
- **Fail-Closed Quality Gates:** Both `staging-deploy.yml` and `production-deploy.yml` invoke `ci.yml` and `dependency-audit.yml` via `workflow_call`; any failed build, type check, test, or high/critical runtime vulnerability blocks deployment.
