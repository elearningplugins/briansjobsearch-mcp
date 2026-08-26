/**
 * Zoho Recruit Careers-page helpers shared by expand_boards and resolveBoard.
 * Kept out of expandBoards.ts so name-resolve can import them without a cycle.
 */

/** Decode the HTML-entity JSON Zoho embeds in hidden Careers inputs. */
export function decodeZohoEmbeddedJson<T = unknown>(encoded: string): T | null {
  try {
    return JSON.parse(
      encoded
        .replace(/&#34;/g, '"')
        .replace(/&amp;/g, "&")
        .replace(/&#39;/g, "'")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">"),
    ) as T;
  } catch {
    return null;
  }
}

/** Pull the open-roles array from a Zoho Careers HTML page. */
export function parseZohoJobsList(html: string): Array<Record<string, any>> {
  const match =
    html.match(/value="(\[\{&#34;Client_Name[^"]*)"\s+id="jobs"/) ||
    html.match(/id="jobs"\s+value="(\[\{&#34;Client_Name[^"]*)"/);
  if (!match) return [];
  const list = decodeZohoEmbeddedJson<Array<Record<string, any>>>(match[1]);
  return Array.isArray(list) ? list : [];
}

/** Employer name from Careers HTML (`company_name` or og tags). */
export function parseZohoCompanyName(html: string, fallbackToken: string): string {
  const embedded = html.match(/&#34;company_name&#34;:&#34;([^&]+)&#34;/);
  if (embedded?.[1]) {
    return embedded[1]
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&#39;/g, "'");
  }
  const og = html.match(/property="og:site_name"\s+content="([^"]+)"/i);
  if (og?.[1]) return og[1];
  return fallbackToken
    .replace(/[-_]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((word) =>
      word.length > 3 && word === word.toLowerCase() ? word[0].toUpperCase() + word.slice(1) : word,
    )
    .join(" ");
}

export function zohoTitleSlug(title: string): string {
  return title.replace(/[^\w\s-]/g, "").trim().replace(/\s+/g, "-");
}

/** True when the HTML looks like a Zoho public Careers portal. */
export function isZohoCareersPortal(html: string): boolean {
  return /\bid=["']jobs["']/.test(html);
}
