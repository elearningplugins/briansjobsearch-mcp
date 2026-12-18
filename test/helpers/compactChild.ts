import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import * as compact from "../../src/core/compactFile.js";

// A separate process for the compaction race test: "compact" stops between its read and its rename until told to go; "append" adds one line the way the stores do.
const [mode, path, line] = process.argv.slice(2) as [string, string, string];

/** Blocks this process for a few milliseconds without spinning. */
function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

if (mode === "compact") {
  compact.compactUnderLock(path, (onDisk) => onDisk.split("\n").filter(Boolean).sort().join("\n") + "\n", {
    beforeRename: () => {
      writeFileSync(`${path}.ready`, "");
      for (let i = 0; i < 1000 && !existsSync(`${path}.go`); i++) pause(5);
    },
  });
} else {
  // The stores' own append, under whatever coordination the module offers; the old module had none.
  const append = (compact as { appendUnderLock?: (p: string, text: string) => void }).appendUnderLock;
  if (append) append(path, `${line}\n`);
  else appendFileSync(path, `${line}\n`);
}
