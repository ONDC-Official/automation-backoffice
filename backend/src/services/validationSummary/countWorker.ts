import { parentPort, workerData } from "node:worker_threads";
import { countBuild } from "./countBuild";

// Runs in a worker thread. It has no database connection and is started
// without environment variables, so it never holds the DB service key.
const parse = (bytes: Uint8Array) =>
  JSON.parse(Buffer.from(bytes).toString("utf8"));

parentPort!.postMessage(
  countBuild(parse(workerData.table), parse(workerData.flows))
);
