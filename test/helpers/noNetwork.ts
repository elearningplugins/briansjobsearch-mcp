import { setDnsLookupForTests } from "../../src/core/safeUrl.js";
import { urlOf } from "./urlOf.js";

// Unit-test guard: public network access must be stubbed explicitly.
// Loaded before every test file through Node's --import flag. Tests may replace
// globalThis.fetch with a fixture and restore it afterward; restoring returns
// to this guard, not to the machine's real network implementation.
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const error = new Error(`Unit test attempted an unstubbed network request: ${urlOf(input)}`);
  process.exitCode = 1;
  if (process.env.BJS_TRACE_NETWORK === "1") console.error(error.stack);
  throw error;
}) as typeof fetch;

// URL safety checks resolve hostnames before they reach fetch. A fixed public
// address keeps those checks deterministic while per-test rebinding fixtures
// can still replace this through setDnsLookupForTests.
setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
