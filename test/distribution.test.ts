import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { list, rec } from "../src/core/json.js";
import { describe, it } from "node:test";
import { createInMemorySweepStore } from "../src/core/sweepStore.js";
import { resetSweeps } from "../src/core/sweepJobs.js";

const pkg = rec(JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")));

describe("distribution metadata", () => {
  it("server.json version matches package.json", () => {
    const server = rec(JSON.parse(readFileSync(new URL("../../server.json", import.meta.url), "utf8")));
    assert.equal(server.version, pkg.version);
    assert.equal(server.name, pkg.mcpName);
    const npmPkg = rec(list(server.packages)[0]);
    assert.equal(npmPkg.identifier, pkg.name);
    assert.equal(npmPkg.version, pkg.version);
    assert.equal(rec(npmPkg.transport).type, "stdio");
  });
});

describe("createInMemorySweepStore", () => {
  it("delegates to sweepJobs", () => {
    resetSweeps();
    const store = createInMemorySweepStore();
    const rejected = store.start({ roles: [] }, async () => ({ boards_read: 0, slice_total: 0 }));
    assert.equal(rejected.status, "rejected");
    assert.equal(store.list().length, 0);
  });
});
