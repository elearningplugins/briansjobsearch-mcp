import test from "node:test";
import assert from "node:assert/strict";

import { openJobsBoards, OPEN_JOBS_SLUGS } from "../src/core/openJobs.js";
import { liveBoards } from "../src/core/commonCrawl.js";
import { RateLimitedError } from "../src/core/http.js";
import type { BoardRef } from "../src/core/expandBoards.js";

// Issue #25: open-jobs shut down, leaving slugs.json (CC0) naming 75,660 live boards, about 2,500 of them new to the list.

const SLUGS = {
  schema: 2,
  generated_at: "2026-09-09",
  counts: {},
  ats: {
    workable: ["1-stopasia", "1000heads"],
    ukg: ["recruiting.ultipro.com:AAM1000AAM:c5a88c41-a6d1-4e5d-bf94-4d0432a0df30"],
    greenhouse: ["acmeco"],
    lever: ["leverco"],
    teamtailor: ["axpogroup.teamtailor.com"],
    dayforce: ["acmehcm"],
    recruiterbox: ["beatport"],
    paycom: ["00000000000000000000000000000000"],
  },
  gone: { workable: ["closed-co"] },
};

test("open-jobs' live boards are read on the platforms this version reads, and its gone ones are not", () => {
  const boards = openJobsBoards(SLUGS);
  const keys = [...boards.values()].map((b) => `${b.source}:${b.token}`).sort();
  assert.deepEqual(keys, [
    "dayforce:acmehcm",
    "greenhouse:acmeco",
    "lever:leverco",
    "teamtailor:axpogroup",
    "trakstar:beatport",
    "ultipro:AAM1000AAM/c5a88c41-a6d1-4e5d-bf94-4d0432a0df30",
    "workable:1-stopasia",
    "workable:1000heads",
  ]);
});

test("a slugs.json of another shape is refused rather than read as no boards", () => {
  assert.throws(() => openJobsBoards({ schema: 3, ats: {} }), /schema/);
  assert.throws(() => openJobsBoards([]), /schema/);
  assert.throws(() => openJobsBoards({ schema: 2 }), /ats/);
});

test("the list is read from one fixed commit, since the project has shut down and the file will not change", () => {
  assert.match(
    OPEN_JOBS_SLUGS,
    /^https:\/\/raw\.githubusercontent\.com\/elliottdehn\/open-jobs\/[0-9a-f]{40}\/slugs\.json$/,
  );
});

test("a platform that answers 429 is left alone for the rest of the run, its other boards untried rather than deferred", async () => {
  const boards: BoardRef[] = [
    ...["w1", "w2", "w3", "w4"].map((token) => ({ source: "workable" as const, token })),
    ...["g1", "g2"].map((token) => ({ source: "greenhouse" as const, token })),
  ];
  const asked: string[] = [];
  const result = await liveBoards(boards, {
    budgetMs: 5_000,
    gapMs: 0,
    workers: 1,
    check: async (ref) => {
      asked.push(ref.token);
      if (ref.token === "w2") throw new RateLimitedError(`https://apply.workable.com/${ref.token}`);
      return { live: true };
    },
  });
  assert.ok(!asked.includes("w3") && !asked.includes("w4"), `workable asked after its 429: ${asked.join(",")}`);
  assert.ok(asked.includes("g1") && asked.includes("g2"), "other platforms carry on");
  assert.deepEqual(result.deferred, ["workable:w2"], "only the board refused counts toward giving up");
  assert.equal(result.unchecked, 3, "w2, w3 and w4 are left for a later run");
});
