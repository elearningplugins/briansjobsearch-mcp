import { careerUrl, loadCatalog, type CatalogRow } from "./catalog.js";

/** Why a sweep has no full read of a board: still refused with HTTP 429, refused or broken outright, on a page that failed, never asked because its host could not be confirmed public or its postings are not openings, or read only in part. */
type SkipReason = "rate_limited" | "unreadable" | "failed_page" | "unconfirmed_host" | "excluded" | "partial";

export interface SkippedBoard {
  source: string;
  token: string;
  reason: SkipReason;
}

/** Most serious first: a board both refused and part-read was refused. */
const SEVERITY: SkipReason[] = ["rate_limited", "unreadable", "failed_page", "unconfirmed_host", "excluded", "partial"];

const REASON_TEXT: Record<SkipReason, string> = {
  rate_limited: "still refused with HTTP 429 (rate-limited)",
  unreadable: "could not be read",
  failed_page: "its page of boards failed",
  unconfirmed_host: "not asked: its host could not be confirmed as a public web address",
  excluded: "not asked: its postings are not distinct openings",
  partial: "read only in part",
};

/** One entry per board, under the most serious reason it was skipped for, in the order boards were first seen. */
export function mergeSkipped(skipped: SkippedBoard[]): SkippedBoard[] {
  const kept = new Map<string, SkippedBoard>();
  for (const board of skipped) {
    const key = `${board.source}:${board.token}`;
    const held = kept.get(key);
    if (!held || SEVERITY.indexOf(board.reason) < SEVERITY.indexOf(held.reason)) kept.set(key, { ...board });
  }
  return [...kept.values()];
}

/** A CSV cell, quoted when it must be, and with a leading formula character neutralised so a spreadsheet shows it as text. */
function cell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) || safe !== value ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A board's public link, or "" for a platform with no link template. */
function boardUrl(row: CatalogRow): string {
  try {
    return careerUrl(row);
  } catch {
    return "";
  }
}

/** The skipped boards as a CSV a spreadsheet opens, sorted by platform then token, with each board's company and link from the list. */
export function skippedBoardsCsv(skipped: SkippedBoard[], catalog: CatalogRow[] = loadCatalog()): string {
  const rows = new Map(catalog.map((row) => [`${row.source}:${row.token}`, row]));
  const lines = mergeSkipped(skipped)
    .sort((a, b) => a.source.localeCompare(b.source) || a.token.localeCompare(b.token))
    .map((board) => {
      const row = rows.get(`${board.source}:${board.token}`);
      const url = boardUrl(row ?? ({ ...board, name: "", industry: "", country: "" } as CatalogRow));
      return [board.source, board.token, row?.name ?? "", url, REASON_TEXT[board.reason]].map(cell).join(",");
    });
  return `${["platform", "token", "company", "board_url", "reason"].join(",")}\n${lines.map((line) => `${line}\n`).join("")}`;
}
