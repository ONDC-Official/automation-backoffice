import path from "node:path";
import { Worker } from "node:worker_threads";
import { validationSummaryConfig } from "../../config/validationSummaryConfig";
import type { BuildCounts } from "./countBuild";
import { SafeError } from "./safeError";

// ".ts" when the backend runs through ts-node, ".js" after a build.
const extension = path.extname(__filename);
const workerFile = path.join(__dirname, `countWorker${extension}`);

export const countInWorker = (
  table: Buffer,
  flows: Buffer,
  { timeoutMs, maxMemoryMb } = validationSummaryConfig.worker
): Promise<BuildCounts> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(workerFile, {
      workerData: { table, flows },
      env: {},
      execArgv:
        extension === ".ts" ? ["-r", "ts-node/register/transpile-only"] : [],
      resourceLimits: { maxOldGenerationSizeMb: maxMemoryMb },
    });
    const timer = setTimeout(() => {
      reject(new SafeError("Counting took too long"));
      void worker.terminate();
    }, timeoutMs);

    worker.once("message", resolve);
    worker.once("error", (error: NodeJS.ErrnoException) =>
      reject(
        new SafeError(
          error.code === "ERR_WORKER_OUT_OF_MEMORY"
            ? "Counting needed too much memory"
            : "The build could not be counted"
        )
      )
    );
    worker.once("exit", () => {
      clearTimeout(timer);
      // Has no effect if a result or an error arrived first.
      reject(new SafeError("Counting stopped before it finished"));
    });
  });
