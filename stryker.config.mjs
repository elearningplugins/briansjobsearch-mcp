const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const full = process.env.STRYKER_FULL === "true";

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  // node:test is unsupported as a first-class runner; command runner builds then
  // runs the focused Zoho unit suite that covers the pure helpers under mutate.
  testRunner: "command",
  commandRunner: {
    command: "npm run build && node --test dist/test/zoho.test.js",
  },
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.json",

  mutate: full
    ? ["src/**/*.ts", "!src/**/*.d.ts", "!src/mcp/**/*.ts", "!src/cli/**/*.ts"]
    : ["src/core/zoho.ts"],

  thresholds: { high: 80, low: 70, break: null },
  reporters: ["html", "clear-text", "progress", "json"],
  htmlReporter: {
    fileName: `build/mutation/report${full ? ".full" : ""}-${timestamp}.html`,
  },
  jsonReporter: {
    fileName: `build/mutation/report${full ? ".full" : ""}-${timestamp}.json`,
  },
  concurrency: 2,
  // Command runner cannot do perTest coverage analysis.
  coverageAnalysis: "off",
  timeoutMS: 120_000,
  dryRunTimeoutMinutes: 10,
};

export default config;
