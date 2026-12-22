import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { assertRequiredSecrets, requireSecret } from "../src/utils/secrets";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
});

test("production refuses to start without its settings", () => {
  process.env.NODE_ENV = "production";
  delete process.env.JWT_SECRET;
  process.env.SESSION_SECRET = "set";
  assert.throws(() => assertRequiredSecrets(), /JWT_SECRET/);
  assert.throws(() => requireSecret("JWT_SECRET", "dev"), /JWT_SECRET/);
});

test("development keeps its default", () => {
  process.env.NODE_ENV = "development";
  delete process.env.JWT_SECRET;
  assert.doesNotThrow(() => assertRequiredSecrets());
  assert.equal(requireSecret("JWT_SECRET", "dev"), "dev");
});
