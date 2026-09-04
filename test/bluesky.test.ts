import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { DEFAULT_JOB_FEEDS, boardsInFeed, discoverBlueskyBoards, feedUrl } from "../src/core/bluesky.js";

function post(text: string, links: string[], createdAt = "2026-08-26T10:00:00Z") {
  return {
    post: {
      record: {
        text,
        createdAt,
        facets: links.map((uri) => ({ features: [{ $type: "app.bsky.richtext.facet#link", uri }] })),
      },
    },
  };
}

test("board links in a feed become boards, whatever the post says", () => {
  const feed = [
    post("We're hiring a QA Engineer!", ["https://job-boards.greenhouse.io/acme/jobs/1"]),
    post("Come work with us", ["https://jobs.lever.co/beta/xyz", "https://example.com/blog"]),
  ];
  assert.deepEqual(boardsInFeed({ feed } as never), [
    { source: "greenhouse", token: "acme" },
    { source: "lever", token: "beta" },
  ]);
});

test("a post with no board link contributes nothing", () => {
  // Most posts in a jobs feed are commentary, and commentary is not a board.
  assert.deepEqual(boardsInFeed({ feed: [post("hiring soon, watch this space", [])] } as never), []);
});

test("the same board posted about twice is one board", () => {
  const feed = [
    post("role one", ["https://jobs.ashbyhq.com/acme/1"]),
    post("role two", ["https://jobs.ashbyhq.com/acme/2"]),
  ];
  assert.deepEqual(boardsInFeed({ feed } as never), [{ source: "ashby", token: "acme" }]);
});

test("a link to the platform rather than a board is not a board", () => {
  assert.deepEqual(boardsInFeed({ feed: [post("we use greenhouse", ["https://www.greenhouse.io/"])] } as never), []);
});

test("a malformed feed is empty rather than fatal", () => {
  for (const payload of [{}, { feed: null }, { feed: [{}] }, { feed: [{ post: {} }] }]) {
    assert.doesNotThrow(() => boardsInFeed(payload as never));
    assert.deepEqual(boardsInFeed(payload as never), []);
  }
});

test("a feed URI is requested from the public host, encoded", () => {
  const url = feedUrl("at://did:plc:abc/app.bsky.feed.generator/jobs", null);
  assert.ok(url.startsWith("https://public.api.bsky.app/xrpc/app.bsky.feed.getFeed?"));
  assert.ok(url.includes(encodeURIComponent("at://did:plc:abc/app.bsky.feed.generator/jobs")));
  assert.ok(feedUrl("at://x/y", "CURSOR").includes("cursor=CURSOR"));
});

test("the default feeds are the ones that were measured to carry boards", () => {
  // Chosen by reading them: five jobs feeds yielded 26 boards from 1,560 posts.
  assert.ok(DEFAULT_JOB_FEEDS.length >= 3);
  for (const uri of DEFAULT_JOB_FEEDS) assert.match(uri, /^at:\/\/did:plc:[a-z0-9]+\/app\.bsky\.feed\.generator\//);
});

test("discovery pages a feed until it runs out, and stops at its cap", async () => {
  const asked: string[] = [];
  const result = await discoverBlueskyBoards({
    feeds: ["at://did:plc:a/app.bsky.feed.generator/jobs"],
    maxPages: 3,
    fetch: async (url) => {
      asked.push(url);
      return {
        feed: [post("hiring", [`https://jobs.ashbyhq.com/board-${asked.length}/1`])],
        cursor: asked.length < 10 ? `c${asked.length}` : undefined,
      };
    },
    validate: null,
    record: () => {},
  });
  assert.equal(asked.length, 3, "the page cap holds");
  assert.equal(result.boards.length, 3);
});

test("a feed that stops offering a cursor ends there", async () => {
  let calls = 0;
  const result = await discoverBlueskyBoards({
    feeds: ["at://did:plc:a/app.bsky.feed.generator/jobs"],
    maxPages: 10,
    fetch: async () => {
      calls++;
      return { feed: [post("hiring", ["https://jobs.ashbyhq.com/acme/1"])] };
    },
    validate: null,
    record: () => {},
  });
  assert.equal(calls, 1);
  assert.equal(result.boards.length, 1);
});

test("one unreachable feed does not cost the others", async () => {
  const result = await discoverBlueskyBoards({
    feeds: ["at://did:plc:bad/app.bsky.feed.generator/x", "at://did:plc:good/app.bsky.feed.generator/y"],
    fetch: async (url) => {
      if (url.includes("bad")) throw new Error("gone");
      return { feed: [post("hiring", ["https://jobs.ashbyhq.com/acme/1"])] };
    },
    validate: null,
    record: () => {},
  });
  assert.deepEqual(result.boards, [{ source: "ashby", token: "acme" }]);
  assert.ok(result.warnings.some((w) => /gone/.test(w)));
});

test("what it finds is remembered, so a board seen once is known for good", async () => {
  const learned: Array<{ token: string }> = [];
  await discoverBlueskyBoards({
    feeds: ["at://did:plc:a/app.bsky.feed.generator/jobs"],
    fetch: async () => ({ feed: [post("hiring", ["https://jobs.ashbyhq.com/acme/1"])] }),
    validate: async (boards) => boards,
    record: (boards) => learned.push(...boards),
  });
  assert.deepEqual(learned.map((b) => b.token), ["acme"]);
});

// Bluesky used to record whatever it parsed while Hacker News probed first, so
// the same unreachable token was rejected from one source and learned from the
// other. People paste these by hand in both places.
test("a board that does not answer is neither returned nor learned", async () => {
  const learned: Array<{ token: string }> = [];
  const result = await discoverBlueskyBoards({
    feeds: ["at://did:plc:a/app.bsky.feed.generator/jobs"],
    fetch: async () => ({
      feed: [post("hiring", ["https://jobs.ashbyhq.com/acme/1", "https://jobs.ashbyhq.com/closedco/1"])],
    }),
    validate: async (boards) => boards.filter((b) => b.token === "acme"),
    record: (boards) => learned.push(...boards),
  });
  assert.deepEqual(result.boards.map((b) => b.token), ["acme"]);
  assert.deepEqual(learned.map((b) => b.token), ["acme"]);
  assert.equal(result.meta.candidates, 2);
  assert.equal(result.meta.rejected, 1);
  assert.match(result.warnings.join(" "), /did not answer/);
});

// Skipping the check is allowed, but then nothing may be written down: an
// unverified board costs a request on every sweep for ever.
test("with validation skipped, nothing is learned", async () => {
  const learned: Array<{ token: string }> = [];
  const result = await discoverBlueskyBoards({
    feeds: ["at://did:plc:a/app.bsky.feed.generator/jobs"],
    fetch: async () => ({ feed: [post("hiring", ["https://jobs.ashbyhq.com/acme/1"])] }),
    validate: null,
    record: (boards) => learned.push(...boards),
  });
  assert.equal(result.boards.length, 1);
  assert.deepEqual(learned, []);
});

test("property: every board returned came from a link in the feed", () => {
  fc.assert(
    fc.property(fc.array(fc.webUrl(), { maxLength: 12 }), (links) => {
      const boards = boardsInFeed({ feed: [post("hiring", links)] } as never);
      for (const board of boards) {
        assert.ok(links.some((link) => link.includes(board.token)), "no board is invented");
      }
    }),
  );
});
