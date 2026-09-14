import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { ATS_QUERIES, boardsInComments, discoverHackerNewsBoards, unescapeComment } from "../src/core/hackerNews.js";

const comment = (text: string, created = "2026-08-26T00:00:00.000Z") => ({ comment_text: text, created_at: created });

test("Hacker News escapes its slashes, and a URL is not a URL until they are back", () => {
  // The bug this exists to prevent: matching URLs before unescaping found
  // 1,228 comments and zero boards.
  assert.equal(
    unescapeComment("see https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;acme"),
    "see https://jobs.ashbyhq.com/acme",
  );
  assert.equal(unescapeComment("<i>a</i> &amp; b"), " a  & b");
  assert.equal(unescapeComment(undefined), "");
});

test("board links in comments become boards", () => {
  const boards = boardsInComments([
    comment("We're hiring! https:&#x2F;&#x2F;job-boards.greenhouse.io&#x2F;acme"),
    comment("and https:&#x2F;&#x2F;jobs.lever.co&#x2F;beta&#x2F;role"),
  ]);
  assert.deepEqual(boards, [
    { source: "greenhouse", token: "acme" },
    { source: "lever", token: "beta" },
  ]);
});

test("a link to a platform's own pages is not a company board", () => {
  // Measured: `jobs.ashbyhq.com/blog` and `/careers` both turned up, and both
  // are Ashby writing about itself.
  const boards = boardsInComments([
    comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;blog"),
    comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;careers"),
    comment("https:&#x2F;&#x2F;www.greenhouse.io&#x2F;pricing"),
  ]);
  assert.deepEqual(boards, []);
});

test("the same board named in ten comments is one board", () => {
  const boards = boardsInComments(
    Array.from({ length: 10 }, () => comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;acme&#x2F;1")),
  );
  assert.equal(boards.length, 1);
});

test("a comment with no link contributes nothing", () => {
  assert.deepEqual(boardsInComments([comment("we are hiring, email me")]), []);
});

test("a malformed response is empty rather than fatal", () => {
  for (const payload of [undefined, null, [], [{}], [{ comment_text: null }]]) {
    assert.doesNotThrow(() => boardsInComments(payload as never));
  }
});

test("one query per ATS domain, because the search is for the link not the words", () => {
  // "hiring" finds opinions about hiring; "ashbyhq.com" finds boards.
  assert.ok(ATS_QUERIES.length >= 10);
  for (const query of ATS_QUERIES) assert.match(query, /\./, `${query} should be a domain`);
});

test("a board is only learned once it has answered", async () => {
  // A quarter of the links people paste do not resolve to a live board, and a
  // board that answers nothing is worse than an absent one: it looks like
  // coverage and costs a request every sweep for ever.
  const learned: string[] = [];
  const result = await discoverHackerNewsBoards({
    queries: ["ashbyhq.com"],
    fetch: async () => [
      comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;live"),
      comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;dead"),
    ],
    validate: async (boards) => boards.filter((b) => b.token === "live"),
    record: (boards) => learned.push(...boards.map((b) => b.token)),
  });
  assert.deepEqual(learned, ["live"]);
  assert.deepEqual(
    result.boards.map((b) => b.token),
    ["live"],
  );
  assert.equal(result.meta.rejected, 1);
});

test("validation can be turned off, and then nothing is learned unchecked", async () => {
  const learned: string[] = [];
  const result = await discoverHackerNewsBoards({
    queries: ["ashbyhq.com"],
    validate: null,
    fetch: async () => [comment("https:&#x2F;&#x2F;jobs.ashbyhq.com&#x2F;unchecked")],
    record: (boards) => learned.push(...boards.map((b) => b.token)),
  });
  assert.deepEqual(
    result.boards.map((b) => b.token),
    ["unchecked"],
  );
  assert.deepEqual(learned, [], "unvalidated boards are returned but never written down");
});

test("one failed query does not lose the others", async () => {
  const result = await discoverHackerNewsBoards({
    queries: ["ashbyhq.com", "lever.co"],
    fetch: async (query) => {
      if (query.includes("ashby")) throw new Error("rate limited");
      return [comment("https:&#x2F;&#x2F;jobs.lever.co&#x2F;acme&#x2F;1")];
    },
    validate: async (boards) => boards,
    record: () => {},
  });
  assert.deepEqual(
    result.boards.map((b) => b.token),
    ["acme"],
  );
  assert.ok(result.warnings.some((w) => /rate limited/.test(w)));
});

test("property: every board came from a link in a comment", () => {
  fc.assert(
    fc.property(fc.array(fc.webUrl(), { maxLength: 10 }), (urls) => {
      const boards = boardsInComments([comment(urls.join(" "))]);
      for (const board of boards) {
        assert.ok(urls.some((url) => url.includes(board.token)));
      }
    }),
  );
});
