import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { boardFromUrl, companyFromToken, titleMatches, parseWorkdayPostedOn } from "../src/core/expandBoards.js";
import { extractSalary } from "../src/enrich/salary.js";
import { normalizeUrl, fuzzyKey } from "../src/core/normalize.js";
import { countInWindow, pickWindow, windowLabel, WINDOW_ORDER } from "../src/report/html.js";
import { dedupe } from "../src/core/dedupe.js";
import { filterFreshness } from "../src/core/freshness.js";
import type { Job } from "../src/core/types.js";

const NOW = Date.parse("2026-08-24T12:00:00Z");

/** Any string, including the shapes that break naive parsers. */
const anyText = fc.oneof(
  fc.string(),
  fc.constantFrom("__proto__", "constructor", "toString", "", " ", "\n\t"),
  fc.string({ unit: "binary" }),
);

test("property: extractSalary never throws, and only ever returns text it was given", () => {
  fc.assert(
    fc.property(anyText, (text) => {
      const out = extractSalary(text);
      assert.equal(typeof out, "string");
      // It must quote the source, never synthesise a figure.
      if (out) assert.ok(text.replace(/\s+/g, " ").includes(out));
    }),
  );
});

test("property: a salary is only reported when the text contains a digit and a currency", () => {
  fc.assert(
    fc.property(anyText, (text) => {
      const out = extractSalary(text);
      if (!out) return;
      assert.match(out, /\d/);
      assert.match(out, /[$€£]|USD|CAD|AUD|GBP|EUR/i);
    }),
  );
});

test("property: normalizeUrl is idempotent", () => {
  fc.assert(
    fc.property(fc.webUrl({ withQueryParameters: true, withFragments: true }), (url) => {
      const once = normalizeUrl(url);
      assert.equal(normalizeUrl(once), once);
    }),
  );
});

test("property: dedupe conserves — output is a subset, with no duplicate ids", () => {
  const jobArb = fc.record({
    company: fc.constantFrom("Acme", "Globex", ""),
    title: fc.constantFrom("Product Manager", "Data Engineer", ""),
    n: fc.integer({ min: 0, max: 5 }),
  });

  fc.assert(
    fc.property(fc.array(jobArb, { maxLength: 30 }), (raw) => {
      const jobs: Job[] = raw.map((r, i) => ({
        id: String(i),
        title: r.title,
        company: r.company,
        location: "",
        remote: false,
        posted_at: null,
        freshness_confidence: "low",
        source: "greenhouse",
        apply_url: `https://job-boards.greenhouse.io/acme/jobs/${r.n}`,
        snippet: "",
        salary: null,
      }));
      const out = dedupe(jobs);

      assert.ok(out.length <= jobs.length);
      // Every survivor came from the input; none was invented.
      for (const job of out) assert.ok(jobs.some((j) => j.id === job.id));
      assert.equal(new Set(out.map((j) => j.apply_url)).size, out.length);
    }),
  );
});

test("property: freshness partitions the input — nothing lost, nothing duplicated", () => {
  fc.assert(
    fc.property(
      fc.array(fc.option(fc.integer({ min: -100, max: 5000 }), { nil: null }), { maxLength: 40 }),
      fc.integer({ min: 1, max: 8760 }),
      (ages, windowHours) => {
        const jobs: Job[] = ages.map((h, i) => ({
          id: String(i),
          title: "T",
          company: "C",
          location: "",
          remote: false,
          posted_at: h === null ? null : new Date(NOW - h * 3600_000).toISOString(),
          freshness_confidence: "high",
          source: "greenhouse",
          apply_url: `https://x.test/${i}`,
          snippet: "",
          salary: null,
        }));
        const { kept, droppedStale } = filterFreshness(jobs, windowHours, NOW);
        assert.equal(kept.length + droppedStale.length, jobs.length);
        // Anything dropped really is outside the window.
        for (const job of droppedStale) {
          assert.ok((NOW - Date.parse(job.posted_at!)) / 3600_000 > windowHours);
        }
      },
    ),
  );
});

test("property: window counts are monotonic as the window widens", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 10_000 }), { maxLength: 40 }), (ages) => {
      const jobs: Job[] = ages.map((h, i) => ({
        id: String(i),
        title: "T",
        company: "C",
        location: "",
        remote: false,
        posted_at: new Date(NOW - h * 3600_000).toISOString(),
        freshness_confidence: "high",
        source: "greenhouse",
        apply_url: `https://x.test/${i}`,
        snippet: "",
        salary: null,
      }));
      const widening = ["1", "4", "8", "12", "24", "48", "72", "168", "720"] as const;
      let previous = 0;
      for (const w of widening) {
        const n = countInWindow(jobs, w, NOW);
        assert.ok(n >= previous, `${w} counted ${n} after ${previous}`);
        previous = n;
      }
      // "All" can never be smaller than any bounded window.
      assert.ok(countInWindow(jobs, "all", NOW) >= previous);
    }),
  );
});

test("property: the chosen window always contains something, when anything is datable", () => {
  fc.assert(
    fc.property(fc.array(fc.integer({ min: 0, max: 100_000 }), { minLength: 1, maxLength: 20 }), (ages) => {
      const jobs: Job[] = ages.map((h, i) => ({
        id: String(i),
        title: "T",
        company: "C",
        location: "",
        remote: false,
        posted_at: new Date(NOW - h * 3600_000).toISOString(),
        freshness_confidence: "high",
        source: "greenhouse",
        apply_url: `https://x.test/${i}`,
        snippet: "",
        salary: null,
      }));
      const chosen = pickWindow(jobs, NOW);
      assert.ok(countInWindow(jobs, chosen, NOW) > 0, `picked empty window ${chosen}`);
    }),
  );
});

test("property: every offered window has a label", () => {
  for (const w of WINDOW_ORDER) assert.ok(windowLabel(w).length > 0);
});

test("property: boardFromUrl never throws and only claims supported sources", () => {
  const supported = new Set([
    "greenhouse",
    "lever",
    "ashby",
    "smartrecruiters",
    "breezy",
    "workday",
    "rippling",
    "paylocity",
    "join",
    "ultipro",
    "personio",
    "jobvite",
    "adp",
  ]);
  fc.assert(
    fc.property(fc.oneof(fc.webUrl(), anyText), (url) => {
      const ref = boardFromUrl(url);
      if (ref === null) return;
      assert.ok(supported.has(ref.source), `unexpected source ${ref.source}`);
      assert.ok(ref.token.length > 0);
    }),
  );
});

test("property: companyFromToken is total and never introduces separators", () => {
  fc.assert(
    fc.property(anyText, (token) => {
      const out = companyFromToken(token);
      assert.equal(typeof out, "string");
      assert.doesNotMatch(out, /[-_]/);
    }),
  );
});

test("property: titleMatches is reflexive, and an empty filter matches everything", () => {
  fc.assert(
    fc.property(fc.string({ minLength: 1 }), (title) => {
      assert.equal(titleMatches(title, []), true);
      // A title always contains its own words.
      if (/\w/.test(title)) assert.equal(titleMatches(title, [title]), true);
    }),
  );
});

test("property: fuzzyKey ignores word order", () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom("senior", "product", "manager", "growth"), { minLength: 2, maxLength: 4 }),
      (words) => {
        const forward = fuzzyKey("Acme", words.join(" "));
        const reversed = fuzzyKey("Acme", [...words].reverse().join(" "));
        assert.equal(forward, reversed);
      },
    ),
  );
});

test("property: Workday's prose dates are never in the future, and vague ones are refused", () => {
  fc.assert(
    fc.property(fc.integer({ min: 0, max: 400 }), (days) => {
      const iso = parseWorkdayPostedOn(`Posted ${days} Days Ago`, NOW);
      if (iso === null) return;
      const stamp = Date.parse(iso);
      assert.ok(stamp <= NOW, "a posting cannot be dated in the future");
      assert.ok(NOW - stamp <= (days + 1) * 86_400_000);
    }),
  );
  // An open-ended bucket is not a date.
  assert.equal(parseWorkdayPostedOn("Posted 30+ Days Ago", NOW), null);
});
