import { db } from "../db";

export function runRetention(keepDays: number): {
  keepDays: number;
  cutoffIso: string;
  cutoffDay: string;
  deleted: Record<string, number>;
} {
  const safeKeepDays = Number.isFinite(keepDays) ? Math.max(1, Math.floor(keepDays)) : 180;
  const cutoff = new Date(Date.now() - safeKeepDays * 24 * 60 * 60 * 1000);
  const cutoffIso = cutoff.toISOString();
  const cutoffDay = cutoffIso.slice(0, 10);

  const deletions: Record<string, number> = {};
  const del = (label: string, sql: string, ...params: unknown[]) => {
    const result = db.prepare(sql).run(...params);
    deletions[label] = result.changes;
  };

  const tx = db.transaction(() => {
    del("raw_tzkt_transactions", `DELETE FROM raw_tzkt_transactions WHERE timestamp < ?`, cutoffIso);
    del("raw_tzkt_transfers", `DELETE FROM raw_tzkt_transfers WHERE timestamp < ?`, cutoffIso);
    del("raw_objkt_sales", `DELETE FROM raw_objkt_sales WHERE timestamp < ?`, cutoffIso);
    del("daily_metrics", `DELETE FROM daily_metrics WHERE day < ?`, cutoffDay);
    del("resale_daily_metrics", `DELETE FROM resale_daily_metrics WHERE day < ?`, cutoffDay);
    del("marketplace_fee_daily", `DELETE FROM marketplace_fee_daily WHERE day < ?`, cutoffDay);
    // Keep full XTZ history for long-range price analytics and ICO-to-present context.
    deletions.xtz_price_daily = 0;
    del("sync_runs", `DELETE FROM sync_runs WHERE started_at < ?`, cutoffIso);
    del("marketplace_wallet_activity", `DELETE FROM marketplace_wallet_activity WHERE last_seen_at < ?`, cutoffIso);
    del("marketplace_contracts", `DELETE FROM marketplace_contracts WHERE last_seen_at < ? AND source <> 'static'`, cutoffIso);
  });
  tx();

  return {
    keepDays: safeKeepDays,
    cutoffIso,
    cutoffDay,
    deleted: deletions,
  };
}
