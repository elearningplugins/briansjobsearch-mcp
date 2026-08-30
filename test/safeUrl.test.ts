import test from "node:test";
import assert from "node:assert/strict";

import {
  assertPublicHttpUrl,
  isPrivateIp,
  setDnsLookupForTests,
  UnsafeUrlError,
} from "../src/core/safeUrl.js";

test.afterEach(() => {
  setDnsLookupForTests(null);
});

test("blocks metadata IP", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/"), UnsafeUrlError);
});

test("blocks localhost", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1/"), UnsafeUrlError);
});

test("blocks hostnames that resolve to private addresses", async () => {
  setDnsLookupForTests(async () => ({ address: "10.0.0.1" }));
  await assert.rejects(() => assertPublicHttpUrl("https://evil.example.com/"), UnsafeUrlError);
});

test("blocks non-http(s) schemes", async () => {
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), UnsafeUrlError);
});

test("blocks non-standard ports", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://example.com:8080/"), UnsafeUrlError);
});

test("allows public https URLs", async () => {
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  const url = await assertPublicHttpUrl("https://boards.greenhouse.io/example");
  assert.equal(url.hostname, "boards.greenhouse.io");
});

test("isPrivateIp catches common ranges", () => {
  assert.equal(isPrivateIp("10.0.0.1"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
});
