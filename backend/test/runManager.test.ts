import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import mongoose from "mongoose";
import { validationSummaryConfig } from "../src/config/validationSummaryConfig";
import DomainValidationSummary from "../src/models/DomainValidationSummary";
import JobLock from "../src/models/JobLock";
import ValidationSummaryRun from "../src/models/ValidationSummaryRun";
import {
  RunRequest,
  startRun,
} from "../src/services/validationSummary/runManager";
import { readSummary } from "../src/services/validationSummary/summaryReader";

// Needs a MongoDB that the test may write to, for example
// TEST_MONGO_URI=mongodb://127.0.0.1:27017 npm test
const uri = process.env.TEST_MONGO_URI;
const options = { skip: uri ? false : "TEST_MONGO_URI is not set" };
const dbName = `validation-summary-test-${process.pid}`;

interface FakeBuild {
  hash: string;
  rules: number;
  broken?: boolean;
}
let builds: Record<string, FakeBuild> = {};
let downloads: string[] = [];
let serviceDown = false;
let server: http.Server;

const reply = (url: URL): unknown => {
  if (url.pathname === "/protocol-specs/builds") {
    return Object.keys(builds).map((key) => ({ key, version: [{ key: "1.0" }] }));
  }
  const domain = decodeURIComponent(url.pathname.split("/")[3]);
  const include = url.searchParams.get("include")!;
  const build = builds[domain];
  if (include === "meta") {
    return {
      meta: { buildHash: build.hash, branchName: "draft-x", ingestedAt: "2026-12-01T00:00:00Z" },
    };
  }
  downloads.push(`${domain} ${include}`);
  if (include === "flows") return { flows: [] };
  const table = build.broken ? { search: {} } : { search: { numLeafTests: build.rules } };
  return { validationTable: { table, ingestedAt: "2026-12-01T00:00:01Z" } };
};

before(async () => {
  if (!uri) return;
  validationSummaryConfig.request.retryDelayMs = 1;
  server = http.createServer((req, res) => {
    if (serviceDown) return void res.writeHead(503).end();
    res.end(JSON.stringify(reply(new URL(req.url!, "http://test"))));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.DB_SERVICE = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  await mongoose.connect(uri, { dbName });
  await Promise.all([DomainValidationSummary.init(), ValidationSummaryRun.init()]);
});

after(async () => {
  if (!uri) return;
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  server.close();
});

beforeEach(async () => {
  if (!uri) return;
  await Promise.all([
    DomainValidationSummary.deleteMany(),
    ValidationSummaryRun.deleteMany(),
    JobLock.deleteMany(),
  ]);
  builds = { A: { hash: "a1", rules: 3 }, B: { hash: "b1", rules: 5 } };
  downloads = [];
  serviceDown = false;
});

let slot = 0;
const scheduled = (): RunRequest => ({
  trigger: "schedule",
  scheduledFor: new Date(60_000 * ++slot),
});
const runToEnd = async (request: RunRequest = scheduled()) => {
  const result = await startRun(request);
  assert.equal(result.outcome, "started");
  if (result.outcome === "started") await result.finished;
  return (await readSummary()).latestRun!;
};
const summaryOf = async (domain: string) =>
  (await readSummary()).summaries.find((summary) => summary.domain === domain);

test("downloads only the builds that changed", options, async () => {
  assert.equal((await runToEnd()).updated, 2);
  downloads = [];
  assert.equal((await runToEnd()).updated, 0);
  assert.deepEqual(downloads, []);

  builds.B = { hash: "b2", rules: 6 };
  assert.equal((await runToEnd()).updated, 1);
  assert.deepEqual(downloads, ["B validationTable", "B flows"]);
  assert.equal((await summaryOf("B"))?.l1, 6);
});

test("a build that fails keeps its last good numbers", options, async () => {
  await runToEnd();
  builds.A = { hash: "a2", rules: 9, broken: true };
  const run = await runToEnd();
  assert.equal(run.status, "partial");
  const broken = await summaryOf("A");
  assert.equal(broken?.l1, 3);
  assert.ok(broken?.lastError);

  builds.A = { hash: "a2", rules: 9 };
  await runToEnd();
  const fixed = await summaryOf("A");
  assert.equal(fixed?.l1, 9);
  assert.equal(fixed?.lastError, undefined);
});

test("an outage hides nothing, and a removed build is hidden", options, async () => {
  await runToEnd();
  serviceDown = true;
  assert.equal((await runToEnd()).status, "failed");
  assert.equal((await readSummary()).summaries.length, 2);

  serviceDown = false;
  delete builds.B;
  await runToEnd();
  assert.deepEqual(
    (await readSummary()).summaries.map((summary) => summary.domain),
    ["A"]
  );
});

test("two replicas cannot run the same job", options, async () => {
  const request = scheduled();
  const results = await Promise.all([startRun(request), startRun(request)]);
  const outcomes = results.map((result) => result.outcome);
  assert.equal(outcomes.filter((outcome) => outcome === "started").length, 1);
  for (const result of results) {
    if (result.outcome === "started") await result.finished;
  }
  assert.equal((await startRun(request)).outcome, "already-ran");
  assert.equal(await ValidationSummaryRun.countDocuments(), 1);
  assert.equal(await JobLock.countDocuments(), 0);
});

test("manual runs have to wait, and record who asked", options, async () => {
  const request: RunRequest = { trigger: "manual", requestedBy: "octocat" };
  assert.equal((await runToEnd(request)).requestedBy, "octocat");
  const second = await startRun(request);
  assert.equal(second.outcome, "cooldown");
  assert.equal(await JobLock.countDocuments(), 0);
});

test("a run left behind by a crash is closed by the next one", options, async () => {
  await ValidationSummaryRun.create({ trigger: "schedule", startedAt: new Date(1) });
  await JobLock.create({
    _id: "validation-summary",
    owner: "stopped",
    expiresAt: new Date(Date.now() - 1),
  });
  await runToEnd();
  assert.equal(await ValidationSummaryRun.countDocuments({ status: "running" }), 0);
  assert.equal(await ValidationSummaryRun.countDocuments({ status: "failed" }), 1);
});
