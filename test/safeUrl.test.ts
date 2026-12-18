import test, { after, before, describe } from "node:test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fetch as undiciFetch } from "undici";
import assert from "node:assert/strict";

import fc from "fast-check";

import {
  publicLookup,
  publicOnlyDispatcher,
  setAllowedPortsForTests,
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
  assert.equal(isPrivateIp("2001:db8::1"), true, "documentation space is not public");
  assert.equal(isPrivateIp("2606:4700::1111"), false);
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

/** Listens, rejecting on a bind failure such as EPERM in a sandbox, so a restricted runner fails at once with the cause rather than hanging. */
function listen(server: Server, host: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, host, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

describe("the guarded dispatcher checks addresses as each socket opens", () => {
  let server: Server;
  let port = 0;
  before(async () => {
    server = createServer((_request, response) => response.end("inside"));
    await listen(server, "127.0.0.1");
    port = (server.address() as AddressInfo).port;
    setAllowedPortsForTests([port]);
  });
  after(async () => {
    setAllowedPortsForTests(null);
    // Closed only if it started, since close() on a server that never listened would wait for nothing.
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  });

  test("the local server answers without the guard, so a refusal below is the guard's", async () => {
    const response = await undiciFetch(`http://127.0.0.1:${port}/`);
    assert.equal(await response.text(), "inside");
  });

  test("a private address literal is refused at connection", async () => {
    await assert.rejects(
      undiciFetch(`http://127.0.0.1:${port}/`, { dispatcher: publicOnlyDispatcher }),
      (error: Error) => /Blocked destination/.test(String((error as { cause?: unknown }).cause)),
    );
  });

  test("a name that passes its check and then resolves privately is refused at connection", async () => {
    let lookups = 0;
    setDnsLookupForTests(async () => ({ address: ++lookups === 1 ? "93.184.216.34" : "127.0.0.1" }));
    const url = `http://rebind.example:${port}/`;
    await assertPublicHttpUrl(url);
    await assert.rejects(undiciFetch(url, { dispatcher: publicOnlyDispatcher }), (error: Error) =>
      /Blocked IP for rebind\.example: 127\.0\.0\.1/.test(String((error as { cause?: unknown }).cause)),
    );
  });

  test("property: any private address among a name's answers refuses it, at check and at connection", async () => {
    const privateAddress = fc.constantFrom("127.0.0.1", "10.0.0.5", "169.254.169.254", "192.168.1.2", "::1");
    const publicAddress = fc.constantFrom("93.184.216.34", "1.1.1.1", "2606:4700::1111");
    await fc.assert(
      fc.asyncProperty(
        fc.array(publicAddress, { maxLength: 3 }),
        privateAddress,
        fc.nat(3),
        async (publics, bad, at) => {
          const answers: string[] = [...publics];
          answers.splice(Math.min(at, answers.length), 0, bad);
          setDnsLookupForTests(async () => answers.map((address) => ({ address })));
          const url = `http://several.example:${port}/`;
          await assert.rejects(assertPublicHttpUrl(url), UnsafeUrlError);
          await assert.rejects(undiciFetch(url, { dispatcher: publicOnlyDispatcher }));
        },
      ),
      { numRuns: 25 },
    );
  });
});

/** The private ranges SECURITY.md promises to block, as a reference model for isPrivateIp. */
function privateV4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

test("property: an IPv4 address is private exactly when it falls in a blocked range, however it is written", () => {
  const octet = fc.integer({ min: 0, max: 255 });
  // Weighted toward the first octets that matter and the edges of each range.
  const first = fc.oneof(
    octet,
    fc.constantFrom(0, 9, 10, 11, 99, 100, 101, 126, 127, 128, 168, 169, 170, 171, 172, 173, 191, 192, 193),
  );
  const second = fc.oneof(octet, fc.constantFrom(15, 16, 31, 32, 63, 64, 88, 127, 128, 167, 168, 169, 253, 254, 255));
  fc.assert(
    fc.property(first, second, octet, octet, (a, b, c, d) => {
      const address = `${a}.${b}.${c}.${d}`;
      assert.equal(isPrivateIp(address), privateV4(a, b, c), address);
      assert.equal(isPrivateIp(`::ffff:${address}`), privateV4(a, b, c), `::ffff:${address}`);
      // The same address as URL parsing writes it: two hex groups after ::ffff:.
      const hex = `::ffff:${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
      assert.equal(isPrivateIp(hex), privateV4(a, b, c), hex);
      assert.equal(isPrivateIp(`0:0:0:0:0:ffff:${address}`), privateV4(a, b, c), `long form of ${address}`);
    }),
    { numRuns: 2000 },
  );
});

test("an address that is not four whole octets in range is treated as private", () => {
  for (const address of ["1.2.3", "1.2.3.4.5", "1.2.3.x", "1.2.3.256", "1.2.3.-1", "1.2.3.4.5"]) {
    assert.equal(isPrivateIp(address), true, address);
  }
  assert.equal(isPrivateIp("1.2.3.255"), false);
  assert.equal(isPrivateIp("1.2.3.0"), false);
});

test("IPv6 outside public unicast is private, and a public address merely ending like one is not", () => {
  for (const address of [
    "::",
    "0:0:0:0:0:0:0:0",
    "::1",
    "0:0:0:0:0:0:0:1",
    "fc00::1",
    "fd12::1",
    "fe80::1",
    "fe9f::1",
    "FEA0::1",
    "feb0::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "::a00:1",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2001::1",
    "2002:a00:1::1",
    "3fff::1",
  ]) {
    assert.equal(isPrivateIp(address), true, address);
  }
  for (const address of ["2606:4700::fe8", "2606:4700::fe9", "2a00:1450::fea", "2a00:1450::feb", "2606:4700::1111"]) {
    assert.equal(isPrivateIp(address), false, address);
  }
});

/** Public unicast IPv6 as a reference model: 2000::/3 less Teredo and IETF, documentation and 6to4 ranges. */
function publicV6(groups: number[]): boolean {
  const [first, second] = groups;
  if ((first & 0xe000) !== 0x2000) return false;
  if (first === 0x2001 && (second < 0x0200 || second === 0x0db8)) return false;
  if (first === 0x2002) return false;
  return !(first === 0x3fff && second < 0x1000);
}

test("property: an IPv6 address is public exactly when it is public unicast, however it is compressed", () => {
  const group = fc.oneof(
    fc.integer({ min: 0, max: 0xffff }),
    fc.constantFrom(0, 0x1fff, 0x2000, 0x2001, 0x2002, 0x3fff, 0x4000, 0x01ff, 0x0200, 0x0db8, 0x0fff, 0x1000, 0xfe80),
  );
  fc.assert(
    fc.property(fc.array(group, { minLength: 8, maxLength: 8 }), (groups) => {
      const full = groups.map((g) => g.toString(16)).join(":");
      // Every run of zeros as "::", the form a URL or a resolver writes.
      const compressed = full.replace(/(^|:)0(:0)+(:|$)/, "::").replace(/^:([^:])/, "::$1");
      const mapped = groups.slice(0, 6).every((g, i) => g === (i === 5 ? 0xffff : 0));
      if (mapped) return;
      assert.equal(isPrivateIp(full), !publicV6(groups), full);
      assert.equal(isPrivateIp(compressed), !publicV6(groups), compressed);
    }),
    { numRuns: 2000 },
  );
});

test("the unspecified address is refused as a literal and as a name's answer", async () => {
  await assert.rejects(assertPublicHttpUrl("http://[::]/"), UnsafeUrlError);
  await assert.rejects(assertPublicHttpUrl("http://0.0.0.0/"), UnsafeUrlError);
  setDnsLookupForTests(async () => ({ address: "::" }));
  await assert.rejects(assertPublicHttpUrl("https://anywhere.example/"), /Blocked IP for anywhere\.example: ::/);
});

test("local names and bracketed private literals are refused, with the reason", async () => {
  // Every name here would resolve publicly, so only the name rules can refuse them.
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  for (const url of [
    "http://localhost./",
    "http://LOCALHOST/",
    "http://printer.local/",
    "http://db.internal/",
    "http://[::1]/",
    "http://[fd00::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[0:0:0:0:0:ffff:10.0.0.1]/",
    "http://[::ffff:a9fe:a9fe]/",
  ]) {
    await assert.rejects(assertPublicHttpUrl(url), UnsafeUrlError, url);
  }
  await assert.rejects(assertPublicHttpUrl("http://10.0.0.1/"), /Blocked host: 10\.0\.0\.1|Blocked IP: 10\.0\.0\.1/);
  await assert.rejects(assertPublicHttpUrl("ftp://example.com/"), /Only http\(s\) URLs are allowed, got ftp:/);
  await assert.rejects(assertPublicHttpUrl("http://example.com:8080/"), /Port 8080 is not allowed/);
  await assert.rejects(assertPublicHttpUrl("not a url"), /Invalid URL: not a url/);
  setDnsLookupForTests(async () => []);
  await assert.rejects(assertPublicHttpUrl("https://nowhere.example/"), /Blocked IP for nowhere\.example: no address/);
});

test("the socket lookup hands back every public address, in the shape the socket asked for", async () => {
  const ask = (options: { all?: boolean }) =>
    new Promise<{ error: Error | null; address: unknown; family?: number }>((resolve) =>
      publicLookup("public.example", options, (error, address, family) => resolve({ error, address, family })),
    );
  setDnsLookupForTests(async () => [{ address: "93.184.216.34" }, { address: "2606:4700::1111" }]);
  assert.deepEqual(await ask({ all: true }), {
    error: null,
    address: [
      { address: "93.184.216.34", family: 4 },
      { address: "2606:4700::1111", family: 6 },
    ],
    family: undefined,
  });
  assert.deepEqual(await ask({}), { error: null, address: "93.184.216.34", family: 4 });
  setDnsLookupForTests(async () => []);
  assert.match(String((await ask({})).error), /no address/);
  setDnsLookupForTests(async () => {
    throw new Error("ENOTFOUND public.example");
  });
  assert.match(String((await ask({})).error), /ENOTFOUND/);
});

test("the guarded dispatcher refuses a public address on a port that is not for the web", async () => {
  await assert.rejects(undiciFetch("http://192.0.2.1:8080/", { dispatcher: publicOnlyDispatcher }), (error: Error) =>
    /Blocked destination: 192\.0\.2\.1:8080/.test(String((error as { cause?: unknown }).cause)),
  );
  await assert.rejects(undiciFetch("http://[::1]:8080/", { dispatcher: publicOnlyDispatcher }), (error: Error) =>
    /Blocked destination/.test(String((error as { cause?: unknown }).cause)),
  );
});

test("an IPv4-mapped address is read only when it is exactly that form", () => {
  assert.equal(isPrivateIp("0000:0000:0000:0000:0000:ffff:10.0.0.1"), true, "a long form with full groups");
  assert.equal(isPrivateIp("2606:4700::ffff:a00:1"), false, "ffff inside a public address is not a mapping");
  assert.equal(isPrivateIp("::ffff:1:2:a00:1"), true, "more than two groups after ffff is IPv6 outside public space");
  assert.equal(isPrivateIp("::ffff:a00:1:5"), true);
  // A public IPv4 address stays public in every mapped form, and nothing longer is read as one.
  assert.equal(isPrivateIp("0000:0000:0000:0000:0000:ffff:8.8.8.8"), false);
  assert.equal(isPrivateIp("0:0:0:0:0:ffff:808:808"), false);
  assert.equal(isPrivateIp("::ffff:1:808:808"), true);
  assert.equal(isPrivateIp("::ffff:808:808:1"), true);
  assert.equal(isPrivateIp("zz:zz"), true, "text with a colon that is not an address");
});

test("each private range ends exactly where it should", () => {
  const edges: Array<[string, boolean]> = [
    ["100.63.255.255", false],
    ["100.64.0.0", true],
    ["100.127.255.255", true],
    ["100.128.0.0", false],
    ["172.15.255.255", false],
    ["172.16.0.0", true],
    ["172.31.255.255", true],
    ["172.32.0.0", false],
    ["169.253.0.1", false],
    ["169.254.0.1", true],
    ["169.255.0.1", false],
    ["192.167.0.1", false],
    ["192.168.0.1", true],
    ["192.169.0.1", false],
    ["9.255.255.255", false],
    ["11.0.0.0", false],
    ["126.255.255.255", false],
    ["128.0.0.0", false],
    ["192.0.0.9", true],
    ["192.0.1.9", false],
    ["192.0.2.9", true],
    ["192.0.3.9", false],
    ["192.1.0.9", false],
    ["192.88.98.255", false],
    ["192.88.99.0", true],
    ["192.88.99.2", true],
    ["192.88.99.255", true],
    ["192.88.100.0", false],
    ["192.87.99.2", false],
    ["192.89.99.2", false],
    ["193.88.99.2", false],
    ["198.17.0.1", false],
    ["198.18.0.1", true],
    ["198.19.255.1", true],
    ["198.20.0.1", false],
    ["198.51.99.1", false],
    ["198.51.100.1", true],
    ["198.51.101.1", false],
    ["198.52.100.1", false],
    ["197.51.100.1", false],
    ["203.0.112.1", false],
    ["203.0.113.1", true],
    ["203.0.114.1", false],
    ["203.1.113.1", false],
    ["202.0.113.1", false],
    ["223.255.255.255", false],
    ["224.0.0.1", true],
    ["255.255.255.255", true],
  ];
  for (const [address, expected] of [
    ["3fff::1", true],
    ["3fff:fff::1", true],
    ["3fff:1000::1", false],
    ["2001:1ff::1", true],
    ["2001:200::1", false],
    ["2001:db7::1", false],
    ["2003::1", false],
    ["1fff::1", true],
    ["4000::1", true],
  ] as Array<[string, boolean]>) {
    assert.equal(isPrivateIp(address), expected, address);
  }
  for (const [address, expected] of edges) assert.equal(isPrivateIp(address), expected, address);
});

test("a URL is read without the whitespace around it, and its error says what it is", async () => {
  setDnsLookupForTests(async () => ({ address: "93.184.216.34" }));
  assert.equal((await assertPublicHttpUrl("  https://example.com/jobs  ")).hostname, "example.com");
  const error = await assertPublicHttpUrl("http://localhost/").catch((caught: unknown) => caught);
  assert.ok(error instanceof UnsafeUrlError);
  assert.equal(error.name, "UnsafeUrlError");
});

test("the guarded dispatcher refuses a private IPv6 literal on an allowed port", async () => {
  setAllowedPortsForTests([8443]);
  try {
    await assert.rejects(undiciFetch("http://[::1]:8443/", { dispatcher: publicOnlyDispatcher }), (error: Error) =>
      /Blocked destination: ::1:8443/.test(String((error as { cause?: unknown }).cause)),
    );
  } finally {
    setAllowedPortsForTests(null);
  }
});

test("the guarded dispatcher refuses a service bound to the unspecified address, by literal and by name", async () => {
  const server = createServer((_request, response) => response.end("LOCAL"));
  await listen(server, "::");
  const port = (server.address() as AddressInfo).port;
  setAllowedPortsForTests([port]);
  try {
    // Without the guard the service answers, so each refusal below is the guard's.
    assert.equal(await (await undiciFetch(`http://[::1]:${port}/`)).text(), "LOCAL");
    await assert.rejects(undiciFetch(`http://[::]:${port}/`, { dispatcher: publicOnlyDispatcher }), (error: Error) =>
      /Blocked destination: :::/.test(String((error as { cause?: unknown }).cause)),
    );
    setDnsLookupForTests(async () => ({ address: "::" }));
    await assert.rejects(
      undiciFetch(`http://unspecified.example:${port}/`, { dispatcher: publicOnlyDispatcher }),
      (error: Error) => /Blocked IP for unspecified\.example: ::/.test(String((error as { cause?: unknown }).cause)),
    );
  } finally {
    setAllowedPortsForTests(null);
    await new Promise((resolve) => server.close(resolve));
  }
});

test("the deprecated 6to4 relay anycast range is refused as a literal and as a name's answer", async () => {
  await assert.rejects(assertPublicHttpUrl("http://192.88.99.2/"), UnsafeUrlError);
  setDnsLookupForTests(async () => [{ address: "93.184.216.34" }, { address: "192.88.99.2" }]);
  await assert.rejects(assertPublicHttpUrl("https://relay.example/"), /Blocked IP for relay\.example: 192\.88\.99\.2/);
  setDnsLookupForTests(async () => ({ address: "192.88.100.1" }));
  assert.equal((await assertPublicHttpUrl("https://neighbour.example/")).hostname, "neighbour.example");
});
