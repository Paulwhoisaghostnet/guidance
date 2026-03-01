# Guidance AI Agent README

This document is the fast-start context for AI agents working in the Guidance app folder.

## Project mission

Guidance is a production-style Tezos analytics app.

Core objective:
- Maintain a rich local historical dataset.
- Sync only recent deltas from APIs.
- Expose analytics from multiple angles (creator, collector, holder, market structure, flow).

## First files to read

Read these first, in order:
- `server/index.ts`: app boot, API routes, scheduler wiring.
- `server/db.ts`: full SQLite schema + migration/index logic.
- `server/config.ts`: env vars, marketplace config, known contracts/entrypoints.
- `server/services/analytics.ts`: derived metrics and windowed analytics logic.
- `server/services/tzkt.ts`: chain transaction ingestion.
- `server/services/objkt.ts`: Objkt + Teia market/event ingestion.
- `server/services/scheduler.ts`: periodic sync/retention behavior.
- `public/index.html` and `public/app.js`: UI tabs, controls, frontend data flow.

## Runtime model

- Stack: Node.js + TypeScript + Express + better-sqlite3.
- App entry: `server/index.ts`.
- DB path default: `data/guidance.db` (override via `GUIDANCE_DB_PATH`).
- Startup always does:
  - `initDb()`
  - `refreshDerivedMetrics()`
- Then it binds port (`PORT`, default `3210`) and serves API + static dashboard.

## Key data layers

Raw archival layer:
- `raw_tzkt_transactions`
- `raw_tzkt_transfers`
- `raw_objkt_sales`
- `market_events`
- `market_state_snapshots`

Derived analytics layer:
- `daily_metrics`
- `resale_daily_metrics`
- `marketplace_fee_daily`
- `buyer_cex_flow`
- `creator_fund_flow`
- `creators`

Ops/metadata layer:
- `sync_runs`
- `marketplace_contracts`
- `marketplace_wallet_activity`
- `address_labels`
- `data_chunks`
- `xtz_price_daily`

## API groups that matter most

Ingestion/sync:
- `POST /api/sync/tzkt`
- `POST /api/sync/objkt/comprehensive`
- `POST /api/sync/teia/recent`
- `POST /api/sync/objkt/state`
- `POST /api/sync/all`

Analytics:
- `GET /api/analytics/overview`
- `GET /api/analytics/market-angles` (supports fixed windows and custom start/end)
- `GET /api/analytics/wallet/:address`
- `GET /api/analytics/network-health`
- `GET /api/analytics/nft-market`
- `GET /api/analytics/objkt-only`

Admin/data ops:
- `GET /api/admin/scheduler`
- `POST /api/admin/scheduler/run-sync`
- `POST /api/admin/rebuild-creators`
- `POST /api/admin/chunks/rebuild`
- `POST /api/admin/labels/refresh`

## Scheduler behavior

Configured by env vars in `server/config.ts`:
- `GUIDANCE_SYNC_SCHEDULE_ENABLED`
- `GUIDANCE_SYNC_INTERVAL_MINUTES`
- `GUIDANCE_SCHEDULE_TZKT_HOURS`
- `GUIDANCE_SCHEDULE_OBJKT_HOURS`
- Retention equivalents (`GUIDANCE_RETENTION_*`)

Important:
- Scheduler jobs are guarded against overlap (`running` flag in `scheduler.ts`).
- Sync jobs write run metadata into `sync_runs`.

## Historical prefill context

Local archive salvage scripts live under `scripts/`:
- `prefill_from_archives.sql`
- `prefill_chunked.sh`
- `prefill_fast_missing.sql`
- `prefill_fast_nojoins.sql`
- `prefill_fast_nocreatorjoin.sql`

Use case:
- Backfill Guidance DB from historical local sources (Objkt-Advisor + web3 simulator pipeline).
- Goal is a full historical base before scheduler delta-sync.

## Commands

From this folder:
- `npm run dev` starts app (tsx, dev mode).
- `npm run check` runs TypeScript no-emit checks.
- `npm run build` compiles to `dist/`.
- `npm run start` runs compiled server.

## Operational priorities for agents

When changing code:
- Preserve data integrity first.
- Keep ingestion idempotent (`INSERT OR IGNORE`, deterministic IDs, safe upserts).
- Keep heavy analytics in backend SQL, not browser-side.
- Re-run `refreshDerivedMetrics()` after meaningful raw-data changes.
- Rebuild chunks when archive size/shape changes.

When debugging data gaps:
- Compare source DB counts vs Guidance target counts.
- Validate by `missing` joins on stable IDs.
- Check `sync_runs` for failing sources and details JSON.

When handling UX/admin controls:
- Treat Guidance as an end-user product.
- Internal salvage/backfill mechanics should not become mandatory end-user flows.

## Known performance hotspots

- Bulk inserts into indexed tables (`market_events`, `raw_objkt_sales`) can be expensive.
- Large startup `refreshDerivedMetrics()` can delay port bind.
- Joins with `lower(...)` on both sides can crush SQLite performance at scale.

## Minimal safe workflow for substantial data changes

1. Backup `data/guidance.db`.
2. Run migration/import in idempotent form.
3. Verify row parity/gap checks.
4. Run `refreshDerivedMetrics()`.
5. Run `rebuildDataChunks()`.
6. Refresh labels if address/name coverage changed.
7. Start server and verify `/api/admin/scheduler` + key analytics endpoints.

