import { spawnSync } from "node:child_process";

/** Knip's own configuration warnings, such as an unknown issue type in `rules`; Knip prints them and still exits 0. */
export function knipWarnings(output: string): string[] {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^WARNING:/.test(line));
}

if (process.argv[1]?.endsWith("checkUnused.js")) {
  // Shell lookup, so npm's node_modules/.bin finds knip on every platform.
  const run = spawnSync("knip", ["--no-progress"], { encoding: "utf8", shell: true });
  process.stdout.write(run.stdout ?? "");
  process.stderr.write(run.stderr ?? "");
  const warnings = knipWarnings(`${run.stdout ?? ""}\n${run.stderr ?? ""}`);
  if (warnings.length) {
    console.error(`check:unused failed: Knip reported ${warnings.length} configuration warning(s). Fix knip.jsonc.`);
    process.exit(1);
  }
  process.exit(run.status ?? 1);
}
