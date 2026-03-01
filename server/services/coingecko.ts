import { COINGECKO_API_KEY, COINGECKO_BASE_URL, CRYPTOCOMPARE_BASE_URL, XTZ_ICO_DAY } from "../config";
import { db } from "../db";
import { fetchJson } from "./http";

type MarketChartResponse = {
  prices: Array<[number, number]>;
};

type CoinGeckoSimplePriceResponse = {
  tezos?: {
    usd?: number;
  };
};

type CryptoCompareDay = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
};

type CryptoCompareHistodayResponse = {
  Response: string;
  Message?: string;
  Data?: {
    Data?: CryptoCompareDay[];
  };
};

type CryptoCompareSimplePriceResponse = {
  USD?: number;
};

type PricePoint = {
  day: string;
  open: number;
  high: number;
  low: number;
  close: number;
  avg: number;
  source: string;
};

type DayBucket = {
  prices: number[];
  latestTs: number;
  close: number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

function dayFromMs(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function dayToUtcMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000Z`);
}

function addDays(day: string, delta: number): string {
  return dayFromMs(dayToUtcMs(day) + delta * DAY_MS);
}

function minDay(a: string, b: string): string {
  return a <= b ? a : b;
}

function maxDay(a: string, b: string): string {
  return a >= b ? a : b;
}

function roundUsd(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

function coingeckoHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (COINGECKO_API_KEY) {
    headers["x-cg-demo-api-key"] = COINGECKO_API_KEY;
  }
  return headers;
}

function pointsFromMarketChart(payload: MarketChartResponse, source: string): PricePoint[] {
  const buckets = new Map<string, DayBucket>();

  for (const [ts, price] of payload.prices || []) {
    if (!isPositiveFinite(price)) {
      continue;
    }
    const day = dayFromMs(ts);
    const bucket = buckets.get(day) || { prices: [], latestTs: 0, close: price };
    bucket.prices.push(price);
    if (ts >= bucket.latestTs) {
      bucket.latestTs = ts;
      bucket.close = price;
    }
    buckets.set(day, bucket);
  }

  const points: PricePoint[] = [];
  const days = Array.from(buckets.keys()).sort();
  for (const day of days) {
    const bucket = buckets.get(day);
    if (!bucket || bucket.prices.length === 0) {
      continue;
    }
    const open = bucket.prices[0];
    const high = Math.max(...bucket.prices);
    const low = Math.min(...bucket.prices);
    const close = bucket.close;
    const avg = bucket.prices.reduce((sum, value) => sum + value, 0) / bucket.prices.length;
    points.push({
      day,
      open: roundUsd(open),
      high: roundUsd(high),
      low: roundUsd(low),
      close: roundUsd(close),
      avg: roundUsd(avg),
      source,
    });
  }

  return points;
}

async function fetchCoinGeckoRange(startDay: string, endDay: string): Promise<PricePoint[]> {
  const from = Math.floor(dayToUtcMs(startDay) / 1000);
  const to = Math.floor((dayToUtcMs(endDay) + DAY_MS - 1) / 1000);
  const url = `${COINGECKO_BASE_URL}/coins/tezos/market_chart/range?vs_currency=usd&from=${from}&to=${to}`;
  const payload = await fetchJson<MarketChartResponse>(url, { headers: coingeckoHeaders() }, 2);
  const points = pointsFromMarketChart(payload, "coingecko").filter((point) => point.day >= startDay && point.day <= endDay);
  if (points.length === 0) {
    throw new Error(`CoinGecko returned no data in range ${startDay}..${endDay}`);
  }
  return points;
}

async function fetchCryptoCompareRange(startDay: string, endDay: string): Promise<PricePoint[]> {
  const url = `${CRYPTOCOMPARE_BASE_URL}/data/v2/histoday?fsym=XTZ&tsym=USD&allData=true&limit=2000`;
  const payload = await fetchJson<CryptoCompareHistodayResponse>(url, undefined, 2);
  if (payload.Response !== "Success") {
    throw new Error(payload.Message || "CryptoCompare request failed");
  }

  const rows = payload.Data?.Data || [];
  const points: PricePoint[] = [];
  for (const row of rows) {
    const day = dayFromMs((row.time || 0) * 1000);
    if (day < startDay || day > endDay) {
      continue;
    }
    const open = Number(row.open || 0);
    const high = Number(row.high || 0);
    const low = Number(row.low || 0);
    const close = Number(row.close || 0);
    const avg = (open + high + low + close) / 4;
    if (!isPositiveFinite(avg)) {
      continue;
    }

    points.push({
      day,
      open: roundUsd(Math.max(open, 0)),
      high: roundUsd(Math.max(high, 0)),
      low: roundUsd(Math.max(low, 0)),
      close: roundUsd(Math.max(close, 0)),
      avg: roundUsd(avg),
      source: "cryptocompare",
    });
  }

  if (points.length === 0) {
    throw new Error(`CryptoCompare returned no usable data in range ${startDay}..${endDay}`);
  }

  return points;
}

function upsertPricePoints(points: PricePoint[]): number {
  if (!points.length) {
    return 0;
  }

  const upsert = db.prepare(`
    INSERT INTO xtz_price_daily
      (day, open_usd, high_usd, low_usd, close_usd, avg_usd, source, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(day) DO UPDATE SET
      open_usd = excluded.open_usd,
      high_usd = excluded.high_usd,
      low_usd = excluded.low_usd,
      close_usd = excluded.close_usd,
      avg_usd = excluded.avg_usd,
      source = excluded.source,
      updated_at = excluded.updated_at
  `);

  const nowIso = new Date().toISOString();
  let changes = 0;
  const tx = db.transaction(() => {
    for (const point of points) {
      const result = upsert.run(point.day, point.open, point.high, point.low, point.close, point.avg, point.source, nowIso);
      changes += result.changes;
    }
  });
  tx();

  return changes;
}

function countMissingDays(startDay: string, endDay: string): number {
  if (endDay < startDay) {
    return 0;
  }

  const existing = new Set(
    (
      db
        .prepare(
          `
          SELECT day
          FROM xtz_price_daily
          WHERE day >= ? AND day <= ?
        `
        )
        .all(startDay, endDay) as { day: string }[]
    ).map((row) => row.day)
  );

  let missing = 0;
  for (let day = startDay; day <= endDay; day = addDays(day, 1)) {
    if (!existing.has(day)) {
      missing += 1;
    }
  }

  return missing;
}

function coerceDay(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return null;
  }
  const ms = dayToUtcMs(trimmed);
  if (!Number.isFinite(ms)) {
    return null;
  }
  return dayFromMs(ms);
}

export async function syncHistoricalXtzDailyAverage(startDayRaw?: string, endDayRaw?: string): Promise<{
  rowsUpserted: number;
  fromDay: string;
  toDay: string | null;
  loadedDays: number;
  missingBefore: number;
  missingAfter: number;
  providersUsed: string[];
  warnings: string[];
}> {
  const today = dayFromMs(Date.now());
  const safeStart = coerceDay(startDayRaw || "") || XTZ_ICO_DAY;
  const requestedEnd = coerceDay(endDayRaw || "") || addDays(today, -1);
  const safeEnd = minDay(requestedEnd, addDays(today, -1));

  if (safeEnd < safeStart) {
    return {
      rowsUpserted: 0,
      fromDay: safeStart,
      toDay: null,
      loadedDays: 0,
      missingBefore: 0,
      missingAfter: 0,
      providersUsed: [],
      warnings: ["No closed historical days in requested range."],
    };
  }

  const missingBefore = countMissingDays(safeStart, safeEnd);
  const shortRefreshStart = maxDay(safeStart, addDays(today, -7));
  const fetchStart = missingBefore > 0 ? safeStart : shortRefreshStart;

  const warnings: string[] = [];
  const providersUsed: string[] = [];
  const merged = new Map<string, PricePoint>();

  if (missingBefore > 0) {
    try {
      const cryptoPoints = await fetchCryptoCompareRange(fetchStart, safeEnd);
      providersUsed.push("cryptocompare");
      for (const point of cryptoPoints) {
        merged.set(point.day, point);
      }
    } catch (error) {
      warnings.push(`CryptoCompare backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    try {
      const coingeckoPoints = await fetchCoinGeckoRange(fetchStart, safeEnd);
      providersUsed.push("coingecko");
      for (const point of coingeckoPoints) {
        merged.set(point.day, point);
      }
    } catch (error) {
      warnings.push(`CoinGecko backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  } else {
    try {
      const coingeckoPoints = await fetchCoinGeckoRange(fetchStart, safeEnd);
      providersUsed.push("coingecko");
      for (const point of coingeckoPoints) {
        merged.set(point.day, point);
      }
    } catch (error) {
      warnings.push(`CoinGecko refresh failed: ${error instanceof Error ? error.message : String(error)}`);
      try {
        const cryptoPoints = await fetchCryptoCompareRange(fetchStart, safeEnd);
        providersUsed.push("cryptocompare");
        for (const point of cryptoPoints) {
          merged.set(point.day, point);
        }
      } catch (fallbackError) {
        warnings.push(`CryptoCompare refresh failed: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`);
      }
    }
  }

  const upsertable = Array.from(merged.values())
    .filter((point) => point.day >= safeStart && point.day <= safeEnd && point.day < today)
    .sort((a, b) => a.day.localeCompare(b.day));

  if (upsertable.length === 0) {
    throw new Error(warnings.length ? warnings.join(" | ") : "No historical XTZ prices could be loaded");
  }

  const rowsUpserted = upsertPricePoints(upsertable);
  const missingAfter = countMissingDays(safeStart, safeEnd);

  return {
    rowsUpserted,
    fromDay: safeStart,
    toDay: safeEnd,
    loadedDays: upsertable.length,
    missingBefore,
    missingAfter,
    providersUsed: [...new Set(providersUsed)],
    warnings,
  };
}

export async function syncCurrentXtzPrice(): Promise<{
  rowsUpserted: number;
  day: string;
  priceUsd: number;
  source: string;
  warnings: string[];
}> {
  const today = dayFromMs(Date.now());
  const warnings: string[] = [];

  let priceUsd = 0;
  let source = "coingecko_live";

  try {
    const url = `${COINGECKO_BASE_URL}/simple/price?ids=tezos&vs_currencies=usd`;
    const payload = await fetchJson<CoinGeckoSimplePriceResponse>(url, { headers: coingeckoHeaders() }, 2);
    priceUsd = Number(payload.tezos?.usd || 0);
    if (!isPositiveFinite(priceUsd)) {
      throw new Error("CoinGecko live response had no positive usd price");
    }
  } catch (error) {
    warnings.push(`CoinGecko current price failed: ${error instanceof Error ? error.message : String(error)}`);
    const url = `${CRYPTOCOMPARE_BASE_URL}/data/price?fsym=XTZ&tsyms=USD`;
    const fallback = await fetchJson<CryptoCompareSimplePriceResponse>(url, undefined, 2);
    priceUsd = Number(fallback.USD || 0);
    source = "cryptocompare_live";
    if (!isPositiveFinite(priceUsd)) {
      throw new Error("CryptoCompare live response had no positive USD price");
    }
  }

  const existing = db
    .prepare(
      `
      SELECT open_usd, high_usd, low_usd, close_usd, avg_usd
      FROM xtz_price_daily
      WHERE day = ?
    `
    )
    .get(today) as { open_usd: number | null; high_usd: number | null; low_usd: number | null; close_usd: number | null; avg_usd: number | null } | undefined;

  const open = roundUsd(existing?.open_usd ?? priceUsd);
  const high = roundUsd(Math.max(existing?.high_usd ?? priceUsd, priceUsd));
  const low = roundUsd(Math.min(existing?.low_usd ?? priceUsd, priceUsd));
  const close = roundUsd(priceUsd);
  const avg = roundUsd(priceUsd);

  const nowIso = new Date().toISOString();
  const result = db
    .prepare(
      `
      INSERT INTO xtz_price_daily
        (day, open_usd, high_usd, low_usd, close_usd, avg_usd, source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(day) DO UPDATE SET
        open_usd = excluded.open_usd,
        high_usd = excluded.high_usd,
        low_usd = excluded.low_usd,
        close_usd = excluded.close_usd,
        avg_usd = excluded.avg_usd,
        source = excluded.source,
        updated_at = excluded.updated_at
    `
    )
    .run(today, open, high, low, close, avg, source, nowIso);

  return {
    rowsUpserted: result.changes,
    day: today,
    priceUsd: close,
    source,
    warnings,
  };
}

export async function syncXtzDailyPrices(days: number | "max" = "max"): Promise<{
  rowsUpserted: number;
  fromDay: string | null;
  toDay: string | null;
  fetchedRange: string;
  historical: Awaited<ReturnType<typeof syncHistoricalXtzDailyAverage>>;
  current: Awaited<ReturnType<typeof syncCurrentXtzPrice>>;
}> {
  const today = dayFromMs(Date.now());
  const historicalEnd = addDays(today, -1);

  const safeRange = days === "max" ? "max" : String(Math.max(1, Math.floor(days)));
  const historicalStart =
    days === "max" ? XTZ_ICO_DAY : maxDay(XTZ_ICO_DAY, addDays(today, -Math.max(1, Math.floor(days))));

  const historical = await syncHistoricalXtzDailyAverage(historicalStart, historicalEnd);
  const current = await syncCurrentXtzPrice();

  return {
    rowsUpserted: historical.rowsUpserted + current.rowsUpserted,
    fromDay: historical.fromDay,
    toDay: current.day,
    fetchedRange: safeRange,
    historical,
    current,
  };
}

export function getXtzPriceDaily(days = 180): Array<Record<string, unknown>> {
  return db
    .prepare(
      `
      SELECT day, open_usd, high_usd, low_usd, close_usd, avg_usd, source, updated_at
      FROM xtz_price_daily
      ORDER BY day DESC
      LIMIT ?
    `
    )
    .all(Math.max(1, Math.floor(days)))
    .reverse() as Array<Record<string, unknown>>;
}

export function getLatestXtzPrice(): Record<string, unknown> | null {
  const row = db
    .prepare(
      `
      SELECT day, close_usd, avg_usd, updated_at
      FROM xtz_price_daily
      ORDER BY day DESC
      LIMIT 1
    `
    )
    .get() as { day: string; close_usd: number; avg_usd: number; updated_at: string } | undefined;

  return row || null;
}
