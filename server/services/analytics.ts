import { KNOWN_CEX_ADDRESSES, MARKETPLACES } from "../config";
import { db } from "../db";
import { getLatestXtzPrice } from "./coingecko";
import { refreshAddressLabelsLocal } from "./labels";
import { getScoreMethodology } from "./objkt";

function countRows(table: string): number {
  const row = db.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number };
  return Number(row.c);
}

function cexPlaceholders(count = KNOWN_CEX_ADDRESSES.length): string {
  return Array.from({ length: count }, () => "?").join(",");
}

const objktContracts = new Set(
  (MARKETPLACES.find((m) => m.name === "objkt")?.contracts || []).map((c) => c.toLowerCase())
);
const MAX_REASONABLE_XTZ_MUTEZ = 100_000_000_000_000; // 100M XTZ cap to avoid overflow from token-priced events.

function saleXtzMutezExpr(alias?: string): string {
  const p = alias ? `${alias}.` : "";
  return `MIN(COALESCE(${p}normalized_price_mutez, CASE WHEN lower(COALESCE(${p}currency, '')) IN ('', 'xtz', 'tez') THEN COALESCE(${p}price_mutez, 0) ELSE 0 END), ${MAX_REASONABLE_XTZ_MUTEZ})`;
}

function eventXtzMutezExpr(alias?: string): string {
  const p = alias ? `${alias}.` : "";
  return `CASE
    WHEN lower(COALESCE(${p}currency, '')) IN ('', 'xtz', 'tez') THEN MIN(COALESCE(${p}price_mutez, 0), ${MAX_REASONABLE_XTZ_MUTEZ})
    WHEN ${p}price_xtz IS NOT NULL AND ${p}price_xtz > 0 AND ${p}price_xtz <= 500.0 THEN MIN(CAST(ROUND(${p}price_xtz * 1000000.0) AS INTEGER), ${MAX_REASONABLE_XTZ_MUTEZ})
    ELSE 0
  END`;
}

function resolveDaysWindow(days: number, fallback = 30): { days: number; sinceIso: string; sinceDay: string } {
  const safeDays = Number.isFinite(days) ? Math.max(1, Math.min(3650, Math.floor(days))) : fallback;
  const sinceIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
  return { days: safeDays, sinceIso, sinceDay: sinceIso.slice(0, 10) };
}

function parseCreatorMetrics(metricsJson: string | null | undefined): {
  framework: string | null;
  components: Record<string, number> | null;
  inputs: Record<string, number> | null;
} {
  if (!metricsJson) {
    return { framework: null, components: null, inputs: null };
  }
  try {
    const parsed = JSON.parse(metricsJson) as {
      framework?: string;
      components?: Record<string, number>;
      inputs?: Record<string, number>;
    };
    return {
      framework: parsed.framework || null,
      components: parsed.components || null,
      inputs: parsed.inputs || null,
    };
  } catch {
    return { framework: null, components: null, inputs: null };
  }
}

const WINDOW_HOURS: Record<string, number | null> = {
  "24h": 24,
  "48h": 48,
  "72h": 72,
  "96h": 96,
  "7d": 24 * 7,
  "14d": 24 * 14,
  "30d": 24 * 30,
  "90d": 24 * 90,
  "6mo": 24 * 30 * 6,
  "12mo": 24 * 365,
  "36mo": 24 * 365 * 3,
  all: null,
  alltime: null,
};

type MarketWindowInput = {
  window?: string;
  start?: string;
  end?: string;
};

type ResolvedMarketWindow = {
  key: string;
  startIso: string | null;
  endIso: string | null;
  hours: number | null;
  bucket: "hour" | "day" | "week" | "month";
  whereClause: string;
  params: unknown[];
};

function toIsoSafe(value: string | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function toDayString(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().slice(0, 10);
}

function resolveMarketWindow(input: MarketWindowInput): ResolvedMarketWindow {
  const now = new Date();
  const windowRaw = String(input.window || "30d").trim().toLowerCase();
  const presetHours = Object.prototype.hasOwnProperty.call(WINDOW_HOURS, windowRaw) ? WINDOW_HOURS[windowRaw] : WINDOW_HOURS["30d"];

  const customStart = toIsoSafe(input.start);
  const customEnd = toIsoSafe(input.end) || now.toISOString();

  let key = windowRaw;
  let startIso: string | null = null;
  let endIso: string | null = null;
  let hours: number | null = presetHours;

  if (customStart || input.end) {
    key = "custom";
    startIso = customStart;
    endIso = customEnd;
    if (startIso && endIso) {
      const ms = new Date(endIso).getTime() - new Date(startIso).getTime();
      hours = ms > 0 ? ms / (1000 * 60 * 60) : 0;
    } else {
      hours = null;
    }
  } else if (presetHours !== null) {
    startIso = new Date(now.getTime() - presetHours * 60 * 60 * 1000).toISOString();
    endIso = now.toISOString();
  }

  if (startIso && endIso && new Date(startIso).getTime() > new Date(endIso).getTime()) {
    const swappedStart = endIso;
    const swappedEnd = startIso;
    startIso = swappedStart;
    endIso = swappedEnd;
  }

  let bucket: ResolvedMarketWindow["bucket"] = "day";
  if (hours !== null) {
    if (hours <= 96) bucket = "hour";
    else if (hours <= 24 * 180) bucket = "day";
    else if (hours <= 24 * 365 * 2) bucket = "week";
    else bucket = "month";
  }

  const params: unknown[] = [];
  let whereClause = "";
  if (startIso && endIso) {
    whereClause = "WHERE timestamp >= ? AND timestamp <= ?";
    params.push(startIso, endIso);
  } else if (startIso) {
    whereClause = "WHERE timestamp >= ?";
    params.push(startIso);
  } else if (endIso) {
    whereClause = "WHERE timestamp <= ?";
    params.push(endIso);
  }

  return {
    key,
    startIso,
    endIso,
    hours,
    bucket,
    whereClause,
    params,
  };
}

function marketBucketExpr(bucket: ResolvedMarketWindow["bucket"]): string {
  switch (bucket) {
    case "hour":
      return `substr(timestamp, 1, 13) || ':00:00Z'`;
    case "week":
      return `strftime('%Y-W%W', timestamp)`;
    case "month":
      return `substr(timestamp, 1, 7)`;
    case "day":
    default:
      return `substr(timestamp, 1, 10)`;
  }
}

export function refreshDailyMetrics(): void {
  db.prepare(`DELETE FROM daily_metrics`).run();
  db.prepare(`
    INSERT INTO daily_metrics
      (day, tx_count, transfer_count, sales_count, volume_mutez, unique_buyers, unique_sellers, unique_creators, updated_at)
    WITH
      days AS (
        SELECT substr(timestamp, 1, 10) AS day FROM raw_tzkt_transactions
        UNION
        SELECT substr(timestamp, 1, 10) AS day FROM raw_tzkt_transfers
        UNION
        SELECT substr(timestamp, 1, 10) AS day FROM raw_objkt_sales
      ),
      tx AS (
        SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS tx_count
        FROM raw_tzkt_transactions
        GROUP BY 1
      ),
      tf AS (
        SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS transfer_count
        FROM raw_tzkt_transfers
        GROUP BY 1
      ),
      sales AS (
        SELECT
          substr(timestamp, 1, 10) AS day,
          COUNT(*) AS sales_count,
          COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS volume_mutez,
          COUNT(DISTINCT buyer_address) AS unique_buyers,
          COUNT(DISTINCT seller_address) AS unique_sellers,
          COUNT(DISTINCT creator_address) AS unique_creators
        FROM raw_objkt_sales
        GROUP BY 1
      )
    SELECT
      d.day,
      COALESCE(tx.tx_count, 0),
      COALESCE(tf.transfer_count, 0),
      COALESCE(sales.sales_count, 0),
      COALESCE(sales.volume_mutez, 0),
      COALESCE(sales.unique_buyers, 0),
      COALESCE(sales.unique_sellers, 0),
      COALESCE(sales.unique_creators, 0),
      ?
    FROM days d
    LEFT JOIN tx ON tx.day = d.day
    LEFT JOIN tf ON tf.day = d.day
    LEFT JOIN sales ON sales.day = d.day
    ORDER BY d.day ASC
  `).run(new Date().toISOString());
}

export function refreshBuyerCexFlow(): void {
  const placeholders = cexPlaceholders();
  db.prepare(`DELETE FROM buyer_cex_flow`).run();
  db.prepare(`
    INSERT INTO buyer_cex_flow
      (address, has_cex_funding, cex_funding_mutez, is_sales_only, total_received_mutez, total_from_sales_mutez, total_spent_on_nfts_mutez, updated_at)
    WITH
      buyers AS (
        SELECT
          lower(buyer_address) AS address,
          COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS total_spent_on_nfts_mutez
        FROM raw_objkt_sales
        WHERE buyer_address IS NOT NULL
        GROUP BY 1
      ),
      income AS (
        SELECT
          lower(seller_address) AS address,
          COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS total_from_sales_mutez
        FROM raw_objkt_sales
        WHERE seller_address IS NOT NULL
        GROUP BY 1
      ),
      inflows AS (
        SELECT
          lower(target) AS address,
          COALESCE(SUM(amount_mutez), 0) AS total_received_mutez,
          COALESCE(SUM(CASE WHEN lower(sender) IN (${placeholders}) THEN amount_mutez ELSE 0 END), 0) AS cex_funding_mutez
        FROM raw_tzkt_transactions
        WHERE target IS NOT NULL
        GROUP BY 1
      )
    SELECT
      b.address,
      CASE WHEN COALESCE(i.cex_funding_mutez, 0) > 0 THEN 1 ELSE 0 END AS has_cex_funding,
      COALESCE(i.cex_funding_mutez, 0) AS cex_funding_mutez,
      CASE WHEN COALESCE(i.cex_funding_mutez, 0) = 0 AND COALESCE(n.total_from_sales_mutez, 0) > 0 THEN 1 ELSE 0 END AS is_sales_only,
      COALESCE(i.total_received_mutez, 0) AS total_received_mutez,
      COALESCE(n.total_from_sales_mutez, 0) AS total_from_sales_mutez,
      COALESCE(b.total_spent_on_nfts_mutez, 0) AS total_spent_on_nfts_mutez,
      ? AS updated_at
    FROM buyers b
    LEFT JOIN inflows i ON i.address = b.address
    LEFT JOIN income n ON n.address = b.address
  `).run(...KNOWN_CEX_ADDRESSES, new Date().toISOString());
}

export function refreshCreatorFundFlow(): void {
  const placeholders = cexPlaceholders();
  db.prepare(`DELETE FROM creator_fund_flow`).run();
  db.prepare(`
    INSERT INTO creator_fund_flow
      (address, total_sales_mutez, sent_to_cex_mutez, spent_on_nfts_mutez, cashed_out, bought_nfts, updated_at)
    WITH
      creator_sales AS (
        SELECT lower(creator_address) AS address, COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS total_sales_mutez
        FROM raw_objkt_sales
        WHERE creator_address IS NOT NULL
        GROUP BY 1
      ),
      to_cex AS (
        SELECT lower(sender) AS address, COALESCE(SUM(amount_mutez), 0) AS sent_to_cex_mutez
        FROM raw_tzkt_transactions
        WHERE sender IS NOT NULL AND lower(target) IN (${placeholders})
        GROUP BY 1
      ),
      buyer_spend AS (
        SELECT lower(buyer_address) AS address, COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS spent_on_nfts_mutez
        FROM raw_objkt_sales
        WHERE buyer_address IS NOT NULL
        GROUP BY 1
      )
    SELECT
      s.address,
      COALESCE(s.total_sales_mutez, 0) AS total_sales_mutez,
      COALESCE(c.sent_to_cex_mutez, 0) AS sent_to_cex_mutez,
      COALESCE(b.spent_on_nfts_mutez, 0) AS spent_on_nfts_mutez,
      CASE WHEN COALESCE(c.sent_to_cex_mutez, 0) > 0 THEN 1 ELSE 0 END AS cashed_out,
      CASE WHEN COALESCE(b.spent_on_nfts_mutez, 0) > 0 THEN 1 ELSE 0 END AS bought_nfts,
      ? AS updated_at
    FROM creator_sales s
    LEFT JOIN to_cex c ON c.address = s.address
    LEFT JOIN buyer_spend b ON b.address = s.address
  `).run(...KNOWN_CEX_ADDRESSES, new Date().toISOString());
}

export function refreshResaleMetrics(): void {
  db.prepare(`DELETE FROM resale_daily_metrics`).run();
  db.prepare(`
    INSERT INTO resale_daily_metrics
      (day, primary_sales, resale_sales, primary_volume_mutez, resale_volume_mutez, resale_rate, updated_at)
    WITH ordered_sales AS (
      SELECT
        id,
        substr(timestamp, 1, 10) AS day,
        COALESCE(${saleXtzMutezExpr()}, 0) AS price_mutez,
        ROW_NUMBER() OVER (
          PARTITION BY token_contract, token_id
          ORDER BY timestamp ASC, id ASC
        ) AS sale_rank
      FROM raw_objkt_sales
      WHERE token_contract IS NOT NULL AND token_id IS NOT NULL
    ),
    agg AS (
      SELECT
        day,
        SUM(CASE WHEN sale_rank = 1 THEN 1 ELSE 0 END) AS primary_sales,
        SUM(CASE WHEN sale_rank > 1 THEN 1 ELSE 0 END) AS resale_sales,
        SUM(CASE WHEN sale_rank = 1 THEN price_mutez ELSE 0 END) AS primary_volume_mutez,
        SUM(CASE WHEN sale_rank > 1 THEN price_mutez ELSE 0 END) AS resale_volume_mutez
      FROM ordered_sales
      GROUP BY 1
    )
    SELECT
      day,
      primary_sales,
      resale_sales,
      primary_volume_mutez,
      resale_volume_mutez,
      CASE
        WHEN (primary_sales + resale_sales) = 0 THEN 0
        ELSE ROUND((CAST(resale_sales AS REAL) / CAST(primary_sales + resale_sales AS REAL)) * 100.0, 2)
      END AS resale_rate,
      ?
    FROM agg
    ORDER BY day ASC
  `).run(new Date().toISOString());
}

export function refreshMarketplaceFeeDaily(): void {
  db.prepare(`DELETE FROM marketplace_fee_daily`).run();
  db.prepare(`
    INSERT INTO marketplace_fee_daily
      (day, marketplace, sales_count, volume_mutez, fee_bps, estimated_fees_mutez, updated_at)
    SELECT
      substr(timestamp, 1, 10) AS day,
      COALESCE(
        NULLIF(lower(marketplace_group), ''),
        NULLIF(lower(marketplace_name), ''),
        NULLIF(lower(marketplace_contract), ''),
        'unknown'
      ) AS marketplace,
      COUNT(*) AS sales_count,
      COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS volume_mutez,
      250 AS fee_bps,
      CAST(COALESCE(SUM(${saleXtzMutezExpr()}), 0) * 0.025 AS INTEGER) AS estimated_fees_mutez,
      ? AS updated_at
    FROM raw_objkt_sales
    GROUP BY 1, 2
    ORDER BY day ASC, marketplace ASC
  `).run(new Date().toISOString());
}

export function refreshDerivedMetrics(): void {
  refreshAddressLabelsLocal();
  refreshDailyMetrics();
  refreshBuyerCexFlow();
  refreshCreatorFundFlow();
  refreshResaleMetrics();
  refreshMarketplaceFeeDaily();
}

export function shouldRefreshDerivedMetrics(maxAgeMinutes = 120): boolean {
  void maxAgeMinutes;
  const row = db
    .prepare(
      `
      SELECT COUNT(*) AS rows, MAX(updated_at) AS latest_updated_at
      FROM daily_metrics
    `
    )
    .get() as { rows: number; latest_updated_at: string | null };

  // Startup refresh is intentionally conservative: only bootstrap when derived tables are empty.
  return !row || Number(row.rows || 0) === 0 || !row.latest_updated_at;
}

export function getOverview(): Record<string, unknown> {
  const totals = db
    .prepare(
      `
      SELECT
        COALESCE(SUM(tx_count), 0) AS tx_count,
        COALESCE(SUM(transfer_count), 0) AS transfer_count,
        COALESCE(SUM(sales_count), 0) AS sales_count,
        COALESCE(SUM(volume_mutez), 0) AS sales_volume_mutez
      FROM daily_metrics
    `
    )
    .get() as {
    tx_count: number;
    transfer_count: number;
    sales_count: number;
    sales_volume_mutez: number;
  };
  const txVolume = (db.prepare(`SELECT COALESCE(SUM(amount_mutez), 0) AS v FROM raw_tzkt_transactions`).get() as { v: number }).v;
  const latestXtzPrice = getLatestXtzPrice();

  const latestSync = db
    .prepare(`SELECT source, status, started_at, finished_at FROM sync_runs ORDER BY id DESC LIMIT 1`)
    .get() as Record<string, unknown> | undefined;

  const topResale = db
    .prepare(
      `SELECT day, resale_rate, resale_sales FROM resale_daily_metrics ORDER BY day DESC LIMIT 1`
    )
    .get() as { day: string; resale_rate: number; resale_sales: number } | undefined;

  return {
    creators: countRows("creators"),
    rawTransactions: Number(totals.tx_count || 0),
    rawTransfers: Number(totals.transfer_count || 0),
    rawObjktSales: Number(totals.sales_count || 0),
    walletActivityRows: countRows("marketplace_wallet_activity"),
    discoveredContracts: countRows("marketplace_contracts"),
    cexBuyerRows: countRows("buyer_cex_flow"),
    creatorFundRows: countRows("creator_fund_flow"),
    objktVolumeXtz: Number(totals.sales_volume_mutez || 0) / 1_000_000,
    txVolumeXtz: txVolume / 1_000_000,
    latestXtzPriceUsd: latestXtzPrice ? Number(latestXtzPrice.close_usd || latestXtzPrice.avg_usd || 0) : null,
    latestXtzPriceDay: latestXtzPrice ? latestXtzPrice.day : null,
    latestResale: topResale || null,
    latestSync: latestSync ?? null,
  };
}

export function getDailyMetrics(days = 30): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT
        d.day,
        d.tx_count,
        d.transfer_count,
        d.sales_count,
        d.volume_mutez,
        d.unique_buyers,
        d.unique_sellers,
        d.unique_creators,
        p.avg_usd AS xtz_avg_usd,
        CASE WHEN p.avg_usd IS NOT NULL THEN ROUND((d.volume_mutez / 1000000.0) * p.avg_usd, 2) ELSE NULL END AS volume_usd
      FROM daily_metrics d
      LEFT JOIN xtz_price_daily p ON p.day = d.day
      ORDER BY d.day DESC
      LIMIT ?
    `
    )
    .all(days)
    .reverse() as Array<Record<string, unknown>>;
}

export function getContractBreakdown(): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT marketplace, role, COUNT(*) as wallet_count, SUM(occurrences) as interactions
      FROM marketplace_wallet_activity
      GROUP BY marketplace, role
      ORDER BY marketplace ASC, interactions DESC
    `
    )
    .all() as Array<Record<string, unknown>>;
}

export function getTopCreators(limit = 25): Array<Record<string, unknown>> {
  const rows = db
    .prepare(
      `
      SELECT address, name, score, total_sales, total_volume_mutez, avg_sale_mutez, unique_buyers, momentum_24h, metrics_json
      FROM creators
      ORDER BY score DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<Record<string, unknown>>;

  return rows.map((row) => {
    const parsed = parseCreatorMetrics(typeof row.metrics_json === "string" ? row.metrics_json : null);
    return {
      ...row,
      display_name: row.name || String(row.address || "").slice(0, 12),
      score_framework: parsed.framework,
      score_components: parsed.components,
      score_inputs: parsed.inputs,
    };
  });
}

export function getCreatorScoreMethodology(): Record<string, unknown> {
  return {
    generatedAt: new Date().toISOString(),
    ...getScoreMethodology(),
  };
}

export function getRecentSyncRuns(limit = 20): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT id, source, status, details_json, started_at, finished_at
      FROM sync_runs
      ORDER BY id DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<Record<string, unknown>>;
}

export function getBuyerCexFlow(limit = 25): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT
        b.address,
        COALESCE(l.label, b.address) AS display_name,
        b.has_cex_funding,
        b.cex_funding_mutez,
        b.is_sales_only,
        b.total_received_mutez,
        b.total_from_sales_mutez,
        b.total_spent_on_nfts_mutez
      FROM buyer_cex_flow b
      LEFT JOIN address_labels l ON l.address = b.address
      ORDER BY cex_funding_mutez DESC, total_spent_on_nfts_mutez DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<Record<string, unknown>>;
}

export function getCreatorFundFlow(limit = 25): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT
        f.address,
        COALESCE(l.label, f.address) AS display_name,
        f.total_sales_mutez,
        f.sent_to_cex_mutez,
        f.spent_on_nfts_mutez,
        f.cashed_out,
        f.bought_nfts
      FROM creator_fund_flow f
      LEFT JOIN address_labels l ON l.address = f.address
      ORDER BY sent_to_cex_mutez DESC, total_sales_mutez DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<Record<string, unknown>>;
}

export function getResaleMetrics(days = 30): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT day, primary_sales, resale_sales, primary_volume_mutez, resale_volume_mutez, resale_rate
      FROM resale_daily_metrics
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(days)
    .reverse() as Array<Record<string, unknown>>;
}

export function getMarketplaceFees(days = 30): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT day, marketplace, sales_count, volume_mutez, fee_bps, estimated_fees_mutez
      FROM marketplace_fee_daily
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(days) as Array<Record<string, unknown>>;
}

export function getXtzPriceSeries(days = 180): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT day, open_usd, high_usd, low_usd, close_usd, avg_usd
      FROM xtz_price_daily
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(Math.max(1, Math.floor(days)))
    .reverse() as Array<Record<string, unknown>>;
}

export function getNetworkHealth(days = 60): Record<string, unknown> {
  const resolved = resolveDaysWindow(days, 60);
  const daily = db
    .prepare(
      `
      WITH addr_daily AS (
        SELECT day, COUNT(DISTINCT addr) AS active_wallets
        FROM (
          SELECT substr(timestamp, 1, 10) AS day, lower(sender) AS addr
          FROM raw_tzkt_transactions
          WHERE timestamp >= ?
            AND sender IS NOT NULL
          UNION
          SELECT substr(timestamp, 1, 10) AS day, lower(target) AS addr
          FROM raw_tzkt_transactions
          WHERE timestamp >= ?
            AND target IS NOT NULL
        ) x
        GROUP BY day
      ),
      cex_daily AS (
        SELECT
          substr(timestamp, 1, 10) AS day,
          COALESCE(SUM(CASE WHEN lower(sender) IN (${cexPlaceholders()}) THEN amount_mutez ELSE 0 END), 0) AS cex_out_mutez,
          COALESCE(SUM(CASE WHEN lower(target) IN (${cexPlaceholders()}) THEN amount_mutez ELSE 0 END), 0) AS cex_in_mutez
        FROM raw_tzkt_transactions
        WHERE timestamp >= ?
        GROUP BY 1
      ),
      large_tx AS (
        SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS large_tx_count
        FROM raw_tzkt_transactions
        WHERE timestamp >= ?
          AND amount_mutez >= 10000000
        GROUP BY 1
      )
      SELECT
        d.day,
        d.tx_count,
        d.transfer_count,
        d.volume_mutez,
        d.sales_count,
        COALESCE(a.active_wallets, 0) AS active_wallets,
        COALESCE(c.cex_out_mutez, 0) AS cex_out_mutez,
        COALESCE(c.cex_in_mutez, 0) AS cex_in_mutez,
        (COALESCE(c.cex_out_mutez, 0) - COALESCE(c.cex_in_mutez, 0)) AS cex_net_out_mutez,
        COALESCE(l.large_tx_count, 0) AS large_tx_count,
        p.avg_usd AS xtz_avg_usd
      FROM daily_metrics d
      LEFT JOIN addr_daily a ON a.day = d.day
      LEFT JOIN cex_daily c ON c.day = d.day
      LEFT JOIN large_tx l ON l.day = d.day
      LEFT JOIN xtz_price_daily p ON p.day = d.day
      WHERE d.day >= ?
      ORDER BY d.day DESC
      LIMIT ?
    `
    )
    .all(
      resolved.sinceIso,
      resolved.sinceIso,
      ...KNOWN_CEX_ADDRESSES,
      ...KNOWN_CEX_ADDRESSES,
      resolved.sinceIso,
      resolved.sinceIso,
      resolved.sinceDay,
      resolved.days
    )
    .reverse() as Array<Record<string, unknown>>;

  const latest = daily[daily.length - 1] || null;
  const avgActive =
    daily.length > 0 ? daily.reduce((sum, row) => sum + Number(row.active_wallets || 0), 0) / daily.length : 0;
  const avgTx = daily.length > 0 ? daily.reduce((sum, row) => sum + Number(row.tx_count || 0), 0) / daily.length : 0;

  return {
    generatedAt: new Date().toISOString(),
    summary: {
      days: daily.length,
      avgActiveWallets: Math.round(avgActive),
      avgTxPerDay: Math.round(avgTx),
      latest,
    },
    daily,
  };
}

export function getNftMarketAnalytics(days = 60): Record<string, unknown> {
  const resolved = resolveDaysWindow(days, 60);
  const saleValueExpr = saleXtzMutezExpr();

  const daily = db
    .prepare(
      `
      SELECT
        d.day,
        d.sales_count,
        d.volume_mutez,
        d.unique_buyers,
        d.unique_sellers,
        d.unique_creators,
        r.resale_rate,
        r.resale_sales,
        r.primary_sales,
        p.avg_usd AS xtz_avg_usd
      FROM daily_metrics d
      LEFT JOIN resale_daily_metrics r ON r.day = d.day
      LEFT JOIN xtz_price_daily p ON p.day = d.day
      ORDER BY d.day DESC
      LIMIT ?
    `
    )
    .all(resolved.days)
    .reverse() as Array<Record<string, unknown>>;

  const marketShare = db
    .prepare(
      `
      SELECT
        COALESCE(NULLIF(lower(marketplace_group), ''), 'unknown') AS marketplace_group,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS volume_mutez
      FROM raw_objkt_sales
      WHERE timestamp >= ?
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 15
    `
    )
    .all(resolved.sinceIso) as Array<Record<string, unknown>>;

  const concentration = db
    .prepare(
      `
      WITH totals AS (
        SELECT COALESCE(SUM(${saleValueExpr}), 0) AS total_volume
        FROM raw_objkt_sales
        WHERE timestamp >= ?
      ),
      ranked AS (
        SELECT lower(creator_address) AS creator, COALESCE(SUM(${saleValueExpr}), 0) AS volume
        FROM raw_objkt_sales
        WHERE creator_address IS NOT NULL
          AND timestamp >= ?
        GROUP BY 1
        ORDER BY volume DESC
        LIMIT 20
      )
      SELECT
        COALESCE(SUM(volume), 0) AS top20_volume,
        (SELECT total_volume FROM totals) AS total_volume
      FROM ranked
    `
    )
    .get(resolved.sinceIso, resolved.sinceIso) as { top20_volume: number; total_volume: number };

  const top20Share =
    concentration && concentration.total_volume > 0
      ? (Number(concentration.top20_volume) / Number(concentration.total_volume)) * 100
      : 0;

  return {
    generatedAt: new Date().toISOString(),
    daily,
    marketShare,
    concentration: {
      top20CreatorVolumeSharePct: Math.round(top20Share * 100) / 100,
      totalVolumeMutez: Number(concentration?.total_volume || 0),
    },
  };
}

export function getObjktOnlyAnalytics(days = 60): Record<string, unknown> {
  const resolved = resolveDaysWindow(days, 60);
  const placeholders = Array.from({ length: objktContracts.size }, () => "?").join(",");
  const contractParams = Array.from(objktContracts);
  const marketPredicate = `
    lower(COALESCE(s.marketplace_group, '')) LIKE 'objkt%'
    OR lower(COALESCE(s.marketplace_name, '')) LIKE '%objkt%'
    ${objktContracts.size > 0 ? `OR lower(COALESCE(s.marketplace_contract, '')) IN (${placeholders})` : ""}
  `;
  const saleValueExpr = saleXtzMutezExpr("s");

  const daily = db
    .prepare(
      `
      SELECT
        substr(s.timestamp, 1, 10) AS day,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(s.buyer_address)) AS unique_buyers,
        COUNT(DISTINCT lower(s.seller_address)) AS unique_sellers,
        p.avg_usd AS xtz_avg_usd
      FROM raw_objkt_sales s
      LEFT JOIN xtz_price_daily p ON p.day = substr(s.timestamp, 1, 10)
      WHERE s.timestamp >= ?
        AND (${marketPredicate})
      GROUP BY 1
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(resolved.sinceIso, ...contractParams, resolved.days)
    .reverse() as Array<Record<string, unknown>>;

  const topCreators = db
    .prepare(
      `
      SELECT
        lower(s.creator_address) AS address,
        COALESCE(MAX(NULLIF(s.creator_name, '')), c.name, lower(s.creator_address)) AS name,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS volume_mutez
      FROM raw_objkt_sales s
      LEFT JOIN creators c ON c.address = lower(s.creator_address)
      WHERE s.creator_address IS NOT NULL
        AND s.timestamp >= ?
        AND (${marketPredicate})
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 20
    `
    )
    .all(resolved.sinceIso, ...contractParams) as Array<Record<string, unknown>>;

  const topCollections = db
    .prepare(
      `
      SELECT
        lower(token_contract) AS token_contract,
        MAX(token_name) AS token_name,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleXtzMutezExpr()}), 0) AS volume_mutez
      FROM raw_objkt_sales
      WHERE token_contract IS NOT NULL
        AND timestamp >= ?
        AND (
          lower(COALESCE(marketplace_group, '')) LIKE 'objkt%'
          OR lower(COALESCE(marketplace_name, '')) LIKE '%objkt%'
          ${objktContracts.size > 0 ? `OR lower(COALESCE(marketplace_contract, '')) IN (${placeholders})` : ""}
        )
      GROUP BY lower(token_contract)
      ORDER BY volume_mutez DESC
      LIMIT 20
    `
    )
    .all(resolved.sinceIso, ...contractParams) as Array<Record<string, unknown>>;

  return {
    generatedAt: new Date().toISOString(),
    daily,
    topCreators,
    topCollections,
  };
}

export function getMarketAngles(input: MarketWindowInput = {}): Record<string, unknown> {
  const resolved = resolveMarketWindow(input);
  const bucketExpr = marketBucketExpr(resolved.bucket);
  const scopedCte = `WITH scoped AS (SELECT * FROM raw_objkt_sales ${resolved.whereClause})`;
  const scopedEventsCte = `WITH scoped_events AS (SELECT * FROM market_events ${resolved.whereClause})`;
  const scopedSaleValueExpr = saleXtzMutezExpr();
  const scopedEventValueExpr = eventXtzMutezExpr();
  const stateParams: unknown[] = [];
  let stateWhereClause = "";
  if (resolved.startIso && resolved.endIso) {
    stateWhereClause = "WHERE COALESCE(update_timestamp, timestamp) >= ? AND COALESCE(update_timestamp, timestamp) <= ?";
    stateParams.push(resolved.startIso, resolved.endIso);
  } else if (resolved.startIso) {
    stateWhereClause = "WHERE COALESCE(update_timestamp, timestamp) >= ?";
    stateParams.push(resolved.startIso);
  } else if (resolved.endIso) {
    stateWhereClause = "WHERE COALESCE(update_timestamp, timestamp) <= ?";
    stateParams.push(resolved.endIso);
  }

  const summary = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        COUNT(*) AS sales_count,
        COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(buyer_address)) AS unique_buyers,
        COUNT(DISTINCT lower(seller_address)) AS unique_sellers,
        COUNT(DISTINCT lower(creator_address)) AS unique_creators,
        COALESCE(SUM(CASE WHEN sale_type IS NOT NULL AND lower(sale_type) <> 'listing_sale' THEN 1 ELSE 0 END), 0) AS alt_sale_count
      FROM scoped
    `
    )
    .get(...resolved.params) as {
    sales_count: number;
    volume_mutez: number;
    unique_buyers: number;
    unique_sellers: number;
    unique_creators: number;
    alt_sale_count: number;
  };

  const series = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        ${bucketExpr} AS bucket,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(buyer_address)) AS unique_buyers,
        COUNT(DISTINCT lower(seller_address)) AS unique_sellers,
        COUNT(DISTINCT lower(creator_address)) AS unique_creators
      FROM scoped
      GROUP BY bucket
      ORDER BY bucket ASC
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const bySaleType = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        COALESCE(NULLIF(lower(sale_type), ''), 'listing_sale') AS sale_type,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(buyer_address)) AS unique_buyers,
        COUNT(DISTINCT lower(seller_address)) AS unique_sellers
      FROM scoped
      GROUP BY 1
      ORDER BY volume_mutez DESC
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const byMarketplace = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        COALESCE(
          NULLIF(lower(marketplace_group), ''),
          NULLIF(lower(marketplace_name), ''),
          NULLIF(lower(marketplace_contract), ''),
          'unknown'
        ) AS marketplace,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez
      FROM scoped
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 25
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const primarySecondary = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 1
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 1
            ELSE 0
          END
        ) AS primary_sales,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN COALESCE(${scopedSaleValueExpr}, 0)
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN COALESCE(${scopedSaleValueExpr}, 0)
            ELSE 0
          END
        ) AS primary_volume_mutez,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 0
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 0
            ELSE 1
          END
        ) AS secondary_sales,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 0
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 0
            ELSE COALESCE(${scopedSaleValueExpr}, 0)
          END
        ) AS secondary_volume_mutez
      FROM scoped
    `
    )
    .get(...resolved.params) as {
    primary_sales: number;
    primary_volume_mutez: number;
    secondary_sales: number;
    secondary_volume_mutez: number;
  };

  const primarySecondarySeries = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        ${bucketExpr} AS bucket,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 1
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 1
            ELSE 0
          END
        ) AS primary_sales,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN COALESCE(${scopedSaleValueExpr}, 0)
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN COALESCE(${scopedSaleValueExpr}, 0)
            ELSE 0
          END
        ) AS primary_volume_mutez,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 0
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 0
            ELSE 1
          END
        ) AS secondary_sales,
        SUM(
          CASE
            WHEN seller_address IS NULL OR seller_address = '' THEN 0
            WHEN creator_address IS NOT NULL AND creator_address <> '' AND lower(creator_address) = lower(seller_address) THEN 0
            ELSE COALESCE(${scopedSaleValueExpr}, 0)
          END
        ) AS secondary_volume_mutez
      FROM scoped
      GROUP BY bucket
      ORDER BY bucket ASC
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const walletPerspective = db
    .prepare(
      `
      WITH scoped AS (SELECT * FROM raw_objkt_sales ${resolved.whereClause}),
      roles AS (
        SELECT lower(creator_address) AS address, 'creator' AS role, COUNT(*) AS actions, COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez
        FROM scoped
        WHERE creator_address IS NOT NULL
        GROUP BY 1

        UNION ALL

        SELECT lower(buyer_address) AS address, 'collector' AS role, COUNT(*) AS actions, COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez
        FROM scoped
        WHERE buyer_address IS NOT NULL
        GROUP BY 1

        UNION ALL

        SELECT lower(seller_address) AS address, 'holder' AS role, COUNT(*) AS actions, COALESCE(SUM(${scopedSaleValueExpr}), 0) AS volume_mutez
        FROM scoped
        WHERE seller_address IS NOT NULL
        GROUP BY 1
      )
      SELECT
        role,
        COUNT(DISTINCT address) AS wallets,
        COALESCE(SUM(actions), 0) AS actions,
        COALESCE(SUM(volume_mutez), 0) AS volume_mutez
      FROM roles
      GROUP BY role
      ORDER BY role ASC
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const eventSummary = db
    .prepare(
      `
      ${scopedEventsCte}
      SELECT
        COUNT(*) AS event_count,
        COALESCE(SUM(CASE WHEN ${scopedEventValueExpr} > 0 THEN 1 ELSE 0 END), 0) AS priced_event_count,
        COALESCE(SUM(CASE WHEN reverted = 1 THEN 1 ELSE 0 END), 0) AS reverted_event_count,
        COALESCE(SUM(${scopedEventValueExpr}), 0) AS priced_volume_mutez
      FROM scoped_events
    `
    )
    .get(...resolved.params) as Record<string, unknown>;

  const eventByType = db
    .prepare(
      `
      ${scopedEventsCte}
      SELECT
        COALESCE(NULLIF(lower(event_subtype), ''), NULLIF(lower(event_type), ''), 'unknown') AS event_type,
        COUNT(*) AS event_count,
        COALESCE(SUM(${scopedEventValueExpr}), 0) AS volume_mutez
      FROM scoped_events
      GROUP BY 1
      ORDER BY event_count DESC
      LIMIT 40
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const stateByType = db
    .prepare(
      `
      SELECT
        lower(object_type) AS object_type,
        COUNT(*) AS snapshot_count,
        COUNT(DISTINCT object_id) AS object_count,
        COALESCE(
          SUM(COALESCE(price_mutez, reserve_mutez, highest_bid_mutez, start_price_mutez, end_price_mutez)),
          0
        ) AS indicative_value_mutez
      FROM market_state_snapshots
      ${stateWhereClause}
      GROUP BY 1
      ORDER BY object_count DESC
    `
    )
    .all(...stateParams) as Array<Record<string, unknown>>;

  const stateByMarketplace = db
    .prepare(
      `
      SELECT
        COALESCE(NULLIF(lower(marketplace), ''), NULLIF(lower(marketplace_contract), ''), 'unknown') AS marketplace,
        COUNT(*) AS snapshot_count,
        COUNT(DISTINCT object_id) AS object_count
      FROM market_state_snapshots
      ${stateWhereClause}
      GROUP BY 1
      ORDER BY object_count DESC
      LIMIT 20
    `
    )
    .all(...stateParams) as Array<Record<string, unknown>>;

  const topCreators = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        lower(s.creator_address) AS address,
        COALESCE(MAX(NULLIF(s.creator_name, '')), l.label, lower(s.creator_address)) AS display_name,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleXtzMutezExpr("s")}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(s.buyer_address)) AS unique_buyers
      FROM scoped s
      LEFT JOIN address_labels l ON l.address = lower(s.creator_address)
      WHERE s.creator_address IS NOT NULL
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 20
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  const topCollectors = db
    .prepare(
      `
      ${scopedCte}
      SELECT
        lower(s.buyer_address) AS address,
        COALESCE(l.label, lower(s.buyer_address)) AS display_name,
        COUNT(*) AS buys_count,
        COALESCE(SUM(${saleXtzMutezExpr("s")}), 0) AS spend_mutez,
        COUNT(DISTINCT lower(s.creator_address)) AS unique_creators
      FROM scoped s
      LEFT JOIN address_labels l ON l.address = lower(s.buyer_address)
      WHERE s.buyer_address IS NOT NULL
      GROUP BY 1
      ORDER BY spend_mutez DESC
      LIMIT 20
    `
    )
    .all(...resolved.params) as Array<Record<string, unknown>>;

  return {
    generatedAt: new Date().toISOString(),
    window: {
      key: resolved.key,
      start: resolved.startIso,
      end: resolved.endIso,
      hours: resolved.hours,
      bucket: resolved.bucket,
    },
    summary,
    primarySecondary,
    primarySecondarySeries,
    bySaleType,
    byMarketplace,
    walletPerspective,
    topCreators,
    topCollectors,
    eventSummary,
    eventByType,
    stateByType,
    stateByMarketplace,
    series,
  };
}

export function getDataCompleteness(input: MarketWindowInput = {}): Record<string, unknown> {
  const resolved = resolveMarketWindow(input);
  const bounds = db
    .prepare(
      `
      SELECT
        MIN(substr(timestamp, 1, 10)) AS min_day,
        MAX(substr(timestamp, 1, 10)) AS max_day
      FROM raw_objkt_sales
    `
    )
    .get() as { min_day: string | null; max_day: string | null };

  const today = new Date().toISOString().slice(0, 10);
  const startDay =
    toDayString(resolved.startIso) ||
    (resolved.key === "all" || resolved.key === "alltime" ? bounds.min_day : null) ||
    new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const endDay = toDayString(resolved.endIso) || bounds.max_day || today;

  const startIso = `${startDay}T00:00:00.000Z`;
  const endIso = `${endDay}T23:59:59.999Z`;

  const daily = db
    .prepare(
      `
      WITH RECURSIVE days(day) AS (
        SELECT ?
        UNION ALL
        SELECT date(day, '+1 day') FROM days WHERE day < ?
      ),
      sales AS (
        SELECT
          substr(timestamp, 1, 10) AS day,
          COUNT(*) AS sales_count,
          COALESCE(SUM(CASE WHEN seller_address IS NOT NULL AND seller_address <> '' THEN 1 ELSE 0 END), 0) AS seller_populated,
          COALESCE(SUM(CASE WHEN buyer_address IS NOT NULL AND buyer_address <> '' THEN 1 ELSE 0 END), 0) AS buyer_populated,
          COALESCE(SUM(CASE WHEN marketplace_group IS NOT NULL AND marketplace_group <> '' THEN 1 ELSE 0 END), 0) AS marketplace_populated
        FROM raw_objkt_sales
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY 1
      ),
      events AS (
        SELECT
          substr(timestamp, 1, 10) AS day,
          COUNT(*) AS event_count,
          COALESCE(
            SUM(
              CASE
                WHEN lower(COALESCE(event_subtype, event_type, '')) IN ('listing_sale', 'offer_sale', 'dutch_auction_sale')
                  THEN 1
                ELSE 0
              END
            ),
            0
          ) AS sale_event_count
        FROM market_events
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY 1
      ),
      tzkt AS (
        SELECT substr(timestamp, 1, 10) AS day, COUNT(*) AS tx_count
        FROM raw_tzkt_transactions
        WHERE timestamp >= ? AND timestamp <= ?
        GROUP BY 1
      ),
      sync_by_day AS (
        SELECT
          substr(started_at, 1, 10) AS day,
          COUNT(*) AS sync_runs,
          COALESCE(SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END), 0) AS sync_success
        FROM sync_runs
        WHERE started_at >= ? AND started_at <= ?
        GROUP BY 1
      ),
      ext AS (
        SELECT
          day,
          COALESCE(SUM(sales_count), 0) AS external_sales,
          COALESCE(SUM(volume_mutez), 0) AS external_volume_mutez
        FROM external_daily_coverage
        WHERE day >= ? AND day <= ?
        GROUP BY 1
      )
      SELECT
        d.day,
        COALESCE(s.sales_count, 0) AS sales_count,
        COALESCE(s.seller_populated, 0) AS seller_populated,
        COALESCE(s.buyer_populated, 0) AS buyer_populated,
        COALESCE(s.marketplace_populated, 0) AS marketplace_populated,
        COALESCE(e.event_count, 0) AS event_count,
        COALESCE(e.sale_event_count, 0) AS sale_event_count,
        COALESCE(t.tx_count, 0) AS tzkt_tx_count,
        COALESCE(sb.sync_runs, 0) AS sync_runs,
        COALESCE(sb.sync_success, 0) AS sync_success,
        COALESCE(ext.external_sales, 0) AS external_sales,
        COALESCE(ext.external_volume_mutez, 0) AS external_volume_mutez,
        CASE
          WHEN COALESCE(ext.external_sales, 0) = 0 THEN NULL
          ELSE ROUND((100.0 * COALESCE(s.sales_count, 0)) / ext.external_sales, 2)
        END AS external_coverage_pct,
        CASE
          WHEN COALESCE(ext.external_sales, 0) = 0 THEN 0
          ELSE ext.external_sales - COALESCE(s.sales_count, 0)
        END AS external_gap,
        CASE
          WHEN COALESCE(s.sales_count, 0) = 0 AND COALESCE(ext.external_sales, 0) = 0 THEN 100
          ELSE ROUND(
            (CASE WHEN COALESCE(s.sales_count, 0) > 0 THEN 25.0 ELSE 0 END)
            + (CASE WHEN COALESCE(s.sales_count, 0) > 0 THEN MIN(20.0, (20.0 * COALESCE(e.sale_event_count, 0) / COALESCE(s.sales_count, 1))) ELSE 0 END)
            + (CASE WHEN COALESCE(s.sales_count, 0) > 0 THEN (25.0 * COALESCE(s.seller_populated, 0) / COALESCE(s.sales_count, 1)) ELSE 0 END)
            + (CASE WHEN COALESCE(s.sales_count, 0) > 0 THEN (15.0 * COALESCE(s.buyer_populated, 0) / COALESCE(s.sales_count, 1)) ELSE 0 END)
            + (CASE WHEN COALESCE(ext.external_sales, 0) > 0 THEN MIN(15.0, (15.0 * COALESCE(s.sales_count, 0) / ext.external_sales)) ELSE 15.0 END),
            2
          )
        END AS completeness_score
      FROM days d
      LEFT JOIN sales s ON s.day = d.day
      LEFT JOIN events e ON e.day = d.day
      LEFT JOIN tzkt t ON t.day = d.day
      LEFT JOIN sync_by_day sb ON sb.day = d.day
      LEFT JOIN ext ON ext.day = d.day
      ORDER BY d.day ASC
    `
    )
    .all(
      startDay,
      endDay,
      startIso,
      endIso,
      startIso,
      endIso,
      startIso,
      endIso,
      startIso,
      endIso,
      startDay,
      endDay
    ) as Array<Record<string, unknown>>;

  const sourceCoverage = db
    .prepare(
      `
      SELECT source, COUNT(*) AS days, MIN(day) AS min_day, MAX(day) AS max_day
      FROM external_daily_coverage
      GROUP BY source
      ORDER BY source ASC
    `
    )
    .all() as Array<Record<string, unknown>>;

  const summary = {
    days: daily.length,
    avgCompletenessScore:
      daily.length > 0
        ? Math.round(
            (daily.reduce((sum, row) => sum + Number(row.completeness_score || 0), 0) / daily.length) * 100
          ) / 100
        : 0,
    daysWithExternalGap: daily.filter((row) => Number(row.external_gap || 0) > 0).length,
    daysWithNoSales: daily.filter((row) => Number(row.sales_count || 0) === 0).length,
    latest: daily[daily.length - 1] || null,
  };

  const recommendedBackfillDays = [...daily]
    .filter((row) => Number(row.external_gap || 0) > 0)
    .sort((a, b) => Number(b.external_gap || 0) - Number(a.external_gap || 0))
    .slice(0, 120);

  return {
    generatedAt: new Date().toISOString(),
    window: {
      key: resolved.key,
      start: startIso,
      end: endIso,
      hours: resolved.hours,
      bucket: "day",
    },
    summary,
    sourceCoverage,
    recommendedBackfillDays,
    daily,
  };
}

export function getDataOpsSummary(): Record<string, unknown> {
  const tableCounts = db
    .prepare(
      `
      SELECT name FROM sqlite_master
      WHERE type = 'table'
        AND name NOT LIKE 'sqlite_%'
      ORDER BY name ASC
    `
    )
    .all() as Array<{ name: string }>;

  const aggregates = db
    .prepare(
      `
      SELECT
        COALESCE(SUM(tx_count), 0) AS tx_count,
        COALESCE(SUM(transfer_count), 0) AS transfer_count,
        COALESCE(SUM(sales_count), 0) AS sales_count
      FROM daily_metrics
    `
    )
    .get() as { tx_count: number; transfer_count: number; sales_count: number };
  const marketEventEstimate = (db.prepare(`SELECT COALESCE(MAX(rowid), 0) AS c FROM market_events`).get() as { c: number }).c;
  const fastCounts = new Map<string, number>([
    ["raw_tzkt_transactions", Number(aggregates.tx_count || 0)],
    ["raw_tzkt_transfers", Number(aggregates.transfer_count || 0)],
    ["raw_objkt_sales", Number(aggregates.sales_count || 0)],
    ["market_events", Number(marketEventEstimate || 0)],
  ]);

  const counts = tableCounts.map((row) => {
    const value = fastCounts.has(row.name) ? Number(fastCounts.get(row.name) || 0) : countRows(row.name);
    return { table: row.name, rows: value };
  });

  const syncBySource = db
    .prepare(
      `
      SELECT source, status, COUNT(*) AS runs
      FROM sync_runs
      GROUP BY source, status
      ORDER BY source ASC, status ASC
    `
    )
    .all() as Array<Record<string, unknown>>;

  const chunkSummary = db
    .prepare(
      `
      SELECT table_name, COUNT(*) AS chunks, COALESCE(SUM(row_count), 0) AS rows
      FROM data_chunks
      GROUP BY table_name
      ORDER BY table_name ASC
    `
    )
    .all() as Array<Record<string, unknown>>;

  const latestTimestamps = {
    tzkt: (db.prepare(`SELECT MAX(timestamp) AS ts FROM raw_tzkt_transactions`).get() as { ts: string | null }).ts,
    objkt: (db.prepare(`SELECT MAX(timestamp) AS ts FROM raw_objkt_sales`).get() as { ts: string | null }).ts,
    xtzPrice: (db.prepare(`SELECT MAX(day) AS day FROM xtz_price_daily`).get() as { day: string | null }).day,
  };

  const running = db
    .prepare(`SELECT id, source, started_at FROM sync_runs WHERE status = 'running' ORDER BY id DESC`)
    .all() as Array<Record<string, unknown>>;

  return {
    generatedAt: new Date().toISOString(),
    latestTimestamps,
    running,
    syncBySource,
    chunkSummary,
    tableCounts: counts,
  };
}

export function getWalletPerspective(addressInput: string, days = 120): Record<string, unknown> {
  const address = String(addressInput || "").trim().toLowerCase();
  if (!address) {
    return {
      generatedAt: new Date().toISOString(),
      error: "address is required",
    };
  }

  const safeDays = Number.isFinite(days) ? Math.max(7, Math.min(3650, Math.floor(days))) : 120;
  const sinceIso = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000).toISOString();
  const saleValueExpr = saleXtzMutezExpr();

  const label = db
    .prepare(
      `
      SELECT label, label_type, source, confidence
      FROM address_labels
      WHERE address = ?
    `
    )
    .get(address) as { label: string; label_type: string; source: string; confidence: number } | undefined;

  const creator = db
    .prepare(
      `
      SELECT
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS volume_mutez,
        COUNT(DISTINCT lower(buyer_address)) AS unique_collectors,
        COUNT(DISTINCT CASE
          WHEN token_contract IS NOT NULL AND token_id IS NOT NULL THEN lower(token_contract) || ':' || token_id
          ELSE NULL
        END) AS unique_tokens_sold
      FROM raw_objkt_sales
      WHERE lower(creator_address) = ?
        AND timestamp >= ?
    `
    )
    .get(address, sinceIso) as {
    sales_count: number;
    volume_mutez: number;
    unique_collectors: number;
    unique_tokens_sold: number;
  };

  const collector = db
    .prepare(
      `
      SELECT
        COUNT(*) AS buys_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS buy_volume_mutez,
        COUNT(DISTINCT lower(creator_address)) AS unique_creators_collected,
        COUNT(DISTINCT CASE
          WHEN token_contract IS NOT NULL AND token_id IS NOT NULL THEN lower(token_contract) || ':' || token_id
          ELSE NULL
        END) AS unique_tokens_bought
      FROM raw_objkt_sales
      WHERE lower(buyer_address) = ?
        AND timestamp >= ?
    `
    )
    .get(address, sinceIso) as {
    buys_count: number;
    buy_volume_mutez: number;
    unique_creators_collected: number;
    unique_tokens_bought: number;
  };

  const seller = db
    .prepare(
      `
      SELECT
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleValueExpr}), 0) AS volume_mutez
      FROM raw_objkt_sales
      WHERE lower(seller_address) = ?
        AND timestamp >= ?
    `
    )
    .get(address, sinceIso) as { sales_count: number; volume_mutez: number };

  const holder = db
    .prepare(
      `
      WITH balances AS (
        SELECT
          lower(token_contract) AS token_contract,
          token_id,
          SUM(CASE WHEN lower(to_address) = ? THEN CAST(amount AS INTEGER) ELSE 0 END) -
          SUM(CASE WHEN lower(from_address) = ? THEN CAST(amount AS INTEGER) ELSE 0 END) AS qty
        FROM raw_tzkt_transfers
        WHERE
          (to_address IS NOT NULL AND lower(to_address) = ?)
          OR (from_address IS NOT NULL AND lower(from_address) = ?)
        GROUP BY 1, 2
      )
      SELECT
        COUNT(*) AS positions,
        COALESCE(SUM(qty), 0) AS token_units
      FROM balances
      WHERE qty > 0
    `
    )
    .get(address, address, address, address) as { positions: number; token_units: number };

  const topHoldings = db
    .prepare(
      `
      WITH balances AS (
        SELECT
          lower(token_contract) AS token_contract,
          token_id,
          SUM(CASE WHEN lower(to_address) = ? THEN CAST(amount AS INTEGER) ELSE 0 END) -
          SUM(CASE WHEN lower(from_address) = ? THEN CAST(amount AS INTEGER) ELSE 0 END) AS qty
        FROM raw_tzkt_transfers
        WHERE
          (to_address IS NOT NULL AND lower(to_address) = ?)
          OR (from_address IS NOT NULL AND lower(from_address) = ?)
        GROUP BY 1, 2
      )
      SELECT token_contract, token_id, qty
      FROM balances
      WHERE qty > 0
      ORDER BY qty DESC
      LIMIT 20
    `
    )
    .all(address, address, address, address) as Array<Record<string, unknown>>;

  const marketplaceRoles = db
    .prepare(
      `
      SELECT marketplace, role, SUM(occurrences) AS interactions
      FROM marketplace_wallet_activity
      WHERE lower(address) = ?
      GROUP BY marketplace, role
      ORDER BY interactions DESC
    `
    )
    .all(address) as Array<Record<string, unknown>>;

  const creatorCollectors = db
    .prepare(
      `
      SELECT
        lower(s.buyer_address) AS address,
        COALESCE(l.label, lower(s.buyer_address)) AS display_name,
        COUNT(*) AS sales_count,
        COALESCE(SUM(${saleXtzMutezExpr("s")}), 0) AS volume_mutez
      FROM raw_objkt_sales s
      LEFT JOIN address_labels l ON l.address = lower(s.buyer_address)
      WHERE lower(s.creator_address) = ?
        AND s.buyer_address IS NOT NULL
        AND s.timestamp >= ?
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 15
    `
    )
    .all(address, sinceIso) as Array<Record<string, unknown>>;

  const collectorCreators = db
    .prepare(
      `
      SELECT
        lower(s.creator_address) AS address,
        COALESCE(MAX(NULLIF(s.creator_name, '')), l.label, lower(s.creator_address)) AS display_name,
        COUNT(*) AS buys_count,
        COALESCE(SUM(${saleXtzMutezExpr("s")}), 0) AS volume_mutez
      FROM raw_objkt_sales s
      LEFT JOIN address_labels l ON l.address = lower(s.creator_address)
      WHERE lower(s.buyer_address) = ?
        AND s.creator_address IS NOT NULL
        AND s.timestamp >= ?
      GROUP BY 1
      ORDER BY volume_mutez DESC
      LIMIT 15
    `
    )
    .all(address, sinceIso) as Array<Record<string, unknown>>;

  const daily = db
    .prepare(
      `
      WITH raw AS (
        SELECT
          substr(timestamp, 1, 10) AS day,
          COUNT(*) AS creator_sales,
          0 AS collector_buys,
          0 AS collector_sales,
          COALESCE(SUM(${saleValueExpr}), 0) AS creator_volume_mutez,
          0 AS collector_buy_volume_mutez,
          0 AS collector_sell_volume_mutez
        FROM raw_objkt_sales
        WHERE lower(creator_address) = ?
          AND timestamp >= ?
        GROUP BY 1

        UNION ALL

        SELECT
          substr(timestamp, 1, 10) AS day,
          0 AS creator_sales,
          COUNT(*) AS collector_buys,
          0 AS collector_sales,
          0 AS creator_volume_mutez,
          COALESCE(SUM(${saleValueExpr}), 0) AS collector_buy_volume_mutez,
          0 AS collector_sell_volume_mutez
        FROM raw_objkt_sales
        WHERE lower(buyer_address) = ?
          AND timestamp >= ?
        GROUP BY 1

        UNION ALL

        SELECT
          substr(timestamp, 1, 10) AS day,
          0 AS creator_sales,
          0 AS collector_buys,
          COUNT(*) AS collector_sales,
          0 AS creator_volume_mutez,
          0 AS collector_buy_volume_mutez,
          COALESCE(SUM(${saleValueExpr}), 0) AS collector_sell_volume_mutez
        FROM raw_objkt_sales
        WHERE lower(seller_address) = ?
          AND timestamp >= ?
        GROUP BY 1
      )
      SELECT
        day,
        SUM(creator_sales) AS creator_sales,
        SUM(collector_buys) AS collector_buys,
        SUM(collector_sales) AS collector_sales,
        SUM(creator_volume_mutez) AS creator_volume_mutez,
        SUM(collector_buy_volume_mutez) AS collector_buy_volume_mutez,
        SUM(collector_sell_volume_mutez) AS collector_sell_volume_mutez
      FROM raw
      GROUP BY day
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(address, sinceIso, address, sinceIso, address, sinceIso, safeDays)
    .reverse() as Array<Record<string, unknown>>;

  const buyerCex = db
    .prepare(
      `
      SELECT
        has_cex_funding,
        cex_funding_mutez,
        is_sales_only,
        total_received_mutez,
        total_from_sales_mutez,
        total_spent_on_nfts_mutez
      FROM buyer_cex_flow
      WHERE address = ?
    `
    )
    .get(address) as Record<string, unknown> | undefined;

  const creatorFund = db
    .prepare(
      `
      SELECT
        total_sales_mutez,
        sent_to_cex_mutez,
        spent_on_nfts_mutez,
        cashed_out,
        bought_nfts
      FROM creator_fund_flow
      WHERE address = ?
    `
    )
    .get(address) as Record<string, unknown> | undefined;

  return {
    generatedAt: new Date().toISOString(),
    address,
    display_name: label?.label || address,
    label: label || null,
    roles: {
      creator: Number(creator.sales_count || 0) > 0,
      collector: Number(collector.buys_count || 0) > 0,
      seller: Number(seller.sales_count || 0) > 0,
      holder: Number(holder.positions || 0) > 0,
    },
    stats: {
      creator,
      collector,
      seller,
      holder,
      buyerCex: buyerCex || null,
      creatorFund: creatorFund || null,
    },
    marketplaceRoles,
    topHoldings,
    creatorCollectors,
    collectorCreators,
    daily,
  };
}

export function getInsights(): Record<string, unknown> {
  const daily = db
    .prepare(`SELECT day, volume_mutez, sales_count FROM daily_metrics ORDER BY day DESC LIMIT 8`)
    .all() as Array<{ day: string; volume_mutez: number; sales_count: number }>;

  const newest = daily[0];
  const trailing = daily.slice(1);
  const trailingAvg = trailing.length
    ? trailing.reduce((sum, row) => sum + Number(row.volume_mutez || 0), 0) / trailing.length
    : 0;
  const volumeSpikePct =
    newest && trailingAvg > 0 ? ((Number(newest.volume_mutez || 0) - trailingAvg) / trailingAvg) * 100 : 0;

  const topEmerging = db
    .prepare(
      `
      SELECT address, alias, tx_count, confidence, last_seen_at
      FROM marketplace_contracts
      WHERE marketplace = 'emerging'
      ORDER BY tx_count DESC
      LIMIT 1
    `
    )
    .get() as
    | { address: string; alias: string | null; tx_count: number; confidence: number; last_seen_at: string }
    | undefined;

  const topCexBuyer = db
    .prepare(
      `
      SELECT
        b.address,
        COALESCE(l.label, b.address) AS display_name,
        b.cex_funding_mutez,
        b.total_spent_on_nfts_mutez
      FROM buyer_cex_flow b
      LEFT JOIN address_labels l ON l.address = b.address
      WHERE has_cex_funding = 1
      ORDER BY cex_funding_mutez DESC
      LIMIT 1
    `
    )
    .get() as { address: string; display_name: string; cex_funding_mutez: number; total_spent_on_nfts_mutez: number } | undefined;

  const cashoutRollup = db
    .prepare(
      `
      SELECT
        COUNT(*) AS creators,
        SUM(CASE WHEN cashed_out = 1 THEN 1 ELSE 0 END) AS cashed_out_creators,
        COALESCE(SUM(total_sales_mutez), 0) AS total_sales_mutez,
        COALESCE(SUM(sent_to_cex_mutez), 0) AS sent_to_cex_mutez
      FROM creator_fund_flow
    `
    )
    .get() as { creators: number; cashed_out_creators: number; total_sales_mutez: number; sent_to_cex_mutez: number };

  const insights: Array<Record<string, unknown>> = [];

  if (newest) {
    insights.push({
      id: "volume-regime",
      severity: volumeSpikePct >= 25 ? "high" : volumeSpikePct >= 10 ? "medium" : "low",
      title: "Volume regime shift",
      summary: `Latest day (${newest.day}) is ${volumeSpikePct.toFixed(1)}% vs trailing average.`,
      data: { latestDay: newest.day, volumeSpikePct, latestSales: newest.sales_count },
    });
  }

  if (topEmerging) {
    insights.push({
      id: "emerging-contract",
      severity: topEmerging.tx_count >= 25 ? "medium" : "low",
      title: "Emerging marketplace contract",
      summary: `${topEmerging.alias || topEmerging.address} seen ${topEmerging.tx_count} times.`,
      data: topEmerging,
    });
  }

  if (topCexBuyer) {
    insights.push({
      id: "cex-fueled-buyer",
      severity: "medium",
      title: "Highest CEX-funded buyer",
      summary: `${topCexBuyer.display_name} funded ${(topCexBuyer.cex_funding_mutez / 1_000_000).toFixed(
        2
      )} ꜩ.`,
      data: topCexBuyer,
    });
  }

  if (cashoutRollup.creators > 0) {
    const cashoutRate = (cashoutRollup.cashed_out_creators / cashoutRollup.creators) * 100;
    const cexOutRatio =
      cashoutRollup.total_sales_mutez > 0
        ? (cashoutRollup.sent_to_cex_mutez / cashoutRollup.total_sales_mutez) * 100
        : 0;
    insights.push({
      id: "creator-cashout",
      severity: cashoutRate >= 40 ? "medium" : "low",
      title: "Creator cashout posture",
      summary: `${cashoutRate.toFixed(1)}% creators show CEX outflow; ${cexOutRatio.toFixed(1)}% of creator sales moved to CEX.`,
      data: { cashoutRate, cexOutRatio, ...cashoutRollup },
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    insights,
  };
}
