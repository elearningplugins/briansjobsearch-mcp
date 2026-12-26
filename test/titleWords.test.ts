import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { TITLE_WORDS } from "../src/core/titleWords.js";

/** Socket scored 0.5.1 lower after the word list shipped as one 85,000-character line, which scanners read as obfuscated code. */
test("the title word list ships one word per line", () => {
  const source = readFileSync(resolve(process.cwd(), "src/core/titleWords.ts"), "utf8");
  const longest = Math.max(...source.split("\n").map((line) => line.length));
  assert.ok(longest <= 300, `longest line is ${longest} characters`);
});

test("the title word list holds only lower-case words of five letters or more", () => {
  assert.ok(TITLE_WORDS.size > 9_000, String(TITLE_WORDS.size));
  for (const word of TITLE_WORDS) assert.match(word, /^[a-z]{5,}$/);
  assert.ok(TITLE_WORDS.has("zookeeper") && TITLE_WORDS.has("abalone"));
});
