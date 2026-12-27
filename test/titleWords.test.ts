import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { TITLE_WORDS } from "../src/core/titleWords.js";

/** The word list shipped as one 85,000-character line in 0.5.1, which scanners can read as obfuscated code and may be why Socket's score fell; the built file is what ships, so it is checked. */
test("the title word list ships one word per line", () => {
  for (const file of ["src/core/titleWords.ts", "dist/src/core/titleWords.js"]) {
    const text = readFileSync(resolve(process.cwd(), file), "utf8");
    const longest = Math.max(...text.split("\n").map((line) => line.length));
    assert.ok(longest <= 300, `${file}: longest line is ${longest} characters`);
  }
});

test("the title word list holds only lower-case words of five letters or more", () => {
  assert.ok(TITLE_WORDS.size > 9_000, String(TITLE_WORDS.size));
  for (const word of TITLE_WORDS) assert.match(word, /^[a-z]{5,}$/);
  assert.ok(TITLE_WORDS.has("zookeeper") && TITLE_WORDS.has("abalone"));
});
