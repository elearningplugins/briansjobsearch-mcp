import test from "node:test";
import assert from "node:assert/strict";

import fc from "fast-check";

import type { CatalogRow } from "../src/core/catalog.js";
import { auditRenames, judgeRow, parseAuditArgs, runBoardsAudit } from "../scripts/boardsAudit.js";

const row = (token: string, name: string, industry = "", country = ""): CatalogRow => ({
  source: "zoho",
  token,
  name,
  industry,
  country,
});

test("a row nothing vouches for is wrong when its board names another company", () => {
  assert.equal(judgeRow(row("easycare", "Ennis Ford"), "EasyCare Recruiting"), "wrong");
  assert.equal(judgeRow(row("amazon", "Amazon"), "AudioTronix"), "wrong");
  assert.equal(judgeRow(row("knightfrank", "Knight Frank"), "Knight Frank MENA"), "agrees");
  assert.equal(judgeRow(row("skewahead", "Skewahead"), ""), "unnamed");
});

test("a contributed row whose token is only its name's first word is judged as the guess it came from", () => {
  // Related by the shared word, which is exactly how the guess landed on a stranger (#95).
  assert.equal(judgeRow(row("british", "British Business Bank"), "The British Schools"), "wrong");
  assert.equal(judgeRow(row("era", "ERA Paraguay"), "ERA REAL ESTATE"), "wrong");
});

test("a row the company dataset vouches for is disputed, never judged wrong, when its board names another", () => {
  assert.equal(judgeRow(row("credpal", "CredPal", "financial services"), "Crednet Technologies Limited"), "disputed");
  assert.equal(
    judgeRow(row("aertsen:in", "Aertsen Living", "", "india"), "Aertsen"),
    "related",
    "a first word is fine",
  );
});

test("one company spelled two ways is left alone", () => {
  assert.equal(judgeRow(row("aib", "Afghanistan International Bank", "banking"), "AIB"), "related");
  assert.equal(judgeRow(row("ahlibank", "Ahli Bank"), "ahlibank SAOG"), "related");
  assert.equal(judgeRow(row("angelica-residence", "Résidence Angelica", "health"), "Residence Angelica"), "agrees");
});

test("renames carry the board's own name and clear the metadata of the company the row named", () => {
  const audited = [
    { row: row("easycare", "Ennis Ford"), stated: "EasyCare Recruiting", verdict: "wrong" as const },
    {
      row: row("vets2pm", "City of Corona", "government", "united states"),
      stated: "Vets2PM",
      verdict: "disputed" as const,
    },
    { row: row("aib", "Afghanistan International Bank"), stated: "AIB", verdict: "related" as const },
  ];
  assert.deepEqual(auditRenames(audited, "wrong"), [
    { source: "zoho", token: "easycare", name: "EasyCare Recruiting" },
  ]);
  assert.deepEqual(auditRenames(audited, "disputed"), [
    { source: "zoho", token: "vets2pm", name: "Vets2PM", industry: "", country: "" },
  ]);
});

test("the audit refuses a missing or malformed argument instead of auditing nothing and succeeding", async () => {
  assert.deepEqual(parseAuditArgs([]), {
    out: undefined,
    review: undefined,
    limit: Number.POSITIVE_INFINITY,
    concurrency: 6,
  });
  assert.deepEqual(parseAuditArgs(["--limit", "40", "--concurrency", "3", "--out", "w.json"]), {
    out: "w.json",
    review: undefined,
    limit: 40,
    concurrency: 3,
  });
  for (const args of [
    ["--limit", "abc"],
    ["--limit", "0"],
    ["--limit", "-3"],
    ["--limit", "1.5"],
    ["--limit", "Infinity"],
    ["--concurrency", "NaN"],
    ["--limit"],
    ["--out", "--limit", "5"],
    ["--related"],
  ]) {
    assert.equal(typeof parseAuditArgs(args), "string", args.join(" "));
  }
  assert.equal(await runBoardsAudit(["--limit", "abc"]), 2);
  assert.equal(parseAuditArgs(["--related"]), 'unknown argument "--related"');
  assert.equal(parseAuditArgs(["--out"]), "--out needs a value");
  assert.equal(parseAuditArgs(["--limit", "1.5"]), '--limit must be a positive whole number, not "1.5"');
  assert.deepEqual(parseAuditArgs(["--out", "report--", "--review", "r.json"]), {
    out: "report--",
    review: "r.json",
    limit: Number.POSITIVE_INFINITY,
    concurrency: 6,
  });
});

test("property: --limit takes a positive whole number and nothing else", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (n) => {
      assert.equal((parseAuditArgs(["--limit", String(n)]) as { limit: number }).limit, n);
    }),
  );
  fc.assert(
    fc.property(
      fc.string({ maxLength: 12 }).filter((raw) => !/^[1-9]\d*$/.test(raw) && !raw.startsWith("--")),
      (raw) => {
        assert.equal(typeof parseAuditArgs(["--limit", raw]), "string", JSON.stringify(raw));
      },
    ),
  );
});
