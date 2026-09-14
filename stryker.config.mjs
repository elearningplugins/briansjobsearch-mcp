const timestamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const full = process.env.STRYKER_FULL === "true";

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  // node:test is unsupported as a first-class runner; the command runner builds
  // then runs a focused suite. Which suite has to match what is being mutated —
  // mutating a file no test in the command exercises reports every mutant as
  // survived, which looks like a coverage catastrophe and means nothing. Set
  // STRYKER_TESTS to the built test files that cover your `mutate` scope.
  testRunner: "command",
  commandRunner: {
    // The same environment and network guard `npm test` gives the suite, so a test that passes there passes here too.
    command:
      "npm run build && " +
      "BJS_HOST_COOLOFF_MS=0 BJS_FAMILY_MEMORY=off BJS_BOARD_REFRESH=off " +
      'BJS_LEARNED_BOARDS="${TMPDIR:-/tmp}/bjs-stryker-learned-$$.jsonl" ' +
      `node --import ./dist/test/helpers/noNetwork.js --test ${process.env.STRYKER_TESTS ?? "dist/test/zoho.test.js"}`,
  },
  checkers: ["typescript"],
  tsconfigFile: "tsconfig.json",

  mutate: full
    ? ["src/**/*.ts", "!src/**/*.d.ts", "!src/mcp/**/*.ts", "!src/cli/**/*.ts"]
    : (process.env.STRYKER_MUTATE ?? "src/core/zoho.ts").split(","),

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
