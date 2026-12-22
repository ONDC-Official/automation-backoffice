import { validationSummaryConfig as config } from "../../config/validationSummaryConfig";
import DomainValidationSummary from "../../models/DomainValidationSummary";
import ValidationSummaryRun from "../../models/ValidationSummaryRun";
import { getRefreshWaitSeconds } from "./runManager";

export const getLastCompletedAt = async (): Promise<Date | undefined> => {
  const run = await ValidationSummaryRun.findOne({
    status: { $in: ["succeeded", "partial"] },
  })
    .sort({ startedAt: -1 })
    .select("finishedAt")
    .lean();
  return run?.finishedAt;
};

export const isStale = (lastCompletedAt: Date | undefined): boolean =>
  !!lastCompletedAt &&
  Date.now() - lastCompletedAt.getTime() > config.staleAfterMs;

/** Everything the screen needs. It reads saved records only. */
export const readSummary = async () => {
  const [summaries, latestRun, lastCompletedAt, refreshWaitSeconds] =
    await Promise.all([
      DomainValidationSummary.find({ removedAt: { $exists: false } })
        .select(
          "-_id domain version branch builtAt l1 l2 apis warnings countedAt lastError lastErrorAt"
        )
        .sort({ domain: 1, version: 1 })
        .lean(),
      ValidationSummaryRun.findOne()
        .sort({ startedAt: -1 })
        .select(
          "-_id trigger requestedBy status startedAt finishedAt total checked updated failed error"
        )
        .lean(),
      getLastCompletedAt(),
      getRefreshWaitSeconds(),
    ]);
  return {
    summaries,
    latestRun,
    lastCompletedAt,
    stale: isStale(lastCompletedAt),
    refreshWaitSeconds,
  };
};
