import cors from "cors";
import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  APP_PORT,
  RETENTION_KEEP_DAYS,
  RETENTION_INTERVAL_HOURS,
  RETENTION_SCHEDULE_ENABLED,
  SCHEDULE_OBJKT_HOURS,
  SCHEDULE_TZKT_HOURS,
  SYNC_INTERVAL_MINUTES,
  SYNC_SCHEDULE_ENABLED,
} from "./config";
import { beginSyncRun, endSyncRun, initDb } from "./db";
import {
  getCreatorScoreMethodology,
  getDataOpsSummary,
  getDataCompleteness,
  getBuyerCexFlow,
  getContractBreakdown,
  getCreatorFundFlow,
  getDailyMetrics,
  getInsights,
  getMarketAngles,
  getMarketplaceFees,
  getNetworkHealth,
  getNftMarketAnalytics,
  getObjktOnlyAnalytics,
  getOverview,
  getRecentSyncRuns,
  getResaleMetrics,
  getTopCreators,
  getWalletPerspective,
  getXtzPriceSeries,
  refreshDerivedMetrics,
  shouldRefreshDerivedMetrics,
} from "./services/analytics";
import { syncCurrentXtzPrice, syncHistoricalXtzDailyAverage, syncXtzDailyPrices } from "./services/coingecko";
import { getChunkRows, getDataChunks, rebuildDataChunks } from "./services/chunking";
import { importFromExistingDatabases, inspectSourceDatabases } from "./services/importer";
import { enrichAddressLabelsFromTzkt, getAddressLabels, refreshAddressLabelsLocal } from "./services/labels";
import { traceFifoFlow } from "./services/liquidity";
import {
  rebuildCreatorScores,
  syncObjktActiveState,
  syncObjktComprehensive,
  syncObjktCreator,
  syncTeiaRecentEvents,
} from "./services/objkt";
import { fetchObjktRecentSalesSnapshot, fetchRecentCexReceiptSnapshot } from "./services/research";
import { runRetention } from "./services/retention";
import { startScheduler } from "./services/scheduler";
import { syncTzktWindow } from "./services/tzkt";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

initDb();
if (shouldRefreshDerivedMetrics()) {
  setTimeout(() => {
    try {
      refreshDerivedMetrics();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Keep API startup resilient even if heavy metric refresh fails.
      console.error(`[guidance] refreshDerivedMetrics failed: ${message}`);
    }
  }, 10);
}

async function runTracked<T>(source: string, fn: () => Promise<T>): Promise<{ runId: number; result: T }> {
  const runId = beginSyncRun(source);
  try {
    const result = await fn();
    endSyncRun(runId, "success", result);
    return { runId, result };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    endSyncRun(runId, "failed", { error: message });
    throw new Error(message);
  }
}

async function runSyncAll(tzktHours: number, objktHours: number, source = "all"): Promise<Record<string, unknown>> {
  const { runId, result } = await runTracked(source, async () => {
    const [tzkt, objkt, teia, objktState, xtzHistorical, xtzCurrent] = await Promise.all([
      syncTzktWindow(tzktHours),
      syncObjktComprehensive(objktHours, 1200),
      syncTeiaRecentEvents(objktHours, 2000),
      syncObjktActiveState(1200),
      syncHistoricalXtzDailyAverage(),
      syncCurrentXtzPrice(),
    ]);
    refreshDerivedMetrics();
    return { tzkt, objkt, teia, objktState, xtzHistorical, xtzCurrent };
  });
  return { runId, source, ...(result as Record<string, unknown>) };
}

async function runRetentionTracked(keepDays: number, source = "retention"): Promise<Record<string, unknown>> {
  const { runId, result } = await runTracked(source, async () => {
    const retention = runRetention(keepDays);
    refreshDerivedMetrics();
    return retention;
  });
  return { runId, source, ...(result as Record<string, unknown>) };
}

const scheduler = startScheduler({
  syncEnabled: SYNC_SCHEDULE_ENABLED,
  syncIntervalMinutes: SYNC_INTERVAL_MINUTES,
  retentionEnabled: RETENTION_SCHEDULE_ENABLED,
  retentionIntervalHours: RETENTION_INTERVAL_HOURS,
  runSync: async () => runSyncAll(SCHEDULE_TZKT_HOURS, SCHEDULE_OBJKT_HOURS, "scheduled_all"),
  runRetention: async () => runRetentionTracked(RETENTION_KEEP_DAYS, "scheduled_retention"),
});

app.get("/api/health", (_req, res) => {
  res.json({ ok: true, service: "guidance", timestamp: new Date().toISOString() });
});

app.post("/api/sync/tzkt", async (req, res) => {
  const hours = Number(req.body?.hours ?? 24);
  try {
    const { runId, result } = await runTracked("tzkt", async () => {
      const sync = await syncTzktWindow(Number.isFinite(hours) ? hours : 24);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "tzkt", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/objkt/recent", async (req, res) => {
  const hours = Number(req.body?.hours ?? 24);
  const limit = Number(req.body?.limit ?? 1200);
  try {
    const { runId, result } = await runTracked("objkt_recent", async () => {
      const sync = await syncObjktComprehensive(Number.isFinite(hours) ? hours : 24, Number.isFinite(limit) ? limit : 1200);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "objkt_recent", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/objkt/comprehensive", async (req, res) => {
  const hours = Number(req.body?.hours ?? 24);
  const limit = Number(req.body?.limit ?? 1200);
  try {
    const { runId, result } = await runTracked("objkt_comprehensive", async () => {
      const sync = await syncObjktComprehensive(Number.isFinite(hours) ? hours : 24, Number.isFinite(limit) ? limit : 1200);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "objkt_comprehensive", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/teia/recent", async (req, res) => {
  const hours = Number(req.body?.hours ?? 24);
  const limit = Number(req.body?.limit ?? 2000);
  try {
    const { runId, result } = await runTracked("teia_recent", async () => {
      const sync = await syncTeiaRecentEvents(Number.isFinite(hours) ? hours : 24, Number.isFinite(limit) ? limit : 2000);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "teia_recent", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/objkt/state", async (req, res) => {
  const limit = Number(req.body?.limit ?? 1200);
  try {
    const { runId, result } = await runTracked("objkt_state", async () => {
      const sync = await syncObjktActiveState(Number.isFinite(limit) ? limit : 1200);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "objkt_state", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/objkt/creator/:address", async (req, res) => {
  const { address } = req.params;
  const limit = Number(req.body?.limit ?? 800);
  if (!address) {
    return res.status(400).json({ error: "Address required" });
  }

  try {
    const { runId, result } = await runTracked("objkt_creator", async () => {
      const sync = await syncObjktCreator(address, Number.isFinite(limit) ? limit : 800);
      refreshDerivedMetrics();
      return { address, ...sync };
    });
    res.json({ runId, source: "objkt_creator", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/coingecko", async (req, res) => {
  const daysRaw = req.body?.days;
  const days = typeof daysRaw === "string" && daysRaw.toLowerCase() === "max" ? "max" : Number(daysRaw);
  try {
    const { runId, result } = await runTracked("coingecko", async () => {
      const sync = await syncXtzDailyPrices(days === "max" ? "max" : Number.isFinite(days) ? days : "max");
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "coingecko", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/xtz/historical", async (req, res) => {
  const fromDay = typeof req.body?.fromDay === "string" ? req.body.fromDay : undefined;
  const toDay = typeof req.body?.toDay === "string" ? req.body.toDay : undefined;
  try {
    const { runId, result } = await runTracked("xtz_historical", async () => {
      const sync = await syncHistoricalXtzDailyAverage(fromDay, toDay);
      refreshDerivedMetrics();
      return sync;
    });
    res.json({ runId, source: "xtz_historical", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/xtz/current", async (_req, res) => {
  try {
    const { runId, result } = await runTracked("xtz_current", async () => {
      const sync = await syncCurrentXtzPrice();
      refreshDerivedMetrics();
      return sync;
    });
    const payload = result as Record<string, unknown>;
    res.json({ runId, ...payload, provider: payload.source, source: "xtz_current" });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/sync/all", async (req, res) => {
  const tzktHours = Number(req.body?.tzktHours ?? 24);
  const objktHours = Number(req.body?.objktHours ?? 24);
  try {
    const result = await runSyncAll(Number.isFinite(tzktHours) ? tzktHours : 24, Number.isFinite(objktHours) ? objktHours : 24);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/analytics/overview", (_req, res) => res.json(getOverview()));
app.get("/api/analytics/daily", (req, res) => {
  const days = Number(req.query.days ?? 30);
  res.json(getDailyMetrics(Number.isFinite(days) ? days : 30));
});
app.get("/api/analytics/contracts", (_req, res) => res.json(getContractBreakdown()));
app.get("/api/analytics/creators", (req, res) => {
  const limit = Number(req.query.limit ?? 25);
  res.json(getTopCreators(Number.isFinite(limit) ? limit : 25));
});
app.get("/api/analytics/buyers/cex", (req, res) => {
  const limit = Number(req.query.limit ?? 25);
  res.json(getBuyerCexFlow(Number.isFinite(limit) ? limit : 25));
});
app.get("/api/analytics/creators/fund-flow", (req, res) => {
  const limit = Number(req.query.limit ?? 25);
  res.json(getCreatorFundFlow(Number.isFinite(limit) ? limit : 25));
});
app.get("/api/analytics/resales", (req, res) => {
  const days = Number(req.query.days ?? 30);
  res.json(getResaleMetrics(Number.isFinite(days) ? days : 30));
});
app.get("/api/analytics/fees", (req, res) => {
  const days = Number(req.query.days ?? 30);
  res.json(getMarketplaceFees(Number.isFinite(days) ? days : 30));
});
app.get("/api/analytics/insights", (_req, res) => res.json(getInsights()));
app.get("/api/analytics/score-methodology", (_req, res) => res.json(getCreatorScoreMethodology()));
app.get("/api/analytics/network-health", (req, res) => {
  const days = Number(req.query.days ?? 60);
  res.json(getNetworkHealth(Number.isFinite(days) ? days : 60));
});
app.get("/api/analytics/nft-market", (req, res) => {
  const days = Number(req.query.days ?? 60);
  res.json(getNftMarketAnalytics(Number.isFinite(days) ? days : 60));
});
app.get("/api/analytics/objkt-only", (req, res) => {
  const days = Number(req.query.days ?? 60);
  res.json(getObjktOnlyAnalytics(Number.isFinite(days) ? days : 60));
});
app.get("/api/analytics/market-angles", (req, res) => {
  const window = typeof req.query.window === "string" ? req.query.window : undefined;
  const start = typeof req.query.start === "string" ? req.query.start : undefined;
  const end = typeof req.query.end === "string" ? req.query.end : undefined;
  res.json(getMarketAngles({ window, start, end }));
});
app.get("/api/analytics/completeness", (req, res) => {
  const window = typeof req.query.window === "string" ? req.query.window : undefined;
  const start = typeof req.query.start === "string" ? req.query.start : undefined;
  const end = typeof req.query.end === "string" ? req.query.end : undefined;
  res.json(getDataCompleteness({ window, start, end }));
});
app.get("/api/analytics/data-ops", (_req, res) => res.json(getDataOpsSummary()));
app.get("/api/analytics/xtz-price", (req, res) => {
  const days = Number(req.query.days ?? 180);
  res.json(getXtzPriceSeries(Number.isFinite(days) ? days : 180));
});
app.get("/api/analytics/wallet/:address", (req, res) => {
  const { address } = req.params;
  const days = Number(req.query.days ?? 120);
  if (!address || !address.trim()) {
    return res.status(400).json({ error: "address is required" });
  }
  res.json(getWalletPerspective(address, Number.isFinite(days) ? days : 120));
});
app.get("/api/analytics/fifo-trace", (req, res) => {
  const address = String(req.query.address || "").trim();
  const amountXtz = Number(req.query.amountXtz ?? 0);
  const amountMutez = Number(req.query.amountMutez ?? 0);
  const maxHops = Number(req.query.maxHops ?? 4);
  const maxEdges = Number(req.query.maxEdges ?? 1200);
  if (!address) {
    return res.status(400).json({ error: "address is required" });
  }
  const mutez = Number.isFinite(amountMutez) && amountMutez > 0 ? amountMutez : amountXtz > 0 ? amountXtz * 1_000_000 : 0;
  if (!mutez || mutez <= 0) {
    return res.status(400).json({ error: "amountXtz or amountMutez must be > 0" });
  }
  res.json(
    traceFifoFlow(
      address,
      Math.floor(mutez),
      Number.isFinite(maxHops) ? Math.max(1, Math.floor(maxHops)) : 4,
      Number.isFinite(maxEdges) ? Math.max(50, Math.floor(maxEdges)) : 1200
    )
  );
});

app.get("/api/sync/runs", (req, res) => {
  const limit = Number(req.query.limit ?? 20);
  res.json(getRecentSyncRuns(Number.isFinite(limit) ? limit : 20));
});

app.get("/api/data/labels", (req, res) => {
  const limit = Number(req.query.limit ?? 500);
  res.json(getAddressLabels(Number.isFinite(limit) ? limit : 500));
});

app.get("/api/data/chunks", (req, res) => {
  const table = typeof req.query.table === "string" ? req.query.table : undefined;
  res.json(getDataChunks(table));
});

app.get("/api/data/chunks/:table/:chunkKey", (req, res) => {
  const { table, chunkKey } = req.params;
  const limit = Number(req.query.limit ?? 500);
  const offset = Number(req.query.offset ?? 0);
  res.json(getChunkRows(table, chunkKey, Number.isFinite(limit) ? limit : 500, Number.isFinite(offset) ? offset : 0));
});

app.get("/api/import/inspect", (_req, res) => {
  res.json(inspectSourceDatabases());
});

app.post("/api/import/existing", async (req, res) => {
  try {
    const salesLimit = Number(req.body?.objktSalesLimit ?? 250_000);
    const txLimit = Number(req.body?.web3TxLimit ?? 200_000);
    const includeObjktCreatorProfiles = req.body?.includeObjktCreatorProfiles !== false;

    const { runId, result } = await runTracked("import_existing", async () => {
      const imported = importFromExistingDatabases({
        objktSalesLimit: Number.isFinite(salesLimit) ? salesLimit : 250_000,
        web3TxLimit: Number.isFinite(txLimit) ? txLimit : 200_000,
        includeObjktCreatorProfiles,
      });
      refreshDerivedMetrics();
      return imported;
    });

    res.json({ runId, source: "import_existing", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/research/objkt/recent-sales", async (req, res) => {
  const limit = Number(req.query.limit ?? 500);
  try {
    const result = await fetchObjktRecentSalesSnapshot(Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 500);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/research/xtz/cex-receipts", async (req, res) => {
  const limit = Number(req.query.limit ?? 500);
  try {
    const result = await fetchRecentCexReceiptSnapshot(Number.isFinite(limit) ? Math.max(1, Math.floor(limit)) : 500);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get("/api/admin/scheduler", (_req, res) => {
  res.json(scheduler.getStatus());
});

app.post("/api/admin/scheduler/run-sync", async (_req, res) => {
  try {
    const result = await scheduler.triggerSyncNow();
    res.json({ ok: true, result });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/scheduler/run-retention", async (_req, res) => {
  try {
    const result = await scheduler.triggerRetentionNow();
    res.json({ ok: true, result });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/retention/run", async (req, res) => {
  const keepDays = Number(req.body?.keepDays ?? RETENTION_KEEP_DAYS);
  try {
    const result = await runRetentionTracked(Number.isFinite(keepDays) ? keepDays : RETENTION_KEEP_DAYS);
    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/rebuild-creators", async (_req, res) => {
  try {
    const { runId, result } = await runTracked("rebuild_creators", async () => {
      const updated = rebuildCreatorScores();
      refreshDerivedMetrics();
      return { creatorsUpdated: updated };
    });
    res.json({ runId, source: "rebuild_creators", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/labels/refresh", async (req, res) => {
  const tzktLimit = Number(req.body?.tzktLimit ?? 120);
  try {
    const { runId, result } = await runTracked("labels_refresh", async () => {
      const local = refreshAddressLabelsLocal();
      const tzkt = await enrichAddressLabelsFromTzkt(Number.isFinite(tzktLimit) ? tzktLimit : 120);
      return { local, tzkt };
    });
    res.json({ runId, source: "labels_refresh", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post("/api/admin/chunks/rebuild", async (_req, res) => {
  try {
    const { runId, result } = await runTracked("chunks_rebuild", async () => {
      return rebuildDataChunks();
    });
    res.json({ runId, source: "chunks_rebuild", ...(result as Record<string, unknown>) });
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

const publicDir = path.join(__dirname, "..", "public");
app.use(express.static(publicDir));
app.get(/.*/, (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

app.listen(APP_PORT, () => {
  console.log(`[Guidance] listening on http://localhost:${APP_PORT}`);
  console.log(
    `[Guidance] scheduler sync=${SYNC_SCHEDULE_ENABLED ? `on/${SYNC_INTERVAL_MINUTES}m` : "off"} retention=${
      RETENTION_SCHEDULE_ENABLED ? `on/${RETENTION_INTERVAL_HOURS}h` : "off"
    }`
  );
});
