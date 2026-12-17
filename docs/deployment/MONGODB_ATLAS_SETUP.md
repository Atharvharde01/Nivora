# NIVORA — MongoDB Atlas Setup (Staging & Production Separation)

## 1. Environment Database Topology & Current Hosted Demo Decision

> **Active Hosted Demo Decision:** The first public demo on Render intentionally reuses the existing populated **`Nivora`** database (`nivora_app`, `readWrite@Nivora`).
> - Do **NOT** create another database or run `db:init`, `seed-instruments`, or `seed-market-history`.
> - Do **NOT** drop, reset, truncate, or migrate existing collections.
> - Leave the previously created `nivora_staging` database and `nivora_staging_app` user **unused** (do not delete them yet).
> - Because the hosted demo reads and writes `Nivora`, take a backup/export before sharing the public URL widely.
> - For any future dedicated production deployment, isolate it on a separate `nivora_prod` cluster/database.

| Environment | Database / Cluster | Database User | Required Role |
|---|---|---|---|
| **Local Dev** | Existing Atlas cluster (`Nivora`) | `nivora_app` | `readWrite@Nivora` |
| **Hosted Demo (Current)** | Existing Atlas cluster (`Nivora`) | `nivora_app` | `readWrite@Nivora` |
| **Staging (Unused / Optional)** | Existing `nivora_staging` DB *(currently unused)* | `nivora_staging_app` | Strictly `readWrite@nivora_staging` |
| **Production (Future)** | Dedicated Production Atlas cluster (`M10+` recommended, `nivora_prod`) | `nivora_prod_app` | Strictly `readWrite@nivora_prod` |

**Mandatory Atlas Requirements:**
- **Replica Set Required:** NIVORA executes multi-document ACID MongoDB transactions (`withTransaction`) for order execution, balance debits/credits, holdings, ledger entries, watchlist mutations, and market ticks. Standalone instances are unsupported.
- **TLS Enforced:** Always use `mongodb+srv://` with `?retryWrites=true&w=majority`.
- **Network Access:** Open your Render staging/production service -> **Connect -> Outbound** to copy Render's exact static outbound IP ranges, and allowlist only those CIDR/IP entries in MongoDB Atlas **Network Access**. Do **not** leave `0.0.0.0/0` enabled permanently.
- **Region Co-location:** Deploy the Atlas cluster in the same cloud region as the Render Web Service to drop per-query RTT from ~36 ms to ~1–3 ms.
- **Connection Pool (`backend/src/config/database.ts`):** `maxPoolSize: 25`, `minPoolSize: 2`, `maxIdleTimeMS: 60000`, `waitQueueTimeoutMS: 10000`, `autoIndex: false` and `autoCreate: false` when `NODE_ENV=production`.

---

## 2. Controlled Initialization & Non-Destructive Index Migrations

- By default, `backend/scripts/db-init.ts`, `seed-instruments.ts`, and `seed-market-history.ts` strictly target `NODE_ENV=development` and `/Nivora` (`readWrite@Nivora`). **Never invoke `npm run db:init` automatically in CI or Render deploy hooks.**
- For controlled **one-time staging database initialization (`nivora_staging`)**, all three scripts support an explicit opt-in `--target-db=nivora_staging` flag that enforces exact `/nivora_staging` URI matching, writable replica-set primary check, and strict `readWrite@nivora_staging` role (and permanently refuses `nivora_prod`, `zerodha`, or `test`):
  ```bash
  # Point MONGO_URL strictly to .../nivora_staging with the nivora_staging_app user (readWrite@nivora_staging)
  npm run db:init -- --target-db=nivora_staging
  npm run db:seed:instruments -- --target-db=nivora_staging --dry-run
  npm run db:seed:instruments -- --target-db=nivora_staging --apply
  npm run db:seed:market-history -- --target-db=nivora_staging --dry-run
  npm run db:seed:market-history -- --target-db=nivora_staging --apply
  ```
- Production startup disables `autoIndex` and `autoCreate` so startup never triggers surprise index builds.

### Expand-and-Contract Migration Protocol
1. **Expand:** Add backward-compatible schema support and create new indexes non-destructively (`createIndex` / `Model.createIndexes()`, never `syncIndexes()` or `dropIndex()` automatically).
2. **Deploy:** Roll out the new application release.
3. **Verify:** Run `explain("executionStats")` on hot queries to confirm new index adoption and zero blocking sorts.
4. **Contract (Separate Approved Maintenance Window):** Only after verification, drop superseded/redundant indexes manually with explicit approval. Never alter or delete `ledger_entries`, `trades`, or `orders` history.

### Pending Controlled Index Maintenance (From Phase 6.4 Audit — Manual Approval Required)
1. `market_candles`: partial TTL index `{ openTime: 1 }` (`partialFilterExpression: { interval: "1m" }`, `expireAfterSeconds: 604800` — 7 days) to bound `1m` candle volume while keeping `1d` history indefinitely.
2. `market_index_candles`: same 7-day partial TTL index on `interval: "1m"`.
3. `watchlist_items`: compound `{ userId: 1, sortOrder: 1, createdAt: 1 }` to eliminate in-memory sort.
4. `holdings`: compound `{ practiceAccountId: 1, userId: 1, symbol: 1 }` to eliminate in-memory sort across active + realized-P&L records.
5. Cleanup (after verifying above): drop prefix-redundant `refresh_tokens.sessionId_1` and superseded `watchlist_items_user_sort_order_idx`.

---

## 3. Backups, Retention & Restore Rehearsal (Production)

- **Recommended Tier:** MongoDB Atlas `M10+` with Cloud Backup enabled and **Continuous Cloud Backup (Point-in-Time Recovery / PITR)** enabled.
- **Retention Policy:**
  - Hourly snapshots: retained 2 days.
  - Daily snapshots: retained 7–14 days.
  - Weekly snapshots: retained 4 weeks.
  - PITR oplog window: 7 days (1-minute granularity).
- **Restore Rehearsal:** Quarterly, restore a production snapshot into an isolated temporary staging cluster (never overwriting live production!), run `backend/scripts/smoke-test.ts` ledger reconciliation checks against a sample account, and document recovery time (RTO) and recovery point (RPO).
- **Never disable automated backups** and **never run automated data resets** on staging or production.
