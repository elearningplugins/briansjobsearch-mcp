import { lookup as nodeDnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeUrlError";
  }
}

/** Ports allowed for outbound user-controlled fetches. */
const ALLOWED_PORTS = new Set([80, 443]);

function parsePort(url: URL): number {
  if (url.port) return Number(url.port);
  return url.protocol === "https:" ? 443 : 80;
}

/** True when the hostname is a literal IP (v4 or v6). */
export function isIpLiteralHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[/, "").replace(/\]$/, "");
  return isIP(bare) !== 0;
}

function normalizeIpv4Mapped(address: string): string {
  const lower = address.toLowerCase();
  if (lower.startsWith("::ffff:")) return lower.slice(7);
  return lower;
}

/** True for loopback, private, link-local, and metadata addresses. */
export function isPrivateIp(address: string): boolean {
  const ip = normalizeIpv4Mapped(address);
  if (ip === "::1" || ip === "0:0:0:0:0:0:0:1") return true;
  if (ip.includes(":")) {
    const lower = ip.toLowerCase();
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
    if (lower.startsWith("fe8") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb"))
      return true; // link-local
    return false;
  }
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts;
  if (a === 0) return true;
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  return false;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (isIpLiteralHost(host) && isPrivateIp(host.replace(/^\[/, "").replace(/\]$/, ""))) return true;
  return false;
}

type DnsLookup = (hostname: string) => Promise<{ address: string }>;
let dnsLookupImpl: DnsLookup = (hostname) => nodeDnsLookup(hostname, { verbatim: true });

/** Test seam: stub DNS resolution for rebinding cases. */
export function setDnsLookupForTests(fn: DnsLookup | null): void {
  dnsLookupImpl = fn ?? ((hostname) => nodeDnsLookup(hostname, { verbatim: true }));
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
  if (!ALLOWED_PORTS.has(parsePort(url))) {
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
  const resolved = await dnsLookupImpl(hostname);
  if (isPrivateIp(resolved.address)) {
    throw new UnsafeUrlError(`Blocked IP for ${hostname}: ${resolved.address}`);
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
