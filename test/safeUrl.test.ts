import test from "node:test";
import assert from "node:assert/strict";

import fc from "fast-check";

import {
  assertBoardHost,
  assertPublicHttpUrl,
  assertPublicRedirectUrl,
  isIpLiteralHost,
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

test("blocks localhost and .localhost hostnames", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("http://localhost/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("http://app.localhost/"), UnsafeUrlError);
});

test("blocks .local and .internal hostnames", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://printer.local/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("http://svc.corp.internal/"), UnsafeUrlError);
});

test("blocks hostnames that resolve to private addresses", async () => {
  setDnsLookupForTests(async () => ({ address: "10.0.0.1" }));
  await assert.rejects(() => assertPublicHttpUrl("https://evil.example.com/"), UnsafeUrlError);
  await assert.rejects(
    () => assertPublicHttpUrl("https://evil.example.com/"),
    (error: Error) => error.message.includes("10.0.0.1"),
  );
});

test("blocks non-http(s) schemes and invalid URLs", async () => {
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("ftp://example.com/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("not a url"), UnsafeUrlError);
});

test("blocks non-standard ports", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://example.com:8080/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("https://example.com:8443/"), UnsafeUrlError);
});

test("allows public https URLs and default ports", async () => {
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  const url = await assertPublicHttpUrl("  https://boards.greenhouse.io/example  ");
  assert.equal(url.hostname, "boards.greenhouse.io");
  assert.equal(url.protocol, "https:");
  const http = await assertPublicHttpUrl("http://example.com/path");
  assert.equal(http.protocol, "http:");
});

test("allows public literal IPs without DNS", async () => {
  const url = await assertPublicHttpUrl("https://8.8.8.8/dns");
  assert.equal(url.hostname, "8.8.8.8");
});

test("blocks private literal IPs", async () => {
  await assert.rejects(() => assertPublicHttpUrl("http://10.1.2.3/"), UnsafeUrlError);
  await assert.rejects(() => assertPublicHttpUrl("http://[::1]/"), UnsafeUrlError);
});

test("assertPublicRedirectUrl delegates to assertPublicHttpUrl", async () => {
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  const url = await assertPublicRedirectUrl("https://example.com/jobs/1");
  assert.equal(url.pathname, "/jobs/1");
});

test("isIpLiteralHost recognises v4 and bracketed v6", () => {
  assert.equal(isIpLiteralHost("8.8.8.8"), true);
  assert.equal(isIpLiteralHost("[2001:4860:4860::8888]"), true);
  assert.equal(isIpLiteralHost("example.com"), false);
});

test("isPrivateIp catches common ranges", () => {
  assert.equal(isPrivateIp("10.0.0.1"), true);
  assert.equal(isPrivateIp("172.16.0.1"), true);
  assert.equal(isPrivateIp("172.31.255.255"), true);
  assert.equal(isPrivateIp("192.168.0.1"), true);
  assert.equal(isPrivateIp("100.64.0.1"), true);
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("0.0.0.0"), true);
  assert.equal(isPrivateIp("169.254.1.1"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("fc00::1"), true);
  assert.equal(isPrivateIp("fd12::1"), true);
  assert.equal(isPrivateIp("fe80::1"), true);
  assert.equal(isPrivateIp("2001:db8::1"), false);
  assert.equal(isPrivateIp("not-an-ip"), true);
  assert.equal(isPrivateIp("1.2.3"), true);
  assert.equal(isPrivateIp("1.2.3.256"), true);
});

test("a board token's host must be a plain hostname, and resolve publicly unless it is the platform's own", async () => {
  const own = /\.zohorecruit\.com$/i;
  for (const host of [
    "169.254.169.254",
    "10.0.0.1",
    "localhost",
    "a@b.example",
    "x.example#.zohorecruit.com",
    "x.example/",
    "[::1]",
    "",
  ]) {
    await assert.rejects(assertBoardHost(host, own), UnsafeUrlError, JSON.stringify(host));
  }
  await assert.rejects(assertBoardHost("x.example/", own), /Not a plain hostname: x\.example\//);
  // 254 characters of well-formed labels is still longer than any hostname may be.
  await assert.rejects(assertBoardHost(Array(5).fill("a".repeat(50)).join("."), /\.a+$/), UnsafeUrlError);
  await assertBoardHost("go.x.zohorecruit.com", own);
  setDnsLookupForTests(async () => ({ address: "10.1.2.3" }));
  await assert.rejects(
    assertBoardHost("careers.private.example", own),
    UnsafeUrlError,
    "a name that resolves privately",
  );
  await assertBoardHost("acme.zohorecruit.com", own);
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  await assertBoardHost("careers.facctum.com", own);
});

test("property: a host with anything but letters, digits, dots and hyphens is refused before any lookup", async () => {
  setDnsLookupForTests(async () => {
    throw new Error("looked up");
  });
  await fc.assert(
    fc.asyncProperty(
      fc.string({ maxLength: 30 }).filter((host) => /[^a-z0-9.-]/i.test(host)),
      async (host) => {
        await assert.rejects(assertBoardHost(host, /\.zohorecruit\.com$/i), UnsafeUrlError);
      },
    ),
  );
});

test("property: a plain subdomain of the platform's own domain is accepted without a lookup", async () => {
  setDnsLookupForTests(async () => {
    throw new Error("looked up");
  });
  await fc.assert(
    fc.asyncProperty(fc.stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,20}[a-z0-9])?$/), async (sub) => {
      await assertBoardHost(`${sub}.zohorecruit.com`, /\.zohorecruit\.com$/i);
    }),
  );
});
