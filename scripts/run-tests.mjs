// Runs the built tests with the suite's environment set in Node rather than in POSIX shell syntax, so `npm test` works the same in cmd.exe and PowerShell.
import { spawnSync } from "node:child_process";
import { readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
// --live runs without the network guard and the offline defaults, for the suites that read real boards on purpose.
const live = args.includes("--live");
const named = args.filter((arg) => arg !== "--live");
const files = named.length
  ? named
  : readdirSync(join("dist", "test"))
      .filter((name) => name.endsWith(".test.js"))
      .sort()
      .map((name) => join("dist", "test", name));

const learned = join(tmpdir(), `bjs-test-learned-${process.pid}.jsonl`);
const env = {
  ...process.env,
  BJS_LEARNED_BOARDS: learned,
  ...(live
    ? {}
    : {
        BJS_HOST_COOLOFF_MS: "0",
        BJS_WORKDAY_THROTTLE_WAIT_MS: "0",
        BJS_FAMILY_MEMORY: "off",
        BJS_BOARD_REFRESH: "off",
      }),
};
const guard = live ? [] : ["--import", "./dist/test/helpers/noNetwork.js"];
const result = spawnSync(process.execPath, [...guard, "--test", ...files], { stdio: "inherit", env });
rmSync(learned, { force: true });
process.exit(result.status ?? 1);
