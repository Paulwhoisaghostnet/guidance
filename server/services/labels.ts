import { KNOWN_CEX_ADDRESSES, TZKT_BASE_URL } from "../config";
import { db } from "../db";
import { fetchJson } from "./http";

type TzktAccount = {
  address?: string;
  alias?: string | null;
  type?: string | null;
};

function normalizeAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  const lower = value.trim().toLowerCase();
  return lower ? lower : null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function upsertLabel(address: string, label: string, labelType: string, source: string, confidence: number): number {
  const result = db
    .prepare(
      `
      INSERT INTO address_labels (address, label, label_type, source, confidence, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(address) DO UPDATE SET
        label = CASE
          WHEN excluded.confidence >= address_labels.confidence OR address_labels.label IS NULL OR address_labels.label = ''
            THEN excluded.label
          ELSE address_labels.label
        END,
        label_type = CASE
          WHEN excluded.confidence >= address_labels.confidence THEN excluded.label_type
          ELSE address_labels.label_type
        END,
        source = CASE
          WHEN excluded.confidence >= address_labels.confidence THEN excluded.source
          ELSE address_labels.source
        END,
        confidence = CASE
          WHEN excluded.confidence >= address_labels.confidence THEN excluded.confidence
          ELSE address_labels.confidence
        END,
        updated_at = excluded.updated_at
    `
    )
    .run(address, label, labelType, source, confidence, nowIso());

  return result.changes;
}

export function refreshAddressLabelsLocal(): {
  creators: number;
  objktCreators: number;
  contracts: number;
  knownCex: number;
} {
  const timestamp = nowIso();

  const creators = db
    .prepare(
      `
      INSERT INTO address_labels (address, label, label_type, source, confidence, updated_at)
      SELECT lower(address), trim(name), 'wallet', 'creators', 0.9, ?
      FROM creators
      WHERE address IS NOT NULL AND name IS NOT NULL AND trim(name) <> ''
      ON CONFLICT(address) DO UPDATE SET
        label = CASE
          WHEN excluded.confidence >= address_labels.confidence OR address_labels.label IS NULL OR address_labels.label = ''
            THEN excluded.label
          ELSE address_labels.label
        END,
        label_type = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.label_type ELSE address_labels.label_type END,
        source = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.source ELSE address_labels.source END,
        confidence = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.confidence ELSE address_labels.confidence END,
        updated_at = excluded.updated_at
    `
    )
    .run(timestamp).changes;

  const objktCreators = db
    .prepare(
      `
      INSERT INTO address_labels (address, label, label_type, source, confidence, updated_at)
      SELECT lower(creator_address), trim(creator_name), 'wallet', 'raw_objkt_sales', 0.85, ?
      FROM raw_objkt_sales
      WHERE creator_address IS NOT NULL AND creator_name IS NOT NULL AND trim(creator_name) <> ''
      GROUP BY lower(creator_address)
      ON CONFLICT(address) DO UPDATE SET
        label = CASE
          WHEN excluded.confidence >= address_labels.confidence OR address_labels.label IS NULL OR address_labels.label = ''
            THEN excluded.label
          ELSE address_labels.label
        END,
        label_type = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.label_type ELSE address_labels.label_type END,
        source = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.source ELSE address_labels.source END,
        confidence = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.confidence ELSE address_labels.confidence END,
        updated_at = excluded.updated_at
    `
    )
    .run(timestamp).changes;

  const contracts = db
    .prepare(
      `
      INSERT INTO address_labels (address, label, label_type, source, confidence, updated_at)
      SELECT
        lower(address),
        CASE
          WHEN name IS NOT NULL AND trim(name) <> '' THEN trim(name)
          WHEN alias IS NOT NULL AND trim(alias) <> '' THEN trim(alias)
          WHEN marketplace IS NOT NULL AND trim(marketplace) <> '' THEN trim(marketplace) || ' contract'
          ELSE lower(address)
        END AS label,
        'contract',
        'marketplace_contracts',
        CASE
          WHEN name IS NOT NULL AND trim(name) <> '' THEN 0.95
          WHEN alias IS NOT NULL AND trim(alias) <> '' THEN 0.8
          WHEN marketplace IS NOT NULL AND trim(marketplace) <> '' THEN 0.7
          ELSE 0.5
        END AS confidence,
        ?
      FROM marketplace_contracts
      WHERE address IS NOT NULL
      ON CONFLICT(address) DO UPDATE SET
        label = CASE
          WHEN excluded.confidence >= address_labels.confidence OR address_labels.label IS NULL OR address_labels.label = ''
            THEN excluded.label
          ELSE address_labels.label
        END,
        label_type = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.label_type ELSE address_labels.label_type END,
        source = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.source ELSE address_labels.source END,
        confidence = CASE WHEN excluded.confidence >= address_labels.confidence THEN excluded.confidence ELSE address_labels.confidence END,
        updated_at = excluded.updated_at
    `
    )
    .run(timestamp).changes;

  let knownCex = 0;
  for (let i = 0; i < KNOWN_CEX_ADDRESSES.length; i += 1) {
    const address = KNOWN_CEX_ADDRESSES[i];
    if (!address) continue;
    const idx = String(i + 1).padStart(2, "0");
    knownCex += upsertLabel(address, `Known CEX Wallet ${idx}`, "wallet", "config_cex", 0.75);
  }

  return { creators, objktCreators, contracts, knownCex };
}

export async function enrichAddressLabelsFromTzkt(limit = 150): Promise<{ attempted: number; updated: number; withAlias: number }> {
  const safeLimit = Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 150;
  const rows = db
    .prepare(
      `
      WITH candidates AS (
        SELECT lower(sender) AS address, COUNT(*) AS weight
        FROM raw_tzkt_transactions
        WHERE sender IS NOT NULL
        GROUP BY 1
        UNION ALL
        SELECT lower(target) AS address, COUNT(*) AS weight
        FROM raw_tzkt_transactions
        WHERE target IS NOT NULL
        GROUP BY 1
      )
      SELECT c.address, SUM(c.weight) AS weight
      FROM candidates c
      LEFT JOIN address_labels l ON l.address = c.address
      WHERE c.address IS NOT NULL
        AND (l.address IS NULL OR l.confidence < 0.7)
      GROUP BY c.address
      ORDER BY weight DESC
      LIMIT ?
    `
    )
    .all(safeLimit) as Array<{ address: string; weight: number }>;

  let attempted = 0;
  let updated = 0;
  let withAlias = 0;

  for (const row of rows) {
    const address = normalizeAddress(row.address);
    if (!address) continue;

    attempted += 1;
    try {
      const account = await fetchJson<TzktAccount>(`${TZKT_BASE_URL}/accounts/${address}`, undefined, 2);
      const alias = (account.alias || "").trim();
      if (!alias) continue;

      const labelType = address.startsWith("kt1") ? "contract" : "wallet";
      const change = upsertLabel(address, alias, labelType, "tzkt_alias", 0.72);
      updated += change;
      withAlias += 1;
    } catch {
      continue;
    }
  }

  return { attempted, updated, withAlias };
}

export function getAddressLabels(limit = 500): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT address, label, label_type, source, confidence, updated_at
      FROM address_labels
      ORDER BY confidence DESC, updated_at DESC
      LIMIT ?
    `
    )
    .all(Math.max(1, Math.floor(limit))) as Array<Record<string, unknown>>;
}
