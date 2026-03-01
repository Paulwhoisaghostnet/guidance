import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { DB_PATH } from "./config";

const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

export const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

type TableInfoRow = {
  name: string;
};

function columnExists(table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as TableInfoRow[];
  return rows.some((row) => row.name === column);
}

function addColumnIfMissing(table: string, column: string, definition: string): void {
  if (!columnExists(table, column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

export function initDb(): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      details_json TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    );

    CREATE TABLE IF NOT EXISTS raw_tzkt_transactions (
      id INTEGER PRIMARY KEY,
      hash TEXT NOT NULL,
      level INTEGER,
      timestamp TEXT NOT NULL,
      initiator TEXT,
      sender TEXT,
      target TEXT,
      amount_mutez INTEGER,
      entrypoint TEXT,
      parameter_json TEXT,
      status TEXT,
      tx_category TEXT,
      is_internal INTEGER NOT NULL DEFAULT 0,
      has_internals INTEGER NOT NULL DEFAULT 0,
      marketplace TEXT,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS raw_tzkt_transfers (
      id INTEGER PRIMARY KEY,
      timestamp TEXT NOT NULL,
      token_contract TEXT NOT NULL,
      token_id TEXT NOT NULL,
      from_address TEXT,
      to_address TEXT,
      amount TEXT,
      transaction_id INTEGER,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS marketplace_wallet_activity (
      marketplace TEXT NOT NULL,
      contract TEXT NOT NULL,
      address TEXT NOT NULL,
      role TEXT NOT NULL,
      occurrences INTEGER NOT NULL DEFAULT 1,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (marketplace, contract, address, role)
    );

    CREATE TABLE IF NOT EXISTS marketplace_contracts (
      address TEXT PRIMARY KEY,
      marketplace TEXT,
      name TEXT,
      alias TEXT,
      creator TEXT,
      kind TEXT,
      source TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      tx_count INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS address_labels (
      address TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      label_type TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS address_label_aliases (
      address TEXT NOT NULL,
      label TEXT NOT NULL,
      label_type TEXT NOT NULL,
      source TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (address, label, label_type, source)
    );

    CREATE TABLE IF NOT EXISTS data_chunks (
      table_name TEXT NOT NULL,
      chunk_key TEXT NOT NULL,
      from_ts TEXT,
      to_ts TEXT,
      from_id TEXT,
      to_id TEXT,
      row_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      PRIMARY KEY (table_name, chunk_key)
    );

    CREATE TABLE IF NOT EXISTS raw_objkt_sales (
      id TEXT PRIMARY KEY,
      timestamp TEXT NOT NULL,
      level INTEGER,
      ophash TEXT,
      event_opid TEXT,
      sale_type TEXT,
      event_source TEXT,
      token_pk INTEGER,
      token_contract TEXT,
      token_id TEXT,
      token_name TEXT,
      creator_address TEXT,
      creator_name TEXT,
      buyer_address TEXT,
      seller_address TEXT,
      amount INTEGER,
      currency TEXT,
      marketplace_contract TEXT,
      marketplace_group TEXT,
      marketplace_name TEXT,
      price_mutez INTEGER,
      normalized_price_mutez INTEGER NOT NULL DEFAULT 0,
      raw_json TEXT,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS market_events (
      event_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_subtype TEXT,
      timestamp TEXT NOT NULL,
      level INTEGER,
      ophash TEXT,
      opid TEXT,
      marketplace TEXT,
      marketplace_contract TEXT,
      marketplace_object_id TEXT,
      token_contract TEXT,
      token_id TEXT,
      token_pk INTEGER,
      creator_address TEXT,
      creator_name TEXT,
      seller_address TEXT,
      buyer_address TEXT,
      bidder_address TEXT,
      amount TEXT,
      price_mutez INTEGER,
      price_xtz REAL,
      price_usd REAL,
      currency TEXT,
      reverted INTEGER NOT NULL DEFAULT 0,
      is_primary INTEGER NOT NULL DEFAULT 0,
      raw_json TEXT,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS market_state_snapshots (
      snapshot_id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      object_type TEXT NOT NULL,
      object_id TEXT NOT NULL,
      status TEXT,
      timestamp TEXT,
      update_timestamp TEXT,
      marketplace TEXT,
      marketplace_contract TEXT,
      token_contract TEXT,
      token_id TEXT,
      token_pk INTEGER,
      seller_address TEXT,
      buyer_address TEXT,
      amount INTEGER,
      amount_left INTEGER,
      price_mutez INTEGER,
      reserve_mutez INTEGER,
      highest_bid_mutez INTEGER,
      start_price_mutez INTEGER,
      end_price_mutez INTEGER,
      start_time TEXT,
      end_time TEXT,
      expiry TEXT,
      raw_json TEXT,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS xtz_price_daily (
      day TEXT PRIMARY KEY,
      open_usd REAL,
      high_usd REAL,
      low_usd REAL,
      close_usd REAL,
      avg_usd REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'coingecko',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS external_daily_coverage (
      source TEXT NOT NULL,
      day TEXT NOT NULL,
      sales_count INTEGER NOT NULL DEFAULT 0,
      volume_mutez INTEGER NOT NULL DEFAULT 0,
      unique_buyers INTEGER NOT NULL DEFAULT 0,
      unique_sellers INTEGER NOT NULL DEFAULT 0,
      computed_at TEXT,
      inserted_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (source, day)
    );

    CREATE TABLE IF NOT EXISTS token_metadata_cache (
      token_contract TEXT NOT NULL,
      token_id TEXT NOT NULL,
      token_name TEXT,
      token_description TEXT,
      creator_address TEXT,
      metadata_uri TEXT,
      thumbnail_uri TEXT,
      display_uri TEXT,
      artifact_uri TEXT,
      supply INTEGER,
      total_sales_count INTEGER,
      total_sales_volume INTEGER,
      last_sale_at TEXT,
      last_synced TEXT,
      source TEXT NOT NULL DEFAULT 'objkt_advisor_csv',
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (token_contract, token_id)
    );

    CREATE TABLE IF NOT EXISTS external_objkt_collections (
      contract TEXT PRIMARY KEY,
      name TEXT,
      logo TEXT,
      floor_price INTEGER,
      volume_24h INTEGER,
      volume_total INTEGER,
      items INTEGER,
      owners INTEGER,
      source TEXT NOT NULL DEFAULT 'objkt_advisor_csv',
      last_synced TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS external_market_snapshots (
      id INTEGER PRIMARY KEY,
      volume_24h INTEGER NOT NULL DEFAULT 0,
      active_traders INTEGER NOT NULL DEFAULT 0,
      transactions_24h INTEGER NOT NULL DEFAULT 0,
      snapshot_time TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'objkt_advisor_csv',
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS external_wallet_transactions (
      id INTEGER PRIMARY KEY,
      wallet_address TEXT NOT NULL,
      hash TEXT NOT NULL,
      counter INTEGER,
      nonce INTEGER,
      type TEXT,
      sender_address TEXT,
      target_address TEXT,
      amount_mutez INTEGER,
      entrypoint TEXT,
      status TEXT,
      tx_type TEXT,
      timestamp TEXT NOT NULL,
      block_level INTEGER,
      source TEXT NOT NULL DEFAULT 'objkt_advisor_csv',
      inserted_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS creators (
      address TEXT PRIMARY KEY,
      name TEXT,
      score REAL NOT NULL DEFAULT 0,
      total_sales INTEGER NOT NULL DEFAULT 0,
      total_volume_mutez INTEGER NOT NULL DEFAULT 0,
      avg_sale_mutez REAL,
      unique_buyers INTEGER NOT NULL DEFAULT 0,
      momentum_24h REAL NOT NULL DEFAULT 0,
      metrics_json TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS daily_metrics (
      day TEXT PRIMARY KEY,
      tx_count INTEGER NOT NULL DEFAULT 0,
      transfer_count INTEGER NOT NULL DEFAULT 0,
      sales_count INTEGER NOT NULL DEFAULT 0,
      volume_mutez INTEGER NOT NULL DEFAULT 0,
      unique_buyers INTEGER NOT NULL DEFAULT 0,
      unique_sellers INTEGER NOT NULL DEFAULT 0,
      unique_creators INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS buyer_cex_flow (
      address TEXT PRIMARY KEY,
      has_cex_funding INTEGER NOT NULL DEFAULT 0,
      cex_funding_mutez INTEGER NOT NULL DEFAULT 0,
      is_sales_only INTEGER NOT NULL DEFAULT 0,
      total_received_mutez INTEGER NOT NULL DEFAULT 0,
      total_from_sales_mutez INTEGER NOT NULL DEFAULT 0,
      total_spent_on_nfts_mutez INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS creator_fund_flow (
      address TEXT PRIMARY KEY,
      total_sales_mutez INTEGER NOT NULL DEFAULT 0,
      sent_to_cex_mutez INTEGER NOT NULL DEFAULT 0,
      spent_on_nfts_mutez INTEGER NOT NULL DEFAULT 0,
      cashed_out INTEGER NOT NULL DEFAULT 0,
      bought_nfts INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS resale_daily_metrics (
      day TEXT PRIMARY KEY,
      primary_sales INTEGER NOT NULL DEFAULT 0,
      resale_sales INTEGER NOT NULL DEFAULT 0,
      primary_volume_mutez INTEGER NOT NULL DEFAULT 0,
      resale_volume_mutez INTEGER NOT NULL DEFAULT 0,
      resale_rate REAL NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS marketplace_fee_daily (
      day TEXT NOT NULL,
      marketplace TEXT NOT NULL,
      sales_count INTEGER NOT NULL DEFAULT 0,
      volume_mutez INTEGER NOT NULL DEFAULT 0,
      fee_bps INTEGER NOT NULL DEFAULT 250,
      estimated_fees_mutez INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (day, marketplace)
    );

    CREATE INDEX IF NOT EXISTS idx_tzkt_ts ON raw_tzkt_transactions(timestamp);
    CREATE INDEX IF NOT EXISTS idx_tzkt_marketplace ON raw_tzkt_transactions(marketplace);
    CREATE INDEX IF NOT EXISTS idx_tzkt_sender_ts ON raw_tzkt_transactions(sender, timestamp);
    CREATE INDEX IF NOT EXISTS idx_tzkt_target_ts ON raw_tzkt_transactions(target, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_ts ON raw_objkt_sales(timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_creator ON raw_objkt_sales(creator_address);
    CREATE INDEX IF NOT EXISTS idx_objkt_buyer ON raw_objkt_sales(buyer_address);
    CREATE INDEX IF NOT EXISTS idx_objkt_seller ON raw_objkt_sales(seller_address);
    CREATE INDEX IF NOT EXISTS idx_objkt_token ON raw_objkt_sales(token_contract, token_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_market_group_ts ON raw_objkt_sales(marketplace_group, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_market_name_ts ON raw_objkt_sales(marketplace_name, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_currency_ts ON raw_objkt_sales(currency, timestamp);
    CREATE INDEX IF NOT EXISTS idx_activity_market ON marketplace_wallet_activity(marketplace, role);
    CREATE INDEX IF NOT EXISTS idx_market_contract_market ON marketplace_contracts(marketplace);
    CREATE INDEX IF NOT EXISTS idx_address_labels_label ON address_labels(label);
    CREATE INDEX IF NOT EXISTS idx_address_labels_type ON address_labels(label_type);
    CREATE INDEX IF NOT EXISTS idx_address_aliases_address ON address_label_aliases(address);
    CREATE INDEX IF NOT EXISTS idx_address_aliases_label ON address_label_aliases(label);
    CREATE INDEX IF NOT EXISTS idx_address_aliases_type ON address_label_aliases(label_type);
    CREATE INDEX IF NOT EXISTS idx_data_chunks_table ON data_chunks(table_name, chunk_key);
    CREATE INDEX IF NOT EXISTS idx_creators_score ON creators(score DESC);
    CREATE INDEX IF NOT EXISTS idx_buyer_cex_funding ON buyer_cex_flow(has_cex_funding, cex_funding_mutez DESC);
    CREATE INDEX IF NOT EXISTS idx_creator_cashout ON creator_fund_flow(cashed_out, sent_to_cex_mutez DESC);
    CREATE INDEX IF NOT EXISTS idx_resale_day ON resale_daily_metrics(day);
    CREATE INDEX IF NOT EXISTS idx_market_fee_day ON marketplace_fee_daily(day);
    CREATE INDEX IF NOT EXISTS idx_xtz_price_day ON xtz_price_daily(day);
    CREATE INDEX IF NOT EXISTS idx_external_daily_day ON external_daily_coverage(day);
    CREATE INDEX IF NOT EXISTS idx_token_meta_creator ON token_metadata_cache(creator_address);
    CREATE INDEX IF NOT EXISTS idx_token_meta_last_sale ON token_metadata_cache(last_sale_at);
    CREATE INDEX IF NOT EXISTS idx_external_collection_volume ON external_objkt_collections(volume_total DESC);
    CREATE INDEX IF NOT EXISTS idx_external_market_snapshots_ts ON external_market_snapshots(snapshot_time);
    CREATE INDEX IF NOT EXISTS idx_external_wallet_tx_wallet_ts ON external_wallet_transactions(wallet_address, timestamp);
    CREATE INDEX IF NOT EXISTS idx_external_wallet_tx_hash ON external_wallet_transactions(hash);
    CREATE INDEX IF NOT EXISTS idx_market_events_ts ON market_events(timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_source_type ON market_events(source, event_type, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_subtype ON market_events(event_subtype, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_marketplace ON market_events(marketplace, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_object ON market_events(marketplace_object_id);
    CREATE INDEX IF NOT EXISTS idx_market_events_token ON market_events(token_contract, token_id, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_buyer ON market_events(buyer_address, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_seller ON market_events(seller_address, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_creator ON market_events(creator_address, timestamp);
    CREATE INDEX IF NOT EXISTS idx_state_type_status ON market_state_snapshots(object_type, status);
    CREATE INDEX IF NOT EXISTS idx_state_update_ts ON market_state_snapshots(update_timestamp);
    CREATE INDEX IF NOT EXISTS idx_state_marketplace ON market_state_snapshots(marketplace, update_timestamp);
    CREATE INDEX IF NOT EXISTS idx_state_token ON market_state_snapshots(token_contract, token_id, update_timestamp);
  `);

  // Backward-safe migrations for existing local databases.
  addColumnIfMissing("raw_tzkt_transactions", "level", "INTEGER");
  addColumnIfMissing("raw_tzkt_transactions", "initiator", "TEXT");
  addColumnIfMissing("raw_tzkt_transactions", "parameter_json", "TEXT");
  addColumnIfMissing("raw_tzkt_transactions", "status", "TEXT");
  addColumnIfMissing("raw_tzkt_transactions", "tx_category", "TEXT");
  addColumnIfMissing("raw_tzkt_transactions", "is_internal", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("raw_tzkt_transactions", "has_internals", "INTEGER NOT NULL DEFAULT 0");

  addColumnIfMissing("raw_objkt_sales", "level", "INTEGER");
  addColumnIfMissing("raw_objkt_sales", "ophash", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "event_opid", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "sale_type", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "event_source", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "marketplace_contract", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "marketplace_group", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "marketplace_name", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "creator_name", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "amount", "INTEGER");
  addColumnIfMissing("raw_objkt_sales", "currency", "TEXT");
  addColumnIfMissing("raw_objkt_sales", "normalized_price_mutez", "INTEGER NOT NULL DEFAULT 0");
  addColumnIfMissing("raw_objkt_sales", "raw_json", "TEXT");

  addColumnIfMissing("market_events", "event_subtype", "TEXT");
  addColumnIfMissing("market_events", "marketplace_object_id", "TEXT");
  addColumnIfMissing("market_events", "price_xtz", "REAL");
  addColumnIfMissing("market_events", "price_usd", "REAL");
  addColumnIfMissing("market_events", "reverted", "INTEGER NOT NULL DEFAULT 0");

  // Indexes that rely on migration columns.
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_tzkt_category ON raw_tzkt_transactions(tx_category, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_market_contract ON raw_objkt_sales(marketplace_contract, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_market_group_ts ON raw_objkt_sales(marketplace_group, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_market_name_ts ON raw_objkt_sales(marketplace_name, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_currency_ts ON raw_objkt_sales(currency, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_creator_name ON raw_objkt_sales(creator_name);
    CREATE INDEX IF NOT EXISTS idx_objkt_sale_type ON raw_objkt_sales(sale_type, timestamp);
    CREATE INDEX IF NOT EXISTS idx_objkt_source ON raw_objkt_sales(event_source, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_subtype ON market_events(event_subtype, timestamp);
    CREATE INDEX IF NOT EXISTS idx_market_events_object ON market_events(marketplace_object_id);
  `);

  db.exec(`
    UPDATE raw_objkt_sales
    SET sale_type = 'listing_sale'
    WHERE sale_type IS NULL OR sale_type = '';

    UPDATE raw_objkt_sales
    SET event_source = 'objkt_graphql'
    WHERE event_source IS NULL OR event_source = '';
  `);
}

export function beginSyncRun(source: string): number {
  const stmt = db.prepare(
    `INSERT INTO sync_runs (source, status, details_json, started_at) VALUES (?, 'running', NULL, ?)`
  );
  const result = stmt.run(source, new Date().toISOString());
  return Number(result.lastInsertRowid);
}

export function endSyncRun(id: number, status: "success" | "failed", details?: unknown): void {
  const stmt = db.prepare(
    `UPDATE sync_runs SET status = ?, details_json = ?, finished_at = ? WHERE id = ?`
  );
  stmt.run(status, details ? JSON.stringify(details) : null, new Date().toISOString(), id);
}
