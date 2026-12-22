import test from "node:test";
import assert from "node:assert/strict";

import { htmlText } from "../src/core/entities.js";
import { boardFromUrl } from "../src/core/expandBoards.js";
import { locationJudge, parseLocation, searchPlaces } from "../src/core/location.js";
import { companyFromAtsUrl } from "../src/enrich/page.js";
import { parseBraveResults } from "../src/providers/brave.js";

/** CodeQL's first scan: host checks that accept look-alike domains, markup stripped or decoded twice, and location patterns slow on long runs of spaces. */

test("a look-alike domain is not read as the platform it ends with", () => {
  assert.equal(boardFromUrl("https://notgreenhouse.io/acme"), null);
  assert.equal(boardFromUrl("https://evilashbyhq.com/acme"), null);
  assert.equal(boardFromUrl("https://fakemyworkdayjobs.com/en-US/careers/job/x"), null);
  assert.equal(boardFromUrl("https://notultipro.com/ACME/JobBoard/0f8fad5b-d9cb-469f-a165-70867728950e"), null);
  assert.deepEqual(boardFromUrl("https://boards.greenhouse.io/acme"), { source: "greenhouse", token: "acme" });
  assert.equal(boardFromUrl("https://jobs.ashbyhq.com/acme")?.source, "ashby");
  assert.equal(companyFromAtsUrl("https://evilapplytojob.com/apply/x"), null);
  assert.equal(companyFromAtsUrl("https://acme.applytojob.com/apply/x"), "Acme");
});

test("search results are decoded once, and markup nested to survive one pass is still removed", () => {
  const brave = parseBraveResults(
    '<div data-pos="1"><a href="https://jobs.lever.co/acme/1"><div class="search-snippet-title">Ship &amp;lt;fast&amp;gt; <b>now</b></div></a></div>',
    "brave",
  );
  assert.equal(brave[0]?.title, "Ship &lt;fast&gt; now");
  assert.equal(htmlText("QA &amp;amp; Test<b>"), "QA &amp; Test");
  for (const nested of ["<scr<script>ipt>alert(1)", "<<b>script>x", "a<<>>b"]) {
    assert.ok(!htmlText(nested).includes("<"), htmlText(nested));
  }
  assert.equal(htmlText("<strong>Senior</strong>&nbsp;QA &mdash; Remote"), "Senior QA \u2014 Remote");
  // Only Brave's own pages are skipped, not a posting whose URL merely mentions it.
  const mention = parseBraveResults(
    '<div data-pos="1"><a href="https://jobs.lever.co/acme/1?ref=search.brave.com"><div class="search-snippet-title">QA</div></a></div>',
    "brave",
  );
  assert.equal(mention.length, 1);
});

test("a location made of a long run of spaces is read quickly", () => {
  const spaces = " ".repeat(20_000);
  const started = performance.now();
  parseLocation(`a${spaces}!`);
  parseLocation(`a${spaces},x`);
  parseLocation(`a${spaces}x`);
  searchPlaces(`a${spaces}x`);
  locationJudge(`a${spaces}x`);
  const took = Math.round(performance.now() - started);
  assert.ok(took < 300, `${took} ms`);
  // The patterns still read what they read before.
  for (const [raw, display] of [
    ["Austin, TX; Toronto, Canada", "Austin, TX, United States · Toronto, Canada"],
    ["Austin, TX or Toronto, Canada", "Austin, TX, United States · Toronto, Canada"],
    ["Portland, OR", "Portland, OR, United States"],
    ["Salem OR 97301", "Salem · 97301"],
    ["Kyiv Office", "Kyiv, Ukraine"],
    ["Remote - Berlin", "Berlin, Germany"],
    ["Berlin / Remote", "Berlin, Germany"],
    ["Austin, TX,", "Austin, TX, United States"],
  ] as const) {
    assert.equal(parseLocation(raw).display, display, raw);
  }
  assert.deepEqual(
    searchPlaces("United States or Canada").map((place) => place.text),
    ["United States", "Canada"],
  );
});
