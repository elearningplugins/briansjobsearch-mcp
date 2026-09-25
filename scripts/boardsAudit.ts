#!/usr/bin/env node
/** Lists shipped Zoho rows named for another company (#95): boardsAudit [--out f] [--review f] [--limit N]. */
import { gunzipSync } from "node:zlib";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeCatalog, CATALOG_FILE, type CatalogRow, type EncodedCatalog } from "../src/core/catalog.js";
import { relatedCompany, sameCompany } from "../src/core/boardIdentity.js";
import { httpTextPrefix, mapLimit } from "../src/core/http.js";
import { splitZohoToken, zohoHost } from "../src/core/expandBoards.js";
import { firstWordToken } from "../src/core/resolveBoard.js";
import { ZOHO_SITE_NAME, zohoStatedName } from "../src/core/zoho.js";

/** "wrong" rows are renamed; "disputed" rows are the dataset's word against the board's, for a person to settle. */
export type AuditVerdict = "agrees" | "related" | "wrong" | "disputed" | "unnamed" | "unreachable";

export interface AuditedRow {
  row: CatalogRow;
  verdict: AuditVerdict;
  /** The name the board states about itself; "" when it states none or could not be read. */
  stated: string;
}

/** A rename for `catalog:rename`; industry and country are cleared, as they described the company the row named. */
export interface AuditRename {
  source: string;
  token: string;
  name: string;
  industry?: string;
  country?: string;
}

/** Judges a row against its board's own name, trusting the company dataset's pairing more than any other row's. */
export function judgeRow(row: CatalogRow, stated: string): AuditVerdict {
  if (!stated) return "unnamed";
  if (sameCompany(row.name, stated)) return "agrees";
  // A legal name looks just like a stranger ("CredPal" is "Crednet Technologies"), so a person decides.
  if (row.industry || row.country) return relatedCompany(row.name, stated) ? "related" : "disputed";
  // Any other row's name is only what someone called the token, and a first-word match is how guesses were promoted.
  if (firstWordToken(row.name) === splitZohoToken(row.token)[0]) return "wrong";
  return relatedCompany(row.name, stated) ? "related" : "wrong";
}

/** The rows with one verdict as renames to the board's own name, clearing the metadata of the company they named. */
export function auditRenames(audited: AuditedRow[], verdict: AuditVerdict): AuditRename[] {
  return audited
    .filter((a) => a.verdict === verdict)
    .map(({ row, stated }) => ({
      source: row.source,
      token: row.token,
      name: stated,
      ...(row.industry ? { industry: "" } : {}),
      ...(row.country ? { country: "" } : {}),
    }));
}

/** Reads the head of a Zoho Careers page, where `og:site_name` sits, rather than the 1.7MB portal behind it. */
async function zohoName(token: string): Promise<{ ok: boolean; stated: string }> {
  try {
    const page = await httpTextPrefix(`https://${zohoHost(token)}/jobs/Careers`, {
      timeoutMs: 20_000,
      retries: 1,
      maxBytes: 256 * 1024,
      enough: (html) => ZOHO_SITE_NAME.test(html),
    });
    return { ok: page.ok, stated: page.ok ? zohoStatedName(page.text) : "" };
  } catch {
    return { ok: false, stated: "" };
  }
}

function flag(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

export async function runBoardsAudit(args = process.argv.slice(2)): Promise<number> {
  const here = dirname(fileURLToPath(import.meta.url));
  const catalogPath = resolve(here, "../../data/catalog", CATALOG_FILE);
  const out = flag(args, "--out");
  const review = flag(args, "--review");
  const limit = Number(flag(args, "--limit") ?? Number.POSITIVE_INFINITY);
  const concurrency = Math.max(1, Number(flag(args, "--concurrency") ?? 6));

  const decoded = decodeCatalog(JSON.parse(gunzipSync(readFileSync(catalogPath)).toString()) as EncodedCatalog);
  const rows = decoded.rows.filter((row) => row.source === "zoho").slice(0, limit);
  console.error(`auditing ${rows.length} Zoho board(s), ${concurrency} at a time`);

  let done = 0;
  const audited = await mapLimit(rows, concurrency, async (row): Promise<AuditedRow> => {
    const { ok, stated } = await zohoName(row.token);
    if (++done % 250 === 0) console.error(`  ${done}/${rows.length}`);
    return { row, stated, verdict: ok ? judgeRow(row, stated) : "unreachable" };
  });

  const count = (verdict: AuditVerdict) => audited.filter((a) => a.verdict === verdict).length;
  console.error(`agrees      ${count("agrees")}`);
  console.error(`related     ${count("related")} (one company spelled two ways; left alone)`);
  console.error(`unnamed     ${count("unnamed")} (no og:site_name: a catch-all page, or a portal that names no one)`);
  console.error(`unreachable ${count("unreachable")}`);
  for (const verdict of ["wrong", "disputed"] as const) {
    console.error(`${verdict.padEnd(11)} ${count(verdict)}:`);
    for (const { row, stated } of audited.filter((a) => a.verdict === verdict)) {
      console.error(`  zoho:${row.token.padEnd(28)} ${JSON.stringify(row.name)} -> ${JSON.stringify(stated)}`);
    }
  }

  const write = (file: string | undefined, verdict: AuditVerdict) => {
    if (!file) return;
    writeFileSync(resolve(file), JSON.stringify(auditRenames(audited, verdict), null, 2) + "\n");
    console.error(`wrote ${count(verdict)} ${verdict} row(s) to ${file}`);
  };
  write(out, "wrong");
  write(review, "disputed");
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runBoardsAudit();
}
