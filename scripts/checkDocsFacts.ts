import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Facts the docs state about the code, checked against the code: versions, environment defaults, variables still read, and in-page links. */

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const problems: string[] = [];

const { version } = JSON.parse(read("package.json")) as { version: string };

const example = read("docs/mcp-stdio-config.npm.example.json");
if (!example.includes(`briansjobsearch-mcp@${version}`)) {
  problems.push(`docs/mcp-stdio-config.npm.example.json does not pin the current version ${version}`);
}

interface EnvVar {
  name: string;
  description: string;
}
const server = JSON.parse(read("server.json")) as {
  version: string;
  packages?: Array<{ version: string; environmentVariables?: EnvVar[] }>;
};
if (server.version !== version) problems.push(`server.json version ${server.version} is not ${version}`);
for (const pkg of server.packages ?? []) {
  if (pkg.version !== version) problems.push(`server.json package version ${pkg.version} is not ${version}`);
}

// Defaults read with the variables unset, so the check compares the code's own fallback and not this shell's settings.
const defaults: Record<string, () => Promise<number>> = {
  BJS_SWEEP_TTL_MS: async () => (await import("../src/core/inMemorySweepStore.js")).SWEEP_TTL_MS,
  BJS_BOARD_CACHE_MAX_BYTES: async () => (await import("../src/core/boardCache.js")).BOARD_CACHE_MAX_BYTES,
  BJS_MAX_TOOL_RESULT_BYTES: async () => (await import("../src/mcp/toolResult.js")).MAX_TOOL_RESULT_BYTES,
};
for (const name of Object.keys(defaults)) delete process.env[name];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
  });
}
const source = sourceFiles(fileURLToPath(new URL("src", root)))
  .map((path) => readFileSync(path, "utf8"))
  .join("\n");

for (const variable of server.packages?.flatMap((pkg) => pkg.environmentVariables ?? []) ?? []) {
  if (!source.includes(variable.name))
    problems.push(`server.json documents ${variable.name}, which no source file reads`);
  const stated = /\(default (\d+)\)/.exec(variable.description)?.[1];
  const actual = defaults[variable.name];
  if (stated && actual) {
    const value = await actual();
    if (Number(stated) !== value)
      problems.push(`server.json says ${variable.name} defaults to ${stated}; the code uses ${value}`);
  }
}

/** GitHub's heading anchor: lowercased, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s/g, "-");
}
function anchors(markdown: string): Set<string> {
  const seen = new Map<string, number>();
  const out = new Set<string>();
  let fenced = false;
  for (const line of markdown.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const heading = !fenced && /^#{1,6}\s+(.+)$/.exec(line);
    if (!heading) continue;
    const base = slug(heading[1]!);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    out.add(n ? `${base}-${n}` : base);
  }
  return out;
}

for (const doc of ["README.md", "CONTRIBUTING.md", "SECURITY.md"]) {
  const text = read(doc);
  for (const [, target, anchor] of text.matchAll(/\]\(([A-Za-z_./-]*\.md)?#([^)\s]+)\)/g)) {
    const file = target ?? doc;
    let linked: string;
    try {
      linked = read(file);
    } catch {
      problems.push(`${doc} links to ${file}, which does not exist`);
      continue;
    }
    if (!anchors(linked).has(anchor!)) problems.push(`${doc} links to ${file}#${anchor}, which is not a heading there`);
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log("docs facts ok");
