// @ts-check
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import importX from "eslint-plugin-import-x";
import { createTypeScriptImportResolver } from "eslint-import-resolver-typescript";
import globals from "globals";
import prettier from "eslint-config-prettier";
import { builtinModules } from "node:module";

// stdout is the MCP transport, so shared runtime modules must log through src/log.ts (stderr) only; this matches direct calls, not aliases such as `const out = console`, which review still has to catch.
const stdoutRestrictions = [
  {
    selector:
      "CallExpression[callee.object.name='console'][callee.property.name=/^(log|info|debug|dir|dirxml|table|group|groupCollapsed|groupEnd|time|timeEnd|timeLog|count|countReset)$/]",
    message: "stdout carries the MCP protocol; log through src/log.ts (stderr) instead.",
  },
  {
    selector:
      "CallExpression[callee.object.object.name='process'][callee.object.property.name='stdout'][callee.property.name='write']",
    message: "stdout carries the MCP protocol; log through src/log.ts (stderr) instead.",
  },
];

// External JSON must be `unknown` at the adapter boundary and narrowed before use. These are errors in every module except the ones below, which are still being migrated (issue #109, phase 5); remove a file from the list once it is clean, and never add one.
const typeBoundaryRules = [
  "@typescript-eslint/no-explicit-any",
  "@typescript-eslint/no-unsafe-assignment",
  "@typescript-eslint/no-unsafe-member-access",
  "@typescript-eslint/no-unsafe-call",
  "@typescript-eslint/no-unsafe-argument",
  "@typescript-eslint/no-unsafe-return",
  "@typescript-eslint/no-base-to-string",
  "@typescript-eslint/restrict-template-expressions",
  "@typescript-eslint/restrict-plus-operands",
];
const legacyTypeBoundaries = [
  "src/core/expandBoards.ts",
  "src/core/resolveBoard.ts",
  "src/core/vendorSearch.ts",
  "src/core/zoho.ts",
  "src/enrich/page.ts",
  "test/braveApi.test.ts",
  "test/catalogSweep.test.ts",
  "test/distribution.test.ts",
  "test/expandBoards.test.ts",
  "test/familyMemory.test.ts",
  "test/guard.test.ts",
  "test/helpers/noNetwork.ts",
  "test/helpers/zohoEmbraceStub.ts",
  "test/http.test.ts",
  "test/jobStream.test.ts",
  "test/learnedBoards.test.ts",
  "test/legStatus.test.ts",
  "test/liveness.test.ts",
  "test/mcpServer.test.ts",
  "test/providerSelection.test.ts",
  "test/resolveBoard.test.ts",
  "test/routeRegistry.test.ts",
  "test/searxng.test.ts",
  "test/serpExtractor.test.ts",
  "test/toolResult.test.ts",
  "test/vendorSearch.test.ts",
  "test/verifyJobs.test.ts",
  "test/wellfoundLeg.test.ts",
  "test/zoho.test.ts",
];

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "build/**",
      "node_modules/**",
      "coverage/**",
      ".stryker-tmp/**",
      "test-runs/**",
      "docs/**",
      "data/**",
      "examples/**",
    ],
  },
  js.configs.recommended,
  {
    linterOptions: { reportUnusedDisableDirectives: "error" },
    languageOptions: { globals: { ...globals.node, ...globals.es2022 } },
    rules: {
      "no-constant-condition": ["error", { checkLoops: false }],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  // TypeScript sources: type-aware correctness rules over the existing tsconfig project.
  {
    files: ["src/**/*.ts", "scripts/**/*.ts", "test/**/*.ts"],
    extends: [
      ...tseslint.configs.recommendedTypeChecked,
      importX.flatConfigs.recommended,
      importX.flatConfigs.typescript,
    ],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    settings: {
      // The SDK's `./*` export maps types to `*.d.ts`, which `.js` specifiers cannot satisfy; resolving the runtime condition finds the real file.
      "import-x/resolver-next": [
        createTypeScriptImportResolver({ project: "./tsconfig.json", conditionNames: ["import", "node", "default"] }),
      ],
    },
    rules: {
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/return-await": ["error", "in-try-catch"],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-expect-error": "allow-with-description", minimumDescriptionLength: 10 },
      ],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/consistent-type-exports": "error",
      // An async handler that returns without awaiting is a valid way to satisfy a promise-typed callback.
      "@typescript-eslint/require-await": "off",
      // Non-null assertions on indexed access are deliberate until the noUncheckedIndexedAccess migration (issue #109, later candidates).
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      // Namespace imports such as `fc.assert` are the documented fast-check style.
      "import-x/no-named-as-default-member": "off",
      // Abort reasons and rethrown catch values are whatever the caller supplied; only literal non-Error rejections are wrong.
      "@typescript-eslint/prefer-promise-reject-errors": [
        "error",
        { allowThrowingAny: true, allowThrowingUnknown: true },
      ],
      "@typescript-eslint/only-throw-error": ["error", { allowThrowingAny: true, allowThrowingUnknown: true }],
      ...Object.fromEntries(typeBoundaryRules.map((rule) => [rule, "error"])),
      "import-x/no-cycle": ["error", { ignoreExternal: true }],
      "import-x/no-unresolved": "error",
      "import-x/no-extraneous-dependencies": [
        "error",
        { devDependencies: ["test/**", "scripts/**", "*.mjs", "*.config.*"] },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(" + builtinModules.filter((name) => !name.startsWith("node:")).join("|") + ")(/.*)?$",
              message: "Import Node built-ins with the node: prefix.",
            },
          ],
        },
      ],
      "import-x/no-restricted-paths": [
        "error",
        {
          zones: [
            { target: "./src", from: "./test", message: "Runtime code must not import tests." },
            { target: "./src", from: "./scripts", message: "Runtime code must not import maintenance scripts." },
            {
              target: [
                "./src/core",
                "./src/enrich",
                "./src/providers",
                "./src/report",
                "./src/validate",
                "./src/log.ts",
                "./src/version.ts",
              ],
              from: ["./src/cli", "./src/mcp"],
              message: "Shared runtime modules must not import entry points.",
            },
          ],
        },
      ],
    },
  },
  {
    files: legacyTypeBoundaries,
    rules: Object.fromEntries(typeBoundaryRules.map((rule) => [rule, "warn"])),
  },
  // Shared runtime modules must keep stdout clear for the MCP transport.
  {
    files: ["src/**/*.ts"],
    ignores: ["src/cli/**"],
    rules: { "no-restricted-syntax": ["error", ...stdoutRestrictions] },
  },
  // node:test registers async bodies with the runner; the returned promise is intentionally unawaited.
  {
    files: ["test/**/*.ts"],
    rules: {
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              package: "node:test",
              name: ["test", "it", "describe", "suite", "before", "after", "beforeEach", "afterEach"],
            },
          ],
        },
      ],
    },
  },
  // Plain JavaScript maintenance scripts and configuration are not part of the TypeScript project.
  {
    files: ["**/*.mjs", "**/*.cjs", "**/*.js"],
    languageOptions: { sourceType: "module" },
    rules: {
      "no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true },
      ],
    },
  },
  // Last, so Prettier owns layout and no stylistic rule fights it.
  prettier,
);
