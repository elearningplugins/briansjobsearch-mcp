import test, { afterEach } from "node:test";
import assert from "node:assert/strict";

import { probeBoards } from "../src/core/boardProbe.js";
import { urlOf } from "./helpers/urlOf.js";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("a SmartRecruiters name counts as a board only when it lists a posting", async () => {
  // SmartRecruiters answers any company name with an empty list, so an empty answer proves nothing.
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    const real = url.includes("/companies/RealCo/");
    const body = {
      totalFound: real ? 1 : 0,
      content: real ? [{ id: "1", name: "Accountant", releasedDate: "2026-12-20T00:00:00Z" }] : [],
    };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body } as Response;
  }) as typeof fetch;

  const live = await probeBoards([
    { source: "smartrecruiters", token: "RealCo" },
    { source: "smartrecruiters", token: "MadeUpCo" },
  ]);
  assert.deepEqual(live, [{ source: "smartrecruiters", token: "RealCo" }]);
});
