# NIVORA — GitHub Actions Setup Guide

## 1. Workflows Installed Under `.github/workflows/`

| Workflow File | Triggers | Purpose |
|---|---|---|
| `.github/workflows/ci.yml` | Push (`dashboard`, `main`), PR (`main`, `dashboard`), `workflow_dispatch`, `workflow_call` | Parallel Backend, Frontend, and Dashboard build, type-check, test, and backend runtime audit gates |
| `.github/workflows/dependency-audit.yml` | Push (`dashboard`, `main`), PR, weekly Monday `06:00 UTC`, `workflow_dispatch`, `workflow_call` | Lockfile verification, `--omit=dev` + full `npm audit` JSON artifacts, honest runtime vs CRA-5 toolchain classification |
| `.github/workflows/staging-deploy.yml` | `workflow_dispatch` only | Runs `ci.yml` + `dependency-audit.yml`, triggers Render staging deploy hook, triggers optional Vercel preview hooks, runs staging smoke tests |
| `.github/workflows/production-deploy.yml` | `workflow_dispatch` only (`main` branch enforced) | Blocks non-`main` refs, requires `DEPLOY-PRODUCTION` confirmation, runs `ci.yml` + `dependency-audit.yml`, pauses for GitHub Environment `production` approval, triggers Render production hook, runs strictly read-only smoke checks |

---

## 2. Verified Pinned Third-Party Actions

All workflows pin actions to full 40-character commit SHAs verified directly against official GitHub releases:

| Action | Tag | Verified Commit SHA |
|---|---|---|
| `actions/checkout` | `v4.4.0` | `11d5960a326750d5838078e36cf38b85af677262` |
| `actions/setup-node` | `v4.4.0` | `49933ea5288caeca8642d1e84afbd3f7d6820020` |
| `actions/upload-artifact` | `v4.6.2` | `ea165f8d65b6e75b540449e92b4886f43607fa02` |

---

## 3. Required GitHub Repository & Environment Setup

Open **GitHub Repository -> Settings**:

### Step A — Create Two Deployment Environments
Navigate to **Settings -> Environments**:

1. **`staging`**
   - Deployment branches: restrict to **`dashboard`** (selected branch rule).
   - Environment Secrets:
     - `RENDER_STAGING_DEPLOY_HOOK_URL` *(required to trigger Render staging deploys)*
     - `VERCEL_STAGING_FRONTEND_DEPLOY_HOOK_URL` *(optional; omit if using Vercel native Git previews)*
     - `VERCEL_STAGING_DASHBOARD_DEPLOY_HOOK_URL` *(optional; omit if using Vercel native Git previews)*
     - `STAGING_SMOKE_AUTH_TOKEN` *(optional isolated staging-only JWT; never a real user)*
   - Environment Variables (non-secret URLs):
     - `STAGING_API_URL` (e.g. `https://api.staging.<owned-domain>`)
     - `STAGING_FRONTEND_URL` (e.g. `https://www.staging.<owned-domain>`)
     - `STAGING_DASHBOARD_URL` (e.g. `https://app.staging.<owned-domain>`)
     - `STAGING_SMOKE_ALLOW_TRADING` (`false` by default)

2. **`production`**
   - **Protection Rules** (available on public repositories and GitHub Pro/Team/Enterprise private repositories):
     - Enable **Required reviewers** and add repository owner(s).
     - Enable **Deployment branches and tags -> Selected branches -> `main` only**.
   - **GitHub Plan Limitation Fallback:** If the repository is private on a GitHub Free plan (where Environment Required Reviewers are unavailable), `production-deploy.yml` still enforces:
     1. Manual `workflow_dispatch` only (never auto-triggered on push).
     2. Hard `refs/heads/main` branch assertion (aborts immediately on `dashboard`).
     3. Explicit `confirm_production_deploy == "DEPLOY-PRODUCTION"` typed confirmation.
     4. Full CI + runtime security gates before touching the production deploy hook.
     5. Recommended extra safeguard: disable Render auto-deploy on the production service so only reviewed releases deploy.
   - Environment Secrets:
     - `RENDER_PRODUCTION_DEPLOY_HOOK_URL`
   - Environment Variables:
     - `PRODUCTION_API_URL`
     - `PRODUCTION_FRONTEND_URL`
     - `PRODUCTION_DASHBOARD_URL`

### Step B — Branch Protection on `main`
Under **Settings -> Branches -> Add branch protection rule** for `main`:
- Require status checks to pass before merging: select **`CI Quality Gate`** and **`Audit (backend)`**, **`Audit (frontend)`**, **`Audit (dashboard)`**.
- Block force pushes and branch deletions on `main`.
