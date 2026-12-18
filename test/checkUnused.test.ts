import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { knipWarnings } from "../scripts/checkUnused.js";

/** Review 0.4.7 finding 13: an unsupported rule printed a warning and the check still passed. */

test("a Knip configuration warning is reported so the check can fail on it", () => {
  const output =
    'WARNING: Ignored unknown issue type "classMembers" in rules\nUnused exports (49)\nfoo  src/a.ts:1:1\n';
  assert.deepEqual(knipWarnings(output), ['WARNING: Ignored unknown issue type "classMembers" in rules']);
  assert.deepEqual(knipWarnings("Unused exports (49)\nfoo  src/a.ts:1:1\n"), []);
});

test("the Knip configuration names only issue types Knip 6 supports", () => {
  const config = readFileSync(new URL("../../knip.jsonc", import.meta.url), "utf8");
  assert.doesNotMatch(config, /"classMembers"/);
  assert.match(config, /"treatConfigHintsAsErrors":\s*true/);
});

test("npm run check:unused goes through the wrapper that fails on warnings", () => {
  const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
    scripts: Record<string, string>;
  };
  assert.match(pkg.scripts["check:unused"]!, /checkUnused/);
});
