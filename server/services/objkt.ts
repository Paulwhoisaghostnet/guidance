import { OBJKT_GRAPHQL, TEIA_GRAPHQL } from "../config";
import { db } from "../db";

type ObjktCreatorNode = {
  creator_address?: string;
  holder?: {
    alias?: string | null;
    tzdomain?: string | null;
  } | null;
};

type ObjktTokenNode = {
  pk: number;
  token_id?: string | null;
  fa_contract?: string | null;
  name?: string | null;
  creators?: ObjktCreatorNode[];
};

type ObjktMarketplaceNode = {
  contract?: string | null;
  name?: string | null;
  group?: string | null;
  subgroup?: string | null;
};

type ObjktSaleRow = {
  id: string | number;
  timestamp: string;
  level?: number | null;
  ophash?: string | null;
  price: number;
  amount?: number | null;
  buyer_address?: string | null;
  seller_address?: string | null;
  currency_id?: string | null;
  marketplace_contract?: string | null;
  marketplace?: ObjktMarketplaceNode | null;
  token?: ObjktTokenNode | null;
};

type ObjktBidRow = {
  id: string | number;
  timestamp: string;
  level?: number | null;
  ophash?: string | null;
  amount?: number | null;
  bidder_address?: string | null;
  currency_id?: string | null;
  marketplace_contract?: string | null;
  english_auction_id?: number | null;
};

type ObjktEventRow = {
  id: string | number;
  timestamp: string;
  level?: number | null;
  ophash?: string | null;
  event_type?: string | null;
  marketplace_event_type?: string | null;
  marketplace_object_id?: string | number | null;
  marketplace_contract?: string | null;
  currency_id?: string | null;
  amount?: number | null;
  price?: number | null;
  price_xtz?: number | null;
  price_usd?: number | null;
  reverted?: boolean | null;
  creator_address?: string | null;
  recipient_address?: string | null;
  token_pk?: number | null;
  fa_contract?: string | null;
  token?: ObjktTokenNode | null;
  marketplace?: ObjktMarketplaceNode | null;
};

type ObjktStateRow = {
  id: string | number;
  status?: string | null;
  timestamp?: string | null;
  update_timestamp?: string | null;
  marketplace_contract?: string | null;
  marketplace?: ObjktMarketplaceNode | null;
  token_pk?: number | null;
  fa_contract?: string | null;
  token?: ObjktTokenNode | null;
  seller_address?: string | null;
  buyer_address?: string | null;
  target_address?: string | null;
  highest_bidder_address?: string | null;
  amount?: number | null;
  amount_left?: number | null;
  price?: number | null;
  reserve?: number | null;
  highest_bid?: number | null;
  start_price?: number | null;
  end_price?: number | null;
  start_time?: string | null;
  end_time?: string | null;
  expiry?: string | null;
};

type TeiaEventRow = {
  id: string;
  type: string;
  timestamp: string;
  level?: number | null;
  opid?: string | number | null;
  ophash?: string | null;
  contract_address?: string | null;
  fa2_address?: string | null;
  token_id?: string | null;
  token_name?: string | null;
  artist_address?: string | null;
  seller_address?: string | null;
  buyer_address?: string | null;
  bidder_address?: string | null;
  amount?: number | null;
  price?: number | null;
  total_price?: number | null;
  current_price?: number | null;
  bid?: number | null;
  currency?: string | null;
};

type CreatorAggregate = {
  name: string | null;
  sales: number;
  volumeMutez: number;
  buyerCount: number;
  maxPrice: number;
  minPrice: number;
  latestSaleIso: string;
  recentSales: number;
};

const SCORE_WEIGHTS = {
  liquidity: 25,
  volume: 30,
  demand: 25,
  stability: 10,
  ticketSize: 10,
} as const;

const TEIA_MARKET_EVENT_TYPES = [
  "TEIA_SWAP",
  "TEIA_COLLECT",
  "TEIA_CANCEL_SWAP",
  "OBJKT_ASK_V3_2",
  "OBJKT_FULFILL_ASK_V3_2",
  "OBJKT_OFFER_V3_2",
  "OBJKT_FULFILL_OFFER_V3_2",
  "OBJKT_RETRACT_ASK_V3_2",
  "OBJKT_RETRACT_OFFER_V3_2",
  "HEN_MINT",
  "HEN_COLLECT_V2",
] as const;

function getInsertSaleStmt() {
  return db.prepare(`
    INSERT OR IGNORE INTO raw_objkt_sales
      (
        id, timestamp, level, ophash, event_opid, sale_type, event_source,
        token_pk, token_contract, token_id, token_name,
        creator_address, creator_name, buyer_address, seller_address,
        amount, currency,
        marketplace_contract, marketplace_group, marketplace_name,
        price_mutez, normalized_price_mutez, raw_json
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
}

function getInsertMarketEventStmt() {
  return db.prepare(`
    INSERT OR IGNORE INTO market_events
      (
        event_id, source, event_type, event_subtype, timestamp, level, ophash, opid,
        marketplace, marketplace_contract, marketplace_object_id,
        token_contract, token_id, token_pk,
        creator_address, creator_name,
        seller_address, buyer_address, bidder_address,
        amount, price_mutez, price_xtz, price_usd, currency, reverted, is_primary, raw_json
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
}

function getInsertStateSnapshotStmt() {
  return db.prepare(`
    INSERT OR IGNORE INTO market_state_snapshots
      (
        snapshot_id, source, object_type, object_id, status,
        timestamp, update_timestamp,
        marketplace, marketplace_contract,
        token_contract, token_id, token_pk,
        seller_address, buyer_address,
        amount, amount_left,
        price_mutez, reserve_mutez, highest_bid_mutez, start_price_mutez, end_price_mutez,
        start_time, end_time, expiry,
        raw_json
      )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
}

const OBJKT_COMPREHENSIVE_QUERY = `
  query RecentMarket($since: timestamptz!, $limit: Int!, $offset: Int!) {
    listing_sale(where: {timestamp: {_gte: $since}}, order_by: {timestamp: desc}, limit: $limit, offset: $offset) {
      id
      timestamp
      level
      ophash
      price
      amount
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
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
    offer_sale(where: {timestamp: {_gte: $since}}, order_by: {timestamp: desc}, limit: $limit, offset: $offset) {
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
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
    dutch_auction_sale(where: {timestamp: {_gte: $since}}, order_by: {timestamp: desc}, limit: $limit, offset: $offset) {
      id
      timestamp
      level
      ophash
      price
      amount
      buyer_address
      seller_address
      currency_id
      marketplace_contract
      marketplace {
        contract
        name
        group
        subgroup
      }
      token {
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
    english_auction_bid(where: {timestamp: {_gte: $since}}, order_by: {timestamp: desc}, limit: $limit, offset: $offset) {
      id
      timestamp
      level
      ophash
      amount
      bidder_address
      currency_id
      marketplace_contract
      english_auction_id
    }
  }
`;

const OBJKT_CREATOR_QUERY = `
  query CreatorMarket($address: String!, $limit: Int!) {
    listing_sale(
      where: { token: { creators: { creator_address: { _eq: $address } } } }
      order_by: { timestamp: desc }
      limit: $limit
    ) {
      id
      timestamp
      level
      ophash
      price
      amount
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
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
    offer_sale(
      where: { token: { creators: { creator_address: { _eq: $address } } } }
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
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
    dutch_auction_sale(
      where: { token: { creators: { creator_address: { _eq: $address } } } }
      order_by: { timestamp: desc }
      limit: $limit
    ) {
      id
      timestamp
      level
      ophash
      price
      amount
      buyer_address
      seller_address
      currency_id
      marketplace_contract
      marketplace {
        contract
        name
        group
        subgroup
      }
      token {
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
    }
  }
`;

const OBJKT_EVENT_QUERY = `
  query RecentObjktEvents($since: timestamptz!, $limit: Int!, $offset: Int!) {
    event(
      where: {
        timestamp: { _gte: $since }
        marketplace_event_type: { _is_null: false }
      }
      order_by: { timestamp: desc }
      limit: $limit
      offset: $offset
    ) {
      id
      timestamp
      level
      ophash
      event_type
      marketplace_event_type
      marketplace_object_id
      marketplace_contract
      currency_id
      amount
      price
      price_xtz
      price_usd
      reverted
      creator_address
      recipient_address
      token_pk
      fa_contract
      token {
        pk
        token_id
        fa_contract
        name
        creators {
          creator_address
          holder {
            alias
            tzdomain
          }
        }
      }
      marketplace {
        contract
        name
        group
        subgroup
      }
    }
  }
`;

const OBJKT_LISTING_ACTIVE_QUERY = `
  query ObjktListingActive($limit: Int!, $offset: Int!) {
    listing_active(limit: $limit, offset: $offset) {
      id
      timestamp
      update_timestamp
      marketplace_contract
      seller_address
      target_address
      amount
      amount_left
      price
      start_time
      expiry
      token_pk
      fa_contract
      token {
        pk
        token_id
        fa_contract
        name
      }
      marketplace {
        contract
        name
        group
        subgroup
      }
    }
  }
`;

const OBJKT_OFFER_ACTIVE_QUERY = `
  query ObjktOfferActive($limit: Int!, $offset: Int!) {
    offer_active(limit: $limit, offset: $offset) {
      id
      timestamp
      update_timestamp
      marketplace_contract
      seller_address
      buyer_address
      amount_left
      price
      expiry
      token_pk
      fa_contract
      token {
        pk
        token_id
        fa_contract
        name
      }
      marketplace {
        contract
        name
        group
        subgroup
      }
    }
  }
`;

const OBJKT_DUTCH_ACTIVE_QUERY = `
  query ObjktDutchActive($limit: Int!, $offset: Int!) {
    dutch_auction_active(limit: $limit, offset: $offset) {
      id
      timestamp
      update_timestamp
      marketplace_contract
      seller_address
      amount
      amount_left
      start_price
      end_price
      start_time
      end_time
      expiry
      token_pk
      fa_contract
      token {
        pk
        token_id
        fa_contract
        name
      }
      marketplace {
        contract
        name
        group
        subgroup
      }
    }
  }
`;

const OBJKT_ENGLISH_ACTIVE_QUERY = `
  query ObjktEnglishActive($limit: Int!, $offset: Int!) {
    english_auction_active(limit: $limit, offset: $offset) {
      id
      timestamp
      update_timestamp
      marketplace_contract
      seller_address
      highest_bidder_address
      highest_bid
      reserve
      start_time
      end_time
      token_pk
      fa_contract
      token {
        pk
        token_id
        fa_contract
        name
      }
      marketplace {
        contract
        name
        group
        subgroup
      }
    }
  }
`;

const TEIA_EVENTS_QUERY = `
  query TeiaEvents($since: timestamptz!, $limit: Int!, $offset: Int!, $types: [String!]) {
    events(
      where: {
        timestamp: { _gte: $since }
        type: { _in: $types }
      }
      order_by: { timestamp: desc }
      limit: $limit
      offset: $offset
    ) {
      id
      type
      timestamp
      level
      opid
      ophash
      contract_address
      fa2_address
      token_id
      token_name
      artist_address
      seller_address
      buyer_address
      bidder_address
      amount
      price
      total_price
      current_price
      bid
      currency
    }
  }
`;

export function getScoreMethodology(): Record<string, unknown> {
  return {
    version: "objkt_advisor_inspired_v2",
    scale: "0-100",
    weights: SCORE_WEIGHTS,
    components: {
      liquidity: "min(1, sales / 120) * 25",
      volume: "min(1, volumeXtz / 1200) * 30",
      demand: "min(1, uniqueBuyers / 60) * 25",
      stability: "max(0, 1 - ((maxPrice - minPrice) / maxPrice)) * 10",
      ticketSize: "min(1, avgSaleXtz / 10) * 10",
    },
  };
}

async function gqlRequest<T>(
  endpoint: string,
  query: string,
  variables: Record<string, unknown>,
  sourceLabel: string
): Promise<T> {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`${sourceLabel} GraphQL HTTP ${res.status}`);
  }

  const payload = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (payload.errors?.length) {
    throw new Error(payload.errors.map((e) => e.message).join("; "));
  }
  if (!payload.data) {
    throw new Error(`${sourceLabel} GraphQL response missing data`);
  }
  return payload.data;
}

function lowerAddress(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.toLowerCase();
}

function creatorNameFromToken(token: ObjktTokenNode | null | undefined): string | null {
  return token?.creators?.[0]?.holder?.tzdomain || token?.creators?.[0]?.holder?.alias || null;
}

function creatorAddressFromToken(token: ObjktTokenNode | null | undefined): string | null {
  return lowerAddress(token?.creators?.[0]?.creator_address || null);
}

function inferPrimary(creatorAddress: string | null, sellerAddress: string | null): number {
  if (!sellerAddress) return 1;
  if (!creatorAddress) return 0;
  return creatorAddress === sellerAddress ? 1 : 0;
}

function normalizePriceMutez(value: number | string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.round(parsed));
}

function isXtzCurrency(currency: string | null | undefined): boolean {
  const c = String(currency || "").trim().toLowerCase();
  return c === "" || c === "xtz" || c === "tez";
}

function normalizeSaleValueForAnalytics(priceMutez: number, currency: string | null | undefined): number {
  if (!Number.isFinite(priceMutez) || priceMutez <= 0) return 0;
  // Preserve XTZ-denominated values only; non-XTZ stays out of XTZ volume analytics.
  return isXtzCurrency(currency) ? Math.round(priceMutez) : 0;
}

function normalizeNullableMutez(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  return normalizePriceMutez(value);
}

function normalizeFloat(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return null;
  return parsed;
}

function scoreCreator(agg: CreatorAggregate): {
  score: number;
  components: Record<string, number>;
  inputs: Record<string, number>;
} {
  const volumeXtz = agg.volumeMutez / 1_000_000;
  const avgSaleXtz = agg.sales > 0 ? volumeXtz / agg.sales : 0;
  const priceSpread = agg.maxPrice > 0 ? Math.max(0, 1 - (agg.maxPrice - agg.minPrice) / agg.maxPrice) : 0;

  const liquidity = Math.min(1, agg.sales / 120) * 25;
  const volume = Math.min(1, volumeXtz / 1200) * 30;
  const demand = Math.min(1, agg.buyerCount / 60) * 25;
  const stability = Math.min(1, priceSpread) * 10;
  const ticketSize = Math.min(1, avgSaleXtz / 10) * 10;

  const score = liquidity + volume + demand + stability + ticketSize;
  return {
    score: Math.round(score * 100) / 100,
    components: {
      liquidity: Math.round(liquidity * 100) / 100,
      volume: Math.round(volume * 100) / 100,
      demand: Math.round(demand * 100) / 100,
      stability: Math.round(stability * 100) / 100,
      ticketSize: Math.round(ticketSize * 100) / 100,
    },
    inputs: {
      sales: agg.sales,
      volumeXtz: Math.round(volumeXtz * 1000) / 1000,
      avgSaleXtz: Math.round(avgSaleXtz * 1000) / 1000,
      uniqueBuyers: agg.buyerCount,
      maxPriceMutez: agg.maxPrice,
      minPriceMutez: agg.minPrice,
      stabilityRatio: Math.round(priceSpread * 1000) / 1000,
    },
  };
}

function loadCreatorAggregates(addresses?: string[]): Array<{ address: string } & CreatorAggregate> {
  const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  const baseQuery = `
    WITH base AS (
      SELECT
        lower(creator_address) AS address,
        MAX(NULLIF(creator_name, '')) AS creatorName,
        COUNT(*) AS sales,
        COALESCE(SUM(normalized_price_mutez), 0) AS volumeMutez,
        COUNT(DISTINCT buyer_address) AS buyerCount,
        COALESCE(MAX(normalized_price_mutez), 0) AS maxPrice,
        COALESCE(MIN(CASE WHEN normalized_price_mutez > 0 THEN normalized_price_mutez END), 0) AS minPrice,
        MAX(timestamp) AS latestSaleIso
      FROM raw_objkt_sales
      WHERE creator_address IS NOT NULL
      %ADDR_FILTER%
      GROUP BY lower(creator_address)
    ),
    recent AS (
      SELECT lower(creator_address) AS address, COUNT(*) AS recent_sales
      FROM raw_objkt_sales
      WHERE creator_address IS NOT NULL
        AND timestamp >= ?
      %RECENT_ADDR_FILTER%
      GROUP BY lower(creator_address)
    )
    SELECT
      b.address,
      COALESCE(b.creatorName, b.address) AS name,
      b.sales,
      b.volumeMutez,
      b.buyerCount,
      b.maxPrice,
      b.minPrice,
      b.latestSaleIso,
      COALESCE(r.recent_sales, 0) AS recentSales
    FROM base b
    LEFT JOIN recent r ON r.address = b.address
  `;

  const useFilter = Array.isArray(addresses) && addresses.length > 0;
  if (!useFilter) {
    const query = baseQuery.replace("%ADDR_FILTER%", "").replace("%RECENT_ADDR_FILTER%", "");
    return db.prepare(query).all(since24h) as Array<{ address: string } & CreatorAggregate>;
  }

  const normalized = [...new Set(addresses.map((a) => a.toLowerCase()))];
  const placeholders = normalized.map(() => "?").join(",");
  const query = baseQuery
    .replace("%ADDR_FILTER%", `AND lower(creator_address) IN (${placeholders})`)
    .replace("%RECENT_ADDR_FILTER%", `AND lower(creator_address) IN (${placeholders})`);

  return db.prepare(query).all(since24h, ...normalized, ...normalized) as Array<{ address: string } & CreatorAggregate>;
}

export function rebuildCreatorScores(addresses?: string[]): number {
  const upsertCreator = db.prepare(`
    INSERT INTO creators
      (address, name, score, total_sales, total_volume_mutez, avg_sale_mutez, unique_buyers, momentum_24h, metrics_json, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(address) DO UPDATE SET
      name = COALESCE(excluded.name, creators.name),
      score = excluded.score,
      total_sales = excluded.total_sales,
      total_volume_mutez = excluded.total_volume_mutez,
      avg_sale_mutez = excluded.avg_sale_mutez,
      unique_buyers = excluded.unique_buyers,
      momentum_24h = excluded.momentum_24h,
      metrics_json = excluded.metrics_json,
      updated_at = excluded.updated_at
  `);

  const rows: Array<{ address: string } & CreatorAggregate> = [];
  if (addresses && addresses.length > 900) {
    for (let i = 0; i < addresses.length; i += 900) {
      rows.push(...loadCreatorAggregates(addresses.slice(i, i + 900)));
    }
  } else {
    rows.push(...loadCreatorAggregates(addresses));
  }
  let updated = 0;
  for (const row of rows) {
    const { score, components, inputs } = scoreCreator(row);
    const avgSale = row.sales ? row.volumeMutez / row.sales : 0;

    upsertCreator.run(
      row.address,
      row.name,
      score,
      row.sales,
      row.volumeMutez,
      avgSale,
      row.buyerCount,
      row.recentSales / 24,
      JSON.stringify({
        framework: "objkt_advisor_inspired",
        methodology: getScoreMethodology(),
        components,
        inputs,
        latestSaleIso: row.latestSaleIso,
      }),
      new Date().toISOString()
    );
    updated += 1;
  }

  return updated;
}

function insertObjktSaleRows(rows: ObjktSaleRow[], saleType: string, creators: Set<string>): {
  salesInserted: number;
  eventsInserted: number;
} {
  const insertSale = getInsertSaleStmt();
  const insertMarketEvent = getInsertMarketEventStmt();
  let salesInserted = 0;
  let eventsInserted = 0;

  for (const sale of rows) {
    const creatorAddress = creatorAddressFromToken(sale.token);
    const creatorName = creatorNameFromToken(sale.token);
    if (creatorAddress) creators.add(creatorAddress);

    const sellerAddress = lowerAddress(sale.seller_address);
    const buyerAddress = lowerAddress(sale.buyer_address);
    const marketplaceContract = lowerAddress(sale.marketplace_contract || sale.marketplace?.contract || null);
    const marketGroup = (sale.marketplace?.group || "objkt").toLowerCase();
    const marketName = sale.marketplace?.name || "objkt";
    const saleId = saleType === "listing_sale" ? String(sale.id) : `objkt:${saleType}:${sale.id}`;
    const eventId = `objkt:${saleType}:${sale.id}`;
    const isPrimary = inferPrimary(creatorAddress, sellerAddress);
    const rawPriceMutez = normalizePriceMutez(sale.price);
    const normalizedPriceMutez = normalizeSaleValueForAnalytics(rawPriceMutez, sale.currency_id);
    const rawJson = JSON.stringify(sale);

    const saleResult = insertSale.run(
      saleId,
      sale.timestamp,
      sale.level ?? null,
      sale.ophash ?? null,
      null,
      saleType,
      "objkt_graphql",
      sale.token?.pk ?? null,
      lowerAddress(sale.token?.fa_contract || null),
      sale.token?.token_id ?? null,
      sale.token?.name ?? null,
      creatorAddress,
      creatorName,
      buyerAddress,
      sellerAddress,
      sale.amount ?? 1,
      sale.currency_id ?? "tez",
      marketplaceContract,
      marketGroup,
      marketName,
      rawPriceMutez,
      normalizedPriceMutez,
      rawJson
    );
    salesInserted += saleResult.changes;

    const eventResult = insertMarketEvent.run(
      eventId,
      "objkt_graphql",
      saleType,
      null,
      sale.timestamp,
      sale.level ?? null,
      sale.ophash ?? null,
      null,
      marketGroup,
      marketplaceContract,
      null,
      lowerAddress(sale.token?.fa_contract || null),
      sale.token?.token_id ?? null,
      sale.token?.pk ?? null,
      creatorAddress,
      creatorName,
      sellerAddress,
      buyerAddress,
      null,
      String(sale.amount ?? 1),
      rawPriceMutez,
      null,
      null,
      sale.currency_id ?? "tez",
      0,
      isPrimary,
      rawJson
    );
    eventsInserted += eventResult.changes;
  }

  return { salesInserted, eventsInserted };
}

async function fetchObjktMarketPages(
  since: string,
  pageSize: number,
  maxPages: number
): Promise<{
  listing_sale: ObjktSaleRow[];
  offer_sale: ObjktSaleRow[];
  dutch_auction_sale: ObjktSaleRow[];
  english_auction_bid: ObjktBidRow[];
}> {
  const combined = {
    listing_sale: [] as ObjktSaleRow[],
    offer_sale: [] as ObjktSaleRow[],
    dutch_auction_sale: [] as ObjktSaleRow[],
    english_auction_bid: [] as ObjktBidRow[],
  };

  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const data = await gqlRequest<{
      listing_sale: ObjktSaleRow[];
      offer_sale: ObjktSaleRow[];
      dutch_auction_sale: ObjktSaleRow[];
      english_auction_bid: ObjktBidRow[];
    }>(OBJKT_GRAPHQL, OBJKT_COMPREHENSIVE_QUERY, { since, limit: pageSize, offset }, "Objkt");

    const listing = data.listing_sale || [];
    const offer = data.offer_sale || [];
    const dutch = data.dutch_auction_sale || [];
    const bids = data.english_auction_bid || [];

    combined.listing_sale.push(...listing);
    combined.offer_sale.push(...offer);
    combined.dutch_auction_sale.push(...dutch);
    combined.english_auction_bid.push(...bids);

    if (
      listing.length < pageSize &&
      offer.length < pageSize &&
      dutch.length < pageSize &&
      bids.length < pageSize
    ) {
      break;
    }
  }

  return combined;
}

function insertObjktBidRows(rows: ObjktBidRow[]): number {
  const insertMarketEvent = getInsertMarketEventStmt();
  let eventsInserted = 0;
  for (const bid of rows) {
    const eventId = `objkt:english_auction_bid:${bid.id}`;
    const rawJson = JSON.stringify(bid);
    const result = insertMarketEvent.run(
      eventId,
      "objkt_graphql",
      "english_auction_bid",
      null,
      bid.timestamp,
      bid.level ?? null,
      bid.ophash ?? null,
      null,
      "objkt",
      lowerAddress(bid.marketplace_contract || null),
      bid.english_auction_id === null || bid.english_auction_id === undefined ? null : String(bid.english_auction_id),
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      lowerAddress(bid.bidder_address),
      String(bid.amount ?? 0),
      normalizePriceMutez(bid.amount),
      null,
      null,
      bid.currency_id ?? "tez",
      0,
      0,
      rawJson
    );
    eventsInserted += result.changes;
  }
  return eventsInserted;
}

async function fetchObjktEventPages(since: string, pageSize: number, maxPages: number): Promise<ObjktEventRow[]> {
  const all: ObjktEventRow[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const data = await gqlRequest<{ event: ObjktEventRow[] }>(
      OBJKT_GRAPHQL,
      OBJKT_EVENT_QUERY,
      { since, limit: pageSize, offset },
      "Objkt"
    );
    const rows = data.event || [];
    all.push(...rows);
    if (rows.length < pageSize) {
      break;
    }
  }
  return all;
}

function insertObjktMarketEvents(rows: ObjktEventRow[], creators: Set<string>): number {
  const insertMarketEvent = getInsertMarketEventStmt();
  let eventsInserted = 0;

  for (const row of rows) {
    const tokenCreator = creatorAddressFromToken(row.token);
    const creatorAddress = tokenCreator || lowerAddress(row.creator_address);
    if (creatorAddress) creators.add(creatorAddress);
    const creatorName = creatorNameFromToken(row.token);
    const sellerAddress = lowerAddress(row.creator_address);
    const buyerAddress = lowerAddress(row.recipient_address);
    const marketplace = (row.marketplace?.group || "objkt").toLowerCase();
    const marketplaceContract = lowerAddress(row.marketplace_contract || row.marketplace?.contract || null);
    const tokenContract = lowerAddress(row.token?.fa_contract || row.fa_contract || null);
    const tokenPk = row.token?.pk ?? row.token_pk ?? null;
    const tokenId = row.token?.token_id ?? null;
    const rawJson = JSON.stringify(row);
    const eventType = row.event_type || "market_event";
    const eventSubtype = row.marketplace_event_type || null;
    const marketplaceObjectId =
      row.marketplace_object_id === null || row.marketplace_object_id === undefined
        ? null
        : String(row.marketplace_object_id);

    const result = insertMarketEvent.run(
      `objkt:event:${row.id}`,
      "objkt_graphql_event",
      eventType,
      eventSubtype,
      row.timestamp,
      row.level ?? null,
      row.ophash ?? null,
      null,
      marketplace,
      marketplaceContract,
      marketplaceObjectId,
      tokenContract,
      tokenId,
      tokenPk,
      creatorAddress,
      creatorName,
      sellerAddress,
      buyerAddress,
      null,
      row.amount === null || row.amount === undefined ? null : String(row.amount),
      normalizePriceMutez(row.price),
      normalizeFloat(row.price_xtz),
      normalizeFloat(row.price_usd),
      row.currency_id ?? "tez",
      row.reverted ? 1 : 0,
      inferPrimary(creatorAddress, sellerAddress),
      rawJson
    );

    eventsInserted += result.changes;
  }

  return eventsInserted;
}

function insertObjktStateSnapshots(objectType: string, rows: ObjktStateRow[]): number {
  const insertState = getInsertStateSnapshotStmt();
  let inserted = 0;

  for (const row of rows) {
    const updateTs = row.update_timestamp || row.timestamp || new Date().toISOString();
    const objectId = String(row.id);
    const snapshotId = `objkt:${objectType}:${objectId}:${updateTs}`;
    const marketplace = (row.marketplace?.group || "objkt").toLowerCase();
    const marketplaceContract = lowerAddress(row.marketplace_contract || row.marketplace?.contract || null);
    const tokenContract = lowerAddress(row.token?.fa_contract || row.fa_contract || null);
    const buyerAddress = lowerAddress(row.buyer_address || row.target_address || row.highest_bidder_address);
    const rawJson = JSON.stringify(row);

    const result = insertState.run(
      snapshotId,
      "objkt_graphql",
      objectType,
      objectId,
      row.status ?? null,
      row.timestamp ?? null,
      row.update_timestamp ?? row.timestamp ?? null,
      marketplace,
      marketplaceContract,
      tokenContract,
      row.token?.token_id ?? null,
      row.token?.pk ?? row.token_pk ?? null,
      lowerAddress(row.seller_address),
      buyerAddress,
      row.amount ?? null,
      row.amount_left ?? null,
      normalizeNullableMutez(row.price),
      normalizeNullableMutez(row.reserve),
      normalizeNullableMutez(row.highest_bid),
      normalizeNullableMutez(row.start_price),
      normalizeNullableMutez(row.end_price),
      row.start_time ?? null,
      row.end_time ?? null,
      row.expiry ?? null,
      rawJson
    );
    inserted += result.changes;
  }

  return inserted;
}

function inferTeiaMarketplace(eventType: string): string {
  const t = eventType.toUpperCase();
  if (t.startsWith("OBJKT_")) return "objkt";
  if (t.startsWith("TEIA_") || t.startsWith("HEN_")) return "teia";
  return "teia";
}

function normalizeTeiaSaleType(eventType: string): string {
  return eventType.toLowerCase();
}

function priceFromTeiaEvent(row: TeiaEventRow): number {
  return normalizePriceMutez(row.total_price ?? row.price ?? row.current_price ?? row.bid ?? 0);
}

function isTeiaSaleLike(row: TeiaEventRow, priceMutez: number): boolean {
  const t = row.type.toUpperCase();
  const saleFlag = t.includes("COLLECT") || t.includes("FULFILL") || t.includes("SALE");
  return saleFlag && priceMutez > 0 && Boolean(row.fa2_address && row.token_id);
}

function insertTeiaEvents(rows: TeiaEventRow[]): {
  eventsInserted: number;
  salesInserted: number;
  creators: string[];
} {
  const insertSale = getInsertSaleStmt();
  const insertMarketEvent = getInsertMarketEventStmt();
  let eventsInserted = 0;
  let salesInserted = 0;
  const creators = new Set<string>();

  for (const row of rows) {
    const creatorAddress = lowerAddress(row.artist_address);
    const sellerAddress = lowerAddress(row.seller_address);
    const buyerAddress = lowerAddress(row.buyer_address);
    const bidderAddress = lowerAddress(row.bidder_address);
    const marketplace = inferTeiaMarketplace(row.type);
    const tokenContract = lowerAddress(row.fa2_address);
    const priceMutez = priceFromTeiaEvent(row);
    const normalizedPriceMutez = normalizeSaleValueForAnalytics(priceMutez, row.currency);
    const rawJson = JSON.stringify(row);
    const eventType = normalizeTeiaSaleType(row.type);
    const opid = row.opid === null || row.opid === undefined ? null : String(row.opid);

    if (creatorAddress) creators.add(creatorAddress);

    const eventResult = insertMarketEvent.run(
      `teia:${row.id}`,
      "teia_teztok",
      eventType,
      null,
      row.timestamp,
      row.level ?? null,
      row.ophash ?? null,
      opid,
      marketplace,
      lowerAddress(row.contract_address),
      null,
      tokenContract,
      row.token_id ?? null,
      null,
      creatorAddress,
      null,
      sellerAddress,
      buyerAddress,
      bidderAddress,
      row.amount === null || row.amount === undefined ? null : String(row.amount),
      priceMutez,
      null,
      null,
      row.currency ?? "tez",
      0,
      inferPrimary(creatorAddress, sellerAddress),
      rawJson
    );
    eventsInserted += eventResult.changes;

    if (isTeiaSaleLike(row, priceMutez)) {
      const saleResult = insertSale.run(
        `teia:${row.id}`,
        row.timestamp,
        row.level ?? null,
        row.ophash ?? null,
        opid,
        eventType,
        "teia_teztok",
        null,
        tokenContract,
        row.token_id ?? null,
        row.token_name ?? null,
        creatorAddress,
        null,
        buyerAddress,
        sellerAddress,
        row.amount ?? 1,
        row.currency ?? "tez",
        lowerAddress(row.contract_address),
        marketplace,
        marketplace,
        priceMutez,
        normalizedPriceMutez,
        rawJson
      );
      salesInserted += saleResult.changes;
    }
  }

  return {
    eventsInserted,
    salesInserted,
    creators: Array.from(creators),
  };
}

export async function syncObjktComprehensive(hours = 24, limit = 1200): Promise<{
  salesInserted: number;
  creatorsUpdated: number;
  scannedSince: string;
  breakdown: {
    listingSaleInserted: number;
    offerSaleInserted: number;
    dutchAuctionSaleInserted: number;
    marketplaceEventInserted: number;
    bidEventsInserted: number;
    marketEventsInserted: number;
  };
}> {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const pageSize = Math.max(100, Math.min(Math.floor(limit || 1200), 500));
  const maxPages = Math.max(1, Math.min(Math.ceil(hours / 24) + 2, 24));
  const data = await fetchObjktMarketPages(since, pageSize, maxPages);

  const creators = new Set<string>();

  const listing = insertObjktSaleRows(data.listing_sale || [], "listing_sale", creators);
  const offer = insertObjktSaleRows(data.offer_sale || [], "offer_sale", creators);
  const dutch = insertObjktSaleRows(data.dutch_auction_sale || [], "dutch_auction_sale", creators);
  const eventRows = await fetchObjktEventPages(since, pageSize, maxPages);
  const marketplaceEventInserted = insertObjktMarketEvents(eventRows, creators);
  const bidEventsInserted = insertObjktBidRows(data.english_auction_bid || []);

  const creatorsUpdated = creators.size ? rebuildCreatorScores(Array.from(creators)) : 0;
  const marketEventsInserted =
    listing.eventsInserted + offer.eventsInserted + dutch.eventsInserted + bidEventsInserted + marketplaceEventInserted;
  const salesInserted = listing.salesInserted + offer.salesInserted + dutch.salesInserted;

  return {
    salesInserted,
    creatorsUpdated,
    scannedSince: since,
    breakdown: {
      listingSaleInserted: listing.salesInserted,
      offerSaleInserted: offer.salesInserted,
      dutchAuctionSaleInserted: dutch.salesInserted,
      marketplaceEventInserted,
      bidEventsInserted,
      marketEventsInserted,
    },
  };
}

export async function syncObjktActiveState(limit = 1200): Promise<{
  snapshotsInserted: number;
  scanned: number;
  breakdown: {
    listingActiveInserted: number;
    offerActiveInserted: number;
    dutchAuctionActiveInserted: number;
    englishAuctionActiveInserted: number;
  };
}> {
  const pageSize = Math.max(100, Math.min(Math.floor(limit || 1200), 500));
  const maxPages = 20;

  let listingActiveInserted = 0;
  let offerActiveInserted = 0;
  let dutchAuctionActiveInserted = 0;
  let englishAuctionActiveInserted = 0;
  let scanned = 0;

  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const [listingData, offerData, dutchData, englishData] = await Promise.all([
      gqlRequest<{ listing_active: ObjktStateRow[] }>(
        OBJKT_GRAPHQL,
        OBJKT_LISTING_ACTIVE_QUERY,
        { limit: pageSize, offset },
        "Objkt"
      ),
      gqlRequest<{ offer_active: ObjktStateRow[] }>(
        OBJKT_GRAPHQL,
        OBJKT_OFFER_ACTIVE_QUERY,
        { limit: pageSize, offset },
        "Objkt"
      ),
      gqlRequest<{ dutch_auction_active: ObjktStateRow[] }>(
        OBJKT_GRAPHQL,
        OBJKT_DUTCH_ACTIVE_QUERY,
        { limit: pageSize, offset },
        "Objkt"
      ),
      gqlRequest<{ english_auction_active: ObjktStateRow[] }>(
        OBJKT_GRAPHQL,
        OBJKT_ENGLISH_ACTIVE_QUERY,
        { limit: pageSize, offset },
        "Objkt"
      ),
    ]);

    const listing = listingData.listing_active || [];
    const offer = offerData.offer_active || [];
    const dutch = dutchData.dutch_auction_active || [];
    const english = englishData.english_auction_active || [];

    scanned += listing.length + offer.length + dutch.length + english.length;
    listingActiveInserted += insertObjktStateSnapshots("listing_active", listing);
    offerActiveInserted += insertObjktStateSnapshots("offer_active", offer);
    dutchAuctionActiveInserted += insertObjktStateSnapshots("dutch_auction_active", dutch);
    englishAuctionActiveInserted += insertObjktStateSnapshots("english_auction_active", english);

    if (
      listing.length < pageSize &&
      offer.length < pageSize &&
      dutch.length < pageSize &&
      english.length < pageSize
    ) {
      break;
    }
  }

  const snapshotsInserted =
    listingActiveInserted + offerActiveInserted + dutchAuctionActiveInserted + englishAuctionActiveInserted;

  return {
    snapshotsInserted,
    scanned,
    breakdown: {
      listingActiveInserted,
      offerActiveInserted,
      dutchAuctionActiveInserted,
      englishAuctionActiveInserted,
    },
  };
}

export async function syncObjktRecentSales(hours = 24, limit = 1200): Promise<{
  salesInserted: number;
  creatorsUpdated: number;
  scannedSince: string;
}> {
  const result = await syncObjktComprehensive(hours, limit);
  return {
    salesInserted: result.salesInserted,
    creatorsUpdated: result.creatorsUpdated,
    scannedSince: result.scannedSince,
  };
}

export async function syncTeiaRecentEvents(hours = 24, limit = 2000): Promise<{
  eventsInserted: number;
  salesInserted: number;
  creatorsUpdated: number;
  scanned: number;
  scannedSince: string;
}> {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const pageSize = Math.max(200, Math.min(Math.floor(limit || 2000), 5000));
  const maxPages = Math.max(1, Math.min(Math.ceil(hours / 24) + 2, 24));
  const rows: TeiaEventRow[] = [];
  for (let page = 0; page < maxPages; page += 1) {
    const offset = page * pageSize;
    const data = await gqlRequest<{ events: TeiaEventRow[] }>(
      TEIA_GRAPHQL,
      TEIA_EVENTS_QUERY,
      { since, limit: pageSize, offset, types: [...TEIA_MARKET_EVENT_TYPES] },
      "Teia"
    );
    const pageRows = data.events || [];
    rows.push(...pageRows);
    if (pageRows.length < pageSize) {
      break;
    }
  }

  const inserted = insertTeiaEvents(rows);
  const creatorsUpdated = inserted.creators.length ? rebuildCreatorScores(inserted.creators) : 0;

  return {
    eventsInserted: inserted.eventsInserted,
    salesInserted: inserted.salesInserted,
    creatorsUpdated,
    scanned: rows.length,
    scannedSince: since,
  };
}

export async function syncObjktCreator(address: string, limit = 800): Promise<{ salesInserted: number; creatorsUpdated: number }> {
  const normalized = String(address || "").trim().toLowerCase();
  if (!normalized) {
    return { salesInserted: 0, creatorsUpdated: 0 };
  }

  const data = await gqlRequest<{
    listing_sale: ObjktSaleRow[];
    offer_sale: ObjktSaleRow[];
    dutch_auction_sale: ObjktSaleRow[];
  }>(OBJKT_GRAPHQL, OBJKT_CREATOR_QUERY, { address: normalized, limit }, "Objkt");

  const creators = new Set<string>();
  const listing = insertObjktSaleRows(data.listing_sale || [], "listing_sale", creators);
  const offer = insertObjktSaleRows(data.offer_sale || [], "offer_sale", creators);
  const dutch = insertObjktSaleRows(data.dutch_auction_sale || [], "dutch_auction_sale", creators);

  const salesInserted = listing.salesInserted + offer.salesInserted + dutch.salesInserted;
  const creatorsUpdated = rebuildCreatorScores([normalized]);

  return { salesInserted, creatorsUpdated };
}
