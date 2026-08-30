import test from "node:test";
import assert from "node:assert/strict";

import { packageVersion } from "../src/version.js";

test("packageVersion reads semver from package.json and caches it", () => {
  const v1 = packageVersion();
  const v2 = packageVersion();
  assert.match(v1, /^\d+\.\d+\.\d+$/);
  assert.equal(v1, v2);
});
