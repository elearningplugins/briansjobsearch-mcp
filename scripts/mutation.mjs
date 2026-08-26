import { execSync } from "node:child_process";

const file = process.argv[2];
let mutateArg;

if (file) {
  mutateArg = file;
} else {
  const changed = execSync("git diff --name-only HEAD", { encoding: "utf8" })
    .split("\n")
    .concat(execSync("git diff --cached --name-only", { encoding: "utf8" }).split("\n"))
    .filter((f) => f.match(/\.tsx?$/) && !f.match(/\.test\.tsx?$/) && f.startsWith("src/"))
    .filter(Boolean);

  const unique = [...new Set(changed)];
  if (unique.length === 0) {
    console.log("No changed source files found. Pass a path: npm run test:mutation:file -- src/core/zoho.ts");
    process.exit(0);
  }
  console.log(`Mutating ${unique.length} file(s):\n${unique.map((f) => `  ${f}`).join("\n")}\n`);
  mutateArg = unique.join(",");
}

execSync(`npx stryker run --mutate "${mutateArg}"`, { stdio: "inherit" });
