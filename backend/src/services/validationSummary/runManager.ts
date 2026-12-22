import { randomUUID } from "node:crypto";
import type { HydratedDocument } from "mongoose";
import {
  COUNTER_VERSION,
  validationSummaryConfig as config,
} from "../../config/validationSummaryConfig";
import { logError, logInfo } from "../../config/winstonConfig";
import DomainValidationSummary, {
  IDomainValidationSummary,
} from "../../models/DomainValidationSummary";
import ValidationSummaryRun, {
  IValidationSummaryRun,
  RunTrigger,
} from "../../models/ValidationSummaryRun";
import {
  acquireLock,
  isDuplicateKeyError,
  releaseLock,
  renewLock,
} from "../jobLockService";
import { WARNINGS } from "./countBuild";
import { countInWorker } from "./countInWorker";
import { SafeError, safeMessage } from "./safeError";
import {
  BuildMeta,
  BuildRef,
  getBuildMeta,
  getFlows,
  getValidationTable,
  listBuilds,
  SpecServiceError,
} from "./specClient";

const LOCK_NAME = "validation-summary";

type RunDocument = HydratedDocument<IValidationSummaryRun>;

export interface RunRequest {
  trigger: RunTrigger;
  requestedBy?: string;
  scheduledFor?: Date;
}

export type StartResult =
  | { outcome: "started"; run: RunDocument; finished: Promise<void> }
  | { outcome: "busy" }
  | { outcome: "cooldown"; retryAfterSeconds: number }
  | { outcome: "already-ran" };

const nameOf = ({ domain, version }: BuildRef) => `${domain} ${version}`;

/** Seconds until another manual run is allowed, or 0. */
export const getRefreshWaitSeconds = async (): Promise<number> => {
  const last = await ValidationSummaryRun.findOne({ trigger: "manual" })
    .sort({ startedAt: -1 })
    .select("startedAt")
    .lean();
  if (!last) return 0;
  const waitMs = last.startedAt.getTime() + config.refreshCooldownMs - Date.now();
  return Math.max(0, Math.ceil(waitMs / 1000));
};

/**
 * Starts a run in the background, unless one is active on any replica. The
 * lock is taken first, so the checks after it cannot race with another run.
 */
export const startRun = async (request: RunRequest): Promise<StartResult> => {
  const owner = randomUUID();
  if (!(await acquireLock(LOCK_NAME, owner, config.lockTtlMs))) {
    return { outcome: "busy" };
  }

  try {
    // Holding the lock means that any run still marked as running has died.
    await ValidationSummaryRun.updateMany(
      { status: "running" },
      {
        $set: {
          status: "failed",
          finishedAt: new Date(),
          error: "The backend stopped before the run finished",
        },
      }
    );

    if (request.trigger === "manual") {
      const retryAfterSeconds = await getRefreshWaitSeconds();
      if (retryAfterSeconds > 0) {
        await releaseLock(LOCK_NAME, owner);
        return { outcome: "cooldown", retryAfterSeconds };
      }
    }

    const run = await ValidationSummaryRun.create({
      ...request,
      startedAt: new Date(),
    });
    logInfo({
      message: "Validation summary run started",
      meta: { runId: run.id, trigger: request.trigger },
    });
    return { outcome: "started", run, finished: execute(run, owner) };
  } catch (error) {
    await releaseLock(LOCK_NAME, owner);
    // Another replica has already done the run for this scheduled time.
    if (request.scheduledFor && isDuplicateKeyError(error)) {
      return { outcome: "already-ran" };
    }
    throw error;
  }
};

/** Runs to the end and records the result. It never rejects. */
const execute = async (run: RunDocument, owner: string): Promise<void> => {
  let lockLost = false;
  const renewal = setInterval(() => {
    renewLock(LOCK_NAME, owner, config.lockTtlMs)
      .then((held) => {
        lockLost = lockLost || !held;
      })
      .catch((error) =>
        logError({ message: "Failed to renew the validation summary lock", error })
      );
  }, config.lockRenewMs);

  try {
    await processBuilds(run, () => lockLost);
    run.status = run.failed > 0 ? "partial" : "succeeded";
  } catch (error) {
    run.status = "failed";
    run.error = safeMessage(error);
    logError({ message: "Validation summary run failed", error });
  } finally {
    clearInterval(renewal);
  }

  try {
    run.finishedAt = new Date();
    await run.save();
    await releaseLock(LOCK_NAME, owner);
    logInfo({
      message: "Validation summary run finished",
      meta: {
        runId: run.id,
        status: run.status,
        checked: run.checked,
        updated: run.updated,
        failed: run.failed,
        durationMs: run.finishedAt.getTime() - run.startedAt.getTime(),
      },
    });
  } catch (error) {
    // The lock expires, and the next run marks this one as failed.
    logError({ message: "Failed to record a validation summary run", error });
  }
};

const processBuilds = async (run: RunDocument, isLockLost: () => boolean) => {
  const builds = await listBuilds();
  run.total = builds.length;
  await run.save();

  const saved = new Map(
    (await DomainValidationSummary.find().lean()).map((summary) => [
      nameOf(summary),
      summary,
    ])
  );

  let outages = 0;
  for (const build of builds) {
    if (isLockLost()) {
      throw new SafeError("Another run has taken over");
    }
    try {
      if (await processBuild(build, saved.get(nameOf(build)))) {
        run.updated++;
        run.updatedBuilds.push(nameOf(build));
      }
      outages = 0;
    } catch (error) {
      run.failed++;
      run.failedBuilds.push({ build: nameOf(build), error: safeMessage(error) });
      await DomainValidationSummary.updateOne(
        build,
        {
          $set: { lastError: safeMessage(error), lastErrorAt: new Date() },
          $unset: { removedAt: 1 },
        },
        { upsert: true }
      );
      outages = error instanceof SpecServiceError && error.outage ? outages + 1 : 0;
      if (outages >= config.maxConsecutiveOutages) throw error;
    } finally {
      run.checked++;
    }
    await run.save();
  }

  await DomainValidationSummary.updateMany(
    {
      removedAt: { $exists: false },
      $nor: builds.map(({ domain, version }) => ({ domain, version })),
    },
    { $set: { removedAt: new Date() } }
  );
};

const isUpToDate = (
  saved: IDomainValidationSummary | undefined,
  meta: BuildMeta
): boolean =>
  !!saved &&
  !!meta.buildHash &&
  saved.buildHash === meta.buildHash &&
  saved.counterVersion === COUNTER_VERSION &&
  !saved.lastError &&
  !saved.removedAt &&
  !saved.warnings.includes(WARNINGS.tableOutdated);

/** Returns true when the build was counted, false when it had not changed. */
const processBuild = async (
  build: BuildRef,
  saved: IDomainValidationSummary | undefined
): Promise<boolean> => {
  const meta = await getBuildMeta(build);
  if (isUpToDate(saved, meta)) return false;

  const table = await getValidationTable(build);
  const flows = await getFlows(build);
  const { tableBuiltAt, ...counts } = await countInWorker(table, flows);

  // A deployment writes the parts of a build one after another. If one ran
  // during the download, the parts may not belong together.
  const latest = await getBuildMeta(build);
  if (latest.buildHash !== meta.buildHash) {
    throw new SafeError("The spec was deployed during the run. Refresh again");
  }
  if (tableBuiltAt && meta.builtAt && new Date(tableBuiltAt) < meta.builtAt) {
    counts.warnings.push(WARNINGS.tableOutdated);
  }

  await DomainValidationSummary.updateOne(
    build,
    {
      $set: {
        ...counts,
        ...meta,
        counterVersion: COUNTER_VERSION,
        countedAt: new Date(),
      },
      $unset: { lastError: 1, lastErrorAt: 1, removedAt: 1 },
    },
    { upsert: true }
  );
  return true;
};
