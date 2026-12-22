import { test } from "node:test";
import assert from "node:assert/strict";
import { countBuild, WARNINGS } from "../src/services/validationSummary/countBuild";
import { countInWorker } from "../src/services/validationSummary/countInWorker";

const encode = (code: string) => Buffer.from(code).toString("base64");
const rejects = (message: string) =>
  encode(`function validate(p) {
    if (!p) return { valid: false, description: "${message}" };
    return { valid: true };
  }`);
const step = (api: string, validate: string) => ({ api, mock: { validate } });
const table = {
  validationTable: {
    ingestedAt: "2026-12-22T00:00:00.000Z",
    table: { search: { numLeafTests: 3 }, select: { numLeafTests: 4 } },
  },
};

test("adds up L1 and counts a repeated L2 check once per API", () => {
  const counts = countBuild(table, {
    flows: [
      { config: { steps: [step("select", rejects("a")), step("init", rejects("a"))] } },
      { config: { steps: [step("select", rejects("a")), step("select", rejects("b"))] } },
    ],
  });
  assert.equal(counts.l1, 7);
  assert.equal(counts.l2, 3);
  assert.deepEqual(counts.apis, [
    { api: "init", l1: 0, l2: 1 },
    { api: "search", l1: 3, l2: 0 },
    { api: "select", l1: 4, l2: 2 },
  ]);
  assert.deepEqual(counts.warnings, []);
});

test("marks missing and unreadable parts instead of hiding them", () => {
  const counts = countBuild(
    { validationTable: null },
    { flows: [{ config: { steps: [step("select", encode("function ("))] } }] }
  );
  assert.equal(counts.l1, null);
  assert.deepEqual(counts.warnings, [WARNINGS.noTable, WARNINGS.l2Incomplete]);
  assert.deepEqual(countBuild(table, { flows: [] }).warnings, [WARNINGS.noFlows]);
});

test("rejects a table without rule counts", () => {
  assert.throws(() =>
    countBuild({ validationTable: { table: { search: {} } } }, { flows: [] })
  );
});

test("the worker gives the same result, and reports bad input safely", async () => {
  const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
  const counts = await countInWorker(bytes(table), bytes({ flows: [] }));
  assert.equal(counts.l1, 7);
  await assert.rejects(
    countInWorker(Buffer.from("not json"), bytes({ flows: [] })),
    /could not be counted/
  );
});

test("the worker is stopped at its time limit", async () => {
  const bytes = Buffer.from(JSON.stringify({ flows: [] }));
  await assert.rejects(
    countInWorker(bytes, bytes, { timeoutMs: 1, maxMemoryMb: 64 }),
    /took too long/
  );
});
