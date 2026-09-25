import { lookup as nodeDnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { Agent, buildConnector } from "undici";

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/** Ports allowed for outbound user-controlled fetches. */
const ALLOWED_PORTS = new Set([80, 443]);
let allowedPorts: ReadonlySet<number> = ALLOWED_PORTS;

/** Test seam: allow a local test server's port, which can never be 80 or 443 without privileges. */
export function setAllowedPortsForTests(ports: number[] | null): void {
  allowedPorts = ports ? new Set([...ALLOWED_PORTS, ...ports]) : ALLOWED_PORTS;
}

function parsePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** True when the hostname is a literal IP (v4 or v6). */
export function isIpLiteralHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[/, "").replace(/\]$/, "");
  return isIP(bare) !== 0;
}

/** An IPv4-mapped IPv6 address as the IPv4 it carries; URL parsing writes ::ffff:127.0.0.1 as ::ffff:7f00:1. */
function normalizeIpv4Mapped(address: string): string {
  const lower = address.toLowerCase();
  const mapped = lower.match(/^(?:::|(?:0{1,4}:){5})ffff:(.+)$/)?.[1];
  if (mapped === undefined) return lower;
  const hex = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  // Anything else after ffff is not an IPv4 address, so the whole address is read as IPv6.
  if (!hex) return isIP(mapped) === 4 ? mapped : lower;
  const [high, low] = [parseInt(hex[1], 16), parseInt(hex[2], 16)];
  return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
}

/** An IPv6 address as its eight 16-bit groups, with any IPv4 tail folded in; null when it is not IPv6. */
function ipv6Groups(address: string): number[] | null {
  let text = address.toLowerCase().split("%")[0];
  if (isIP(text) !== 6) return null;
  const tail = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (tail) {
    const [a, b, c, d] = tail.slice(1).map(Number);
    text = `${text.slice(0, tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, rest] = text.split("::");
  const parse = (part: string | undefined) => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const before = parse(head);
  const after = parse(rest);
  const gap = rest === undefined ? [] : new Array<number>(8 - before.length - after.length).fill(0);
  return [...before, ...gap, ...after];
}

/** True for any address that is not public unicast: loopback, private, link-local, reserved, documentation. */
export function isPrivateIp(address: string): boolean {
  const ip = normalizeIpv4Mapped(address);
  if (ip.includes(":")) {
    const groups = ipv6Groups(ip);
    if (!groups) return true;
    const [first, second] = groups;
    // Only global unicast, 2000::/3, is public; "::", loopback, fc00::/7, fe80::/10 and ff00::/8 fall outside.
    if ((first & 0xe000) !== 0x2000) return true;
    // Inside it: Teredo and IETF (2001::/23), documentation (2001:db8::/32, 3fff::/20), 6to4 (2002::/16).
    if (first === 0x2001 && (second < 0x0200 || second === 0x0db8)) return true;
    if (first === 0x2002) return true;
    return first === 0x3fff && second < 0x1000;
  }
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true; // this network, private, loopback, multicast and reserved
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF assignments and TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  return (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113); // TEST-NET-2 and -3
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (isIpLiteralHost(host) && isPrivateIp(host.replace(/^\[/, "").replace(/\]$/, ""))) return true;
  return false;
}

type DnsLookup = (hostname: string) => Promise<{ address: string } | Array<{ address: string }>>;
const systemLookup: DnsLookup = (hostname) => nodeDnsLookup(hostname, { all: true, verbatim: true });
let dnsLookupImpl: DnsLookup = systemLookup;

/** Test seam: stub DNS resolution for rebinding cases; a stub may answer with one address or several. */
export function setDnsLookupForTests(fn: DnsLookup | null): void {
  dnsLookupImpl = fn ?? systemLookup;
}

/** Every address a hostname resolves to, since one private answer among public ones is enough to reach inside. */
async function resolveAll(hostname: string): Promise<string[]> {
  const answer = await dnsLookupImpl(hostname);
  return (Array.isArray(answer) ? answer : [answer]).map((a) => a.address);
}

/**
 * Validates a user-supplied URL before any outbound fetch.
 * https/http only, public DNS, no private IPs, standard web ports.
 */
export async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UnsafeUrlError(`Invalid URL: ${raw}`);
  }
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new UnsafeUrlError(`Only http(s) URLs are allowed, got ${url.protocol}`);
  }
  if (!allowedPorts.has(parsePort(url))) {
    throw new UnsafeUrlError(`Port ${parsePort(url)} is not allowed for outbound requests`);
  }
  const hostname = url.hostname.toLowerCase();
  if (isBlockedHostname(hostname)) {
    throw new UnsafeUrlError(`Blocked host: ${hostname}`);
  }
  if (isIpLiteralHost(hostname)) {
    const bare = hostname.replace(/^\[/, "").replace(/\]$/, "");
    if (isPrivateIp(bare)) throw new UnsafeUrlError(`Blocked IP: ${bare}`);
    return url;
  }
  const addresses = await resolveAll(hostname);
  const blocked = addresses.find(isPrivateIp);
  if (blocked !== undefined || !addresses.length) {
    throw new UnsafeUrlError(`Blocked IP for ${hostname}: ${blocked ?? "no address"}`);
  }
  return url;
}

/** Letters, digits, hyphens and dots only, so nothing in a token can move a request elsewhere with "@", "/" or "#". */
const PLAIN_HOSTNAME =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

/** A token's host must be a plain hostname, and resolve publicly unless it is inside the platform's own domain. */
export async function assertBoardHost(host: string, ownDomain: RegExp): Promise<void> {
  if (!PLAIN_HOSTNAME.test(host)) throw new UnsafeUrlError(`Not a plain hostname: ${host}`);
  if (ownDomain.test(host)) return;
  await assertPublicHttpUrl(`https://${host}/`);
}

/** Re-validates a redirect target before following it. */
export async function assertPublicRedirectUrl(raw: string): Promise<URL> {
  return assertPublicHttpUrl(raw);
}

/** A socket lookup that answers only when every address is public, so a name cannot resolve privately after a check. */
export function publicLookup(
  hostname: string,
  options: { all?: boolean },
  callback: (
    error: Error | null,
    address: string | Array<{ address: string; family: number }>,
    family?: number,
  ) => void,
): void {
  resolveAll(hostname).then(
    (addresses) => {
      const blocked = addresses.find(isPrivateIp);
      if (blocked !== undefined || !addresses.length) {
        callback(new UnsafeUrlError(`Blocked IP for ${hostname}: ${blocked ?? "no address"}`), "");
        return;
      }
      const families = addresses.map((address) => ({ address, family: isIP(address) }));
      if (options.all) callback(null, families);
      else callback(null, families[0].address, families[0].family);
    },
    (error: unknown) => callback(error instanceof Error ? error : new Error(String(error)), ""),
  );
}

const publicConnector = buildConnector({ lookup: publicLookup as never });

/** A dispatcher whose sockets reach only public addresses on web ports, checked as each opens (SECURITY.md). */
export const publicOnlyDispatcher = new Agent({
  connect: (options, callback) => {
    const host = options.hostname.replace(/^\[/, "").replace(/\]$/, "");
    const port = Number(options.port) || (options.protocol === "https:" ? 443 : 80);
    // A literal address never reaches the lookup, so it is checked here.
    if ((isIP(host) && isPrivateIp(host)) || !allowedPorts.has(port)) {
      callback(new UnsafeUrlError(`Blocked destination: ${options.hostname}:${port}`), null);
      return;
    }
    publicConnector(options, callback);
  },
});
