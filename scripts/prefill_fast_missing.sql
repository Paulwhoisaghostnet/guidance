PRAGMA foreign_keys = OFF;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -200000;

ATTACH '/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Objkt-Advisor/data/objkt-advisor.db' AS oa;
ATTACH '/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/web3 simulator/nft-pipeline/data/pipeline.db' AS wp;

-- 1) Creators + pipeline (idempotent)
BEGIN;
INSERT INTO creators (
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
  score = CASE WHEN creators.score > excluded.score THEN creators.score ELSE excluded.score END,
  metrics_json = COALESCE(creators.metrics_json, excluded.metrics_json),
  updated_at = excluded.updated_at;

INSERT OR IGNORE INTO raw_tzkt_transactions (
  id, hash, level, timestamp, initiator, sender, target, amount_mutez,
  entrypoint, parameter_json, status, tx_category, is_internal, has_internals, marketplace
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
  CASE WHEN tx.entrypoint IS NULL THEN NULL ELSE lower(tx.entrypoint) END,
  tx.parameters,
  COALESCE(tx.status, 'applied'),
  COALESCE(tx.tx_category, CASE WHEN tx.entrypoint IS NULL THEN 'xtz_transfer' ELSE 'legacy_market_tx' END),
  COALESCE(tx.is_internal, 0),
  0,
  COALESCE((SELECT mc.marketplace FROM marketplace_contracts mc WHERE lower(mc.address)=lower(tx.target) LIMIT 1),
           CASE WHEN tx.entrypoint IS NULL THEN NULL ELSE 'legacy_nft' END)
FROM wp.all_transactions tx;

INSERT OR IGNORE INTO raw_tzkt_transfers (
  id, timestamp, token_contract, token_id, from_address, to_address, amount, transaction_id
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
COMMIT;

-- 2) Insert only missing OA sales into raw_objkt_sales.
BEGIN;
INSERT OR IGNORE INTO raw_objkt_sales (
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
LEFT JOIN oa.creators c ON lower(c.address) = lower(t.creator_address)
LEFT JOIN raw_objkt_sales g ON g.id = ('oa_sale_' || s.id)
WHERE g.id IS NULL;
COMMIT;

-- 3) Bulk-load missing market_events with non-primary indexes dropped for speed.
DROP INDEX IF EXISTS idx_market_events_ts;
DROP INDEX IF EXISTS idx_market_events_source_type;
DROP INDEX IF EXISTS idx_market_events_marketplace;
DROP INDEX IF EXISTS idx_market_events_token;
DROP INDEX IF EXISTS idx_market_events_buyer;
DROP INDEX IF EXISTS idx_market_events_seller;
DROP INDEX IF EXISTS idx_market_events_creator;
DROP INDEX IF EXISTS idx_market_events_subtype;
DROP INDEX IF EXISTS idx_market_events_object;

BEGIN;
INSERT OR IGNORE INTO market_events (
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
  'oa_sale_' || s.id,
  'objkt_advisor_import',
  'listing_sale',
  'listing_sale',
  datetime(s.timestamp, 'unixepoch'),
  NULL,
  NULL,
  NULL,
  'objkt',
  NULL,
  NULL,
  lower(t.contract),
  t.token_id,
  t.id,
  lower(t.creator_address),
  c.name,
  NULL,
  lower(s.buyer_address),
  NULL,
  '1',
  CAST(ROUND(COALESCE(s.price_xtz, 0) * 1000000.0) AS INTEGER),
  COALESCE(s.price_xtz, 0),
  NULL,
  'tez',
  0,
  1,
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
LEFT JOIN oa.creators c ON lower(c.address) = lower(t.creator_address)
LEFT JOIN market_events m ON m.event_id = ('oa_sale_' || s.id)
WHERE m.event_id IS NULL;
COMMIT;

CREATE INDEX IF NOT EXISTS idx_market_events_ts ON market_events(timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_source_type ON market_events(source, event_type, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_marketplace ON market_events(marketplace, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_token ON market_events(token_contract, token_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_buyer ON market_events(buyer_address, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_seller ON market_events(seller_address, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_creator ON market_events(creator_address, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_subtype ON market_events(event_subtype, timestamp);
CREATE INDEX IF NOT EXISTS idx_market_events_object ON market_events(marketplace_object_id);

-- 4) Optional aggregate tables from pipeline archive.
BEGIN;
INSERT INTO buyer_cex_flow (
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

INSERT INTO creator_fund_flow (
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
COMMIT;

DETACH oa;
DETACH wp;
