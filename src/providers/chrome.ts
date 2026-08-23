import { RateLimitedError } from "../core/http.js";
import type { DiscoveryQuery } from "../core/queries.js";
import { googleTimeParam } from "../core/searchPlan.js";
import type { RawHit } from "../core/types.js";
import { log } from "../log.js";
import { CdpClient, openPage, type PageHandle } from "./cdp.js";
import { extractorFor } from "./serpExtractor.js";
import type { SearchProvider } from "./types.js";

export const DEFAULT_CDP_ENDPOINT = "http://127.0.0.1:9333";

interface ExtractResult {
  status: "ok" | "blocked" | "consent" | "error";
  message?: string;
  results?: Array<{ url: string; title: string; snippet: string }>;
}

/** Engine SERP URLs, using each engine's own recency filter. */
function serpUrl(engine: string, query: string, hours: number): string {
  const q = encodeURIComponent(query);
  switch (engine) {
    case "google":
      return `https://www.google.com/search?q=${q}&num=20${googleTimeParam(hours)}`;
    case "bing": {
      const code = hours <= 24 ? "ez1" : hours <= 24 * 7 ? "ez2" : "ez3";
      return `https://www.bing.com/search?q=${q}&filters=ex1%3a%22${code}%22`;
    }
    case "duckduckgo": {
      const df = hours <= 24 ? "d" : hours <= 24 * 7 ? "w" : hours <= 24 * 31 ? "m" : "y";
      return `https://duckduckgo.com/?q=${q}&df=${df}`;
    }
    case "brave": {
      const tf = hours <= 24 ? "pd" : hours <= 24 * 7 ? "pw" : hours <= 24 * 31 ? "pm" : "py";
      return `https://search.brave.com/search?q=${q}&tf=${tf}`;
    }
    default:
      throw new Error(`unsupported engine: ${engine}`);
  }
}

/**
 * Runs each search in a real local Chrome over the DevTools Protocol, rather
 * than scraping an engine's HTML endpoint over plain fetch.
 *
 * This is the reliable way to execute the methodology locally. A real browser
 * gets the real SERP — it runs the page's JavaScript, carries a normal profile,
 * and is not the obviously-automated traffic that HTML endpoints challenge on
 * sight. It also means Google is usable, and Google is what the BJS
 * methodology is actually tuned for.
 *
 * Point it at any Chrome started with `--remote-debugging-port`; the Brian's
 * Job Search extension repo ships `tests/skills/extension-dev-session/scripts/launch.sh`,
 * which brings up an isolated Chrome for Testing on port 9333.
 */
export class ChromeProvider implements SearchProvider {
  readonly name: string;
  // One tab at a time, well spaced: a real browser searching like a person is
  // the point, and two tabs at once gives that away immediately.
  readonly concurrency = 1;
  readonly minIntervalMs: number;

  private client?: CdpClient;
  /** Notices worth showing the user, drained into the run's warnings. */
  private readonly notices: string[] = [];
  /** How long to leave a challenge on screen for a person to solve. */
  private readonly challengeWaitMs: number;


  constructor(
    private readonly endpoint = DEFAULT_CDP_ENDPOINT,
    private readonly engine = "google",
    minIntervalMs = 15_000,
    challengeWaitMs = Number(process.env.BJS_CAPTCHA_WAIT_MS ?? 180_000),
    /** Injectable so the challenge handling can be tested without a browser. */
    private readonly open: typeof openPage = openPage,
  ) {
    this.name = `chrome:${engine}`;
    this.minIntervalMs = minIntervalMs;
    this.challengeWaitMs = Number.isFinite(challengeWaitMs) ? challengeWaitMs : 180_000;
  }

  drainNotices(): string[] {
    return this.notices.splice(0, this.notices.length);
  }

  /** True when a debuggable Chrome is actually listening. */
  static async isAvailable(endpoint = DEFAULT_CDP_ENDPOINT): Promise<boolean> {
    try {
      const response = await fetch(new URL("/json/version", endpoint), {
        signal: AbortSignal.timeout(1_500),
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async connect(): Promise<CdpClient> {
    if (!this.client) this.client = await CdpClient.connect(this.endpoint);
    return this.client;
  }

  /**
   * A challenge is not necessarily the end of the run. The browser is on the
   * user's own screen, so the honest thing is to put the CAPTCHA in front of
   * them and wait: raise the tab, say plainly what is needed, and re-check
   * until it clears. Only give up once nobody has answered.
   */
  private async waitForHuman(
    page: PageHandle,
    query: DiscoveryQuery,
    kind: "blocked" | "consent",
  ): Promise<ExtractResult | undefined> {
    if (this.challengeWaitMs <= 0) return undefined;

    await page.bringToFront();
    const seconds = Math.round(this.challengeWaitMs / 1000);
    const what = kind === "consent" ? "a consent screen" : "a CAPTCHA or rate-limit challenge";
    // Name the browser and the URL: telling someone to "solve it on screen" is
    // useless if the window is on another Space or behind other apps.
    const where = await page.currentUrl().catch(() => "");
    const notice =
      `${this.engine} showed ${what}. Solve it in the Chrome instance at ${this.endpoint} ` +
      `(look for the window titled with the search, or open ${where || "the search URL"}), ` +
      `and the search carries on by itself. Waiting up to ${seconds}s.`;

    // stderr, not stdout: stdout carries JSON-RPC only.
    log.warn(notice);
    this.notices.push(notice);

    const deadline = Date.now() + this.challengeWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3_000));
      const retry = (await page.evaluate(extractorFor(this.engine))) as ExtractResult | undefined;
      if (retry && retry.status === "ok") {
        const cleared = `${this.engine} challenge cleared, search resumed.`;
        log.info(cleared);
        this.notices.push(cleared);
        return retry;
      }
    }

    const gaveUp = `${this.engine} challenge was not solved in time; results for this run are incomplete.`;
    log.warn(gaveUp, { source: query.source });
    this.notices.push(gaveUp);
    return undefined;
  }

  async search(query: DiscoveryQuery): Promise<RawHit[]> {
    const client = await this.connect();
    const url = serpUrl(this.engine, query.query, query.freshnessHours);
    const page = await this.open(client, url);

    try {
      let extracted = (await page.evaluate(extractorFor(this.engine))) as ExtractResult | undefined;

      if (!extracted) {
        log.warn("chrome provider got no extraction result", { source: query.source });
        return [];
      }

      // Hand the challenge to the person sitting in front of the browser.
      if (extracted.status === "blocked" || extracted.status === "consent") {
        const solved = await this.waitForHuman(page, query, extracted.status);
        if (!solved) {
          if (extracted.status === "consent") {
            throw new Error(extracted.message ?? "search engine consent screen");
          }
          throw new RateLimitedError(url);
        }
        extracted = solved;
      }

      if (extracted.status === "error") {
        log.warn("chrome provider could not read the SERP", {
          source: query.source,
          message: extracted.message,
        });
        return [];
      }

      return (extracted.results ?? []).map((result) => ({
        url: result.url,
        title: result.title,
        snippet: result.snippet,
        source: query.source,
        provider_date: null,
      }));
    } finally {
      await page.close();
    }
  }

  close() {
    this.client?.close();
    this.client = undefined;
  }
}
