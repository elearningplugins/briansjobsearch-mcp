import test from "node:test";
import assert from "node:assert/strict";

import { InMemorySweepStore } from "../src/core/inMemorySweepStore.js";
import { createSweepRunner } from "../src/core/sweepRunner.js";
import type { CatalogRow } from "../src/core/catalog.js";
import type { LegStatus } from "../src/core/sweepJobs.js";

// No pause before refused boards are read again: the retry round is what is under test, not its clock.
process.env.BJS_SWEEP_RETRY_PAUSE_MS = "0";

// Staff review finding 6: two boards refused with 403 were each reported unreadable, yet the sweep called its catalog leg complete with two boards read.

const rows: CatalogRow[] = ["first", "second"].map((token) => ({
  name: token,
  source: "greenhouse",
  token,
  industry: "",
  country: "",
}));

type Outcome = "answered" | "empty" | "unreadable" | "throttled" | "rejected";

/** Runs a two-board exhaustive sweep whose expand reports each board's outcome as given, attempt by attempt. */
async function catalogLeg(
  outcomes: Record<string, Outcome[]>,
  inspect?: (store: InMemorySweepStore, id: string) => void,
): Promise<LegStatus | undefined> {
  const attempts: Record<string, number> = {};
  const store = new InMemorySweepStore();
  const input = { roles: ["Engineer"], sources: ["greenhouse"], exhaustive: true };
  const handle = store.start(
    input,
    createSweepRunner(input, {
      // No real board refresh in the background: it would outlive the test and touch shared state.
      boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
      catalog: rows,
      expand: async ({ boards }: { boards: Array<{ source: string; token: string }> }) => {
        const report = boards.map((board) => {
          const n = attempts[board.token] ?? 0;
          attempts[board.token] = n + 1;
          const list = outcomes[board.token]!;
          return { board, outcome: list[Math.min(n, list.length - 1)]! };
        });
        const rejected = report.filter((r) => r.outcome === "rejected");
        return {
          jobs: [],
          warnings: [],
          ...(rejected.length
            ? { rejected: rejected.map((r) => ({ ...r.board, reason: "unconfirmed_host" as const })) }
            : {}),
          boards: report
            .filter((r) => r.outcome !== "rejected")
            .map(({ board, outcome }) => ({
              ...board,
              reachable: outcome === "answered" || outcome === "empty",
              postings: outcome === "answered" ? 3 : 0,
            })),
          throttled_boards: report.filter((r) => r.outcome === "throttled").map((r) => r.board),
          throttled: report.some((r) => r.outcome === "throttled")
            ? { greenhouse: report.filter((r) => r.outcome === "throttled").length }
            : undefined,
        };
      },
    } as never),
  );
  for (let i = 0; i < 100; i++) {
    const found = store.lookup(handle.id);
    if (found.kind === "found" && found.view.status !== "running") {
      inspect?.(store, handle.id);
      return found.view.meta.legs.find((l) => l.leg === "catalog");
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail("the sweep did not finish");
}

test("a catalog where every board refused the read is a failed leg, not a complete one", async () => {
  const leg = await catalogLeg({ first: ["unreadable"], second: ["unreadable"] });
  assert.equal(leg?.state, "failed", JSON.stringify(leg));
  assert.match(leg?.detail ?? "", /2 of 2/);
});

test("one unreadable board among answering ones caps the leg and says how many", async () => {
  const leg = await catalogLeg({ first: ["answered"], second: ["unreadable"] });
  assert.equal(leg?.state, "capped", JSON.stringify(leg));
  assert.match(leg?.detail ?? "", /1 of 2 catalogued boards could not be read/);
});

test("a board refused with 429 and then refused outright is still counted as unread", async () => {
  const leg = await catalogLeg({ first: ["answered"], second: ["throttled", "unreadable"] });
  assert.equal(leg?.state, "capped", JSON.stringify(leg));
  assert.match(leg?.detail ?? "", /could not be read/);
});

test("a board that answers with no postings is a read board, and the leg is complete", async () => {
  const leg = await catalogLeg({ first: ["answered"], second: ["empty"] });
  assert.equal(leg?.state, "complete", JSON.stringify(leg));
});

// Second staff review of #268: a board rejected before reading because its host could not be confirmed is a board nobody read.
test("a catalog where every board was rejected before reading is a failed leg", async () => {
  const leg = await catalogLeg({ first: ["rejected"], second: ["rejected"] });
  assert.equal(leg?.state, "failed", JSON.stringify(leg));
  assert.match(leg?.detail ?? "", /2 of 2 catalogued boards were not read because their host could not be confirmed/);
});

test("one board rejected before reading among answering ones caps the leg", async () => {
  const leg = await catalogLeg({ first: ["answered"], second: ["rejected"] });
  assert.equal(leg?.state, "capped", JSON.stringify(leg));
  assert.match(leg?.detail ?? "", /1 of 2 catalogued boards were not read because their host could not be confirmed/);
});

test("a finished sweep lets go of the reader behind its skipped-board list", async () => {
  let record: { readSkipped?: unknown; skipped_boards?: unknown } | undefined;
  await catalogLeg({ first: ["answered"], second: ["unreadable"] }, (store, id) => {
    record = (store as unknown as { sweeps: Map<string, typeof record> }).sweeps.get(id);
  });
  assert.ok(record?.skipped_boards, "the list itself is kept");
  assert.equal(record?.readSkipped, undefined, "the reader, which holds the whole sweep's working state, is not");
});

// Staff review finding 15 at the leg: a platform whose matches were cut to the sweep's limit is capped, not complete.
for (const [truncated, state] of [
  [false, "complete"],
  [true, "capped"],
] as const) {
  test(`an index leg whose matches were ${truncated ? "" : "not "}cut is ${state}`, async () => {
    const store = new InMemorySweepStore();
    const input = { roles: ["Engineer"], sources: ["smartrecruiters"], exhaustive: true };
    const handle = store.start(
      input,
      createSweepRunner(input, {
        boardRefresh: { status: () => ({ enabled: false, ttl_ms: 0, sources: [], stale: [] }), start: () => {} },
        catalog: [],
        vendorSearch: (async () => ({
          jobs: [],
          boards: [],
          warnings: [],
          meta: {
            queries: 3,
            platforms: ["smartrecruiters"],
            elapsed_ms: 1,
            exhausted: true,
            matched: truncated ? 205 : 150,
            returned: truncated ? 200 : 150,
            truncated,
            per_platform: {
              smartrecruiters: { queries: 3, jobs: 205, exhausted: true, failed: false, truncated, warnings: [] },
            },
          },
        })) as never,
      }),
    );
    for (let i = 0; i < 100; i++) {
      const found = store.lookup(handle.id);
      if (found.kind === "found" && found.view.status !== "running") {
        const leg = found.view.meta.legs.find((l) => l.leg === "smartrecruiters-index");
        assert.equal(leg?.state, state, JSON.stringify(leg));
        if (truncated) assert.match(leg?.detail ?? "", /200 of 205/);
        return;
      }
      await new Promise((r) => setTimeout(r, 5));
    }
    assert.fail("the sweep did not finish");
  });
}
