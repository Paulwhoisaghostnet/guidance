-- Internal prefill script for Guidance archival bootstrap.
-- This script is intentionally one-shot/operator-run, not a user-facing feature.
-- It hydrates Guidance from archived SQLite datasets:
--   1) Objkt-Advisor: historical creator + sales archive
--   2) web3 simulator nft-pipeline: historical transactions archive

PRAGMA foreign_keys = OFF;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -200000;

ATTACH '/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Objkt-Advisor/data/objkt-advisor.db' AS oa;
ATTACH '/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/web3 simulator/nft-pipeline/data/pipeline.db' AS wp;

BEGIN;

-- 1) Creator profiles from Objkt-Advisor.
INSERT INTO creators
  (
    address,
    name,
    score,
    total_sales,
    total_volume_mutez,
    avg_sale_mutez,
    unique_buyers,
    momentum_24h,
    metrics_json,
    updated_at
  )
SELECT
  lower(c.address),
  c.name,
  COALESCE(c.score_v2, c.score, 0),
  0,
  0,
  NULL,
  0,
  0,
  CASE
    WHEN c.metrics_v2 IS NOT NULL AND trim(c.metrics_v2) <> '' THEN c.metrics_v2
    WHEN c.metrics IS NOT NULL AND trim(c.metrics) <> '' THEN c.metrics
    ELSE json_object('imported_from', 'objkt-advisor')
  END,
  datetime('now')
FROM oa.creators c
WHERE c.address IS NOT NULL
ON CONFLICT(address) DO UPDATE SET
  name = COALESCE(excluded.name, creators.name),
  score = CASE
    WHEN creators.score > excluded.score THEN creators.score
    ELSE excluded.score
  END,
  metrics_json = COALESCE(creators.metrics_json, excluded.metrics_json),
  updated_at = excluded.updated_at;

-- 2) Historical sales archive from Objkt-Advisor into raw_objkt_sales.
INSERT OR IGNORE INTO raw_objkt_sales
  (
    id,
    timestamp,
    level,
    ophash,
    event_opid,
    sale_type,
    event_source,
    token_pk,
    token_contract,
    token_id,
    token_name,
    creator_address,
    creator_name,
    buyer_address,
    seller_address,
    amount,
    currency,
    marketplace_contract,
    marketplace_group,
    marketplace_name,
    price_mutez,
    raw_json
  )
SELECT
  'oa_sale_' || s.id,
  datetime(s.timestamp, 'unixepoch'),
  NULL,
  NULL,
  NULL,
  'listing_sale',
  'objkt_advisor_import',
  t.id,
  lower(t.contract),
  t.token_id,
  t.name,
  lower(t.creator_address),
  c.name,
  lower(s.buyer_address),
  NULL,
  1,
  'tez',
  NULL,
  'objkt',
  'objkt-advisor',
  CAST(ROUND(COALESCE(s.price_xtz, 0) * 1000000.0) AS INTEGER),
  json_object(
    'source', 'objkt-advisor',
    'sale_id', s.id,
    'token_table_id', s.token_table_id,
    'timestamp_unix', s.timestamp,
    'price_xtz', s.price_xtz,
    'buyer_address', s.buyer_address
  )
FROM oa.sales s
LEFT JOIN oa.tokens t ON t.id = s.token_table_id
LEFT JOIN oa.creators c ON lower(c.address) = lower(t.creator_address);

-- 3) Mirror imported Objkt-Advisor sales into normalized market_events.
INSERT OR IGNORE INTO market_events
  (
    event_id,
    source,
    event_type,
    event_subtype,
    timestamp,
    level,
    ophash,
    opid,
    marketplace,
    marketplace_contract,
    marketplace_object_id,
    token_contract,
    token_id,
    token_pk,
    creator_address,
    creator_name,
    seller_address,
    buyer_address,
    bidder_address,
    amount,
    price_mutez,
    price_xtz,
    price_usd,
    currency,
    reverted,
    is_primary,
    raw_json
  )
SELECT
  s.id,
  'objkt_advisor_import',
  'listing_sale',
  'listing_sale',
  s.timestamp,
  s.level,
  s.ophash,
  s.event_opid,
  COALESCE(s.marketplace_group, 'objkt'),
  s.marketplace_contract,
  NULL,
  s.token_contract,
  s.token_id,
  s.token_pk,
  s.creator_address,
  s.creator_name,
  s.seller_address,
  s.buyer_address,
  NULL,
  CAST(COALESCE(s.amount, 1) AS TEXT),
  s.price_mutez,
  CASE
    WHEN s.price_mutez IS NULL THEN NULL
    ELSE (s.price_mutez / 1000000.0)
  END,
  NULL,
  COALESCE(s.currency, 'tez'),
  0,
  CASE
    WHEN s.seller_address IS NULL OR s.seller_address = '' THEN 1
    WHEN s.creator_address IS NOT NULL AND lower(s.creator_address) = lower(s.seller_address) THEN 1
    ELSE 0
  END,
  s.raw_json
FROM raw_objkt_sales s
WHERE s.id LIKE 'oa_sale_%';

-- 4) Historical chain transactions from pipeline archive.
INSERT OR IGNORE INTO raw_tzkt_transactions
  (
    id,
    hash,
    level,
    timestamp,
    initiator,
    sender,
    target,
    amount_mutez,
    entrypoint,
    parameter_json,
    status,
    tx_category,
    is_internal,
    has_internals,
    marketplace
  )
SELECT
  tx.id,
  tx.hash,
  tx.level,
  tx.timestamp,
  NULL,
  lower(tx.sender),
  lower(tx.target),
  COALESCE(tx.amount, 0),
  CASE
    WHEN tx.entrypoint IS NULL THEN NULL
    ELSE lower(tx.entrypoint)
  END,
  tx.parameters,
  COALESCE(tx.status, 'applied'),
  COALESCE(tx.tx_category, CASE WHEN tx.entrypoint IS NULL THEN 'xtz_transfer' ELSE 'legacy_market_tx' END),
  COALESCE(tx.is_internal, 0),
  0,
  COALESCE(
    (
      SELECT mc.marketplace
      FROM marketplace_contracts mc
      WHERE lower(mc.address) = lower(tx.target)
      LIMIT 1
    ),
    CASE WHEN tx.entrypoint IS NULL THEN NULL ELSE 'legacy_nft' END
  )
FROM wp.all_transactions tx;

-- 5) Token transfer archive from pipeline (if present).
INSERT OR IGNORE INTO raw_tzkt_transfers
  (
    id,
    timestamp,
    token_contract,
    token_id,
    from_address,
    to_address,
    amount,
    transaction_id
  )
SELECT
  tf.id,
  tf.timestamp,
  lower(tf.token_contract),
  tf.token_id,
  lower(tf.from_address),
  lower(tf.to_address),
  tf.amount,
  tf.transaction_id
FROM wp.raw_token_transfers tf;

-- 6) Archived aggregate tables (if source rows exist).
INSERT INTO buyer_cex_flow
  (
    address,
    has_cex_funding,
    cex_funding_mutez,
    is_sales_only,
    total_received_mutez,
    total_from_sales_mutez,
    total_spent_on_nfts_mutez,
    updated_at
  )
SELECT
  lower(b.address),
  COALESCE(b.has_cex_funding, 0),
  COALESCE(b.cex_funding_mutez, 0),
  COALESCE(b.is_sales_only, 0),
  COALESCE(b.total_received_mutez, 0),
  COALESCE(b.total_from_sales_mutez, 0),
  0,
  datetime('now')
FROM wp.buyer_cex_flow b
WHERE b.address IS NOT NULL
ON CONFLICT(address) DO UPDATE SET
  has_cex_funding = MAX(buyer_cex_flow.has_cex_funding, excluded.has_cex_funding),
  cex_funding_mutez = MAX(buyer_cex_flow.cex_funding_mutez, excluded.cex_funding_mutez),
  is_sales_only = MAX(buyer_cex_flow.is_sales_only, excluded.is_sales_only),
  total_received_mutez = MAX(buyer_cex_flow.total_received_mutez, excluded.total_received_mutez),
  total_from_sales_mutez = MAX(buyer_cex_flow.total_from_sales_mutez, excluded.total_from_sales_mutez),
  updated_at = excluded.updated_at;

INSERT INTO creator_fund_flow
  (
    address,
    total_sales_mutez,
    sent_to_cex_mutez,
    spent_on_nfts_mutez,
    cashed_out,
    bought_nfts,
    updated_at
  )
SELECT
  lower(c.address),
  COALESCE(c.total_sales_mutez, 0),
  COALESCE(c.sent_to_cex_mutez, 0),
  COALESCE(c.spent_on_nfts_mutez, 0),
  COALESCE(c.cashed_out, 0),
  COALESCE(c.bought_nfts, 0),
  datetime('now')
FROM wp.creator_fund_flow c
WHERE c.address IS NOT NULL
ON CONFLICT(address) DO UPDATE SET
  total_sales_mutez = MAX(creator_fund_flow.total_sales_mutez, excluded.total_sales_mutez),
  sent_to_cex_mutez = MAX(creator_fund_flow.sent_to_cex_mutez, excluded.sent_to_cex_mutez),
  spent_on_nfts_mutez = MAX(creator_fund_flow.spent_on_nfts_mutez, excluded.spent_on_nfts_mutez),
  cashed_out = MAX(creator_fund_flow.cashed_out, excluded.cashed_out),
  bought_nfts = MAX(creator_fund_flow.bought_nfts, excluded.bought_nfts),
  updated_at = excluded.updated_at;

INSERT INTO daily_metrics
  (
    day,
    tx_count,
    transfer_count,
    sales_count,
    volume_mutez,
    unique_buyers,
    unique_sellers,
    unique_creators,
    updated_at
  )
SELECT
  dm.date,
  0,
  0,
  COALESCE(dm.sale_count, 0),
  COALESCE(dm.total_volume_mutez, 0),
  COALESCE(dm.unique_buyers, 0),
  COALESCE(dm.unique_sellers, 0),
  0,
  datetime('now')
FROM wp.daily_metrics dm
ON CONFLICT(day) DO UPDATE SET
  sales_count = MAX(daily_metrics.sales_count, excluded.sales_count),
  volume_mutez = MAX(daily_metrics.volume_mutez, excluded.volume_mutez),
  unique_buyers = MAX(daily_metrics.unique_buyers, excluded.unique_buyers),
  unique_sellers = MAX(daily_metrics.unique_sellers, excluded.unique_sellers),
  updated_at = excluded.updated_at;

INSERT INTO resale_daily_metrics
  (
    day,
    primary_sales,
    resale_sales,
    primary_volume_mutez,
    resale_volume_mutez,
    resale_rate,
    updated_at
  )
SELECT
  substr(r.ts, 1, 10) AS day,
  0 AS primary_sales,
  COUNT(*) AS resale_sales,
  0 AS primary_volume_mutez,
  COALESCE(SUM(r.proceeds_mutez), 0) AS resale_volume_mutez,
  0.0 AS resale_rate,
  datetime('now') AS updated_at
FROM wp.resales r
GROUP BY 1
ON CONFLICT(day) DO UPDATE SET
  resale_sales = MAX(resale_daily_metrics.resale_sales, excluded.resale_sales),
  resale_volume_mutez = MAX(resale_daily_metrics.resale_volume_mutez, excluded.resale_volume_mutez),
  updated_at = excluded.updated_at;

INSERT INTO marketplace_fee_daily
  (
    day,
    marketplace,
    sales_count,
    volume_mutez,
    fee_bps,
    estimated_fees_mutez,
    updated_at
  )
SELECT
  mf.date AS day,
  lower(mf.marketplace) AS marketplace,
  COALESCE(mf.sale_count, 0) AS sales_count,
  COALESCE(mf.volume_mutez, 0) AS volume_mutez,
  CASE
    WHEN COALESCE(mf.volume_mutez, 0) > 0 THEN CAST(ROUND((COALESCE(mf.fees_mutez, 0) * 10000.0) / mf.volume_mutez) AS INTEGER)
    ELSE 0
  END AS fee_bps,
  COALESCE(mf.fees_mutez, 0) AS estimated_fees_mutez,
  datetime('now') AS updated_at
FROM wp.daily_marketplace_fees mf
ON CONFLICT(day, marketplace) DO UPDATE SET
  sales_count = MAX(marketplace_fee_daily.sales_count, excluded.sales_count),
  volume_mutez = MAX(marketplace_fee_daily.volume_mutez, excluded.volume_mutez),
  estimated_fees_mutez = MAX(marketplace_fee_daily.estimated_fees_mutez, excluded.estimated_fees_mutez),
  fee_bps = CASE
    WHEN excluded.fee_bps > 0 THEN excluded.fee_bps
    ELSE marketplace_fee_daily.fee_bps
  END,
  updated_at = excluded.updated_at;

COMMIT;

DETACH oa;
DETACH wp;
