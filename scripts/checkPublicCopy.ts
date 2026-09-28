import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

interface CopyRule {
  fragments: string[];
  guidance: string;
  files?: RegExp;
}

const liveDocumentation = /^(?:README\.md|SECURITY\.md|CONTRIBUTING\.md)$/;
const catalogClaims = /^(?:README\.md|src\/cli\/index\.ts|src\/mcp\/registerTools\.ts)$/;

const rules: CopyRule[] = [
  {
    fragments: ["operator's public", " ip"],
    guidance: "Distinguish the assistant's search service from the separate MCP-server sweep.",
  },
  {
    fragments: ["ordinary browser", " access"],
    guidance: "Describe possible effects on other visits from the MCP server's network.",
  },
  {
    fragments: ["repository is", " private"],
    guidance: "Do not describe the public repository as private.",
    files: liveDocumentation,
  },
  {
    fragments: ["126", ",000"],
    guidance: "Use generated catalog facts instead of a stale board count.",
    files: catalogClaims,
  },
  { fragments: ["26 of", " 54"], guidance: "Derive source counts from the source registry.", files: catalogClaims },
];

function trackedFiles(): string[] {
  return execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
}

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

let failures = 0;
let scanned = 0;
for (const file of trackedFiles()) {
  const bytes = readFileSync(file);
  if (bytes.includes(0)) continue;
  scanned += 1;
  const text = bytes.toString("utf8").replaceAll("’", "'");
  const folded = text.toLowerCase();
  for (const rule of rules) {
    if (rule.files && !rule.files.test(file)) continue;
    const stale = rule.fragments.join("").toLowerCase();
    let index = folded.indexOf(stale);
    while (index !== -1) {
      failures += 1;
      process.stderr.write(`${file}:${lineAt(text, index)}: ${rule.guidance}\n`);
      index = folded.indexOf(stale, index + stale.length);
    }
  }
}

if (failures) {
  process.stderr.write(`Public-copy check found ${failures} stale phrase(s).\n`);
  process.exitCode = 1;
} else {
  process.stderr.write(`Public copy is current across ${scanned} tracked text files.\n`);
}
