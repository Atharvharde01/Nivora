# NIVORA — Secrets & Credential Management Guide

> **Zero-Leak Rule:** Never commit real secrets to Git, never paste secrets into chat prompts, never echo secrets in GitHub Actions logs, and never place backend secrets in `REACT_APP_*` or `VITE_*` client build variables.

---

## 1. Where Every Secret Lives

| Secret / Credential | Storage Location | Never Store In |
|---|---|---|
| `MONGO_URL` (Staging / Prod) | Render Service Environment (Staging / Prod separately) | Git, Vercel, Frontend/Dashboard bundles, Workflow logs |
| `JWT_ACCESS_SECRET` (32+ chars random) | Render Service Environment (unique per env) | Git, Vercel, Browser storage |
| `OTP_HMAC_SECRET` (32+ chars random) | Render Service Environment (unique per env) | Git, Vercel, Browser storage |
| `CSRF_SECRET` *(optional; 32+ chars random recommended)* | Render Service Environment (unique per env; falls back to HMAC derivation from `JWT_ACCESS_SECRET` if omitted) | Git, Vercel, Browser storage |
| `BREVO_API_KEY` | Render Service Environment (unique per env) | Git, Vercel, Client bundles |
| `RENDER_STAGING_DEPLOY_HOOK_URL` | GitHub Environment `staging` -> Secrets | Repo code, PR workflows, `production` env |
| `RENDER_PRODUCTION_DEPLOY_HOOK_URL` | GitHub Environment `production` -> Secrets | Repo code, `staging` env, `dashboard` pushes |
| `VERCEL_STAGING_*_DEPLOY_HOOK_URL` *(optional)* | GitHub Environment `staging` -> Secrets | Repo code, `production` env |
| `STAGING_SMOKE_AUTH_TOKEN` *(optional)* | GitHub Environment `staging` -> Secrets | `production` env (never use real user accounts) |

---

## 2. Generating Strong Cryptographic Secrets

Generate unique 256-bit (64-hex-character) keys locally via Node.js (never reuse dev defaults in staging or production):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Run once for `JWT_ACCESS_SECRET`, a **second independent time** for `OTP_HMAC_SECRET`, and a **third independent time** for `CSRF_SECRET` per environment (6 distinct keys across staging and production).

---

## 3. Public Configuration Only (Safe for Vercel & GitHub Env Variables)

These are public origin URLs (not secrets) and belong in Vercel Environment Variables and GitHub Environment **Variables** (not Secrets):
- Frontend (Vercel): `REACT_APP_API_URL`, `REACT_APP_DASHBOARD_URL`
- Dashboard (Vercel): `REACT_APP_API_URL`, `REACT_APP_FRONTEND_URL`
- GitHub `staging` Variables: `STAGING_API_URL`, `STAGING_FRONTEND_URL`, `STAGING_DASHBOARD_URL`
- GitHub `production` Variables: `PRODUCTION_API_URL`, `PRODUCTION_FRONTEND_URL`, `PRODUCTION_DASHBOARD_URL`

---

## 4. Rotation & Compromise Response

If any credential is suspected exposed:
1. Rotate the compromised key immediately in its authoritative dashboard (MongoDB Atlas user password, Brevo API key, Render Deploy Hook regeneration, or new `JWT_ACCESS_SECRET` / `OTP_HMAC_SECRET`).
2. Update the value in Render / GitHub Environment Secrets and trigger a clean redeploy.
3. Note: Rotating `JWT_ACCESS_SECRET` invalidates active 15-minute access tokens immediately (users recover cleanly via HttpOnly refresh rotation); rotating `OTP_HMAC_SECRET` invalidates any in-flight 10-minute OTP codes (users simply request a new OTP).
