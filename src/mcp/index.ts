#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

import { findJobs, MAX_LIMIT } from "../core/findJobs.js";
import { refineSearch, type RefineDirective } from "../core/refine.js";
import { buildSearchPlan } from "../core/searchPlan.js";
import { verifyJobs, MAX_VERIFY_URLS } from "../core/verifyJobs.js";
import { expandBoards } from "../core/expandBoards.js";
import { SOURCES, DEFAULT_SOURCES } from "../core/sources.js";
import { createProvider } from "../providers/index.js";
import { log } from "../log.js";

const SOURCE_SLUGS = SOURCES.map((s) => s.slug);

const findJobsShape = {
  roles: z.array(z.string()).min(1)
    .describe('Job titles to search for, e.g. ["Senior Product Manager", "Product Lead"]. Include adjacent titles — each is searched separately across every ATS.'),
  keywords: z.array(z.string()).optional()
    .describe('Optional skills or domain terms to add to every query, e.g. ["fintech", "B2B SaaS"]. Keep to two or three; each one narrows results.'),
  location: z.string().optional()
    .describe('Optional location term, e.g. "United States", "London", "Texas". Appended to the query as a plain term.'),
  remote: z.boolean().optional()
    .describe("Set false to exclude remote-focused results. Defaults to including them."),
  freshness_hours: z.number().int().positive().max(24 * 365).optional()
    .describe("How recent a posting must be, in hours. Defaults to 24 — the window this tool is built around."),
  seniority: z.enum(["intern", "junior", "mid", "senior", "lead", "staff", "director"]).optional()
    .describe("Optional seniority term added to the query."),
  sources: z.array(z.string()).optional()
    .describe("Optional subset of ATS slugs to search. Defaults to all non-aggregator sources. Call list_sources for the slugs."),
  exclude: z.array(z.string()).optional()
    .describe("Terms or company names to filter out of the results."),
  limit: z.number().int().positive().max(MAX_LIMIT).optional()
    .describe(`Maximum jobs to return. Default 25, cap ${MAX_LIMIT}.`),
};

const PLAN_SEARCH_DESCRIPTION = [
  "Get the Brian's Job Search search plan for a set of roles — the exact ATS-targeted queries to run — and execute them yourself with your own web search tool.",
  "",
  "Prefer this over find_jobs whenever you have web search available. It is faster and far more reliable, because your own search tool is not rate-limited or CAPTCHA-challenged the way a scraper is. find_jobs is the fallback for hosts with no web search of their own.",
  "",
  "Each search comes with `allowed_domains`. If your web search tool accepts a domain filter, pass `query` plus `allowed_domains` rather than the `site:`-style `site_query` — it returns about twice as many usable results with far less noise, because the filter is applied before ranking instead of matched as text.",
  "",
  "Then pass every URL you found to expand_boards. Greenhouse, Lever and Ashby publish whole boards with real publish timestamps, so a stale hit still reveals a company whose brand-new postings you can then read directly — that is how you find jobs posted in the last few hours, which ranking will never show you.",
  "",
  "Run the searches exactly as given — do not add dates or recency words to them, which measurably makes results older, and do not trust negative operators, which are commonly ignored. Ask the search to report each result's page_age, and use it only to discard: it understates age (it is a crawl date), so a small value proves nothing, but a large one reliably marks a posting that is already gone.",
  "",
  "You get back `searches` (each already scoped to one ATS and to the freshness window, ordered by priority) plus `instructions` and `guidance`. Run the searches, collect the posting URLs, then pass them to verify_jobs — it reads the authoritative ATS timestamps, deduplicates, and confirms each posting is still open, which is the part you cannot do from search results alone.",
  "",
  "Resume workflow: read the user's resume yourself, derive likely target titles (including adjacent ones), seniority, key skills and location preference, then call this tool with freshness_hours: 24. Rank what you find against the resume and present the best few with a one-line fit rationale and the apply URL on its own line so it is trivial to copy.",
].join("\n");

const EXPAND_BOARDS_DESCRIPTION = [
  "Turn search results into the *whole* job board they came from, and return only what was genuinely posted inside the freshness window. This is the most reliable way to find jobs posted today.",
  "",
  "Why it works: search engines rank by relevance, which rewards the links and engagement a posting only accumulates over time — so a job posted an hour ago almost never appears, while the company that posted it does. Greenhouse, Lever and Ashby each publish their entire board in one request with an authoritative publish timestamp per posting. So a stale search hit is not a dead end, it is a pointer: one 11-day-old result led to a posting 0.9 hours old that no search would return.",
  "",
  "Use it right after plan_search: run the searches, pass every resulting URL here, and you get back every fresh posting from those companies — not just the ones that ranked. Combine with verify_jobs for the other ATS platforms, which have no board API and must be checked posting by posting.",
  "",
  "Every result carries freshness_confidence \"high\", because the timestamp comes from the ATS itself rather than from a search engine's crawl date. Nothing is stored between calls; board names are rediscovered from the URLs each time.",
].join("\n");

const VERIFY_JOBS_DESCRIPTION = [
  "Turn a list of candidate job-posting URLs into verified job records: real titles and companies, authoritative posted dates, deduplicated, and confirmed still open.",
  "",
  "This is the second half of the workflow that starts with plan_search. Run those searches with your own web search, collect the posting URLs, then pass them here. You do the searching — which you can do without ever meeting a CAPTCHA — and this does what you cannot: read Greenhouse's first_published, Lever's createdAt and Ashby's publishedAt for a trustworthy posted date, and fetch each page to confirm the posting has not been filled or pulled.",
  "",
  "Prefer this over trusting a search engine's recency filter. An engine's \"past 24 hours\" is a guess about when it crawled the page; the ATS timestamp is when the job was actually published. Pass freshness_hours (default 24) and postings outside the window are dropped, with the reason given in `rejected`.",
  "",
  "Anything discarded comes back in `rejected` with a reason, so you can tell the user \"3 of those are already closed\" instead of silently dropping them. Present only what comes back in `jobs`, with the apply_url on its own line so it is easy to copy.",
].join("\n");

const FIND_JOBS_DESCRIPTION = [
  "Run the Brian's Job Search methodology end to end and return finished job postings: fresh, deduplicated, and checked to still be live. Searches company applicant tracking systems directly (Greenhouse, Lever, Ashby, Workday, iCIMS and ~40 more).",
  "",
  "If you have a web search tool of your own, prefer plan_search + verify_jobs — that pair delegates the searching to you and is markedly more reliable. Use find_jobs only when you cannot search the web yourself.",
  "",
  "Postings land on a company's ATS hours to days before they reach LinkedIn or Indeed, so a 24-hour window here surfaces jobs while few people have applied.",
  "",
  "Resume workflow: read the user's resume yourself, derive likely target titles (including adjacent ones), seniority, key skills and location preference, then call this tool with freshness_hours: 24. Rank the results against the resume and present the best few with a one-line fit rationale and the apply_url on its own line so it is trivial to copy.",
  "",
  "Every apply_url has been checked to still resolve to a live posting. posted_at is only trustworthy when freshness_confidence is \"high\" (an authoritative ATS timestamp); \"low\" means no timestamp could be verified — say so rather than implying the job is fresh. Never present a job this tool did not return.",
].join("\n");

function textResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }] };
}

/**
 * Sent on initialize. The client injects it as server-level guidance before any
 * tool is called, which is the only place to state the things a caller has to
 * know *before* choosing a tool.
 */
const SERVER_INSTRUCTIONS = [
  "Brian's Job Search finds job postings that are genuinely fresh, by searching ATS platforms directly rather than a job aggregator.",
  "",
  "Two rules matter more than anything else here:",
  "",
  "1. Never state a posting age from search results alone. Google's `qdr:` filter restricts by *crawl* date, not posting date — a months-old posting re-enters it whenever Google recrawls. Only `posted_at` with `freshness_confidence: \"high\"` comes from the ATS's own timestamp. Anything else is unverified; say so rather than implying a posting is new.",
  "2. Never infer a salary. `salary` is null unless the posting states pay verbatim. A wrong salary is worse than no salary.",
  "",
  "The intended flow is find_jobs for a complete run, or plan_search -> (run the searches yourself) -> verify_jobs when you want to control discovery. verify_jobs is also the way to check any posting URL a user pastes.",
  "",
  "Results are not a ranking. Sources flagged as aggregators (Built In, Glassdoor, staffing boards) always lose to a first-party ATS posting for the same job, and a staffing-agency listing usually does not name the employer at all.",
].join("\n");

export function createServer(): McpServer {
  const server = new McpServer(
    { name: "briansjobsearch-mcp", version: "0.1.0" },
    { capabilities: { tools: {} }, instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "find_jobs",
    {
      title: "Find fresh job postings",
      description: FIND_JOBS_DESCRIPTION,
      inputSchema: findJobsShape,
    },
    async (args) => {
      try {
        const result = await findJobs(args);
        return textResult(result);
      } catch (error) {
        log.error("find_jobs failed", String(error));
        return {
          isError: true,
          content: [{ type: "text" as const, text: `find_jobs failed: ${String(error)}` }],
        };
      }
    },
  );

  server.registerTool(
    "plan_search",
    {
      title: "Get the search plan to run yourself",
      description: PLAN_SEARCH_DESCRIPTION,
      inputSchema: findJobsShape,
    },
    async (args) => textResult(buildSearchPlan(args)),
  );

  server.registerTool(
    "verify_jobs",
    {
      title: "Verify job postings you found",
      description: VERIFY_JOBS_DESCRIPTION,
      inputSchema: {
        urls: z.array(
          z.union([
            z.string(),
            z.object({
              url: z.string(),
              title: z.string().optional(),
              snippet: z.string().optional(),
            }),
          ]),
        ).min(1).describe(`Posting URLs to verify, up to ${MAX_VERIFY_URLS}. Pass the search result's title and snippet too where you have them — they are used as a fallback when a page cannot be parsed.`),
        freshness_hours: z.number().int().min(0).max(24 * 365).optional()
          .describe("Drop postings published outside this window. Default 24. Pass 0 to skip freshness filtering."),
        drop_undated: z.boolean().optional()
          .describe("Drop postings whose date could not be established, rather than returning them flagged low confidence. Default false."),
        require_live: z.boolean().optional()
          .describe("Confirm each posting is still open. Default true. Only disable if you have already checked."),
        exclude: z.array(z.string()).optional().describe("Terms or company names to filter out."),
        limit: z.number().int().positive().max(MAX_VERIFY_URLS).optional()
          .describe("Maximum jobs to return. Default 25."),
      },
    },
    async (args) => {
      try {
        return textResult(await verifyJobs(args));
      } catch (error) {
        log.error("verify_jobs failed", String(error));
        return {
          isError: true,
          content: [{ type: "text" as const, text: `verify_jobs failed: ${String(error)}` }],
        };
      }
    },
  );

  server.registerTool(
    "expand_boards",
    {
      title: "Expand search hits into full ATS boards",
      description: EXPAND_BOARDS_DESCRIPTION,
      inputSchema: {
        urls: z.array(z.string()).min(1)
          .describe("Posting URLs from your searches. Greenhouse, Lever and Ashby URLs are used to identify boards; others are ignored. Stale results are fine — they are only used to find the company."),
        freshness_hours: z.number().int().positive().max(24 * 365).optional()
          .describe("Only return postings published within this window. Default 24."),
        roles: z.array(z.string()).optional()
          .describe("Keep only postings whose title contains all the words of one of these terms, e.g. [\"Product Manager\"]. Omit to get everything posted in the window."),
        exclude: z.array(z.string()).optional().describe("Terms or companies to filter out."),
        remote: z.boolean().optional().describe("Set false to exclude remote-focused postings."),
        limit: z.number().int().positive().max(200).optional().describe("Maximum jobs to return. Default 50."),
        include_undated: z.boolean().optional()
          .describe("Also return postings whose platform publishes no date. They come back with posted_at: null and low confidence — real openings, but say the date is unknown rather than implying they are new. Default false."),
        include_salary: z.boolean().optional()
          .describe("Fetch pay for the postings that pass the filters. Board listings rarely carry salary even when the posting states it. Costs one request per returned job. Default true."),
      },
    },
    async (args) => {
      try {
        return textResult(await expandBoards(args));
      } catch (error) {
        log.error("expand_boards failed", String(error));
        return { isError: true, content: [{ type: "text" as const, text: `expand_boards failed: ${String(error)}` }] };
      }
    },
  );

  server.registerTool(
    "list_sources",
    {
      title: "List supported ATS platforms",
      description:
        "List the ATS platforms find_jobs can search, their slugs, and which ones expose an authoritative posted timestamp. Use it to reason about coverage, or to pick a `sources` subset for a narrower search.",
      inputSchema: {},
    },
    async () =>
      textResult({
        sources: SOURCES.map((source) => ({
          slug: source.slug,
          label: source.label,
          searched_by_default: DEFAULT_SOURCES.includes(source.slug),
          authoritative_timestamp: Boolean(source.structured),
          aggregator: Boolean(source.aggregator),
        })),
        default_sources: DEFAULT_SOURCES,
        search_provider: createProvider().name,
        note: "Sources unreachable during a given run are reported in that run's find_jobs warnings.",
      }),
  );

  server.registerTool(
    "refine_search",
    {
      title: "Adjust a previous search",
      description:
        'Take the input you passed to find_jobs and a directive ("broaden", "narrow", or "more_recent") and get back an adjusted input to run again. Use it when the first pass returned too few or too many jobs. It does not search — call find_jobs with the returned input.',
      inputSchema: {
        previous_input: z.object(findJobsShape).describe("The exact input object from the previous find_jobs call."),
        directive: z.enum(["broaden", "narrow", "more_recent"])
          .describe("broaden: widen the window and drop filters. narrow: tighten to the highest-signal sources. more_recent: shrink the time window only."),
      },
    },
    async ({ previous_input, directive }) => {
      const refined = refineSearch(previous_input, directive as RefineDirective);
      return textResult({
        input: refined.input,
        changes: refined.changes,
        next_step: "Call find_jobs with the `input` object above.",
      });
    },
  );

  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log.info("briansjobsearch-mcp ready on stdio");
}

const invokedDirectly = process.argv[1] && import.meta.url === `file://${process.argv[1]}`;
if (invokedDirectly) {
  main().catch((error) => {
    log.error("fatal", String(error));
    process.exit(1);
  });
}
