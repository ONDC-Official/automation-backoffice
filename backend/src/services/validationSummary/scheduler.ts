import cron from "node-cron";
import { validationSummaryConfig as config } from "../../config/validationSummaryConfig";
import { logError, logInfo } from "../../config/winstonConfig";
import { startRun } from "./runManager";
import { getLastCompletedAt, isStale } from "./summaryReader";

const runScheduled = async () => {
  // Every replica reaches this in the same minute, which identifies the run.
  const scheduledFor = new Date();
  scheduledFor.setSeconds(0, 0);
  try {
    const { outcome } = await startRun({ trigger: "schedule", scheduledFor });
    logInfo({ message: `Scheduled validation summary run: ${outcome}` });
  } catch (error) {
    logError({ message: "Scheduled validation summary run failed", error });
  }
};

const checkFreshness = async () => {
  try {
    const lastCompletedAt = await getLastCompletedAt();
    if (isStale(lastCompletedAt)) {
      logError({
        message: "ALERT: no validation summary run has completed for 24 hours",
        meta: { lastCompletedAt },
      });
    }
  } catch (error) {
    logError({ message: "Validation summary freshness check failed", error });
  }
};

/** Call once at start-up, after MongoDB is connected. */
export const startValidationSummarySchedule = (): void => {
  if (config.schedule === "off" || !process.env.DB_SERVICE) {
    logInfo({ message: "Validation summary schedule is off" });
    return;
  }
  if (!cron.validate(config.schedule)) {
    logError({ message: "VALIDATION_SUMMARY_CRON is not a valid schedule" });
    return;
  }
  cron.schedule(config.schedule, runScheduled, { timezone: config.timezone });
  cron.schedule("5 * * * *", checkFreshness);
  logInfo({
    message: "Validation summary schedule is on",
    meta: { schedule: config.schedule, timezone: config.timezone },
  });
};
