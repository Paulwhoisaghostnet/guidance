type JobStatus = {
  enabled: boolean;
  running: boolean;
  intervalMs: number;
  lastRunAt: string | null;
  lastResult: unknown;
  lastError: string | null;
  nextRunAt: string | null;
};

export type SchedulerStatus = {
  startedAt: string;
  sync: JobStatus;
  retention: JobStatus;
};

type SchedulerOptions = {
  syncEnabled: boolean;
  syncIntervalMinutes: number;
  retentionEnabled: boolean;
  retentionIntervalHours: number;
  runSync: () => Promise<unknown>;
  runRetention: () => Promise<unknown>;
};

type SchedulerController = {
  getStatus: () => SchedulerStatus;
  triggerSyncNow: () => Promise<unknown>;
  triggerRetentionNow: () => Promise<unknown>;
  stop: () => void;
};

function safeIntervalMs(minutesOrHours: number, multiplier: number, floorMs: number): number {
  if (!Number.isFinite(minutesOrHours) || minutesOrHours <= 0) {
    return floorMs;
  }
  return Math.max(floorMs, Math.floor(minutesOrHours * multiplier));
}

function nextIso(intervalMs: number): string {
  return new Date(Date.now() + intervalMs).toISOString();
}

export function startScheduler(options: SchedulerOptions): SchedulerController {
  const startedAt = new Date().toISOString();
  const syncIntervalMs = safeIntervalMs(options.syncIntervalMinutes, 60_000, 60_000);
  const retentionIntervalMs = safeIntervalMs(options.retentionIntervalHours, 60 * 60_000, 60 * 60_000);

  const status: SchedulerStatus = {
    startedAt,
    sync: {
      enabled: options.syncEnabled,
      running: false,
      intervalMs: syncIntervalMs,
      lastRunAt: null,
      lastResult: null,
      lastError: null,
      nextRunAt: options.syncEnabled ? nextIso(syncIntervalMs) : null,
    },
    retention: {
      enabled: options.retentionEnabled,
      running: false,
      intervalMs: retentionIntervalMs,
      lastRunAt: null,
      lastResult: null,
      lastError: null,
      nextRunAt: options.retentionEnabled ? nextIso(retentionIntervalMs) : null,
    },
  };

  const runJob = async (
    jobKey: "sync" | "retention",
    fn: () => Promise<unknown>,
    intervalMs: number
  ): Promise<unknown> => {
    const job = status[jobKey];
    if (job.running) {
      return { skipped: true, reason: "already_running" };
    }
    job.running = true;
    job.lastError = null;
    try {
      const result = await fn();
      job.lastResult = result;
      job.lastRunAt = new Date().toISOString();
      job.nextRunAt = job.enabled ? nextIso(intervalMs) : null;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      job.lastError = message;
      job.lastRunAt = new Date().toISOString();
      job.nextRunAt = job.enabled ? nextIso(intervalMs) : null;
      throw error;
    } finally {
      job.running = false;
    }
  };

  const syncTimer = options.syncEnabled
    ? setInterval(() => {
        runJob("sync", options.runSync, syncIntervalMs).catch((error) => {
          console.error("[Guidance][scheduler][sync]", error);
        });
      }, syncIntervalMs)
    : null;

  const retentionTimer = options.retentionEnabled
    ? setInterval(() => {
        runJob("retention", options.runRetention, retentionIntervalMs).catch((error) => {
          console.error("[Guidance][scheduler][retention]", error);
        });
      }, retentionIntervalMs)
    : null;

  syncTimer?.unref?.();
  retentionTimer?.unref?.();

  return {
    getStatus: () => status,
    triggerSyncNow: () => runJob("sync", options.runSync, syncIntervalMs),
    triggerRetentionNow: () => runJob("retention", options.runRetention, retentionIntervalMs),
    stop: () => {
      if (syncTimer) clearInterval(syncTimer);
      if (retentionTimer) clearInterval(retentionTimer);
    },
  };
}
