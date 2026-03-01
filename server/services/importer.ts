import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

import { getAllEntrypoints, marketplaceByContract } from "../config";
import { db } from "../db";
import { rebuildCreatorScores } from "./objkt";

const sandboxRoot = path.resolve(process.cwd(), "..");
const OBJKT_ADVISOR_DB = path.join(sandboxRoot, "Objkt-Advisor", "data", "objkt-advisor.db");
const WEB3_PIPELINE_DB = path.join(sandboxRoot, "web3 simulator", "nft-pipeline", "data", "pipeline.db");

type InspectResult = {
  path: string;
  exists: boolean;
  tables: Record<string, number>;
};

export type ImportOptions = {
  objktSalesLimit?: number;
  web3TxLimit?: number;
  includeObjktCreatorProfiles?: boolean;
};

function tableCount(source: Database.Database, table: string): number {
  try {
    const row = source.prepare(`SELECT COUNT(*) as c FROM ${table}`).get() as { c: number };
    return Number(row.c);
  } catch {
    return 0;
  }
}

function openReadonly(dbPath: string): Database.Database | null {
  if (!fs.existsSync(dbPath)) return null;
  try {
    return new Database(dbPath, { readonly: true, fileMustExist: true });
  } catch {
    return null;
  }
}

function toIsoFromSeconds(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds)) return new Date().toISOString();
  return new Date(seconds * 1000).toISOString();
}

function toMutezFromXtz(xtz: number | null | undefined): number {
  if (!xtz || !Number.isFinite(xtz)) return 0;
  return Math.max(0, Math.round(xtz * 1_000_000));
}

export function inspectSourceDatabases(): { objktAdvisor: InspectResult; web3Pipeline: InspectResult } {
  const inspect = (dbPath: string, tableNames: string[]): InspectResult => {
    const source = openReadonly(dbPath);
    if (!source) {
      return { path: dbPath, exists: false, tables: {} };
    }
    const tables: Record<string, number> = {};
    for (const table of tableNames) {
      tables[table] = tableCount(source, table);
    }
    source.close();
    return { path: dbPath, exists: true, tables };
  };

  return {
    objktAdvisor: inspect(OBJKT_ADVISOR_DB, ["creators", "sales", "tokens", "creator_discoveries", "scan_jobs"]),
    web3Pipeline: inspect(WEB3_PIPELINE_DB, [
      "all_transactions",
      "raw_transactions",
      "raw_token_transfers",
      "purchases",
      "daily_metrics",
      "marketplace_stats",
      "buyer_cex_flow",
      "creator_fund_flow",
      "resales",
      "xtz_flows",
    ]),
  };
}

function importObjktCreatorProfiles(source: Database.Database): number {
  const rows = source
    .prepare(
      `
      SELECT
        lower(address) AS address,
        name,
        COALESCE(score_v2, score, 0) AS score
      FROM creators
      WHERE address IS NOT NULL
    `
    )
    .all() as Array<{ address: string; name: string | null; score: number }>;

  const upsert = db.prepare(`
    INSERT INTO creators
      (address, name, score, total_sales, total_volume_mutez, avg_sale_mutez, unique_buyers, momentum_24h, metrics_json, updated_at)
    VALUES (?, ?, ?, 0, 0, NULL, 0, 0, ?, ?)
    ON CONFLICT(address) DO UPDATE SET
      name = COALESCE(excluded.name, creators.name),
      score = CASE WHEN creators.score > excluded.score THEN creators.score ELSE excluded.score END,
      metrics_json = COALESCE(creators.metrics_json, excluded.metrics_json),
      updated_at = excluded.updated_at
  `);

  let updated = 0;
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    for (const row of rows) {
      const result = upsert.run(
        row.address,
        row.name,
        row.score,
        JSON.stringify({ imported_from: "objkt-advisor", score_source: "score_v2_or_score" }),
        now
      );
      updated += result.changes;
    }
  });
  tx();
  return updated;
}

function importObjktSales(source: Database.Database, salesLimit: number): { inserted: number; scanned: number } {
  const insertSale = db.prepare(`
    INSERT OR IGNORE INTO raw_objkt_sales
      (
        id, timestamp, token_pk, token_contract, token_id, token_name, creator_address, creator_name,
        buyer_address, seller_address, currency, price_mutez, normalized_price_mutez
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const batchSize = 5000;
  let lastId = 0;
  let scanned = 0;
  let inserted = 0;

  while (true) {
    const batch = source
      .prepare(
        `
        SELECT
          s.id AS sale_id,
          s.timestamp AS sale_ts,
          s.price_xtz,
          s.buyer_address,
          t.id AS token_pk,
          t.contract,
          t.token_id,
          t.name AS token_name,
          t.creator_address,
          c.name AS creator_name
        FROM sales s
        LEFT JOIN tokens t ON t.id = s.token_table_id
        LEFT JOIN creators c ON lower(c.address) = lower(t.creator_address)
        WHERE s.id > ?
        ORDER BY s.id ASC
        LIMIT ?
      `
      )
      .all(lastId, batchSize) as Array<{
      sale_id: number;
      sale_ts: number;
      price_xtz: number;
      buyer_address: string | null;
      token_pk: number | null;
      contract: string | null;
      token_id: string | null;
      token_name: string | null;
      creator_address: string | null;
      creator_name: string | null;
    }>;

    if (!batch.length) break;

    const tx = db.transaction(() => {
      for (const row of batch) {
        if (salesLimit > 0 && scanned >= salesLimit) return;
        scanned += 1;
        const result = insertSale.run(
          `oa_sale_${row.sale_id}`,
          toIsoFromSeconds(row.sale_ts),
          row.token_pk,
          row.contract,
          row.token_id,
          row.token_name,
          row.creator_address ? row.creator_address.toLowerCase() : null,
          row.creator_name,
          row.buyer_address ? row.buyer_address.toLowerCase() : null,
          null,
          "xtz",
          toMutezFromXtz(row.price_xtz),
          toMutezFromXtz(row.price_xtz)
        );
        inserted += result.changes;
      }
    });
    tx();

    lastId = batch[batch.length - 1].sale_id;
    if (salesLimit > 0 && scanned >= salesLimit) break;
  }

  return { inserted, scanned };
}

function importWeb3Transactions(source: Database.Database, txLimit: number): { inserted: number; scanned: number } {
  const entrypoints = getAllEntrypoints().map((e) => e.toLowerCase());
  const placeholders = entrypoints.map(() => "?").join(",");
  const insertTx = db.prepare(`
    INSERT OR IGNORE INTO raw_tzkt_transactions
      (
        id, hash, level, timestamp, initiator, sender, target, amount_mutez, entrypoint, parameter_json,
        status, tx_category, is_internal, has_internals, marketplace
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const knownContracts = db
    .prepare(`SELECT lower(address) AS address, marketplace FROM marketplace_contracts`)
    .all() as Array<{ address: string; marketplace: string | null }>;
  const marketplaceMap = new Map<string, string>();
  for (const row of knownContracts) {
    if (row.marketplace) {
      marketplaceMap.set(row.address, row.marketplace);
    }
  }

  const batchSize = 5000;
  let lastId = 0;
  let scanned = 0;
  let inserted = 0;

  while (true) {
    const batch = source
      .prepare(
        `
        SELECT id, hash, level, timestamp, sender, target, amount, entrypoint, parameters, status, tx_category, is_internal
        FROM all_transactions
        WHERE id > ?
          AND (
            entrypoint IN (${placeholders})
            OR (entrypoint IS NULL AND amount > 0)
          )
        ORDER BY id ASC
        LIMIT ?
      `
      )
      .all(lastId, ...entrypoints, batchSize) as Array<{
      id: number;
      hash: string;
      level: number | null;
      timestamp: string;
      sender: string | null;
      target: string | null;
      amount: number | null;
      entrypoint: string | null;
      parameters: string | null;
      status: string | null;
      tx_category: string | null;
      is_internal: number | null;
    }>;

    if (!batch.length) break;

    const tx = db.transaction(() => {
      for (const row of batch) {
        if (txLimit > 0 && scanned >= txLimit) return;
        scanned += 1;
        const target = row.target ? row.target.toLowerCase() : null;
        const market =
          (target ? marketplaceByContract(target) : null) ||
          (target ? marketplaceMap.get(target) || null : null) ||
          (row.entrypoint ? "legacy_nft" : null);
        const result = insertTx.run(
          row.id,
          row.hash,
          row.level,
          row.timestamp,
          null,
          row.sender ? row.sender.toLowerCase() : null,
          target,
          row.amount || 0,
          row.entrypoint ? row.entrypoint.toLowerCase() : null,
          row.parameters,
          row.status || "applied",
          row.tx_category || (row.entrypoint ? "legacy_market_tx" : "xtz_transfer"),
          row.is_internal ? 1 : 0,
          0,
          market
        );
        inserted += result.changes;
      }
    });
    tx();

    lastId = batch[batch.length - 1].id;
    if (txLimit > 0 && scanned >= txLimit) break;
  }

  return { inserted, scanned };
}

export function importFromExistingDatabases(options: ImportOptions = {}): {
  inspected: ReturnType<typeof inspectSourceDatabases>;
  objktAdvisor: Record<string, unknown>;
  web3Pipeline: Record<string, unknown>;
} {
  const inspected = inspectSourceDatabases();
  const salesLimit = Number.isFinite(options.objktSalesLimit) ? Number(options.objktSalesLimit) : 250_000;
  const txLimit = Number.isFinite(options.web3TxLimit) ? Number(options.web3TxLimit) : 200_000;
  const includeProfiles = options.includeObjktCreatorProfiles !== false;

  const objktResult: Record<string, unknown> = {
    imported: false,
    creatorProfilesUpserted: 0,
    salesScanned: 0,
    salesInserted: 0,
  };
  const web3Result: Record<string, unknown> = {
    imported: false,
    transactionsScanned: 0,
    transactionsInserted: 0,
  };

  const objktDb = openReadonly(OBJKT_ADVISOR_DB);
  if (objktDb) {
    if (includeProfiles) {
      objktResult.creatorProfilesUpserted = importObjktCreatorProfiles(objktDb);
    }
    const sales = importObjktSales(objktDb, salesLimit);
    objktResult.salesScanned = sales.scanned;
    objktResult.salesInserted = sales.inserted;
    objktResult.imported = true;
    objktDb.close();
  }

  const web3Db = openReadonly(WEB3_PIPELINE_DB);
  if (web3Db) {
    const tx = importWeb3Transactions(web3Db, txLimit);
    web3Result.transactionsScanned = tx.scanned;
    web3Result.transactionsInserted = tx.inserted;
    web3Result.imported = true;
    web3Db.close();
  }

  // Recompute creator aggregates after any import.
  const creatorRows = rebuildCreatorScores();
  objktResult.creatorsRecomputed = creatorRows;

  return {
    inspected,
    objktAdvisor: objktResult,
    web3Pipeline: web3Result,
  };
}
