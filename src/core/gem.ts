import { httpFetch, httpTextPrefix } from "./http.js";
import { decodeEntities, plainText } from "./entities.js";
import { extractSalary } from "../enrich/salary.js";
import { classifyWorkplace, remoteForWorkplace } from "./location.js";
import { rec, text, type JsonRecord } from "./json.js";
import { log } from "../log.js";
import type { Workplace } from "./types.js";

/** Gem's public job board API, keyed by the board's vanity path: `/job_posts/` lists every open posting, `/job_posts/<id>` one of them. */
export const GEM_API = "https://api.gem.com/job_board/v0";

/** The board and posting id of a jobs.gem.com link, or null when it names no posting. */
export function parseGemUrl(url: string): { board: string; id: string } | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.toLowerCase() !== "jobs.gem.com") return null;
    const [board, id] = parsed.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    return board && id ? { board, id } : null;
  } catch {
    return null;
  }
}

/** How Gem says a job is worked: remote, hybrid or in_office. */
function gemWorkplace(type: string, place: string, title: string): Workplace | null {
  if (type === "remote") return "remote";
  if (type === "hybrid") return "hybrid";
  if (type === "in_office") return "onsite";
  return classifyWorkplace(null, `${place} ${title}`);
}

/** A Gem posting in the board reader's shape; `first_published_at` is its publish time, while `updated_at` moves on every edit and never dates it. */
export function gemPosting(post: JsonRecord, company: string, wantText = false) {
  const title = text(post.title).trim();
  const location = text(rec(post.location).name).trim();
  const description = text(post.content_plain) || plainText(text(post.content));
  const workplace = gemWorkplace(text(post.location_type), location, title);
  return {
    title,
    company,
    location,
    posted_at: text(post.first_published_at) || null,
    apply_url: text(post.absolute_url),
    snippet: description.slice(0, 300),
    text: wantText ? description : undefined,
    workplace,
    remote: remoteForWorkplace(workplace, false),
    salary: extractSalary(description) || null,
  };
}

/** Every open posting on a Gem board; null when the board does not answer, "unparseable" when it answers with anything but a list of postings. */
export async function gemBoard(board: string): Promise<JsonRecord[] | null | "unparseable"> {
  const response = await httpFetch(`${GEM_API}/${encodeURIComponent(board)}/job_posts/`, {
    timeoutMs: 20_000,
    retries: 1,
  });
  if (!response.ok) return null;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return "unparseable";
  }
  // An error object or a maintenance page is not an empty board, which Gem states as [].
  if (!Array.isArray(body)) return "unparseable";
  return body.filter((post): post is JsonRecord => Boolean(post) && typeof post === "object");
}

/** One Gem posting from the API; "gone" when the API answers 404, which it does for a closed posting whose page still answers 200 with the board. */
export async function gemPost(board: string, id: string): Promise<JsonRecord | "gone" | null> {
  const response = await httpFetch(`${GEM_API}/${encodeURIComponent(board)}/job_posts/${encodeURIComponent(id)}`, {
    timeoutMs: 12_000,
    retries: 1,
  });
  if (response.status === 404) return "gone";
  if (!response.ok) return null;
  const post = rec(await response.json());
  return text(post.title) ? post : null;
}

/** How long a board's name is reused before its page is read again, since an employer can rename its board. */
const BOARD_NAME_TTL_MS = 24 * 3_600_000;

const boardNames = new Map<string, { at: number; name: Promise<string> }>();

/** The employer's name from its board page's title, "Spotnana Careers"; "" when the page does not say. The API names no employer, and a posting page's title is the job's. */
export function gemBoardName(board: string): Promise<string> {
  const key = board.toLowerCase();
  const now = Date.now();
  const kept = boardNames.get(key);
  if (kept && now - kept.at < BOARD_NAME_TTL_MS) return kept.name;
  if (boardNames.size >= 2_000) {
    for (const [k, v] of boardNames) if (now - v.at >= BOARD_NAME_TTL_MS) boardNames.delete(k);
    if (boardNames.size >= 2_000) boardNames.delete(boardNames.keys().next().value!);
  }
  // Shared while in flight, kept only once it names someone: a failed or empty read is asked again next time.
  const entry = { at: now, name: readBoardName(board) };
  boardNames.set(key, entry);
  void entry.name.then((name) => {
    if (!name && boardNames.get(key) === entry) boardNames.delete(key);
  });
  return entry.name;
}

async function readBoardName(board: string): Promise<string> {
  try {
    const page = await httpTextPrefix(`https://jobs.gem.com/${encodeURIComponent(board)}`, {
      timeoutMs: 10_000,
      retries: 0,
      enough: (html) => html.includes("</title>"),
    });
    if (!page.ok) return "";
    const title = decodeEntities(page.text.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim();
    const name = title.match(/^(.+?)\s+(?:careers|jobs)$/i)?.[1]?.trim() ?? "";
    return name.length >= 2 && name.length <= 80 ? name : "";
  } catch (error) {
    log.debug("gem board name lookup failed", { board, error: String(error) });
    return "";
  }
}
