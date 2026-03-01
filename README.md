# Guidance

Guidance is a unified Tezos intelligence project that combines the strongest parts of:

- **Objkt-Advisor**: creator-level scoring and deeper market signal interpretation.
- **TezPulse**: fast, contract-centric activity scanning across major marketplaces.
- **web3 simulator / nft-pipeline**: local-first archival architecture with replayable analytics.

## What Guidance does

1. Archives Tezos marketplace activity into a local SQLite database.
2. Pulls Objkt sales plus marketplace lifecycle events via GraphQL for creator scoring and event-state analytics.
3. Tracks marketplace contracts with confidence-scored discovery (static list + creator/alias inference).
4. Derives deeper analytics:
   - CEX-funded buyer flow
   - creator fund-flow/cashout posture
   - primary vs resale metrics
   - estimated marketplace fees
5. Supports scheduled sync jobs and retention controls.
6. Imports existing historical data from other local Sandbox projects.
7. Serves a browser dashboard with tabbed views for Network Health, NFT Market, Objkt Focus, and Data Ops.

## Tech stack

- Node.js + TypeScript
- Express API + static dashboard
- SQLite (`better-sqlite3`)
- Chart.js (browser charts)

## Run

```bash
cd /Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Guidance
npm install
npm run dev
```

Open: [http://localhost:3210](http://localhost:3210)

## Scripts

- `npm run dev` - start API + dashboard in development
- `npm run check` - TypeScript check
- `npm run build` - compile to `dist/`
- `npm run start` - run compiled build

## API overview

- `POST /api/sync/tzkt` body `{ "hours": 24 }`
- `POST /api/sync/objkt/recent` body `{ "hours": 24, "limit": 1200 }`
- `POST /api/sync/objkt/comprehensive` body `{ "hours": 24, "limit": 1200 }`
- `POST /api/sync/teia/recent` body `{ "hours": 24, "limit": 2000 }`
- `POST /api/sync/objkt/state` body `{ "limit": 1200 }`
- `POST /api/sync/objkt/creator/:address` body `{ "limit": 800 }`
- `POST /api/sync/coingecko` body `{ "days": "max" }` (legacy endpoint; now runs historical + current price workers)
- `POST /api/sync/xtz/historical` body `{ "fromDay": "2017-07-01", "toDay": "2026-02-25" }` (both fields optional)
- `POST /api/sync/xtz/current`
- `POST /api/sync/all` body `{ "tzktHours": 24, "objktHours": 24 }`
- `GET /api/analytics/overview`
- `GET /api/analytics/daily?days=30`
- `GET /api/analytics/contracts`
- `GET /api/analytics/creators?limit=25`
- `GET /api/analytics/score-methodology`
- `GET /api/analytics/network-health?days=60`
- `GET /api/analytics/nft-market?days=60`
- `GET /api/analytics/objkt-only?days=60`
- `GET /api/analytics/market-angles?window=24h`
- `GET /api/analytics/market-angles?window=7d`
- `GET /api/analytics/market-angles?window=36mo`
- `GET /api/analytics/market-angles?window=all`
- `GET /api/analytics/market-angles?start=2025-01-01T00:00:00Z&end=2025-12-31T23:59:59Z`
  - Supports `24h`, `48h`, `72h`, `96h`, `7d`, `14d`, `30d`, `90d`, `6mo`, `12mo`, `36mo`, `all`, `alltime`, and custom `start`/`end`.
- `GET /api/analytics/data-ops`
- `GET /api/analytics/xtz-price?days=180`
- `GET /api/analytics/buyers/cex?limit=25`
- `GET /api/analytics/creators/fund-flow?limit=25`
- `GET /api/analytics/resales?days=30`
- `GET /api/analytics/fees?days=30`
- `GET /api/analytics/insights`
- `GET /api/analytics/fifo-trace?address=<tz>&amountXtz=100&maxHops=3&maxEdges=1200`
- `GET /api/import/inspect`
- `POST /api/import/existing` body `{ "objktSalesLimit": 250000, "web3TxLimit": 200000, "includeObjktCreatorProfiles": true }`
- `GET /api/research/objkt/recent-sales?limit=500`
- `GET /api/research/xtz/cex-receipts?limit=500`
- `GET /api/admin/scheduler`
- `POST /api/admin/scheduler/run-sync`
- `POST /api/admin/scheduler/run-retention`
- `POST /api/admin/retention/run` body `{ "keepDays": 180 }`
- `POST /api/admin/rebuild-creators`
- `GET /api/sync/runs?limit=20`

## Data location

Default database path:

`/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Guidance/data/guidance.db`

You can override with env var:

`GUIDANCE_DB_PATH=/custom/path/guidance.db`

Core archival tables:

- `raw_tzkt_transactions`
- `raw_tzkt_transfers`
- `raw_objkt_sales`
- `market_events`
- `market_state_snapshots`
- `marketplace_wallet_activity`
- `marketplace_contracts`
- `creators`
- `daily_metrics`
- `buyer_cex_flow`
- `creator_fund_flow`
- `resale_daily_metrics`
- `marketplace_fee_daily`

Research exports are saved under:

`/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Guidance/data/research`

## Environment variables (optional)

- `PORT` (default `3210`)
- `TZKT_BASE_URL` (default `https://api.tzkt.io/v1`)
- `OBJKT_GRAPHQL` (default `https://data.objkt.com/v3/graphql`)
- `TEIA_GRAPHQL` (default `https://teztok.teia.rocks/v1/graphql`)
- `COINGECKO_BASE_URL` (default `https://api.coingecko.com/api/v3`)
- `COINGECKO_API_KEY` (optional; improves rate limits)
- `COINGECKO_SYNC_DAYS` (default `365`)
- `CRYPTOCOMPARE_BASE_URL` (default `https://min-api.cryptocompare.com`)
- `XTZ_ICO_DAY` (default `2017-07-01`, historical sync anchor)
- `GUIDANCE_DB_PATH` (default `./data/guidance.db`)
- `GUIDANCE_SYNC_SCHEDULE_ENABLED` (`true|false`, default `false`)
- `GUIDANCE_SYNC_INTERVAL_MINUTES` (default `30`)
- `GUIDANCE_SCHEDULE_TZKT_HOURS` (default `2`)
- `GUIDANCE_SCHEDULE_OBJKT_HOURS` (default `2`)
- `GUIDANCE_RETENTION_SCHEDULE_ENABLED` (`true|false`, default `false`)
- `GUIDANCE_RETENTION_INTERVAL_HOURS` (default `24`)
- `GUIDANCE_RETENTION_KEEP_DAYS` (default `180`)
