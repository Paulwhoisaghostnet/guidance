import { KNOWN_CEX_ADDRESSES, OBJKT_GRAPHQL, TZKT_BASE_URL, isKnownCexAddress, marketplaceByContract } from "../config";
import { db } from "../db";
import { fetchJson } from "./http";

type ObjktSaleRow = {
  id: string | number;
  timestamp: string;
  level?: number | null;
  ophash?: string | null;
  price: number;
  buyer_address?: string | null;
  seller_address?: string | null;
  marketplace_contract?: string | null;
  marketplace?: {
    contract?: string | null;
    name?: string | null;
    group?: string | null;
    subgroup?: string | null;
  } | null;
  token?: {
    fa_contract?: string | null;
    token_id?: string | null;
    creators?: Array<{ creator_address?: string | null }>;
  } | null;
};

type TzktAddress = { address?: string | null; alias?: string | null } | null | undefined;

type TzktPlainTx = {
  id: number;
  hash: string;
  level: number;
  timestamp: string;
  sender?: TzktAddress;
  target?: TzktAddress;
  amount?: number;
  status?: string;
  entrypoint?: string | null;
  isInternal?: boolean;
  hasInternals?: boolean;
};

function lower(value: string | null | undefined): string | null {
  return value ? value.toLowerCase() : null;
}

function tzAddress(value: TzktAddress): { address: string | null; alias: string | null } {
  if (!value) return { address: null, alias: null };
  return { address: lower(value.address), alias: value.alias || null };
}

async function gqlRequest<T>(query: string, variables: Record<string, unknown>): Promise<T> {
  const res = await fetch(OBJKT_GRAPHQL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`Objkt GraphQL HTTP ${res.status}`);
  }

  const payload = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((e) => e.message).join("; "));
  }
  if (!payload.data) {
    throw new Error("Objkt GraphQL response missing data");
  }

  return payload.data;
}

function loadKnownMarketplaceHashes(limit = 60_000): Set<string> {
  const rows = db
    .prepare(
      `
      SELECT hash
      FROM raw_tzkt_transactions
      WHERE hash IS NOT NULL
        AND (
          tx_category IN ('market_buy', 'offer', 'listing', 'market_tx', 'legacy_market_tx')
          OR marketplace IS NOT NULL
        )
      ORDER BY timestamp DESC
      LIMIT ?
    `
    )
    .all(limit) as Array<{ hash: string }>;

  return new Set(rows.map((row) => row.hash));
}

export async function fetchObjktRecentSalesSnapshot(limit = 500): Promise<{
  fetched: number;
  uniqueWalletAddresses: string[];
  uniqueTokenContracts: string[];
  uniqueMarketplaceContracts: string[];
  rows: ObjktSaleRow[];
}> {
  const query = `
    query RecentSales($limit: Int!) {
      listing_sale(
        order_by: { timestamp: desc }
        limit: $limit
      ) {
        id
        timestamp
        level
        ophash
        price
        buyer_address
        seller_address
        marketplace_contract
        marketplace {
          contract
          name
          group
          subgroup
        }
        token {
          fa_contract
          token_id
          creators {
            creator_address
          }
        }
      }
    }
  `;

  const data = await gqlRequest<{ listing_sale: ObjktSaleRow[] }>(query, { limit });
  const rows = data.listing_sale || [];

  const wallets = new Set<string>();
  const tokenContracts = new Set<string>();
  const marketContracts = new Set<string>();

  for (const row of rows) {
    const buyer = lower(row.buyer_address || null);
    const seller = lower(row.seller_address || null);
    const creator = lower(row.token?.creators?.[0]?.creator_address || null);
    const tokenContract = lower(row.token?.fa_contract || null);
    const marketContract = lower(row.marketplace_contract || row.marketplace?.contract || null);

    if (buyer) wallets.add(buyer);
    if (seller) wallets.add(seller);
    if (creator) wallets.add(creator);
    if (tokenContract) tokenContracts.add(tokenContract);
    if (marketContract) marketContracts.add(marketContract);
  }

  return {
    fetched: rows.length,
    uniqueWalletAddresses: Array.from(wallets),
    uniqueTokenContracts: Array.from(tokenContracts),
    uniqueMarketplaceContracts: Array.from(marketContracts),
    rows,
  };
}

export async function fetchRecentCexReceiptSnapshot(limit = 500): Promise<{
  fetched: number;
  scanned: number;
  cexSenders: string[];
  suspectedSenders: string[];
  recipientWallets: string[];
  rows: Array<{
    id: number;
    hash: string;
    level: number;
    timestamp: string;
    sender: string;
    senderAlias: string | null;
    target: string;
    targetAlias: string | null;
    amountMutez: number;
    amountXtz: number;
    status: string | null;
    isInternal: boolean;
    hasInternals: boolean;
    source: "known_cex" | "suspected_cex";
  }>;
}> {
  const knownResults: Array<{
    id: number;
    hash: string;
    level: number;
    timestamp: string;
    sender: string;
    senderAlias: string | null;
    target: string;
    targetAlias: string | null;
    amountMutez: number;
    amountXtz: number;
    status: string | null;
    isInternal: boolean;
    hasInternals: boolean;
    source: "known_cex" | "suspected_cex";
  }> = [];

  const marketHashes = loadKnownMarketplaceHashes();
  const cexSet = new Set(KNOWN_CEX_ADDRESSES.map((a) => a.toLowerCase()));
  const candidateRows: Array<{
    id: number;
    hash: string;
    level: number;
    timestamp: string;
    sender: string;
    senderAlias: string | null;
    target: string;
    targetAlias: string | null;
    amountMutez: number;
    amountXtz: number;
    status: string | null;
    isInternal: boolean;
    hasInternals: boolean;
  }> = [];
  const senderStats = new Map<
    string,
    { txCount: number; uniqueRecipients: Set<string>; totalMutez: number; alias: string | null }
  >();

  const pageSize = 1000;
  let offset = 0;
  let scanned = 0;

  while (offset < 80_000) {
    const url =
      `${TZKT_BASE_URL}/operations/transactions?status=applied&entrypoint.null=true&amount.gt=0&sort.desc=id&limit=${pageSize}&offset=${offset}`;
    const batch = await fetchJson<TzktPlainTx[]>(url);
    if (!batch.length) {
      break;
    }

    scanned += batch.length;
    for (const tx of batch) {
      const sender = tzAddress(tx.sender);
      const target = tzAddress(tx.target);
      const senderAddress = sender.address;
      const targetAddress = target.address;
      if (!senderAddress || !targetAddress) {
        continue;
      }
      if (marketHashes.has(tx.hash)) {
        continue;
      }
      if (marketplaceByContract(senderAddress) || marketplaceByContract(targetAddress)) {
        continue;
      }
      if (!(targetAddress.startsWith("tz1") || targetAddress.startsWith("tz2") || targetAddress.startsWith("tz3"))) {
        continue;
      }

      const amountMutez = tx.amount || 0;
      if (amountMutez <= 0) {
        continue;
      }

      const row = {
        id: tx.id,
        hash: tx.hash,
        level: tx.level,
        timestamp: tx.timestamp,
        sender: senderAddress,
        senderAlias: sender.alias,
        target: targetAddress,
        targetAlias: target.alias,
        amountMutez,
        amountXtz: amountMutez / 1_000_000,
        status: tx.status || null,
        isInternal: Boolean(tx.isInternal),
        hasInternals: Boolean(tx.hasInternals),
      };
      candidateRows.push(row);

      const stat = senderStats.get(senderAddress) || {
        txCount: 0,
        uniqueRecipients: new Set<string>(),
        totalMutez: 0,
        alias: sender.alias || null,
      };
      stat.txCount += 1;
      stat.uniqueRecipients.add(targetAddress);
      stat.totalMutez += amountMutez;
      if (!stat.alias && sender.alias) {
        stat.alias = sender.alias;
      }
      senderStats.set(senderAddress, stat);

      if (cexSet.has(senderAddress) || isKnownCexAddress(senderAddress)) {
        knownResults.push({ ...row, source: "known_cex" });
      }
    }

    if (candidateRows.length >= limit * 5 && knownResults.length >= limit) {
      break;
    }

    offset += pageSize;
  }

  const suspectedSenders = new Set<string>();
  if (knownResults.length < limit) {
    const ranked = Array.from(senderStats.entries())
      .map(([address, stat]) => ({
        address,
        alias: stat.alias,
        txCount: stat.txCount,
        recipientCount: stat.uniqueRecipients.size,
        totalMutez: stat.totalMutez,
        avgMutez: stat.txCount > 0 ? stat.totalMutez / stat.txCount : 0,
      }))
      .filter((row) => !cexSet.has(row.address))
      .filter((row) => row.txCount >= 20 && row.recipientCount >= 15)
      .filter((row) => row.totalMutez >= 10_000_000 && row.avgMutez >= 100_000)
      .sort((a, b) => {
        if (b.recipientCount !== a.recipientCount) return b.recipientCount - a.recipientCount;
        return b.txCount - a.txCount;
      })
      .slice(0, 25);

    for (const sender of ranked) {
      suspectedSenders.add(sender.address);
    }
  }

  const combined: typeof knownResults = [...knownResults];
  if (combined.length < limit && suspectedSenders.size > 0) {
    const seenIds = new Set(combined.map((r) => r.id));
    const perSenderCap = 25;
    const senderBuckets = new Map<string, typeof candidateRows>();
    for (const row of candidateRows) {
      if (!suspectedSenders.has(row.sender) || row.amountMutez < 100_000) {
        continue;
      }
      const list = senderBuckets.get(row.sender) || [];
      list.push(row);
      senderBuckets.set(row.sender, list);
    }

    for (const sender of suspectedSenders) {
      const list = senderBuckets.get(sender);
      if (!list) {
        continue;
      }
      list.sort((a, b) => b.id - a.id);
      senderBuckets.set(sender, list.slice(0, perSenderCap));
    }

    let progressed = true;
    while (combined.length < limit && progressed) {
      progressed = false;
      for (const sender of suspectedSenders) {
        const list = senderBuckets.get(sender);
        if (!list || !list.length) {
          continue;
        }
        const row = list.shift();
        if (!row || seenIds.has(row.id)) {
          continue;
        }
        combined.push({ ...row, source: "suspected_cex" });
        seenIds.add(row.id);
        progressed = true;
        if (combined.length >= limit) {
          break;
        }
      }
    }
  }

  combined.sort((a, b) => b.id - a.id);
  const finalRows = combined.slice(0, limit);

  const cexSenders = Array.from(new Set(finalRows.filter((r) => r.source === "known_cex").map((r) => r.sender)));
  const recipientWallets = Array.from(new Set(finalRows.map((r) => r.target)));

  return {
    fetched: finalRows.length,
    scanned,
    cexSenders,
    suspectedSenders: Array.from(suspectedSenders),
    recipientWallets,
    rows: finalRows,
  };
}
