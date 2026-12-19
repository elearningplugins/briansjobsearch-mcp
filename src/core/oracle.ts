import { loadCatalog } from "./catalog.js";
import { decodeEntities } from "./entities.js";
import { httpFetch } from "./http.js";

/** An employer's name from the title it gave its career site, "ELCA Global Career site" being ELCA; "" when the title is only generic words. */
export function employerFromSiteName(siteName: string): string {
  return decodeEntities(siteName)
    .replace(/^\s*(careers|jobs) (at|with) /i, "")
    .replace(
      /[\s|–-]*\b((external|global|professional|experienced|lateral|campus)\s+)*(careers?|jobs?|hiring|recruitment|candidate experience)\b.*$/i,
      "",
    )
    .trim();
}

/** A catalog name made from Oracle's server code ("Eeho", "Fa Extu Saasfaprod1") names no employer. */
function isServerCode(name: string, host: string): boolean {
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, "");
  const code = plain(name);
  return !code || /saasfaprod/.test(code) || (code.length <= 6 && code === plain(host.split(".")[0] ?? ""));
}

/** The employer the catalog records for this Oracle site, or for another site on the same host. */
export function catalogOracleEmployer(host: string, site: string): string {
  const rows = loadCatalog().filter((row) => row.source === "oracle" && row.token.startsWith(`${host}:`));
  const exact = rows.filter((row) => row.token === `${host}:${site}`);
  for (const row of [...exact, ...rows]) {
    const name = isServerCode(row.name, host) ? "" : employerFromSiteName(row.name);
    if (name) return name;
  }
  return "";
}

/** Who an Oracle career site hires for: the catalog's name, else the site's own title, else "" rather than the server code in its hostname. */
export async function oracleEmployer(host: string, site: string): Promise<string> {
  const known = catalogOracleEmployer(host, site);
  if (known) return known;
  try {
    const response = await httpFetch(`https://${host}/hcmUI/CandidateExperience/en/sites/${site}`, {
      headers: { accept: "text/html" },
      timeoutMs: 12_000,
      retries: 0,
      publicOnly: true,
    });
    const html = response.ok ? (await response.text()).slice(0, 100_000) : "";
    return employerFromSiteName(html.match(/og:site_name"\s+content="([^"]*)/i)?.[1] ?? "");
  } catch {
    // A name is worth one request, never the board.
    return "";
  }
}
