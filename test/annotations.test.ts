import test from "node:test";
import assert from "node:assert/strict";

import { TOOL_ANNOTATIONS } from "../src/mcp/annotations.js";

const ALL_TOOLS = [
  "find_jobs",
  "plan_search",
  "verify_jobs",
  "expand_boards",
  "render_report",
  "discover_wellfound",
  "list_sources",
  "catalog_boards",
  "scan_site",
  "expand_career_page",
  "vendor_search",
  "deep_sweep",
  "sweep_results",
  "discover_hacker_news",
  "discover_bluesky",
  "refine_search",
] as const;

/** Read-only and genuinely reaching an outside service. */
const READ_ONLY_OPEN_WORLD = [
  "verify_jobs",
  "discover_wellfound",
  "catalog_boards",
  "expand_career_page",
  "sweep_results",
  "refine_search",
] as const;

/**
 * Read-only and reaching nothing outside this process.
 *
 * `openWorldHint: true` on a purely local tool is not a harmless
 * over-declaration: it tells an agent the answer depends on an outside world
 * that may fail or change, when the call is local and deterministic.
 * list_sources reads static registries and one local state file, and its
 * description says so — so the annotation has to agree with it.
 */
const READ_ONLY_LOCAL = ["list_sources"] as const;

const OPEN_WORLD_SIDE_EFFECT = [
  "find_jobs",
  "plan_search",
  "expand_boards",
  "scan_site",
  "vendor_search",
  "deep_sweep",
  "discover_hacker_news",
  "discover_bluesky",
] as const;

test("every documented tool has annotations with the expected hints", () => {
  for (const name of ALL_TOOLS) {
    const a = TOOL_ANNOTATIONS[name];
    assert.ok(a, `missing annotations for ${name}`);
    assert.equal(typeof a.readOnlyHint, "boolean");
  }

  for (const name of READ_ONLY_OPEN_WORLD) {
    const a = TOOL_ANNOTATIONS[name]!;
    assert.equal(a.readOnlyHint, true, `${name} should be read-only`);
    assert.equal(a.openWorldHint, true, `${name} should be open-world`);
  }

  for (const name of READ_ONLY_LOCAL) {
    const a = TOOL_ANNOTATIONS[name]!;
    assert.equal(a.readOnlyHint, true, `${name} should be read-only`);
    assert.equal(a.openWorldHint, false, `${name} reaches nothing outside this process`);
  }

  for (const name of OPEN_WORLD_SIDE_EFFECT) {
    const a = TOOL_ANNOTATIONS[name]!;
    assert.equal(a.readOnlyHint, false, `${name} should not be read-only`);
    assert.equal(a.destructiveHint, false, `${name} should not be destructive`);
    assert.equal(a.openWorldHint, true, `${name} should be open-world`);
  }

  const report = TOOL_ANNOTATIONS.render_report!;
  assert.equal(report.readOnlyHint, false);
  assert.equal(report.destructiveHint, false);
  assert.equal(report.openWorldHint, false);
});
