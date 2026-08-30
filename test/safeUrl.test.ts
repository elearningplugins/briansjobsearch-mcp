import test from "node:test";
import assert from "node:assert/strict";

import {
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
