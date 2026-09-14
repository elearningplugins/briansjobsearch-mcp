import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import {
  MAX_SCAN_PAGES,
  MAX_SCAN_SCRIPTS,
  boardsIn,
  careersLinksIn,
  normalizeSite,
  scriptUrlsIn,
  scanSite,
  whiteLabelBoardIn,
} from "../src/core/siteScan.js";

// ---------------------------------------------------------------------------
// Finding boards in arbitrary text
// ---------------------------------------------------------------------------

test("a board URL in markup is recognised, whatever platform it is on", () => {
  const html = `
    <a href="https://job-boards.greenhouse.io/acme/jobs/123">Careers</a>
    <a href="https://jobs.lever.co/beta/abc-def">Roles</a>
    <a href="https://jobs.ashbyhq.com/gamma/xyz">Openings</a>
    <a href="https://delta.zohorecruit.com/jobs/Careers">Jobs</a>
  `;
  assert.deepEqual(boardsIn(html), [
    { source: "greenhouse", token: "acme" },
    { source: "lever", token: "beta" },
    { source: "ashby", token: "gamma" },
    { source: "zoho", token: "delta" },
  ]);
});

test("a bare hostname with no scheme is still a board", () => {
  // The Numentica case: numentica.com is an Angular app whose HTML shell holds
  // no careers link at all, and the only trace of the ATS is the string
  // "numentica.zohorecruit.com" inside a 975KB JavaScript bundle.
  assert.deepEqual(boardsIn('t.href="numentica.zohorecruit.com/careers"'), [{ source: "zoho", token: "numentica" }]);
  assert.deepEqual(boardsIn("const board='acme.bamboohr.com'"), [{ source: "bamboohr", token: "acme" }]);
});

test("a platform's own marketing host is not a board", () => {
  for (const text of [
    "powered by zohorecruit.com",
    "we use greenhouse.io for hiring",
    "https://www.bamboohr.com/features",
    "see breezy.hr for details",
  ]) {
    assert.deepEqual(boardsIn(text), [], text);
  }
});

test("the same board mentioned many times is found once", () => {
  const text = "acme.zohorecruit.com acme.zohorecruit.com/careers https://acme.zohorecruit.com/jobs/Careers";
  assert.deepEqual(boardsIn(text), [{ source: "zoho", token: "acme" }]);
});

test("a token-bearing path is required where the platform puts the token in the path", () => {
  // jobs.lever.co alone names no company, so it must not become a board.
  assert.deepEqual(boardsIn("https://jobs.lever.co/"), []);
  assert.deepEqual(boardsIn("https://job-boards.greenhouse.io"), []);
  assert.deepEqual(boardsIn("https://jobs.lever.co/acme"), [{ source: "lever", token: "acme" }]);
});

test("text carrying no ATS reference yields nothing rather than guessing", () => {
  assert.deepEqual(boardsIn("<html><body>We are hiring! Email jobs@acme.com</body></html>"), []);
});

// ---------------------------------------------------------------------------
// Following a site to its careers page
// ---------------------------------------------------------------------------

test("careers links are found by where they point and by what they say", () => {
  const html = `
    <a href="/careers">Careers</a>
    <a href="/about">About</a>
    <a href="/company/jobs">Open roles</a>
    <a href="https://acme.com/join-us">Join us</a>
    <a href="/blog/we-are-hiring-engineers">We're hiring</a>
  `;
  const links = careersLinksIn(html, "https://acme.com");
  assert.ok(links.includes("https://acme.com/careers"));
  assert.ok(links.includes("https://acme.com/company/jobs"));
  assert.ok(links.includes("https://acme.com/join-us"));
  assert.equal(links.includes("https://acme.com/about"), false);
});

test("careers links on another host are not followed", () => {
  // Following offsite would turn a two-request lookup into a crawl.
  const links = careersLinksIn('<a href="https://elsewhere.example/careers">Careers</a>', "https://acme.com");
  assert.deepEqual(links, []);
});

test("script sources are resolved against the page they came from", () => {
  const html = `
    <script src="main.abc123.js"></script>
    <script src="/assets/app.js"></script>
    <script src="https://acme.com/vendor.js"></script>
    <script src="https://cdn.example/analytics.js"></script>
  `;
  const scripts = scriptUrlsIn(html, "https://acme.com/");
  assert.deepEqual(scripts, [
    "https://acme.com/main.abc123.js",
    "https://acme.com/assets/app.js",
    "https://acme.com/vendor.js",
  ]);
});

// ---------------------------------------------------------------------------
// The scan itself
// ---------------------------------------------------------------------------

function fakeFetcher(pages: Record<string, string>) {
  const fetched: string[] = [];
  return {
    fetched,
    fetch: async (url: string) => {
      fetched.push(url);
      const body = pages[url];
      return body === undefined ? { ok: false, status: 404, text: "" } : { ok: true, status: 200, text: body };
    },
  };
}

test("a board linked from the homepage costs exactly one request", async () => {
  const { fetched, fetch } = fakeFetcher({
    "https://acme.com/": '<a href="https://job-boards.greenhouse.io/acme/jobs/1">Careers</a>',
  });
  const result = await scanSite("acme.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, [{ source: "greenhouse", token: "acme" }]);
  assert.deepEqual(fetched, ["https://acme.com/"]);
  assert.equal(result.meta.pages_read, 1);
  assert.equal(result.meta.scripts_read, 0);
});

test("a board on the careers page is found by following the link", async () => {
  const { fetched, fetch } = fakeFetcher({
    "https://acme.com/": '<a href="/careers">Careers</a>',
    "https://acme.com/careers": '<iframe src="https://acme.zohorecruit.com/jobs/Careers"></iframe>',
  });
  const result = await scanSite("acme.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, [{ source: "zoho", token: "acme" }]);
  assert.equal(fetched.length, 2);
});

test("a board only present in a script bundle is still found", async () => {
  // Numentica exactly: an empty SPA shell, and the board inside the bundle.
  const { fetched, fetch } = fakeFetcher({
    "https://numentica.com/": '<script src="main.js"></script><app-root></app-root>',
    "https://numentica.com/main.js": 'x={careers:"https://numentica.zohorecruit.com/careers"}',
  });
  const result = await scanSite("numentica.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, [{ source: "zoho", token: "numentica" }]);
  assert.deepEqual(fetched, ["https://numentica.com/", "https://numentica.com/main.js"]);
  assert.equal(result.meta.scripts_read, 1);
});

test("scripts are only read when the markup gave nothing away", async () => {
  // A bundle is a megabyte; the markup is usually enough.
  const { fetched, fetch } = fakeFetcher({
    "https://acme.com/": '<script src="main.js"></script><a href="https://acme.zohorecruit.com/careers">Jobs</a>',
    "https://acme.com/main.js": "should not be read",
  });
  await scanSite("acme.com", { fetch, record: () => {} });
  assert.deepEqual(fetched, ["https://acme.com/"]);
});

test("a site that reveals no ATS says so, and says what it looked at", async () => {
  const { fetch } = fakeFetcher({ "https://acme.com/": "<html>nothing here</html>" });
  const result = await scanSite("acme.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, []);
  assert.ok(result.warnings.some((w) => /no .*board/i.test(w)));
  assert.equal(result.meta.pages_read, 1);
});

test("a site that cannot be reached is a warning, never a throw", async () => {
  const { fetch } = fakeFetcher({});
  const result = await scanSite("nope.example", { fetch, record: () => {} });
  assert.deepEqual(result.boards, []);
  assert.ok(result.warnings.length > 0);
});

test("the scan is bounded: it never reads more than its page and script caps", async () => {
  const pages: Record<string, string> = {
    "https://acme.com/":
      Array.from({ length: 40 }, (_, i) => `<a href="/careers-${i}">Careers ${i}</a>`).join("") +
      Array.from({ length: 40 }, (_, i) => `<script src="s${i}.js"></script>`).join(""),
  };
  for (let i = 0; i < 40; i++) {
    pages[`https://acme.com/careers-${i}`] = "<html>nothing</html>";
    pages[`https://acme.com/s${i}.js`] = "nothing";
  }
  const { fetched, fetch } = fakeFetcher(pages);
  const result = await scanSite("acme.com", { fetch, record: () => {} });
  assert.ok(result.meta.pages_read <= MAX_SCAN_PAGES, `pages ${result.meta.pages_read}`);
  assert.ok(result.meta.scripts_read <= MAX_SCAN_SCRIPTS, `scripts ${result.meta.scripts_read}`);
  assert.ok(fetched.length <= MAX_SCAN_PAGES + MAX_SCAN_SCRIPTS);
});

test("a discovered board is remembered, so the scan never has to run twice", async () => {
  const learned: unknown[] = [];
  const { fetch } = fakeFetcher({
    "https://numentica.com/": '<a href="https://numentica.zohorecruit.com/careers">Careers</a>',
  });
  await scanSite("numentica.com", { fetch, record: (boards) => learned.push(...boards) });
  assert.deepEqual(learned, [{ source: "zoho", token: "numentica", name: "numentica.com" }]);
});

test("nothing is remembered when nothing was found", async () => {
  const learned: unknown[] = [];
  const { fetch } = fakeFetcher({ "https://acme.com/": "<html>nothing</html>" });
  await scanSite("acme.com", { fetch, record: (boards) => learned.push(...boards) });
  assert.deepEqual(learned, []);
});

// ---------------------------------------------------------------------------
// Input handling
// ---------------------------------------------------------------------------

test("a domain is accepted however the user writes it", () => {
  for (const input of [
    "numentica.com",
    "https://numentica.com",
    "http://www.numentica.com/",
    "WWW.Numentica.com",
    "https://numentica.com/careers?x=1",
  ]) {
    assert.equal(normalizeSite(input), "https://numentica.com/", input);
  }
});

test("something that is not a domain is rejected rather than fetched", () => {
  for (const input of ["", "   ", "not a domain", "javascript:alert(1)", "file:///etc/passwd"]) {
    assert.equal(normalizeSite(input), null, JSON.stringify(input));
  }
});

test("property: boardsIn never throws and never invents a board", () => {
  fc.assert(
    fc.property(fc.string({ maxLength: 200 }), (text) => {
      for (const board of boardsIn(text)) {
        assert.ok(board.token.length > 0);
        assert.ok(text.toLowerCase().includes(board.token.toLowerCase()));
      }
    }),
  );
});

// ---------------------------------------------------------------------------
// White-label career sites: Zoho on the company's own domain
// ---------------------------------------------------------------------------

test("a Zoho portal on a company's own domain is recognised by what it serves", () => {
  // careers.facctum.com and jobs.axelites.com are Zoho career sites mapped onto
  // custom domains. Nothing in the hostname says so, and the page need not
  // mention the underlying tenant at all — but it is served by Zoho's own
  // bundles and carries Zoho's jobs blob.
  const page = `<html><script src="https://static.zohocdn.com/recruit/dist/lyte.js"></script>
    <div id="jobs" value="[{&#34;Posting_Title&#34;:&#34;Senior AWS Data Engineer&#34;}]"></div></html>`;
  assert.deepEqual(whiteLabelBoardIn(page, "https://careers.facctum.com/"), {
    source: "zoho",
    token: "careers.facctum.com",
  });
});

test("a page that merely mentions Zoho is not a career site", () => {
  // "We use Zoho" on a marketing page must not become a board that 404s.
  assert.equal(whiteLabelBoardIn("<p>We run our hiring on Zoho Recruit.</p>", "https://acme.com/"), null);
  assert.equal(
    whiteLabelBoardIn('<script src="https://static.zohocdn.com/crm/analytics.js"></script>', "https://acme.com/"),
    null,
  );
  assert.equal(
    whiteLabelBoardIn('<div id="jobs"></div>', "https://acme.com/"),
    null,
    "a jobs div alone is any careers page",
  );
});

test("the underlying tenant wins over the custom domain when the page names it", () => {
  // Two hosts for one board would be two boards, and the same postings twice.
  const page = `<script src="https://static.zohocdn.com/recruit/dist/lyte.js"></script>
    <div id="jobs" value="x"></div>
    <a href="https://simplysmarthome.zohorecruit.com/jobs/Careers/123/role">Apply</a>`;
  assert.deepEqual(whiteLabelBoardIn(page, "https://careers.golime.com/"), {
    source: "zoho",
    token: "simplysmarthome",
  });
});

test("a white-label host is only trusted from the site it was served by", () => {
  // The token is a hostname, so it has to come from the page's own origin —
  // never from something the page merely links to.
  const page = `<script src="https://static.zohocdn.com/recruit/dist/lyte.js"></script><div id="jobs" value="x"></div>`;
  assert.deepEqual(whiteLabelBoardIn(page, "https://careers.acme.com/jobs/Careers"), {
    source: "zoho",
    token: "careers.acme.com",
  });
});

test("scanning a white-label careers site finds its board", async () => {
  const zohoPage = `<script src="https://static.zohocdn.com/recruit/dist/lyte.js"></script><div id="jobs" value="x"></div>`;
  const { fetch } = fakeFetcher({ "https://careers.facctum.com/": zohoPage });
  const result = await scanSite("careers.facctum.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, [{ source: "zoho", token: "careers.facctum.com" }]);
});

test("a normal ATS link still wins over white-label detection", async () => {
  // If the page names a board outright, that is the better answer.
  const page = `<script src="https://static.zohocdn.com/recruit/dist/lyte.js"></script><div id="jobs" value="x"></div>
    <a href="https://acme.zohorecruit.in/jobs/Careers">Careers</a>`;
  const { fetch } = fakeFetcher({ "https://careers.acme.com/": page });
  const result = await scanSite("careers.acme.com", { fetch, record: () => {} });
  assert.deepEqual(result.boards, [{ source: "zoho", token: "acme:in" }]);
});
