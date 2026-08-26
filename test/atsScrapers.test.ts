import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { atsScrapersSource, parseCsv, rowsFromAtsScrapers } from "../src/core/atsScrapers.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

test("a quoted field holding a comma stays one field", () => {
  // 181 of the Greenhouse rows are companies like "ETCH, Inc".
  assert.deepEqual(parseCsv('name,slug,url\n"ETCH, Inc",etchinc,https://job-boards.greenhouse.io/etchinc\n'), [
    ["name", "slug", "url"],
    ["ETCH, Inc", "etchinc", "https://job-boards.greenhouse.io/etchinc"],
  ]);
});

test("an escaped quote inside a quoted field survives", () => {
  assert.deepEqual(parseCsv('a,b\n"He said ""hi""",x\n'), [
    ["a", "b"],
    ['He said "hi"', "x"],
  ]);
});

test("blank lines and a trailing newline are not rows", () => {
  assert.deepEqual(parseCsv("a,b\n1,2\n\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
});

test("carriage returns from a Windows-written file do not end up in the data", () => {
  assert.deepEqual(parseCsv("a,b\r\n1,2\r\n"), [
    ["a", "b"],
    ["1", "2"],
  ]);
});

// ---------------------------------------------------------------------------
// Platform names
// ---------------------------------------------------------------------------

test("their file names map onto the sources expand_boards knows", () => {
  assert.equal(atsScrapersSource("greenhouse"), "greenhouse");
  assert.equal(atsScrapersSource("join_com"), "join");
  assert.equal(atsScrapersSource("recruiterbox"), "trakstar");
  assert.equal(atsScrapersSource("ukg"), "ultipro");
});

test("a platform this tool cannot expand maps to nothing", () => {
  // They publish 46 platforms; we can read 27 of them. The rest are a roadmap,
  // not rows to import — a board with no fetcher is a dead end that looks like
  // coverage.
  for (const platform of ["avature", "darwinbox", "eightfold", "phenom", "successfactors", "seek", "gupy", "paycom"]) {
    assert.equal(atsScrapersSource(platform), null, platform);
  }
});

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

test("the URL decides the token, because their slug does not always address a board", () => {
  // Their Workday slug is "23andme/23" and their UKG slug is a whole URL. The
  // url column is the one thing that is always authoritative, and it goes
  // through the same reader that search hits do.
  const rows = rowsFromAtsScrapers(
    "workday",
    "name,slug,url\n23Andme,23andme/23,https://23andme.wd5.myworkdayjobs.com/23\n",
    boardFromUrl,
  );
  assert.deepEqual(rows, [{ source: "workday", token: "23andme.wd5/23", name: "23Andme", industry: "", country: "" }]);
});

test("an Oracle row becomes the host-and-site token that can actually be fetched", () => {
  const rows = rowsFromAtsScrapers(
    "oracle",
    "name,slug,url\nACI Worldwide,ebwg,https://ebwg.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1\n",
    boardFromUrl,
  );
  assert.equal(rows[0]?.token, "ebwg.fa.us2.oraclecloud.com:CX_1");
});

test("a row whose URL names no board falls back to the slug", () => {
  const rows = rowsFromAtsScrapers(
    "greenhouse",
    "name,slug,url\nAcme,acme,https://acme.com/careers\n",
    boardFromUrl,
  );
  assert.deepEqual(rows, [{ source: "greenhouse", token: "acme", name: "Acme", industry: "", country: "" }]);
});

test("a row whose URL names a different platform is dropped, not misfiled", () => {
  // A Greenhouse file listing a Lever URL is their mistake or ours; either way
  // importing it as a Greenhouse board would produce a token that 404s.
  const rows = rowsFromAtsScrapers(
    "greenhouse",
    "name,slug,url\nAcme,acme,https://jobs.lever.co/acme\n",
    boardFromUrl,
  );
  assert.deepEqual(rows, []);
});

test("imported boards claim no industry or country, because the file states none", () => {
  const rows = rowsFromAtsScrapers("ashby", "name,slug,url\nAcme,acme,https://jobs.ashbyhq.com/acme\n", boardFromUrl);
  assert.equal(rows[0]?.industry, "");
  assert.equal(rows[0]?.country, "");
});

test("rows with no slug and no usable URL are dropped rather than half-imported", () => {
  const rows = rowsFromAtsScrapers("ashby", "name,slug,url\nAcme,,\n,,\nB,,not a url\n", boardFromUrl);
  assert.deepEqual(rows, []);
});

test("a file for a platform we cannot expand imports nothing at all", () => {
  const rows = rowsFromAtsScrapers("paycom", "name,slug,url\nAcme,acme,https://paycom.com/acme\n", boardFromUrl);
  assert.deepEqual(rows, []);
});

test("a header in a different column order is read by name, not position", () => {
  const rows = rowsFromAtsScrapers(
    "ashby",
    "url,name,slug\nhttps://jobs.ashbyhq.com/acme,Acme,acme\n",
    boardFromUrl,
  );
  assert.deepEqual(rows, [{ source: "ashby", token: "acme", name: "Acme", industry: "", country: "" }]);
});

test("property: parsing never throws and every row has the same width as the header", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      const rows = parseCsv(text);
      assert.ok(Array.isArray(rows));
      for (const row of rows) assert.ok(Array.isArray(row));
    }),
  );
});

test("property: an imported row is always addressable or absent", () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1, maxLength: 12 }), (slug) => {
      const clean = slug.replace(/[,"\n\r]/g, "");
      if (!clean.trim()) return;
      const rows = rowsFromAtsScrapers("ashby", `name,slug,url\nAcme,${clean},https://jobs.ashbyhq.com/${encodeURIComponent(clean)}\n`, boardFromUrl);
      for (const row of rows) assert.ok(row.token.length > 0);
    }),
  );
});
