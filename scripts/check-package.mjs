// Packs without running scripts and checks the tarball holds exactly the runtime, the catalog data, and the licence and documentation files, nothing from tests or maintenance scripts.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
const [packed] = JSON.parse(
  execFileSync(npm, ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  }),
);
const files = packed.files.map((file) => file.path);

const rootFiles = new Set(["package.json", ...pkg.files.filter((entry) => !entry.includes("/"))]);
const allowedDirs = pkg.files.filter((entry) => entry.includes("/")).map((dir) => `${dir}/`);
const required = [...Object.values(pkg.bin), pkg.main, "LICENSE", "THIRD_PARTY_NOTICES.md", "server.json"];

const problems = [];
for (const file of files) {
  if (!rootFiles.has(file) && !allowedDirs.some((dir) => file.startsWith(dir)))
    problems.push(`unexpected file: ${file}`);
  if (/\.(map|ts)$/.test(file) && !file.endsWith(".d.ts")) problems.push(`source or map shipped: ${file}`);
}
for (const file of required) if (!files.includes(file)) problems.push(`missing required file: ${file}`);
if (!files.some((file) => file.startsWith("data/catalog/")))
  problems.push("missing the board catalog under data/catalog/");

// A very long line reads to package scanners such as Socket as obfuscated code, so no shipped script may hold one.
const MAX_LINE = 2000;
for (const file of files.filter((path) => path.endsWith(".js"))) {
  const longest = Math.max(
    ...readFileSync(file, "utf8")
      .split("\n")
      .map((line) => line.length),
  );
  if (longest > MAX_LINE) problems.push(`${file} has a ${longest}-character line; scanners can flag it as obfuscated`);
}

// npm shows this README beside the package, where a relative link to a file that was not packed leads nowhere.
for (const [, target] of readFileSync("README.md", "utf8").matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g))
  if (!files.includes(target)) problems.push(`README.md links to ${target}, which is not in the package`);

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(`package ok: ${files.length} files, ${packed.size} bytes packed`);
