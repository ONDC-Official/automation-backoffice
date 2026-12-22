const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const validationSummaryConfig = {
  /** 00:20 and 13:20 IST. Set VALIDATION_SUMMARY_CRON to "off" to disable. */
  schedule: process.env.VALIDATION_SUMMARY_CRON || "20 0,13 * * *",
  timezone: "Asia/Kolkata",

  /** Minimum time between two manual runs. */
  refreshCooldownMs: 5 * MINUTE,
  /** The screen warns, and an error is logged, when data is older than this. */
  staleAfterMs: 24 * HOUR,

  lockTtlMs: 5 * MINUTE,
  lockRenewMs: MINUTE,
  runHistoryDays: 365,

  request: {
    timeoutMs: 30 * 1000,
    attempts: 3,
    /** Wait before the second attempt. It is four times longer each time. */
    retryDelayMs: 2 * 1000,
    maxResponseBytes: 50 * 1024 * 1024,
  },
  worker: {
    timeoutMs: 2 * MINUTE,
    maxMemoryMb: 256,
  },
  /** A run stops early when this many builds in a row cannot be reached. */
  maxConsecutiveOutages: 3,
};

/**
 * Change this whenever the counting rules change. Every build is then counted
 * again on the next run, even if its spec has not changed.
 */
export const COUNTER_VERSION = 1;
