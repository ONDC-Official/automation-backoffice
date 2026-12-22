import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";
import { validationSummaryConfig } from "../src/config/validationSummaryConfig";
import {
  getBuildMeta,
  listBuilds,
} from "../src/services/validationSummary/specClient";

let server: http.Server;
let requests: { url: string; method: string }[] = [];
let replies: { status: number; body: string }[] = [];

before(async () => {
  validationSummaryConfig.request.retryDelayMs = 1;
  server = http.createServer((req, res) => {
    requests.push({ url: req.url!, method: req.method! });
    const { status, body } = replies.length > 1 ? replies.shift()! : replies[0];
    res.writeHead(status).end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.DB_SERVICE = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  process.env.DB_KEY = "test-only-key";
});
after(() => server.close());
beforeEach(() => {
  requests = [];
});

test("lists builds and ignores unsafe names", async () => {
  replies = [
    {
      status: 200,
      body: JSON.stringify([
        { key: "ONDC:RET10", version: [{ key: "1.2.5" }, { key: "../../x" }] },
        { key: "a/b", version: [{ key: "1" }] },
      ]),
    },
  ];
  assert.deepEqual(await listBuilds(), [{ domain: "ONDC:RET10", version: "1.2.5" }]);
});

test("an empty build list is an error", async () => {
  replies = [{ status: 200, body: "[]" }];
  await assert.rejects(listBuilds(), /no builds/);
});

test("retries a failing service", async () => {
  replies = [
    { status: 503, body: "" },
    { status: 200, body: JSON.stringify({ meta: { buildHash: "h", branchName: "b" } }) },
  ];
  const meta = await getBuildMeta({ domain: "ONDC:RET10", version: "1.2.5" });
  assert.equal(meta.buildHash, "h");
  assert.deepEqual(requests, [
    { url: "/protocol-specs/specs/ONDC%3ARET10/1.2.5?include=meta", method: "GET" },
    { url: "/protocol-specs/specs/ONDC%3ARET10/1.2.5?include=meta", method: "GET" },
  ]);
});

test("does not retry when access is refused", async () => {
  replies = [{ status: 403, body: "" }];
  await assert.rejects(listBuilds(), /refused access/);
  assert.equal(requests.length, 1);
});
