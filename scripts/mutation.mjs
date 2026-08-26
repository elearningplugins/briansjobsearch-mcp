/**
 * Runs Stryker over a path you name, or over the source files this working tree
 * has changed. `git status --porcelain` is used rather than `git diff` so a
 * newly added, still-untracked file is included — which is exactly the file a
 * change most needs mutating.
 */
import { execFileSync } from "node:child_process";

const explicit = process.argv[2];

function changedSourceFiles() {
  const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    encoding: "utf8",
  });
  const paths = status
    .split("\n")
    .filter(Boolean)
    // Porcelain v1: two status columns, a space, then the path. A rename shows
    // "old -> new"; only the destination is a file we can mutate.
    .map((line) => line.slice(3).split(" -> ").pop().replace(/^"|"$/g, ""))
    .filter((f) => f.startsWith("src/") && /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
  return [...new Set(paths)];
}

const files = explicit ? [explicit] : changedSourceFiles();

if (!files.length) {
  console.log("No changed source files found. Pass a path: npm run test:mutation:file -- src/core/zoho.ts");
  process.exit(0);
}
if (!explicit) {
  console.log(`Mutating ${files.length} file(s):\n${files.map((f) => `  ${f}`).join("\n")}\n`);
}

// execFileSync, not a shell string: the path comes from argv and must not be
// interpolated into a command line.
execFileSync("npx", ["stryker", "run", "--mutate", files.join(",")], { stdio: "inherit" });
