/** Decodes the numeric references and the named entities employers actually type, so stripped markup reads as text. */
export function decodeEntities(text: string): string {
  return (
    text
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
      .replace(/&nbsp;/gi, " ")
      // Esri writes pay as "$79,664 &mdash; $133,120 USD"; undecoded, only the ceiling is read.
      .replace(/&[mn]dash;/gi, "\u2014")
      .replace(/&hellip;/gi, "…")
      .replace(/&[lr]squo;/gi, "'")
      .replace(/&[lr]dquo;/gi, '"')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;|&#39;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      // Ampersand last, so "&amp;lt;" does not become "<".
      .replace(/&amp;/gi, "&")
  );
}

/** Board descriptions arrive as escaped HTML; keyword matching and pay reading want words. Entities first, so &mdash; is seen, then tags, then entities again for escaped markup's "&amp;amp;". */
export function plainText(html: string): string {
  return decodeEntities(decodeEntities(html).replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

/** Removes markup until none is left, so a tag split to survive one pass ("<scr<b>ipt>") is removed too. */
export function stripTags(html: string, replacement = ""): string {
  let previous: string;
  let text = html;
  do {
    previous = text;
    text = text.replace(/<[^>]*>/g, replacement);
  } while (text !== previous);
  return text;
}

/** A search result's markup as one line of text: tags removed, then entities decoded once, so "&amp;lt;" stays "&lt;". */
export function htmlText(html: string): string {
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}
