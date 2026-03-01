#!/usr/bin/env bash
set -euo pipefail

GUIDANCE_DB="/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Guidance/data/guidance.db"
OA_DB="/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/Objkt-Advisor/data/objkt-advisor.db"
WP_DB="/Users/joshuafarnworth/Desktop/cursor-projects/Sandbox/web3 simulator/nft-pipeline/data/pipeline.db"

CHUNK_SIZE="${CHUNK_SIZE:-20000}"
START_ID="${START_ID:-1}"
END_ID="${END_ID:-}"

if [[ ! -f "$GUIDANCE_DB" ]]; then
  echo "Guidance DB missing: $GUIDANCE_DB" >&2
  exit 1
fi
if [[ ! -f "$OA_DB" ]]; then
  echo "Objkt-Advisor DB missing: $OA_DB" >&2
  exit 1
fi
if [[ ! -f "$WP_DB" ]]; then
  echo "Pipeline DB missing: $WP_DB" >&2
  exit 1
fi

echo "== Preflight =="
echo "Guidance DB: $GUIDANCE_DB"
echo "OA DB:       $OA_DB"
echo "Pipeline DB: $WP_DB"
echo "Chunk size:  $CHUNK_SIZE"

oa_max_id=$(sqlite3 "$OA_DB" "SELECT MAX(id) FROM sales;")
if [[ -z "$oa_max_id" || "$oa_max_id" == "" ]]; then
  echo "No sales found in OA DB" >&2
  exit 1
fi
if [[ -z "$END_ID" ]]; then
  END_ID="$oa_max_id"
fi
if (( START_ID < 1 )); then START_ID=1; fi
if (( END_ID > oa_max_id )); then END_ID="$oa_max_id"; fi

# Step 1: creators + pipeline tx/transfers (one-time upserts).
echo "== Upserting creators + pipeline archive =="
sqlite3 "$GUIDANCE_DB" <<SQL
PRAGMA foreign_keys = OFF;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
PRAGMA cache_size = -200000;
ATTACH '$OA_DB' AS oa;
ATTACH '$WP_DB' AS wp;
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
DETACH oa;
DETACH wp;
SQL

# Step 2: chunked OA sales -> raw_objkt_sales + market_events.
echo "== Chunked sales import: IDs $START_ID..$END_ID =="
start="$START_ID"
while (( start <= END_ID )); do
  end=$(( start + CHUNK_SIZE ))
  if (( end > END_ID + 1 )); then end=$(( END_ID + 1 )); fi
  range_hi=$(( end - 1 ))

  out=$(sqlite3 "$GUIDANCE_DB" <<SQL
PRAGMA foreign_keys = OFF;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA temp_store = MEMORY;
ATTACH '$OA_DB' AS oa;
BEGIN;
INSERT OR IGNORE INTO raw_objkt_sales (
  id, timestamp, level, ophash, event_opid, sale_type, event_source,
  token_pk, token_contract, token_id, token_name,
  creator_address, creator_name, buyer_address, seller_address,
  amount, currency, marketplace_contract, marketplace_group, marketplace_name,
  price_mutez, raw_json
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
WHERE s.id >= $start AND s.id < $end;
SELECT 'raw', changes();

INSERT OR IGNORE INTO market_events (
  event_id, source, event_type, event_subtype, timestamp,
  level, ophash, opid,
  marketplace, marketplace_contract, marketplace_object_id,
  token_contract, token_id, token_pk,
  creator_address, creator_name,
  seller_address, buyer_address, bidder_address,
  amount, price_mutez, price_xtz, price_usd,
  currency, reverted, is_primary, raw_json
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
WHERE s.id >= $start AND s.id < $end;
SELECT 'events', changes();
COMMIT;
DETACH oa;
SQL
)

  raw_added=$(echo "$out" | awk -F'|' '$1=="raw"{print $2}' | tail -n1)
  evt_added=$(echo "$out" | awk -F'|' '$1=="events"{print $2}' | tail -n1)
  raw_added=${raw_added:-0}
  evt_added=${evt_added:-0}

  printf 'chunk %9d..%9d | raw %+7d | events %+7d\n' "$start" "$range_hi" "$raw_added" "$evt_added"
  start="$end"
done

echo "== Final gaps =="
sqlite3 "$GUIDANCE_DB" <<SQL
ATTACH '$OA_DB' AS oa;
ATTACH '$WP_DB' AS wp;
SELECT 'oa_sales_missing', COUNT(*)
FROM oa.sales s
LEFT JOIN raw_objkt_sales g ON g.id = ('oa_sale_' || s.id)
WHERE g.id IS NULL;
SELECT 'oa_events_missing', COUNT(*)
FROM oa.sales s
LEFT JOIN market_events m ON m.event_id = ('oa_sale_' || s.id)
WHERE m.event_id IS NULL;
SELECT 'pipeline_tx_missing', COUNT(*)
FROM wp.all_transactions tx
LEFT JOIN raw_tzkt_transactions g ON g.id = tx.id
WHERE g.id IS NULL;
SELECT 'pipeline_transfer_missing', COUNT(*)
FROM wp.raw_token_transfers tf
LEFT JOIN raw_tzkt_transfers g ON g.id = tf.id
WHERE g.id IS NULL;
DETACH oa;
DETACH wp;
SQL

echo "Chunked prefill complete."
