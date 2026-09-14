import test from "node:test";
import assert from "node:assert/strict";

import { extractorFor, SERP_EXTRACTOR } from "../src/providers/serpExtractor.js";

test("the extractor is specialised per engine", () => {
  assert.match(extractorFor("google"), /const engineId = "google"/);
  assert.match(extractorFor("bing"), /const engineId = "bing"/);
  assert.doesNotMatch(extractorFor("google"), /__ENGINE__/);
});

test("the template keeps the placeholder until it is specialised", () => {
  assert.match(SERP_EXTRACTOR, /__ENGINE__/);
});

test("it carries the challenge and consent detection it was adapted from", () => {
  const source = extractorFor("google");
  assert.match(source, /our systems have detected unusual traffic/);
  assert.match(source, /consent\.google\.com/);
  assert.match(source, /\/sorry\//);
});

test("it resolves Google's /url redirect wrapper", () => {
  assert.match(extractorFor("google"), /url\.pathname === "\/url"/);
});

test("it refuses to report a zero unless no organic link was found", () => {
  assert.match(extractorFor("google"), /organicCount === 0 && \(zeroPhrases/);
});

test("an unreadable SERP is an error, never an empty result set", () => {
  const source = extractorFor("google");
  assert.match(source, /status: "error"/);
  assert.match(source, /no organic-result DOM could be identified/);
});

/**
 * The tests above assert on the extractor's *source text*, which is how the
 * /goto regression survived: every one of them still passed while the
 * extractor returned zero results from a perfectly good SERP. These run it.
 *
 * The DOM is a hand-built stand-in rather than jsdom — the extractor touches a
 * small, known surface, and a fake keeps the failure legible.
 */
function runExtractor(engine: string, dom: Record<string, unknown>) {
  const el = (node: any): any => ({
    ...node,
    attributes: node.attributes ?? [],
    querySelector: (s: string) => (node.find ? node.find(s) : null),
    querySelectorAll: () => [],
    closest: (s: string) => (node.closestFor ? node.closestFor(s) : null),
  });
  void el;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the extractor is browser source shipped as a string, so the test must evaluate it
  const fn = new Function("document", "location", `return (${extractorFor(engine)});`);
  return fn(dom.document, dom.location);
}

/** One organic Google result, in the post-2026 shape: opaque href, real cite. */
function googleDom(cite: string, href = "/goto?url=CAESoQEB6zswFfRdrJc") {
  const h3 = { innerText: "Quality Assurance Software Engineer", tagName: "H3" };
  const citeEl = { innerText: cite, tagName: "CITE" };
  const anchor: any = {
    href: "https://www.google.com" + href,
    innerText: h3.innerText,
    querySelector: (s: string) => (/h3|h2/.test(s) ? h3 : null),
    closest: () => null,
  };
  const container: any = {
    innerText: h3.innerText + " Some snippet text.",
    querySelector: (s: string) => (s === "cite" ? citeEl : null),
  };
  anchor.closest = (s: string) => (s.includes("data-testid") ? container : null);
  anchor.parentElement = container;
  const document = {
    location: { hostname: "www.google.com", pathname: "/search" },
    title: "test - Google Search",
    body: { innerText: "Search Results", querySelectorAll: () => [] },
    querySelector: () => null,
    querySelectorAll: (s: string) => (s.includes("h3") ? [anchor] : []),
  };
  return {
    document,
    location: { hostname: "www.google.com", pathname: "/search", href: "https://www.google.com/search" },
  };
}

test("a Google result whose href is an opaque /goto redirect is still returned", () => {
  const out = runExtractor("google", googleDom("https://job-boards.greenhouse.io › wedgewoodpharmacy › jobs"));
  assert.equal(out.status, "ok");
  assert.equal(out.results.length, 1);
  // Host and leading path are what board discovery needs; that must survive.
  assert.match(out.results[0].url, /^https:\/\/job-boards\.greenhouse\.io\/wedgewoodpharmacy/);
});

test("a truncated cite drops the elided segment rather than inventing it", () => {
  const out = runExtractor("google", googleDom("https://www.linkedin.com › jobs › view › mid-market-im..."));
  assert.equal(out.status, "ok");
  // "mid-market-im..." is a prefix, not a path segment. Keeping it would
  // fabricate a URL that does not exist.
  assert.equal(out.results[0].url, "https://www.linkedin.com/jobs/view");
});

test("no cite and an unusable href yields an error, not a silent empty SERP", () => {
  const dom = googleDom("");
  const out = runExtractor("google", dom);
  assert.equal(out.status, "error");
});
