// Copies the package.json version into both version fields of server.json so the MCP Registry manifest never drifts from npm.
import { readFileSync, writeFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const path = "server.json";
const server = JSON.parse(readFileSync(path, "utf8"));

server.version = version;
for (const pkg of server.packages ?? []) pkg.version = version;

writeFileSync(path, `${JSON.stringify(server, null, 2)}\n`);
console.log(`server.json -> ${version}`);
