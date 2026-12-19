import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Staff review finding 5: closing stdin left the server running, and a sweep went on starting requests for a host that had gone.

const ENTRY = resolve("dist", "src", "mcp", "index.js");
// A URL, not a path: on Windows --import reads a drive letter as a URL scheme.
const PRELOAD = pathToFileURL(resolve("dist", "test", "helpers", "countingFetch.js")).href;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("ending stdin mid-sweep stops new requests and lets the server exit", { timeout: 20_000 }, async (t) => {
  const state = mkdtempSync(join(tmpdir(), "bjs-shutdown-"));
  const child = spawn(process.execPath, ["--import", PRELOAD, ENTRY], {
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      BJS_LEARNED_BOARDS: join(state, "learned.jsonl"),
      BJS_FAMILY_MEMORY: "off",
      BJS_BOARD_REFRESH: "off",
      BJS_HOST_COOLOFF_MS: "0",
    },
  });
  t.after(() => void child.kill("SIGKILL"));
  let fetches = 0;
  child.stderr.on("data", (chunk: Buffer) => {
    fetches += chunk.toString().split("BJS-FETCH").length - 1;
  });
  let stdout = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));

  const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "shutdown-test", version: "0" } },
  });
  for (let i = 0; i < 100 && !stdout.includes('"id":1'); i++) await wait(50);
  assert.match(stdout, /"id":1/, "the server answered initialize");
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({
    jsonrpc: "2.0",
    id: 2,
    method: "tools/call",
    params: { name: "plan_search", arguments: { roles: ["QA Engineer"], full_sweep: true } },
  });

  for (let i = 0; i < 200 && fetches < 3; i++) await wait(50);
  assert.ok(fetches >= 3, `the sweep was sending requests before stdin closed (${fetches})`);

  child.stdin.end();
  // Requests already in flight are aborted, not counted; what matters is that none start after this point.
  await wait(100);
  const atClose = fetches;
  await wait(700);
  assert.equal(fetches, atClose, "no request started after the client went away");

  const code = await Promise.race([exited, wait(5_000).then(() => "still running" as const)]);
  if (code === "still running") child.kill("SIGKILL");
  assert.notEqual(code, "still running", "the server exited after stdin ended");
  assert.equal(code, 0);
});

// Windows has no catchable SIGTERM (kill there ends the process outright), so this case exists only where the signal can be handled.
if (process.platform !== "win32") {
  test("SIGTERM shuts the server down cleanly", { timeout: 20_000 }, async (t) => {
    const child = spawn(process.execPath, ["--import", PRELOAD, ENTRY], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, BJS_FAMILY_MEMORY: "off", BJS_BOARD_REFRESH: "off" },
    });
    t.after(() => void child.kill("SIGKILL"));
    const exited = new Promise<number | null>((done) => child.on("exit", (code) => done(code)));
    // Signalled only once the server has answered, so its handlers are certainly installed; a fixed sleep raced startup on a busy machine.
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stdin.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "sigterm-test", version: "0" } },
      }) + "\n",
    );
    for (let i = 0; i < 200 && !stdout.includes('"id":1'); i++) await wait(25);
    assert.match(stdout, /"id":1/, "the server answered initialize");
    child.kill("SIGTERM");
    const code = await Promise.race([exited, wait(5_000).then(() => "still running" as const)]);
    if (code === "still running") child.kill("SIGKILL");
    assert.equal(code, 0);
  });
}
