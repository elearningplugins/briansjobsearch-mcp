import { gateCatalog, normalizeCompanyName } from "./catalog.js";
import type { BoardResolver, CatalogRow } from "./catalog.js";
import { isExcludedBoard } from "./sources.js";

/**
 * The write-up of a change to the board catalog, for the person who decides
 * whether it ships.
 *
 * One template serves both ways boards reach the catalog: the weekly refresh
 * opens its pull request with it, and `bjs catalog --file-issue` files it as an
 * issue when someone offers the boards their runs found. A maintainer reads the
 * same sections in the same order either way, and every answer that can be
 * computed is computed, so neither author is left to fill in a form.
 *
 * Like the contribution file it describes, it carries boards and never
 * postings, which is what keeps it safe to post in public.
 */

/** Marks a body as one of these, so a workflow can label it wherever it was filed. */
export const CATALOG_CHANGE_MARKER = "<!-- bjs:catalog-change -->";

/** GitHub refuses an issue or pull request body longer than this. */
const BODY_MAX = 65_536;

export interface CatalogChange {
  /** A refresh rewrites the shipped file; a contribution offers boards to it. */
  kind: "refresh" | "contribution";
  catalogVersion: string;
  /** The shipped rows, which every count is measured against. */
  before: readonly CatalogRow[];
  added: readonly CatalogRow[];
  /** Shipped rows this change drops, with the gate's reason when it was the gate. */
  removed?: ReadonlyArray<{ row: CatalogRow; reason?: string }>;
  renamed?: ReadonlyArray<{ row: CatalogRow; from: string }>;
  /** Offered boards the structural gate refused. */
  rejected?: ReadonlyArray<{ row: CatalogRow; reason: string }>;
  /** Offered boards dropped because they are excluded for everyone. */
  excluded?: readonly CatalogRow[];
  /** Each source read, how many boards it listed, and how many of them are new. */
  origins?: ReadonlyArray<{ label: string; listed?: number; boards: number }>;
  /** The file's `source_dataset` before and after, when this change writes the file. */
  attribution?: { before?: string; after?: string };
  /** Gzipped size of the shipped file, when this change writes one. */
  bytes?: { before: number; after: number };
  /**
   * What a refresh built its rows from. The weekly run starts from the shipped
   * file and can only add, correct a slug name, or drop what the gate refuses;
   * an export from the dataset rebuilds every row, so any of them can change.
   */
  baseline?: "shipped" | "dataset";
}

export interface CatalogReport {
  title: string;
  body: string;
}

/**
 * Renders a change as a title and a Markdown body.
 *
 * Lists shrink until the body fits under GitHub's limit. A contribution keeps
 * its boards.json for as long as it fits, because that block is what a
 * maintainer merges; when it cannot fit, the body says which file to attach.
 */
export function renderCatalogChange(change: CatalogChange): CatalogReport {
  const title = changeTitle(change);
  for (const listed of [50, 10, 0]) {
    for (const withJson of change.kind === "contribution" ? [true, false] : [false]) {
      const body = changeBody(change, listed, withJson);
      if (body.length <= BODY_MAX) return { title, body };
    }
  }
  return { title, body: changeBody(change, 0, false).slice(0, BODY_MAX) };
}

/**
 * The boards a run learned, as the issue `bjs catalog --file-issue` files.
 *
 * They are checked the way a maintainer's promote will check them — excluded
 * boards and rows the gate refuses are set apart — so the person filing sees
 * what would ship before anyone else reads it.
 */
export function contributionReport(
  boards: ReadonlyArray<{ source: string; token: string; name: string }>,
  context: { catalogVersion: string; shipped: readonly CatalogRow[]; resolve: BoardResolver },
): CatalogReport | null {
  if (!boards.length) return null;
  const rows: CatalogRow[] = boards.map((b) => ({
    source: b.source as CatalogRow["source"],
    token: b.token,
    name: b.name ?? "",
    industry: "",
    country: "",
  }));
  const gated = gateCatalog(
    rows.filter((r) => !isExcludedBoard(r.source, r.token)),
    context.resolve,
  );
  return renderCatalogChange({
    kind: "contribution",
    catalogVersion: context.catalogVersion,
    before: context.shipped,
    added: gated.kept,
    rejected: gated.rejected,
    excluded: rows.filter((r) => isExcludedBoard(r.source, r.token)),
  });
}

function changeTitle(change: CatalogChange): string {
  if (change.kind === "contribution") {
    return `Boards: ${offered(change)} found that ${change.catalogVersion} does not have`;
  }
  const { added, removed = [], renamed = [] } = change;
  const parts = [
    added.length ? `adds ${count(added.length)}` : "",
    removed.length ? `removes ${count(removed.length)}` : "",
    renamed.length ? `renames ${count(renamed.length)}` : "",
  ].filter(Boolean);
  return `Boards: refresh ${parts.length ? parts.join(", ") : "changes nothing"}`;
}

function changeBody(change: CatalogChange, listed: number, withJson: boolean): string {
  const { added, removed = [], renamed = [], rejected = [], excluded = [] } = change;
  const refresh = change.kind === "refresh";
  const after = change.before.length + added.length - removed.length;
  const platforms = new Set(added.map((r) => r.source)).size;
  // A rename writes a name as surely as an addition does, so both are checked;
  // they are counted apart because only one of them grows the list.
  const names = [
    { label: "New boards", noun: "the new boards", ...nameReview(added) },
    { label: "Renamed rows", noun: "the renamed rows", ...nameReview(renamed.map((r) => r.row)) },
  ].filter((group) => group.rows > 0);
  const misnamed = names.reduce((n, group) => n + group.misfits.length, 0);
  const unfiltered = added.filter((r) => !r.industry && !r.country).length;

  const lines: string[] = [CATALOG_CHANGE_MARKER, "", "## Summary", ""];
  if (refresh) {
    lines.push(
      added.length || removed.length || renamed.length
        ? `Adds **${count(added.length)}** board(s) across ${platforms} platform(s): the shipped list (${change.catalogVersion}) ` +
            `goes from ${count(change.before.length)} to ${count(after)}. Removes ${count(removed.length)}. Renames ${count(renamed.length)}.`
        : `No changes: every board the sources list already ships in ${change.catalogVersion}.`,
    );
  } else {
    lines.push(
      `Found ${count(offered(change))} board(s) that the shipped list (${change.catalogVersion}) does not have, ` +
        `out of ${count(change.before.length)} it does. ` +
        `${count(added.length)} across ${platforms} platform(s) pass the checks below; ` +
        `merged, the list would hold ${count(after)}.`,
    );
  }

  lines.push("", "## Where they came from", "");
  if (refresh) {
    const origins = change.origins ?? [];
    if (origins.length) {
      lines.push("| Source | Listed | New boards |", "| --- | ---: | ---: |");
      for (const o of origins) {
        lines.push(`| ${text(o.label)} | ${o.listed === undefined ? "—" : count(o.listed)} | ${count(o.boards)} |`);
      }
      lines.push("");
    }
    lines.push(
      change.baseline === "dataset"
        ? "This export rebuilt every row from the dataset rather than from the shipped file, so any shipped row can be renamed or removed. Both are listed below."
        : "A refresh adds boards. It changes a shipped row only to replace a registry's slug with the registry's own display name, " +
            "and removes one only when the structural gate finds its token no longer addresses a board — listed under Removed, with the reason.",
    );
  } else {
    lines.push("These are boards this tool reached and read — a platform and a token, nothing about any posting.");
  }

  lines.push("", "## Changes by platform", "", ...platformTable(change), "");

  lines.push("## Checks", "");
  lines.push(
    `- **Gate:** ${count(added.length)} new board(s) make a URL that reads back as the same board.` +
      (rejected.length ? ` ${count(rejected.length)} offered row(s) did not and are left out; see below.` : ""),
  );
  if (excluded.length) {
    lines.push(`- **Excluded:** ${count(excluded.length)} board(s) are excluded for everyone and are left out.`);
  }
  if (names.length) {
    const parts = names.map(
      (group) =>
        `of ${group.noun}, ${count(group.unnamed)} have no name, ${count(group.slugs)} look like a slug ` +
        `and ${count(group.misfits.length)} share nothing with their token`,
    );
    lines.push(`- **Names:** ${parts.join("; ")} (question 2).`);
  }
  lines.push(`- **Existing rows:** ${count(removed.length)} removed, ${count(renamed.length)} renamed.`);
  const attribution = attributionLine(change.attribution);
  if (attribution) lines.push(`- **Attribution:** ${attribution}`);
  if (change.bytes) {
    const { before, after: size } = change.bytes;
    const delta = Math.round((size - before) / 1e3);
    lines.push(
      `- **Size:** ${mb(before)} → ${mb(size)} gzipped (${delta < 0 ? "−" : "+"}${count(Math.abs(delta))} KB).`,
    );
  }

  lines.push("", "## Review questions", "");
  lines.push(
    "1. **Additive, or does it change existing rows?** " +
      (removed.length || renamed.length
        ? `It changes existing rows: removes ${count(removed.length)}, renames ${count(renamed.length)}. ` +
          "Both are listed below. The rest is additive."
        : "Additive. No existing row changes."),
  );
  lines.push(
    "2. **Do the names belong to the boards?** " +
      `The names come from ${refresh ? "the source registries" : "the runs that found the boards"}, not from the boards themselves. ` +
      (misnamed
        ? "A name that shares nothing with its token usually means a parent company's name on a subsidiary's board. Open these before merging:"
        : "Every name shares a word or its initials with its token, or the token is an ID that names nothing."),
  );
  const shown = Math.min(listed, 25);
  for (const group of names) {
    if (!group.misfits.length) continue;
    lines.push(`   - **${group.label} (${count(group.misfits.length)}):**`);
    for (const row of group.misfits.slice(0, shown))
      lines.push(`     - ${code(`${row.source}:${row.token}`)} — ${text(row.name)}`);
    if (group.misfits.length > shown) lines.push(`     - …and ${count(group.misfits.length - shown)} more`);
  }
  lines.push(
    "3. **What can the checks not see?** The gate is structural. It proves that a token addresses a board, but it fetches nothing, " +
      "so it cannot tell a live board from an abandoned one, or a real company from a test fixture.",
  );
  lines.push(
    "4. **What else does it touch?** " +
      (unfiltered
        ? `${count(unfiltered)} new board(s) have no industry or country, so sweeps filtered by industry or country skip them; name lookups and unfiltered sweeps reach them.`
        : "Every new board has an industry or a country, so filtered sweeps can reach it.") +
      (renamed.length ? " Renamed rows change what a company-name lookup matches." : "") +
      (removed.length ? " Removed rows leave every sweep and lookup." : ""),
  );
  lines.push(
    "5. **Who picks it up?** " +
      (refresh
        ? "Data only, no code. The list ships in the npm package, so every install gets this with the next release."
        : "Nobody until a maintainer merges it. After that, every install gets it with the next release."),
  );

  lines.push("", "## Reviewer checklist", "");
  lines.push("- [ ] Opened a few of the new boards, and they list jobs");
  lines.push("- [ ] Checked the names under question 2");
  lines.push("- [ ] No placeholder or test tokens, such as `acme`, `example` or `*-fixture`");
  if (renamed.length) lines.push("- [ ] Spot-checked the renamed rows");
  if (removed.length) lines.push("- [ ] Agreed with the reason given for each removed row");

  if (added.length || removed.length || renamed.length || rejected.length) lines.push("", "## Boards", "");
  if (added.length) {
    lines.push(...detailsBlock(`Added (${count(added.length)})`, groupedRows(added, listed), listed, refresh));
  }
  if (removed.length) {
    const items = removed
      .slice(0, listed)
      .map(
        ({ row, reason }) =>
          `- ${code(`${row.source}:${row.token}`)}${row.name ? ` — ${text(row.name)}` : ""}${reason ? `: ${text(reason)}` : ""}`,
      );
    if (removed.length > listed && listed) items.push(`- …and ${count(removed.length - listed)} more`);
    lines.push(...detailsBlock(`Removed (${count(removed.length)})`, items, listed, refresh));
  }
  if (renamed.length) {
    const items = renamed
      .slice(0, listed)
      .map(({ row, from }) => `- ${code(`${row.source}:${row.token}`)} — ${text(from)} → ${text(row.name)}`);
    if (renamed.length > listed && listed) items.push(`- …and ${count(renamed.length - listed)} more`);
    lines.push(...detailsBlock(`Renamed (${count(renamed.length)})`, items, listed, refresh));
  }
  if (rejected.length) {
    const items = rejected
      .slice(0, listed)
      .map(({ row, reason }) => `- ${code(`${row.source}:${row.token}`)} — ${text(reason)}`);
    if (rejected.length > listed && listed) items.push(`- …and ${count(rejected.length - listed)} more`);
    lines.push(...detailsBlock(`Refused by the gate (${count(rejected.length)})`, items, listed, refresh));
  }

  if (!refresh && added.length) {
    lines.push("## To merge", "");
    if (withJson) {
      const boards = added.map((r) => ({ source: r.source, token: r.token, name: r.name }));
      lines.push(
        "Save the JSON below as `boards.json`, then:",
        "",
        "```sh",
        "npm run catalog:promote -- boards.json",
        "```",
        "",
        "<details><summary>boards.json</summary>",
        "",
        "```json",
        JSON.stringify(boards, null, 2),
        "```",
        "",
        "</details>",
        "",
      );
    } else {
      lines.push(
        "The list is too long to carry as JSON here. Attach the file `bjs catalog --export-learned` writes, " +
          "and a maintainer merges it with `npm run catalog:promote -- <file>`.",
        "",
      );
    }
  }

  return lines.join("\n").trimEnd() + "\n";
}

function platformTable(change: CatalogChange): string[] {
  const { added, removed = [], renamed = [] } = change;
  const before = tally(change.before);
  const plus = tally(added);
  const minus = tally(removed.map((r) => r.row));
  const moved = tally(renamed.map((r) => r.row));
  const touched = [...new Set([...plus.keys(), ...minus.keys(), ...moved.keys()])].sort(
    (a, b) =>
      (plus.get(b) ?? 0) - (plus.get(a) ?? 0) || (moved.get(b) ?? 0) - (moved.get(a) ?? 0) || a.localeCompare(b),
  );
  const withRenamed = renamed.length > 0;
  const last = change.kind === "refresh" ? "After" : "If merged";
  const rows = [
    `| Platform | Before | + | − |${withRenamed ? " Renamed |" : ""} ${last} |`,
    `| --- | ---: | ---: | ---: |${withRenamed ? " ---: |" : ""} ---: |`,
  ];
  for (const source of touched) {
    const b = before.get(source) ?? 0;
    const p = plus.get(source) ?? 0;
    const m = minus.get(source) ?? 0;
    rows.push(
      `| ${source} | ${count(b)} | ${count(p)} | ${count(m)} |${withRenamed ? ` ${count(moved.get(source) ?? 0)} |` : ""} ${count(b + p - m)} |`,
    );
  }
  rows.push(
    `| **Total** | **${count(change.before.length)}** | **${count(added.length)}** | **${count(removed.length)}** |` +
      `${withRenamed ? ` **${count(renamed.length)}** |` : ""} **${count(change.before.length + added.length - removed.length)}** |`,
  );
  return rows;
}

/** Rows grouped by platform, largest group first, each capped at `listed`. */
function groupedRows(rows: readonly CatalogRow[], listed: number): string[] {
  const bySource = new Map<string, CatalogRow[]>();
  for (const row of rows) {
    const list = bySource.get(row.source) ?? [];
    list.push(row);
    bySource.set(row.source, list);
  }
  const out: string[] = [];
  for (const [source, list] of [...bySource].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    out.push(`**${source} (${count(list.length)})**`, "");
    for (const row of list.slice(0, listed)) out.push(`- ${code(row.token)}${row.name ? ` — ${text(row.name)}` : ""}`);
    if (list.length > listed) out.push(`- …and ${count(list.length - listed)} more`);
    out.push("");
  }
  out.pop();
  return out;
}

function detailsBlock(summary: string, items: string[], listed: number, refresh: boolean): string[] {
  const body = listed
    ? items
    : [
        refresh
          ? "Too many to list here. The diff of `data/catalog/boards-v1.json.gz` has every row."
          : "Too many to list here. The file `bjs catalog --export-learned` writes has every board.",
      ];
  return [`<details><summary>${summary}</summary>`, "", ...body, "", "</details>", ""];
}

function attributionLine(attribution: CatalogChange["attribution"]): string | null {
  if (!attribution) return null;
  const before = entries(attribution.before);
  const after = entries(attribution.after);
  const gained = after.filter((e) => !before.includes(e));
  const lost = before.filter((e) => !after.includes(e));
  const parts: string[] = [];
  if (lost.length) parts.push(`**drops** ${lost.map((e) => code(e)).join(", ")}`);
  else parts.push(`keeps all ${before.length} earlier entr${before.length === 1 ? "y" : "ies"}`);
  if (gained.length) parts.push(`adds ${gained.map((e) => code(e)).join(", ")}`);
  return `${parts.join("; ")}.`;
}

function entries(value: string | undefined): string[] {
  return (value ?? "")
    .split(";")
    .map((e) => e.trim())
    .filter(Boolean);
}

/** A name written as a registry key rather than a company name. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

/** Tokens that are IDs or hosts, which say nothing about who owns the board. */
const OPAQUE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|oraclecloud\.com/i;

/** How many of these rows have no name, a slug for a name, or a name that does not fit the token. */
function nameReview(rows: readonly CatalogRow[]): {
  rows: number;
  unnamed: number;
  slugs: number;
  misfits: CatalogRow[];
} {
  return {
    rows: rows.length,
    unnamed: rows.filter((r) => !r.name.trim()).length,
    slugs: rows.filter((r) => SLUG.test(r.name)).length,
    misfits: rows.filter((r) => !nameFitsToken(r)),
  };
}

/**
 * Whether a board's name and its token plausibly describe the same company.
 *
 * A rough test, used only to point a reviewer at rows worth opening: the
 * name's words, run together, or its initials appear in the token. It is what
 * surfaces a parent company's name on a subsidiary's board — BAE Systems on
 * `in-space`, Bunge on `viterra` — which no structural check can see.
 */
function nameFitsToken(row: CatalogRow): boolean {
  if (!row.name.trim() || OPAQUE.test(row.token)) return true;
  const token = row.token.toLowerCase().replace(/[^a-z0-9]/g, "");
  const words = normalizeCompanyName(row.name)
    .split(/[\s-]+/)
    .filter(Boolean);
  const compact = words.join("");
  if (compact.length >= 2 && token.includes(compact)) return true;
  if (words.some((w) => w.length >= 3 && token.includes(w))) return true;
  const initials = words.map((w) => w[0]).join("");
  return initials.length >= 2 && token.includes(initials);
}

function offered(change: CatalogChange): number {
  return change.added.length + (change.rejected?.length ?? 0) + (change.excluded?.length ?? 0);
}

function tally(rows: readonly CatalogRow[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.source, (counts.get(row.source) ?? 0) + 1);
  return counts;
}

function count(n: number): string {
  return n.toLocaleString("en-US");
}

function mb(bytes: number): string {
  return `${(bytes / 1e6).toFixed(2)} MB`;
}

/**
 * Text from a registry or a search, made inert: no markup, nothing that breaks
 * a table, and no @-mention that would notify a stranger.
 */
function text(value: string): string {
  return value
    .replace(/[\\`*_[\]|#~]/g, "\\$&")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, "@\u200b");
}

function code(value: string): string {
  return value.includes("`") ? `\`\` ${value} \`\`` : `\`${value}\``;
}
