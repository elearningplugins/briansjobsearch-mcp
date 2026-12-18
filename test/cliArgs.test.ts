import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { parseArgs, numberFlag, CliUsageError } from "../src/cli/args.js";
import { expandInputFromFlags } from "../src/cli/inputs.js";

/** Review finding 28: the CLI's argument handling, unit by unit and through the real executable. */

test("a Boolean flag never swallows the positional after it", () => {
  const { flags, positionals } = parseArgs(["--json", "numentica.com"]);
  assert.equal(flags.json, true);
  assert.deepEqual(positionals, ["numentica.com"]);
});

test("a flag's value is never also read as a positional", () => {
  const { flags, positionals } = parseArgs(["--sites", "a.com", "--freshness", "48", "b.com"]);
  assert.equal(flags.sites, "a.com");
  assert.equal(flags.freshness, "48");
  assert.deepEqual(positionals, ["b.com"]);
});

test("--key=value is accepted, and a value flag with nothing after it is an error", () => {
  assert.equal(parseArgs(["--limit=5"]).flags.limit, "5");
  assert.throws(() => parseArgs(["--roles"]), CliUsageError);
  assert.throws(() => parseArgs(["--roles", "--json"]), CliUsageError);
});

test("numeric flags are validated instead of becoming NaN", () => {
  assert.equal(numberFlag({ limit: "5" }, "limit", { min: 1, integer: true }), 5);
  assert.equal(numberFlag({}, "limit", { min: 1 }), undefined);
  assert.throws(() => numberFlag({ limit: "abc" }, "limit", { min: 1 }), /--limit/);
  assert.throws(() => numberFlag({ limit: "0" }, "limit", { min: 1 }), /--limit/);
  assert.throws(() => numberFlag({ limit: "1.5" }, "limit", { min: 1, integer: true }), /--limit/);
  assert.throws(() => numberFlag({ limit: true }, "limit", { min: 1 }), /--limit/);
});

test("expand takes companies and boards, not only URLs, and honours both remote flags", () => {
  const input = expandInputFromFlags(
    parseArgs(["--companies", "Acme,Globex", "--boards", "ashby:acme,greenhouse:globex", "--remote"]).flags,
    [],
  );
  assert.deepEqual(input.companies, ["Acme", "Globex"]);
  assert.deepEqual(input.boards, [
    { source: "ashby", token: "acme" },
    { source: "greenhouse", token: "globex" },
  ]);
  assert.equal(input.remote, true);
  assert.equal(expandInputFromFlags(parseArgs(["--companies", "A", "--no-remote"]).flags, []).remote, false);
  assert.equal(expandInputFromFlags(parseArgs(["--companies", "A"]).flags, []).remote, undefined);
});

test("expand refuses a board it cannot read and an empty request", () => {
  assert.throws(() => expandInputFromFlags(parseArgs(["--boards", "acme"]).flags, []), /source:token/);
  assert.throws(() => expandInputFromFlags(parseArgs(["--boards", "nosuch:acme"]).flags, []), /nosuch/);
  assert.throws(() => expandInputFromFlags({}, []), /--urls, --boards or --companies/);
});

const cli = fileURLToPath(new URL("../src/cli/index.js", import.meta.url));
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], {
    encoding: "utf8",
    env: { ...process.env, BJS_LEARNED_BOARDS: "off", BJS_FAMILY_MEMORY: "off", BJS_BOARD_REFRESH: "off" },
  });

test("the executable rejects a malformed number with a usage error, before any work", () => {
  const result = run("queries", "--roles", "QA Engineer", "--freshness", "soon");
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /--freshness/);
});

test("the executable reads a Boolean flag placed before a value flag", () => {
  const result = run("catalog", "--json", "--company", "Harvey");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(Array.isArray(JSON.parse(result.stdout)));
});

test("the executable's catalog miss recommends a command that exists", () => {
  const result = run("catalog", "--company", "No Such Employer Anywhere 1234");
  assert.equal(result.status, 0, result.stderr);
  const suggested = /`bjs (expand --companies[^`]*)`/.exec(result.stdout);
  assert.ok(suggested, result.stdout);
});
