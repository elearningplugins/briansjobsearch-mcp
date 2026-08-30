import test from "node:test";
import assert from "node:assert/strict";

import { TOOL_ANNOTATIONS } from "../src/mcp/annotations.js";

test("every documented tool has annotations with the expected hints", () => {
  const names = [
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
  ];
  for (const name of names) {
    const a = TOOL_ANNOTATIONS[name];
    assert.ok(a, `missing annotations for ${name}`);
    assert.equal(typeof a.readOnlyHint, "boolean");
    if (name !== "render_report") {
      assert.equal(a.openWorldHint, true, `${name} should be open-world`);
    }
  }
  assert.equal(TOOL_ANNOTATIONS.render_report!.readOnlyHint, false);
  assert.equal(TOOL_ANNOTATIONS.render_report!.destructiveHint, false);
  assert.equal(TOOL_ANNOTATIONS.render_report!.openWorldHint, false);
  assert.equal(TOOL_ANNOTATIONS.find_jobs!.readOnlyHint, true);
  assert.equal(TOOL_ANNOTATIONS.deep_sweep!.readOnlyHint, true);
  assert.equal(TOOL_ANNOTATIONS.discover_hacker_news!.readOnlyHint, true);
  assert.equal(TOOL_ANNOTATIONS.discover_bluesky!.readOnlyHint, true);
  assert.equal(TOOL_ANNOTATIONS.plan_search!.readOnlyHint, true);
});
