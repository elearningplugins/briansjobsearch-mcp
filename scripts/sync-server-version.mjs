// Copies the package.json version into server.json and the npm config example so neither drifts from npm.
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const path = "server.json";
const server = JSON.parse(readFileSync(path, "utf8"));

server.version = version;
for (const pkg of server.packages ?? []) pkg.version = version;

writeFileSync(path, `${JSON.stringify(server, null, 2)}\n`);
console.log(`server.json -> ${version}`);

// The npm config example pins a version too, and a stale pin installs an old release for anyone who copies it.
const example = "docs/mcp-stdio-config.npm.example.json";
writeFileSync(
  example,
  readFileSync(example, "utf8").replace(/briansjobsearch-mcp@[^"]+/, `briansjobsearch-mcp@${version}`),
);
