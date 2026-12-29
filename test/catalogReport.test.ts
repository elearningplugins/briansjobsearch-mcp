import test from "node:test";
import assert from "node:assert/strict";

import type { CatalogRow } from "../src/core/catalog.js";
import { CATALOG_CHANGE_MARKER, contributionReport, renderCatalogChange } from "../src/core/catalogReport.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

function row(source: string, token: string, name = "", industry = ""): CatalogRow {
  return { source: source as CatalogRow["source"], token, name, industry, country: "" };
}

const SHIPPED: CatalogRow[] = [
  row("ashby", "second-nature", "Second Nature", "computer software"),
  row("workday", "gsk.wd5/GSKCareers", "GSK", "pharmaceuticals"),
  row("workday", "pnc.wd5/External", "PNC", "banking"),
];

// The contribution a person files as an issue

test("a contribution report lists the boards, grouped by platform", () => {
  const report = contributionReport(
    [
      { source: "workday", token: "wellcome.wd3/Wellcome", name: "Wellcome" },
      { source: "workday", token: "bilh.wd1/External", name: "Beth Israel Lahey Health" },
      { source: "ashby", token: "bjs-fixture-alpha", name: "Fixture Alpha" },
    ],
    { catalogVersion: "v1", shipped: SHIPPED, resolve: boardFromUrl },
  )!;
  assert.equal(report.title, "Boards: 3 found that v1 does not have");
  assert.ok(report.body.startsWith(CATALOG_CHANGE_MARKER), "the marker is how the issue gets its label");
  assert.match(report.body, /workday \(2\)/);
  assert.match(report.body, /ashby \(1\)/);
  assert.match(report.body, /wellcome\.wd3\/Wellcome/);
  assert.match(report.body, /\| workday \| 2 \| 2 \| 0 \| 4 \|/, "before, added, removed, if merged");
  // Machine-readable too, so a maintainer can merge it without retyping.
  assert.match(report.body, /```json/);
  assert.ok(report.body.includes('"token": "bjs-fixture-alpha"'));
  assert.match(report.body, /npm run catalog:promote -- boards\.json/);
});

test("a report says where the boards came from and what it is not claiming", () => {
  const report = contributionReport([{ source: "ashby", token: "bjs-fixture-alpha", name: "Fixture Alpha" }], {
    catalogVersion: "v1",
    shipped: SHIPPED,
    resolve: boardFromUrl,
  })!;
  // The boundary has to survive the trip: these are boards, not postings.
  assert.match(report.body, /nothing about any posting/);
  assert.equal(/salary|posted_at|apply_url/i.test(report.body), false);
});

test("nothing to contribute produces no report rather than an empty one", () => {
  assert.equal(contributionReport([], { catalogVersion: "v1", shipped: SHIPPED, resolve: boardFromUrl }), null);
});

test("a contribution sets apart what would not ship, and keeps it out of boards.json", () => {
  const report = contributionReport(
    [
      { source: "ashby", token: "bjs-fixture-alpha", name: "Fixture Alpha" },
      // Excluded for everyone: an aggregator re-posting other employers' jobs.
      { source: "lever", token: "jobgether", name: "Jobgether" },
      // A token that makes a URL naming some other board.
      { source: "lever", token: "acme/jobs", name: "Acme" },
    ],
    { catalogVersion: "v1", shipped: SHIPPED, resolve: boardFromUrl },
  )!;
  assert.equal(report.title, "Boards: 3 found that v1 does not have", "the title counts what was offered");
  assert.match(report.body, /1 across 1 platform\(s\) pass the checks/);
  assert.match(report.body, /\*\*Excluded:\*\* 1 board/);
  assert.match(report.body, /Refused by the gate \(1\)/);
  const json = report.body.slice(report.body.indexOf("```json"));
  assert.equal(json.includes("jobgether"), false);
  assert.equal(json.includes("acme/jobs"), false);
});

// The refresh the weekly workflow opens as a pull request

test("a refresh that moves GoHire boards to their full addresses says so, apart from adds and removals", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [],
    readdressed: 812,
  });
  assert.equal(report.title, "Boards: refresh readdresses 812 GoHire");
  assert.match(
    report.body,
    /\*\*GoHire addresses:\*\* 812 board\(s\) now stored under the address their code redirected to/,
  );
});

test("an additive refresh says so, with counts per platform and per source", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [row("workday", "bilh.wd1/External", "Beth Israel Lahey Health"), row("greenhouse", "qdrant", "Qdrant")],
    origins: [
      { label: "kalil0321/ats-scrapers (MIT)", listed: 70_000, boards: 1 },
      { label: "colophon-group/jobseek boards.csv (MIT)", listed: 7_000, boards: 1 },
      { label: "a registry that added nothing", listed: 12, boards: 0 },
    ],
    bytes: { before: 2_410_000, after: 2_420_000 },
  });
  assert.equal(report.title, "Boards: refresh adds 2");
  assert.match(
    report.body,
    /Adds \*\*2\*\* board\(s\) across 2 platform\(s\): the shipped list \(v1\) goes from 3 to 5/,
  );
  assert.match(report.body, /\| kalil0321\/ats-scrapers \(MIT\) \| 70,000 \| 1 \|/);
  assert.match(report.body, /\| a registry that added nothing \| 12 \| 0 \|/, "a source that ran is shown");
  assert.match(report.body, /\| workday \| 2 \| 1 \| 0 \| 3 \|/);
  assert.match(report.body, /\| \*\*Total\*\* \| \*\*3\*\* \| \*\*2\*\* \| \*\*0\*\* \| \*\*5\*\* \|/);
  assert.match(report.body, /Additive\. No existing row changes\./);
  assert.match(report.body, /2\.41 MB → 2\.42 MB gzipped \(\+10 KB\)/);
  assert.match(report.body, /2 new board\(s\) have no industry or country/);
  assert.equal(report.body.includes("```json"), false, "the diff is the payload; a refresh carries no JSON");
});

test("a refresh that renames or removes rows says it changes existing rows", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [],
    removed: [{ row: SHIPPED[2]!, reason: "token does not address any board" }],
    renamed: [{ row: row("ashby", "second-nature", "Second Nature Inc"), from: "second-nature" }],
  });
  assert.equal(report.title, "Boards: refresh removes 1, renames 1");
  assert.match(report.body, /It changes existing rows: removes 1, renames 1/);
  assert.match(report.body, /Renamed \(1\)/);
  assert.match(report.body, /second-nature → Second Nature Inc/);
  assert.match(report.body, /Removed \(1\)/);
  assert.match(
    report.body,
    /`workday:pnc\.wd5\/External` — PNC: token does not address any board/,
    "a removal says why",
  );
  assert.match(report.body, /Spot-checked the renamed rows/);
  // The text on how a shipped row can change must agree with the report's Removed list.
  assert.match(report.body, /removes one only when the structural gate finds its token no longer addresses a board/);
  assert.match(report.body, /Removed rows leave every sweep and lookup/);
  assert.match(report.body, /Agreed with the reason given for each removed row/);
  const rebuilt = renderCatalogChange({
    kind: "refresh",
    baseline: "dataset",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [],
    removed: [{ row: SHIPPED[2]! }],
  });
  assert.match(rebuilt.body, /rebuilt every row from the dataset/);
  assert.equal(rebuilt.body.includes("only when the structural gate"), false, "a dataset export can drop any row");
});

test("a refresh with nothing new says so", () => {
  const report = renderCatalogChange({ kind: "refresh", catalogVersion: "v1", before: SHIPPED, added: [] });
  assert.equal(report.title, "Boards: refresh changes nothing");
  assert.match(report.body, /No changes/);
  assert.equal(report.body.includes("## Boards"), false);
});

test("a parent company's name on a subsidiary's board is pointed out", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [
      row("workable", "in-space", "BAE Systems"),
      row("workday", "viterra.wd3/External-CAN", "Bunge"),
      // Initials, a word, and a token that is only an ID all count as fitting.
      row("workday", "bilh.wd1/External", "Beth Israel Lahey Health"),
      row("dayforce", "asburyauto", "Asbury Automotive Group"),
      row("paylocity", "6aea33a3-f72a-4f46-a5be-d306bc3a68d8", "Boyd Gaming"),
    ],
  });
  const question = report.body.slice(report.body.indexOf("2. **Do the names"), report.body.indexOf("3. **"));
  assert.match(question, /New boards \(2\)/);
  assert.match(question, /`workable:in-space` — BAE Systems/);
  assert.match(question, /`workday:viterra\.wd3\/External-CAN` — Bunge/);
  assert.equal(/bilh|asburyauto|6aea33a3/.test(question), false);
});

test("a renamed row is checked for a name that fits its token, and counted apart from new boards", () => {
  // A rename writes a name too; checking only new boards left renamed misfits out of question 2.
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [row("greenhouse", "qdrant", "Qdrant")],
    renamed: [
      { row: row("workable", "in-space", "BAE Systems"), from: "bae-systems" },
      { row: row("ashby", "second-nature", "Second Nature"), from: "second-nature" },
    ],
  });
  const question = report.body.slice(report.body.indexOf("2. **Do the names"), report.body.indexOf("3. **"));
  assert.equal(question.includes("New boards"), false, "no new board is a misfit, so that group is not listed");
  assert.match(question, /Renamed rows \(1\):\*\*\n {5}- `workable:in-space` — BAE Systems/);
  assert.match(
    report.body,
    /of the new boards, 0 have no name, 0 look like a slug and 0 share nothing with their token; of the renamed rows, 0 have no name, 0 look like a slug and 1 share nothing/,
  );
});

test("names written as registry slugs are counted", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [
      row("greenhouse", "arqitlimited", "arqit"),
      row("dayforce", "caciltd", "caci-international"),
      row("ashby", "x", ""),
    ],
  });
  assert.match(report.body, /\*\*Names:\*\* of the new boards, 1 have no name, 1 look like a slug/);
});

test("attribution the shipped file loses is called out", () => {
  const kept = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [],
    attribution: { before: "a; promoted contributions (77)", after: "a; promoted contributions (77); b" },
  });
  assert.match(kept.body, /keeps all 2 earlier entries; adds `b`/);
  const lost = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [],
    attribution: { before: "a; promoted contributions (77)", after: "a" },
  });
  assert.match(lost.body, /\*\*drops\*\* `promoted contributions \(77\)`/);
});

test("names from a registry cannot mention anyone or break the layout", () => {
  const report = renderCatalogChange({
    kind: "refresh",
    catalogVersion: "v1",
    before: SHIPPED,
    added: [row("greenhouse", "octo", "@octocat | <img src=x> **Octo**")],
  });
  assert.equal(report.body.includes("@octocat"), false, "an @-mention would notify a stranger");
  assert.equal(report.body.includes("<img"), false);
  assert.match(report.body, /\\\| &lt;img src=x&gt; \\\*\\\*Octo\\\*\\\*/);
});

test("a body stays under GitHub's limit however many boards there are", () => {
  const many = Array.from({ length: 5_000 }, (_, i) =>
    row(i % 2 ? "greenhouse" : "ashby", `company-number-${i}`, `Company Number ${i}`),
  );
  const refresh = renderCatalogChange({ kind: "refresh", catalogVersion: "v1", before: SHIPPED, added: many });
  assert.ok(refresh.body.length <= 65_536, `refresh body is ${refresh.body.length} characters`);
  assert.match(refresh.body, /…and \d[\d,]* more/);

  const contribution = contributionReport(many, { catalogVersion: "v1", shipped: SHIPPED, resolve: boardFromUrl })!;
  assert.ok(contribution.body.length <= 65_536, `contribution body is ${contribution.body.length} characters`);
  assert.equal(contribution.body.includes("```json"), false, "boards.json that cannot fit is left out whole");
  assert.match(contribution.body, /Attach the file `bjs catalog --export-learned` writes/);
});
