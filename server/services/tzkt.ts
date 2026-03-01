import { db } from "../db";
import {
  MARKETPLACES,
  TZKT_BASE_URL,
  getAllEntrypoints,
  getAllMarketplaceContracts,
  marketplaceByContract,
  marketplaceByCreator,
} from "../config";
import { fetchJson } from "./http";

type TzktAddress = { address: string } | string | null | undefined;

type TzktTransaction = {
  id: number;
  level?: number;
  hash: string;
  timestamp: string;
  initiator?: TzktAddress;
  sender?: TzktAddress;
  target?: TzktAddress;
  amount?: number;
  status?: string;
  isInternal?: boolean;
  hasInternals?: boolean;
  parameter?: {
    entrypoint?: string;
    value?: unknown;
  } | null;
};

type TzktTransfer = {
  id: number;
  timestamp: string;
  token: {
    contract: { address: string };
    tokenId: string;
  };
  from?: TzktAddress;
  to?: TzktAddress;
  amount?: string;
  transactionId?: number | null;
};

type TzktContract = {
  address: string;
  alias?: string | null;
  kind?: string | null;
  creator?: { address?: string | null } | null;
};

type ResolvedContract = {
  marketplace: string | null;
  alias: string | null;
  creator: string | null;
  kind: string | null;
  source: "static" | "creator" | "alias" | "entrypoint" | "unknown";
  confidence: number;
};

function addr(value: TzktAddress): string | null {
  if (!value) return null;
  if (typeof value === "string") return value;
  return value.address || null;
}

function normalizeEntrypoint(ep: string | null | undefined): string {
  return (ep || "").toLowerCase();
}

const buyEntrypoints = new Set(MARKETPLACES.flatMap((m) => m.buyEntrypoints).map((e) => e.toLowerCase()));
const listEntrypoints = new Set(MARKETPLACES.flatMap((m) => m.listEntrypoints).map((e) => e.toLowerCase()));
const offerEntrypoints = new Set(MARKETPLACES.flatMap((m) => m.offerEntrypoints).map((e) => e.toLowerCase()));
const knownContracts = new Set(getAllMarketplaceContracts().map((c) => c.toLowerCase()));

const rejectAliasHints = ["quipuswap", "dex", "liquidity", "amm"];

function extractSellerCandidate(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const rec = value as Record<string, unknown>;
  const direct = rec.seller ?? rec.seller_address;
  if (typeof direct === "string") {
    return direct;
  }
  for (const child of Object.values(rec)) {
    if (typeof child === "object" && child !== null) {
      const nested = extractSellerCandidate(child);
      if (nested) return nested;
    }
  }
  return null;
}

function inferRoles(entrypoint: string, tx: TzktTransaction): Array<{ role: string; address: string }> {
  const roles: Array<{ role: string; address: string }> = [];
  const sender = addr(tx.sender);
  if (sender) {
    if (buyEntrypoints.has(entrypoint)) roles.push({ role: "buyer", address: sender });
    if (listEntrypoints.has(entrypoint)) roles.push({ role: "lister", address: sender });
    if (offerEntrypoints.has(entrypoint)) roles.push({ role: "offerer", address: sender });
  }

  const seller = extractSellerCandidate(tx.parameter?.value);
  if (seller) {
    roles.push({ role: "seller", address: seller });
  }

  return roles;
}

function classifyTxCategory(entrypoint: string): string {
  if (buyEntrypoints.has(entrypoint)) return "market_buy";
  if (offerEntrypoints.has(entrypoint)) return "offer";
  if (listEntrypoints.has(entrypoint)) return "listing";
  return "market_tx";
}

function inferMarketplaceFromAlias(alias: string | null): string | null {
  if (!alias) return null;
  const lower = alias.toLowerCase();
  if (lower.includes("objkt")) return "objkt";
  if (lower.includes("teia") || lower.includes("hic et nunc")) return "teia";
  if (lower.includes("fxhash")) return "fxhash";
  if (lower.includes("versum")) return "versum";
  if (lower.includes("akaswap")) return "akaswap";
  return null;
}

function looksLikeDex(alias: string | null): boolean {
  if (!alias) return false;
  const lower = alias.toLowerCase();
  return rejectAliasHints.some((hint) => lower.includes(hint));
}

function canAutoClassifyEntrypoint(entrypoint: string): boolean {
  return buyEntrypoints.has(entrypoint) || offerEntrypoints.has(entrypoint);
}

async function fetchContract(address: string): Promise<TzktContract | null> {
  try {
    return await fetchJson<TzktContract>(`${TZKT_BASE_URL}/contracts/${address}`);
  } catch {
    return null;
  }
}

async function resolveContract(
  address: string,
  entrypoint: string,
  cache: Map<string, ResolvedContract>
): Promise<ResolvedContract> {
  const key = address.toLowerCase();
  const cached = cache.get(key);
  if (cached) {
    return cached;
  }

  const directMarket = marketplaceByContract(address);
  if (directMarket) {
    const resolved: ResolvedContract = {
      marketplace: directMarket,
      alias: null,
      creator: null,
      kind: null,
      source: "static",
      confidence: 1,
    };
    cache.set(key, resolved);
    return resolved;
  }

  const contract = await fetchContract(address);
  const alias = contract?.alias || null;
  const creator = contract?.creator?.address || null;
  const kind = contract?.kind || null;

  const creatorMarket = marketplaceByCreator(creator);
  if (creatorMarket) {
    const resolved: ResolvedContract = {
      marketplace: creatorMarket,
      alias,
      creator,
      kind,
      source: "creator",
      confidence: 0.92,
    };
    cache.set(key, resolved);
    return resolved;
  }

  const aliasMarket = inferMarketplaceFromAlias(alias);
  if (aliasMarket) {
    const resolved: ResolvedContract = {
      marketplace: aliasMarket,
      alias,
      creator,
      kind,
      source: "alias",
      confidence: 0.84,
    };
    cache.set(key, resolved);
    return resolved;
  }

  if (canAutoClassifyEntrypoint(entrypoint) && kind !== "asset" && !looksLikeDex(alias)) {
    const resolved: ResolvedContract = {
      marketplace: "emerging",
      alias,
      creator,
      kind,
      source: "entrypoint",
      confidence: 0.55,
    };
    cache.set(key, resolved);
    return resolved;
  }

  const resolved: ResolvedContract = {
    marketplace: null,
    alias,
    creator,
    kind,
    source: "unknown",
    confidence: 0,
  };
  cache.set(key, resolved);
  return resolved;
}

function getTrackedMarketplaceContracts(): string[] {
  const fromConfig = getAllMarketplaceContracts();
  const fromDb = db
    .prepare(`SELECT address FROM marketplace_contracts WHERE marketplace IS NOT NULL`)
    .all() as Array<{ address: string }>;
  const merged = [...fromConfig, ...fromDb.map((row) => row.address)];
  const byLower = new Map<string, string>();
  for (const address of merged) {
    const value = String(address || "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, value);
    }
  }
  return Array.from(byLower.values());
}

async function fetchTransactionsForContracts(contracts: string[], sinceIso: string): Promise<TzktTransaction[]> {
  const all: TzktTransaction[] = [];
  const limit = 1000;
  const contractChunkSize = 8;
  const dedupedByLower = new Map<string, string>();
  for (const contract of contracts) {
    const value = String(contract || "").trim();
    if (!value) continue;
    const key = value.toLowerCase();
    if (!dedupedByLower.has(key)) {
      dedupedByLower.set(key, value);
    }
  }
  const validContracts = Array.from(dedupedByLower.values()).filter((c) => /^KT1[0-9A-Za-z]{33}$/.test(c));

  if (!validContracts.length) {
    return all;
  }

  for (let i = 0; i < validContracts.length; i += contractChunkSize) {
    const chunk = validContracts.slice(i, i + contractChunkSize);
    const targetCsv = chunk.join(",");
    let offset = 0;

    for (let page = 0; page < 40; page += 1) {
      const url = `${TZKT_BASE_URL}/operations/transactions?status=applied&target.in=${encodeURIComponent(
        targetCsv
      )}&timestamp.ge=${encodeURIComponent(sinceIso)}&sort.asc=id&limit=${limit}&offset=${offset}`;
      const batch = await fetchJson<TzktTransaction[]>(url);
      all.push(...batch);

      if (batch.length < limit) {
        break;
      }
      offset += limit;
    }
  }

  return all;
}

async function fetchRecentTransfers(sinceIso: string): Promise<TzktTransfer[]> {
  const all: TzktTransfer[] = [];
  const limit = 1000;
  let offset = 0;

  for (let page = 0; page < 30; page += 1) {
    const url = `${TZKT_BASE_URL}/tokens/transfers?timestamp.ge=${encodeURIComponent(
      sinceIso
    )}&sort.asc=id&limit=${limit}&offset=${offset}`;
    const batch = await fetchJson<TzktTransfer[]>(url);
    all.push(...batch);

    if (batch.length < limit) {
      break;
    }
    offset += limit;
  }

  return all;
}

async function fetchPlainXtzTransfers(sinceIso: string): Promise<TzktTransaction[]> {
  const all: TzktTransaction[] = [];
  const limit = 1000;
  let offset = 0;

  for (let page = 0; page < 12; page += 1) {
    const url =
      `${TZKT_BASE_URL}/operations/transactions?status=applied&entrypoint.null=true&amount.gt=0&timestamp.ge=${encodeURIComponent(
        sinceIso
      )}&sort.asc=id&limit=${limit}&offset=${offset}`;
    const batch = await fetchJson<TzktTransaction[]>(url);
    all.push(...batch);
    if (batch.length < limit) {
      break;
    }
    offset += limit;
  }

  return all;
}

export async function syncTzktWindow(hours = 24): Promise<{
  transactionsInserted: number;
  plainTransfersInserted: number;
  transfersInserted: number;
  activityUpserts: number;
  scannedEntrypoints: number;
  scannedContracts: number;
}> {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const entrypoints = getAllEntrypoints().map((ep) => normalizeEntrypoint(ep));
  const trackedContracts = getTrackedMarketplaceContracts();
  const trackedContractsSet = new Set(trackedContracts.map((c) => c.toLowerCase()));

  const insertTx = db.prepare(`
    INSERT OR IGNORE INTO raw_tzkt_transactions
      (
        id, hash, level, timestamp, initiator, sender, target, amount_mutez, entrypoint, parameter_json,
        status, tx_category, is_internal, has_internals, marketplace
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertTransfer = db.prepare(`
    INSERT OR IGNORE INTO raw_tzkt_transfers
      (id, timestamp, token_contract, token_id, from_address, to_address, amount, transaction_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const upsertActivity = db.prepare(`
    INSERT INTO marketplace_wallet_activity
      (marketplace, contract, address, role, occurrences, first_seen_at, last_seen_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(marketplace, contract, address, role)
    DO UPDATE SET
      occurrences = occurrences + 1,
      last_seen_at = excluded.last_seen_at
  `);

  const upsertContract = db.prepare(`
    INSERT INTO marketplace_contracts
      (address, marketplace, name, alias, creator, kind, source, confidence, first_seen_at, last_seen_at, tx_count)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    ON CONFLICT(address) DO UPDATE SET
      marketplace = COALESCE(excluded.marketplace, marketplace_contracts.marketplace),
      name = COALESCE(excluded.name, marketplace_contracts.name),
      alias = COALESCE(excluded.alias, marketplace_contracts.alias),
      creator = COALESCE(excluded.creator, marketplace_contracts.creator),
      kind = COALESCE(excluded.kind, marketplace_contracts.kind),
      source = excluded.source,
      confidence = MAX(marketplace_contracts.confidence, excluded.confidence),
      last_seen_at = excluded.last_seen_at,
      tx_count = marketplace_contracts.tx_count + 1
  `);

  const contractCache = new Map<string, ResolvedContract>();
  const trackedTxIds = new Set<number>();
  let transactionsInserted = 0;
  let activityUpserts = 0;

  const txs = await fetchTransactionsForContracts(trackedContracts, since);
  for (const tx of txs) {
    const target = addr(tx.target);
    if (!target) continue;

    const txEntrypoint = normalizeEntrypoint(tx.parameter?.entrypoint);
    const entrypoint = txEntrypoint || "";
    if (!entrypoint) continue;

    const resolved = await resolveContract(target, entrypoint, contractCache);
    const isKnownContract = trackedContractsSet.has(target.toLowerCase()) || knownContracts.has(target.toLowerCase());
    const shouldTrack =
      Boolean(resolved.marketplace) && (!resolved.kind || resolved.kind !== "asset" || isKnownContract);

    upsertContract.run(
      target,
      resolved.marketplace,
      resolved.alias || target,
      resolved.alias,
      resolved.creator,
      resolved.kind,
      resolved.source,
      resolved.confidence,
      tx.timestamp,
      tx.timestamp
    );

    if (!shouldTrack || !resolved.marketplace) {
      continue;
    }

    const result = insertTx.run(
      tx.id,
      tx.hash,
      tx.level ?? null,
      tx.timestamp,
      addr(tx.initiator),
      addr(tx.sender),
      target,
      tx.amount ?? 0,
      entrypoint,
      tx.parameter?.value ? JSON.stringify(tx.parameter.value) : null,
      tx.status ?? "applied",
      classifyTxCategory(entrypoint),
      tx.isInternal ? 1 : 0,
      tx.hasInternals ? 1 : 0,
      resolved.marketplace
    );
    transactionsInserted += result.changes;
    trackedTxIds.add(tx.id);

    const roles = inferRoles(entrypoint, tx);
    for (const role of roles) {
      upsertActivity.run(resolved.marketplace, target, role.address, role.role, tx.timestamp, tx.timestamp);
      activityUpserts += 1;
    }
  }

  let plainTransfersInserted = 0;
  const plainTxs = await fetchPlainXtzTransfers(since);
  for (const tx of plainTxs) {
    const sender = addr(tx.sender);
    const target = addr(tx.target);
    if (!sender && !target) {
      continue;
    }
    const market = marketplaceByContract(sender) || marketplaceByContract(target);
    const result = insertTx.run(
      tx.id,
      tx.hash,
      tx.level ?? null,
      tx.timestamp,
      addr(tx.initiator),
      sender,
      target,
      tx.amount ?? 0,
      null,
      null,
      tx.status ?? "applied",
      "xtz_transfer",
      tx.isInternal ? 1 : 0,
      tx.hasInternals ? 1 : 0,
      market
    );
    plainTransfersInserted += result.changes;
  }

  const transfers = await fetchRecentTransfers(since);
  let transfersInserted = 0;

  for (const tf of transfers) {
    const from = addr(tf.from);
    const to = addr(tf.to);
    const fromLower = from?.toLowerCase() || null;
    const toLower = to?.toLowerCase() || null;

    if (!from && !to) {
      continue;
    }

    const touchedMarketplace =
      Boolean(fromLower && trackedContractsSet.has(fromLower)) || Boolean(toLower && trackedContractsSet.has(toLower));
    const tiedTrackedTx = Boolean(tf.transactionId && trackedTxIds.has(tf.transactionId));
    if (!tiedTrackedTx && !touchedMarketplace) {
      continue;
    }

    const result = insertTransfer.run(
      tf.id,
      tf.timestamp,
      tf.token.contract.address,
      tf.token.tokenId,
      from,
      to,
      tf.amount ?? null,
      tf.transactionId ?? null
    );
    transfersInserted += result.changes;
  }

  return {
    transactionsInserted,
    plainTransfersInserted,
    transfersInserted,
    activityUpserts,
    scannedEntrypoints: entrypoints.length,
    scannedContracts: trackedContracts.length,
  };
}
