import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { AddressInfo } from "node:net";

const TEST_KEY = "test-only-key";
let server: http.Server;
let requestedPath = "";
let status = 200;
let getLogs: (id: string) => Promise<unknown>;

before(async () => {
  server = http.createServer((req, res) => {
    requestedPath = req.url || "";
    res.writeHead(status, { "content-type": "application/json" });
    res.end("[]");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  process.env.DB_SERVICE = `http://127.0.0.1:${port}/`;
  process.env.DB_KEY = TEST_KEY;
  getLogs = (await import("../src/services/dbService")).getLogsForTransactionId;
});

after(() => server.close());

test("the transaction ID stays within its path segment", async () => {
  await getLogs("a/b?c");
  assert.equal(requestedPath, "/payload/logs/a%2Fb%3Fc");
});

test("a failed call logs its status and nothing from the request", async () => {
  status = 500;
  const written: string[] = [];
  const original = process.stdout.write;
  process.stdout.write = ((chunk: unknown, ...rest: any[]) => {
    written.push(String(chunk));
    return (original as any).call(process.stdout, chunk, ...rest);
  }) as typeof process.stdout.write;
  try {
    assert.equal(await getLogs("abc"), undefined);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    process.stdout.write = original;
  }
  assert.ok(!written.join("").includes(TEST_KEY));
});
