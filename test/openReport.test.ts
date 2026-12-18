import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

import { openInBrowser, type Spawner } from "../src/report/open.js";

/** A spawn stand-in that records its call and then emits `event` the way a real child would. */
function fakeSpawn(event: "spawn" | "error", calls: Array<{ bin: string; args: string[]; shell: unknown }>): Spawner {
  return (bin, args, options) => {
    calls.push({ bin, args: [...args], shell: options.shell });
    const child = Object.assign(new EventEmitter(), { unref: () => undefined });
    setImmediate(() =>
      event === "spawn"
        ? child.emit("spawn")
        : child.emit("error", Object.assign(new Error("spawn open ENOENT"), { code: "ENOENT" })),
    );
    return child;
  };
}

test("Windows opens the report through explorer.exe, never through cmd", async () => {
  const calls: Array<{ bin: string; args: string[]; shell: unknown }> = [];
  const result = await openInBrowser("C:\\Users\\me\\report & calc.html", {
    platform: "win32",
    spawn: fakeSpawn("spawn", calls),
  });
  assert.equal(result.opened, true);
  assert.equal(calls.length, 1);
  assert.notEqual(calls[0].bin.toLowerCase(), "cmd");
  assert.equal(calls[0].bin, "explorer.exe");
  assert.deepEqual(calls[0].args, ["C:\\Users\\me\\report & calc.html"]);
  assert.notEqual(calls[0].shell, true);
});

test("a missing opener is reported as not opened, with the reason", async () => {
  const result = await openInBrowser("/tmp/report.html", { platform: "darwin", spawn: fakeSpawn("error", []) });
  assert.equal(result.opened, false);
  assert.match(result.reason ?? "", /ENOENT/);
});

test("only an absolute .html path is ever handed to the opener", async () => {
  const calls: Array<{ bin: string; args: string[]; shell: unknown }> = [];
  for (const path of ["/tmp/report.sh", "report.html", "https://example.com/x.html", "/tmp/report.html.command"]) {
    const result = await openInBrowser(path, { platform: "darwin", spawn: fakeSpawn("spawn", calls) });
    assert.equal(result.opened, false, path);
  }
  assert.equal(calls.length, 0);
});

test("macOS opens a report with open", async () => {
  const calls: Array<{ bin: string; args: string[]; shell: unknown }> = [];
  const result = await openInBrowser("/tmp/report.html", { platform: "darwin", spawn: fakeSpawn("spawn", calls) });
  assert.equal(result.opened, true);
  assert.deepEqual(calls, [{ bin: "open", args: ["/tmp/report.html"], shell: undefined }]);
});
