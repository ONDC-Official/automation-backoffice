import { test } from "node:test";
import assert from "node:assert/strict";
import { analyseValidate } from "../src/services/validationSummary/l2Analyser";

const messages = (code: string) =>
  analyseValidate(code)
    .failures.map((failure) => failure.message)
    .sort();

test("counts returned failures and ignores success", () => {
  assert.deepEqual(
    messages(`function validate(p) {
      if (!p) return { valid: false, code: 400, description: "no payload" };
      if (!p.id) { return { valid: false, code: 400, description: "no id" }; }
      return { valid: true, code: 200, description: "ok" };
    }`),
    ['"noid"', '"nopayload"']
  );
});

test("the same condition and message count once", () => {
  assert.equal(
    messages(`function validate(p) {
      if (p.a) { if (!p.id) return { valid: false, description: "no id" }; }
      else { if (!p.id) return { valid: false, description: "no id" }; }
    }`).length,
    1
  );
});

test("each call to a fail() helper is a failure", () => {
  assert.deepEqual(
    messages(`function validate(p) {
      const result = check();
      return { valid: result.valid, code: result.code, description: result.description };
      function check() {
        const fail = (description) => ({ valid: false, code: 400, description });
        if (!p) return fail("one");
        if (!p.id) return fail("two");
        return { valid: true };
      }
    }`),
    ['"one"', '"two"']
  );
});

test("follows a message returned by a local helper", () => {
  const code = `function validate(p) {
    const findError = () => {
      if (!p.a) return "a";
      if (!p.b) return "b " + p.b;
      return null;
    };
    const error = findError();
    if (error) return { valid: false, code: 400, description: error };
    return { valid: true };
  }`;
  assert.deepEqual(messages(code), ['"a"', '"b"+p.b']);
});

test("a helper that compares fields counts once for each comparison", () => {
  assert.equal(
    messages(`function validate(p, s) {
      const mismatch =
        differs("provider", p.provider, s.provider) ||
        differs("item", p.item, s.item);
      if (mismatch) return { valid: false, code: 400, description: mismatch };
      return { valid: true };
    }
    function differs(label, actual, expected) {
      if (actual !== expected) return \`\${label} does not match\`;
      return null;
    }`).length,
    2
  );
});

test("counts errors gathered in an array, directly and through a helper", () => {
  const found = messages(`function validate(p) {
    const errors = [];
    const pushError = (code, description) => { errors.push({ code, description }); };
    if (!p.items) {
      pushError(400, "items");
      return { valid: false, code: 400, description: JSON.stringify(errors) };
    }
    if (!p.city) errors.push({ code: 400, description: "city" });
    return {
      valid: errors.length === 0,
      code: errors.length === 0 ? 200 : 400,
      description: errors.length === 0 ? "ok" : JSON.stringify(errors),
    };
  }`);
  assert.equal(found.length, 2);
});

test("an array of plain data is not mistaken for errors", () => {
  assert.equal(
    messages(`function validate(p) {
      const unknown = [];
      for (const id of p.ids) if (!id) unknown.push(id);
      if (unknown.length) return { valid: false, description: \`unknown: \${unknown.join()}\` };
      return { valid: true };
    }`).length,
    1
  );
});

test("reports a result that it cannot follow", () => {
  const { incomplete } = analyseValidate(`function validate(p) {
    const result = somewhereElse(p);
    return { valid: result.valid };
  }`);
  assert.equal(incomplete, true);
});

test("never runs the code", () => {
  const code = `globalThis.wasRun = true; throw new Error("ran");`;
  assert.deepEqual(analyseValidate(code).failures, []);
  assert.equal((globalThis as any).wasRun, undefined);
});
