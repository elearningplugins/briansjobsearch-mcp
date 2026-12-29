import test from "node:test";
import assert from "node:assert/strict";

import { skippedBoardsCsv, mergeSkipped } from "../src/core/skippedBoards.js";
import { catalogSweep } from "../src/core/catalogSweep.js";
import type { CatalogRow } from "../src/core/catalog.js";

const CATALOG: CatalogRow[] = [
  { source: "greenhouse", token: "acme", name: "Acme, Inc.", industry: "", country: "" },
  { source: "gohire", token: "FiVs9w8z", name: '=HYPERLINK("x")', industry: "", country: "" },
];

/** A tester's sweep left 5,701 boards unread and 487 read in part, and the cut-off warnings could not say which. */
test("the skipped-boards CSV names each board once, with its company, link and why", () => {
  const csv = skippedBoardsCsv(
    [
      { source: "greenhouse", token: "acme", reason: "partial" },
      { source: "gohire", token: "FiVs9w8z", reason: "rate_limited" },
      { source: "lever", token: "unknownco", reason: "unreadable" },
    ],
    CATALOG,
  );
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines[0], "platform,token,company,board_url,reason");
  assert.equal(lines.length, 4);
  assert.equal(
    lines[1],
    'gohire,FiVs9w8z,"\'=HYPERLINK(""x"")",https://jobs.gohire.io/FiVs9w8z,still refused with HTTP 429 (rate-limited)',
  );
  assert.equal(lines[2], 'greenhouse,acme,"Acme, Inc.",https://job-boards.greenhouse.io/acme,read only in part');
  assert.match(lines[3]!, /^lever,unknownco,,https:\/\/jobs\.lever\.co\/unknownco,could not be read$/);
});

test("a board skipped for several reasons is listed once, under the most serious", () => {
  const merged = mergeSkipped([
    { source: "greenhouse", token: "acme", reason: "partial" },
    { source: "greenhouse", token: "acme", reason: "unreadable" },
    { source: "greenhouse", token: "acme", reason: "rate_limited" },
    { source: "lever", token: "b", reason: "failed_page" },
  ]);
  assert.deepEqual(merged, [
    { source: "greenhouse", token: "acme", reason: "rate_limited" },
    { source: "lever", token: "b", reason: "failed_page" },
  ]);
});

test("a sweep returns the boards it could not read, read in part, or was refused by", async () => {
  const boards: CatalogRow[] = ["ok", "broken", "partly", "refused"].map((token) => ({
    source: "greenhouse",
    token,
    name: token,
    industry: "",
    country: "",
  }));
  const result = await catalogSweep({ roles: ["QA"], exhaustive: false }, boards, {
    expand: async ({ boards: page }: { boards: Array<{ source: string; token: string }> }) => ({
      jobs: [],
      warnings: [],
      boards: page.map((b) => ({ source: b.source, token: b.token, reachable: b.token !== "broken" })),
      partial: page.filter((b) => b.token === "partly"),
      throttled: { greenhouse: 1 },
      throttled_boards: page.filter((b) => b.token === "refused"),
    }),
  } as never);
  assert.deepEqual(result.skipped.map((b) => `${b.token}:${b.reason}`).sort(), [
    "broken:unreadable",
    "partly:partial",
    "refused:rate_limited",
  ]);
});

test("a board the reader refused to ask, for a host it could not confirm, is exported with that reason", async () => {
  const result = await catalogSweep(
    { roles: ["QA Engineer"], exhaustive: true },
    [
      { source: "oracle", token: "10.0.0.1:CX_1", name: "Bad", industry: "", country: "" },
      { source: "greenhouse", token: "acme", name: "Acme", industry: "", country: "" },
    ] as never,
    {
      expand: async () => ({
        jobs: [],
        warnings: [],
        boards: [{ source: "greenhouse", token: "acme", reachable: true }],
        rejected: [{ source: "oracle", token: "10.0.0.1:CX_1", reason: "unconfirmed_host" as const }],
      }),
    },
  );
  assert.deepEqual(result.skipped, [{ source: "oracle", token: "10.0.0.1:CX_1", reason: "unconfirmed_host" }]);
  assert.match(skippedBoardsCsv(result.skipped, []), /host could not be confirmed as a public web address/);
});
