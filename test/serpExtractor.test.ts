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
