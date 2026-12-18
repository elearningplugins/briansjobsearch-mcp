import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { tempDir } from "./helpers/tempDir.js";

/** The compiled server entry, found from this compiled test file. */
const ENTRY = resolve(fileURLToPath(new URL("../src/mcp/index.js", import.meta.url)));

/** CI points BJS_SMOKE_BIN at the executable installed from the packed tarball; locally a symlink stands in for npm's bin link. */
function binUnderTest(): string {
  const installed = process.env.BJS_SMOKE_BIN?.trim();
  if (installed) return installed;
  // Windows needs privileges for a symlink, and npm links a .cmd shim there instead, which CI exercises through BJS_SMOKE_BIN.
  if (process.platform === "win32") return ENTRY;
  const bin = join(tempDir("bjs installed bin "), "node_modules", ".bin");
  mkdirSync(bin, { recursive: true });
  const link = join(bin, "briansjobsearch-mcp");
  symlinkSync(ENTRY, link);
  return link;
}

/** Sends initialize, initialized and tools/list over stdio and returns every JSON-RPC message the server wrote. */
async function handshake(
  bin: string,
): Promise<{ messages: Array<Record<string, unknown>>; stderr: string; code: number | null }> {
  const env = { ...process.env, BJS_LOG_LEVEL: "silent" };
  // A .cmd shim runs only through the shell, quoted for the space in its path; a bare .js entry runs under this node.
  const child = bin.endsWith(".js")
    ? spawn(process.execPath, [bin], { stdio: ["pipe", "pipe", "pipe"], env })
    : /\.cmd$/i.test(bin)
      ? spawn(`"${bin}"`, [], { stdio: ["pipe", "pipe", "pipe"], env, shell: true })
      : spawn(bin, [], { stdio: ["pipe", "pipe", "pipe"], env });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString("utf8")));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString("utf8")));
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`);
  send({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke", version: "0" } },
  });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  const exited = new Promise<number | null>((done) => child.on("close", done));
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !/"id":2[,}]/.test(stdout) && child.exitCode === null) {
    await new Promise((wait) => setTimeout(wait, 50));
  }
  child.stdin.end();
  if (child.exitCode === null) child.kill();
  const code = await exited;
  const messages = stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { messages, stderr, code };
}

test("the executable npm links answers initialize and tools/list over stdio", async () => {
  const { messages, stderr } = await handshake(binUnderTest());
  const init = messages.find((m) => m.id === 1);
  assert.ok(init, `no initialize reply; stderr: ${stderr}`);
  const info = (init.result as { serverInfo?: { name?: string } } | undefined)?.serverInfo;
  assert.equal(info?.name, "briansjobsearch-mcp");
  const tools = (messages.find((m) => m.id === 2)?.result as { tools?: unknown[] } | undefined)?.tools;
  assert.ok(Array.isArray(tools) && tools.length > 0, "tools/list returns the offered tools");
});
