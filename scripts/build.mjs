// Builds into an empty dist so a deleted source file can never leave stale output to be packed, and marks the two entry points executable without a POSIX shell.
import { chmodSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
rmSync("dist", { recursive: true, force: true });
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.json"], { stdio: "inherit" });
// Windows has no executable bit; npm writes its own shims for the bin entries there.
if (process.platform !== "win32") {
  for (const bin of ["dist/src/cli/index.js", "dist/src/mcp/index.js"]) chmodSync(bin, 0o755);
}
