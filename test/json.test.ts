import test from "node:test";
import assert from "node:assert/strict";
import { isRecord, list, num, rec, records, text } from "../src/core/json.js";

/**
 * The narrowing every ATS adapter reads its payload through. Each helper has
 * one answer for the shape it expects and one harmless default for everything
 * else, and none of them throw — which is what keeps a board with one
 * malformed posting from losing the rest.
 */

test("isRecord accepts plain objects and nothing else", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord({ a: 1 }), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord("x"), false);
  assert.equal(isRecord(undefined), false);
});

test("rec returns the object or an empty one", () => {
  const obj = { a: 1 };
  assert.equal(rec(obj), obj);
  assert.deepEqual(rec([1]), {});
  assert.deepEqual(rec(null), {});
  assert.deepEqual(rec("x"), {});
});

test("list returns the array or an empty one", () => {
  const arr = [1, 2];
  assert.equal(list(arr), arr);
  assert.deepEqual(list({ length: 2 }), []);
  assert.deepEqual(list(undefined), []);
});

test("records keeps only the object entries of an array", () => {
  assert.deepEqual(records([{ a: 1 }, null, "x", [2], { b: 2 }]), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(records({ a: 1 }), []);
});

test("text spells out scalars and turns everything else into an empty string", () => {
  assert.equal(text("hello"), "hello");
  assert.equal(text(""), "");
  assert.equal(text(42), "42");
  assert.equal(text(true), "true");
  assert.equal(text(false), "false");
  assert.equal(text(10n), "10");
  // An object was "[object Object]" under String(); that is never a title.
  assert.equal(text({ name: "Remote" }), "");
  assert.equal(text(["a"]), "");
  assert.equal(text(null), "");
  assert.equal(text(undefined), "");
});

test("num reads a finite number from a number or a numeric string", () => {
  assert.equal(num(7), 7);
  assert.equal(num(0), 0);
  assert.equal(num("7.5"), 7.5);
  assert.equal(num(" 12 "), 12);
  assert.equal(num(""), null);
  assert.equal(num("   "), null);
  assert.equal(num("abc"), null);
  assert.equal(num(NaN), null);
  assert.equal(num(Infinity), null);
  assert.equal(num("Infinity"), null);
  assert.equal(num(true), null);
  assert.equal(num(null), null);
  assert.equal(num({}), null);
});
