/**
 * The in-page extractor, injected into a rendered SERP.
 *
 * Adapted from `search-parser.js` in the Brian's Job Search Chrome extension,
 * which has already been hardened against the failure modes that matter here:
 * challenge and consent pages, Google's `/url?q=` redirect wrappers, internal
 * engine links masquerading as results, and — most importantly — never letting
 * a markup change turn into a false "no results" answer.
 *
 * Extended to return the title and snippet alongside the URL, which the
 * extension did not need (it only counted).
 */
export const SERP_EXTRACTOR = String.raw`
(() => {
  const engineId = "__ENGINE__";
  const bodyText = (document.body?.innerText || "").toLowerCase();
  const host = location.hostname.toLowerCase().replace(/^www\./, "");
  const path = location.pathname || "/";

  const blockedPhrases = {
    google: [
      "our systems have detected unusual traffic",
      "unusual traffic from your computer network",
      "to continue, please type the characters below"
    ],
    duckduckgo: ["automated requests", "please complete the following challenge", "anomaly detected"],
    bing: ["our services aren't available right now", "verify you are human", "unusual traffic"],
    brave: ["verify you are human", "too many requests", "rate limit"],
    startpage: ["verify you are human", "too many requests", "automated requests"]
  };

  const hasChallengeElement = Boolean(document.querySelector(
    'iframe[src*="recaptcha"], iframe[src*="captcha"], form[action*="/sorry/"], [class*="captcha" i], [id*="captcha" i]'
  ));

  if (engineId === "google" && host === "consent.google.com") {
    return { status: "consent", message: "Google redirected to its consent page. Open Google once in this browser and accept it." };
  }
  if (
    (engineId === "google" && path.startsWith("/sorry/")) ||
    hasChallengeElement ||
    (blockedPhrases[engineId] || []).some(p => bodyText.includes(p))
  ) {
    return { status: "blocked", message: engineId + " served a challenge or rate-limit page." };
  }

  const zeroPhrases = {
    google: ["did not match any documents", "no results found for"],
    duckduckgo: ["no results found for", "no more results"],
    bing: ["there are no results for", "no results found for"],
    brave: ["no results found", "no results for"],
    startpage: ["no results found", "no results for"]
  };

  const selectors = {
    google: ["#search a[href]:has(h3)", "#rso a[href]:has(h3)"],
    duckduckgo: [
      '[data-testid="result"] a[data-testid="result-title-a"][href]',
      'article[data-testid="result"] h2 a[href]',
      "#links .result__a[href]"
    ],
    bing: ["#b_results li.b_algo h2 a[href]", "#b_results .b_algo h2 a[href]"],
    brave: ['main .snippet[data-type="web"] a[href]', "main .snippet h3 a[href]", "main h3 a[href]"],
    startpage: [".w-gl__result-title[href]", ".w-gl__result h3 a[href]", "main h3 a[href]"]
  };

  const engineHosts = {
    google: ["google.com", "gstatic.com", "googleusercontent.com"],
    duckduckgo: ["duckduckgo.com"],
    bing: ["bing.com", "microsoft.com"],
    brave: ["brave.com"],
    startpage: ["startpage.com"]
  };

  const isInternal = h => (engineHosts[engineId] || []).some(d => h === d || h.endsWith("." + d));

  function normalizeHref(href) {
    try {
      const url = new URL(href, location.href);
      // Google exposes redirects as /url?q=https://... — resolve the destination.
      if (engineId === "google" && isInternal(url.hostname.replace(/^www\./, "")) && url.pathname === "/url") {
        const dest = url.searchParams.get("q") || url.searchParams.get("url");
        if (dest) return normalizeHref(dest);
      }
      if (!/^https?:$/.test(url.protocol)) return null;
      if (isInternal(url.hostname.toLowerCase().replace(/^www\./, ""))) return null;
      url.hash = "";
      return url.href;
    } catch { return null; }
  }

  const clean = s => (s || "").replace(/\s+/g, " ").trim();

  /** The result container an anchor sits in, for pulling the snippet text. */
  function containerFor(anchor) {
    return anchor.closest(
      '[data-testid="result"], .b_algo, .snippet, .w-gl__result, #rso > div, #search div[data-hveid], .result'
    ) || anchor.parentElement;
  }

  function snippetFor(anchor, title) {
    const box = containerFor(anchor);
    if (!box) return "";
    let text = clean(box.innerText || "");
    if (title && text.startsWith(title)) text = text.slice(title.length);
    return clean(text).slice(0, 400);
  }

  const seen = new Set();
  const results = [];
  let organicCount = 0;

  /**
   * Google no longer exposes the destination in the href. As of late 2026 an
   * organic result links to /goto?url=<opaque>, where the payload is an
   * encoded blob, not the URL — and the ping attribute carries the same blob. Every
   * result therefore normalises to "internal" and is dropped, and a working SERP
   * is reported as "no organic-result DOM could be identified".
   *
   * The destination does survive in the result's <cite>, as a display URL:
   *   "https://job-boards.greenhouse.io › wedgewoodpharmacy › jobs"
   * Breadcrumb separators for slashes, and a trailing ellipsis where it was
   * truncated. That is lossy, so it is a fallback and never preferred — but
   * host plus leading path is exactly what board discovery needs, so a lossy
   * URL here is worth far more than no result at all.
   */
  function citeUrl(anchor) {
    const box = containerFor(anchor);
    const cite = box && box.querySelector("cite");
    let text = clean(cite && cite.innerText);
    if (!text) return null;
    // A truncated segment cannot be reconstructed; keep what is certain.
    const truncated = /[…]|\.\.\./.test(text);
    text = text.replace(/[…]|\.\.\./g, "");
    const parts = text.split("›").map(p => p.trim()).filter(Boolean);
    if (!parts.length) return null;
    let base = parts[0];
    if (!/^https?:\/\//i.test(base)) base = "https://" + base;
    let url;
    try { url = new URL(base); } catch { return null; }
    // Drop the last segment when the cite was elided: it is a prefix, not a path.
    const segs = parts.slice(1);
    if (truncated && segs.length) segs.pop();
    url.pathname = "/" + segs.map(encodeURIComponent).join("/");
    return url.href.replace(/\/$/, "");
  }

  const add = anchor => {
    const url = normalizeHref(anchor.href) || citeUrl(anchor);
    if (!url) return;
    organicCount++;
    if (seen.has(url)) return;
    seen.add(url);
    const heading = anchor.querySelector("h3, h2") || anchor.closest("h3, h2");
    const title = clean(heading ? heading.innerText : anchor.innerText);
    results.push({ url, title, snippet: snippetFor(anchor, title) });
  };

  for (const selector of selectors[engineId] || []) {
    for (const anchor of document.querySelectorAll(selector)) add(anchor);
  }

  // Heading-link fallback for markup changes, scoped to the result region so
  // navigation and footer links cannot masquerade as results.
  if (results.length === 0) {
    const root = document.querySelector("main, #search, #b_results, #links") || document.body;
    for (const heading of root.querySelectorAll("h2, h3")) {
      const anchor = heading.closest("a[href]") || heading.querySelector("a[href]");
      if (anchor) add(anchor);
    }
  }

  if (results.length > 0) return { status: "ok", results };

  // Only trust a zero when no organic link was found at all, so a snippet
  // containing "no results found" cannot fake an empty SERP.
  if (organicCount === 0 && (zeroPhrases[engineId] || []).some(p => bodyText.includes(p))) {
    return { status: "ok", results: [] };
  }
  return { status: "error", message: engineId + " loaded but no organic-result DOM could be identified." };
})()
`;

export function extractorFor(engineId: string): string {
  return SERP_EXTRACTOR.replace("__ENGINE__", engineId);
}
