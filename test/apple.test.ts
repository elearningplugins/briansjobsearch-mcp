import test from "node:test";
import assert from "node:assert/strict";
import fc from "fast-check";

import { appleApplyUrl, appleLocation, fetchApple, parseAppleJobs } from "../src/core/apple.js";
import { boardFromUrl } from "../src/core/expandBoards.js";

const PAGE = {
  res: {
    totalRecords: 6083,
    searchResults: [
      {
        id: "PIPE-200313970",
        positionId: "200313970",
        postingTitle: "IN-Business Expert",
        transformedPostingTitle: "in-business-expert",
        postDateInGMT: "2026-08-26T16:39:09.702325393Z",
        postingDate: "2026-08-26T16:39:09.702325393Z",
        locations: [{ postLocationId: "postLocation-INDC", city: "", stateProvince: "", countryName: "India" }],
        team: { teamName: "Apple Retail" },
        jobSummary: "Serve customers in an Apple Store.",
        homeOffice: false,
      },
      {
        positionId: "200314122",
        postingTitle: "Software Engineer, Siri",
        transformedPostingTitle: "software-engineer-siri",
        postDateInGMT: "2026-08-26T15:00:00Z",
        locations: [{ city: "Cupertino", stateProvince: "California", countryName: "United States" }],
        team: { teamName: "Software and Services" },
        homeOffice: true,
      },
    ],
  },
};

test("Apple's own careers API becomes postings with its own timestamps", () => {
  const jobs = parseAppleJobs(PAGE);
  assert.equal(jobs.length, 2);
  assert.equal(jobs[0]!.title, "IN-Business Expert");
  assert.equal(jobs[0]!.company, "Apple");
  // postDateInGMT is Apple's own statement, to the second.
  assert.equal(jobs[0]!.posted_at, "2026-08-26T16:39:09.702Z");
  assert.equal(jobs[0]!.posted_at!.endsWith("T00:00:00.000Z"), false, "a real timestamp, not a day");
});

test("the apply URL is rebuilt the way Apple's own links are", () => {
  assert.equal(
    appleApplyUrl(PAGE.res.searchResults[1] as never),
    "https://jobs.apple.com/en-us/details/200314122/software-engineer-siri",
  );
  // Without a slug the id alone still resolves.
  assert.equal(appleApplyUrl({ positionId: "123" } as never), "https://jobs.apple.com/en-us/details/123");
});

test("locations are joined from the parts Apple leaves blank", () => {
  assert.equal(appleLocation([{ city: "", stateProvince: "", countryName: "India" }] as never), "India");
  assert.equal(
    appleLocation([{ city: "Cupertino", stateProvince: "California", countryName: "United States" }] as never),
    "Cupertino, California, United States",
  );
  assert.equal(appleLocation([] as never), "");
});

test("several locations for one role are all named", () => {
  assert.equal(
    appleLocation([
      { city: "Austin", countryName: "United States" },
      { city: "Cork", countryName: "Ireland" },
    ] as never),
    "Austin, United States; Cork, Ireland",
  );
});

test("homeOffice is what Apple means by remote", () => {
  const jobs = parseAppleJobs(PAGE);
  assert.equal(jobs[0]!.remote, false);
  assert.equal(jobs[1]!.remote, true);
});

test("a posting with no id is not a posting", () => {
  assert.deepEqual(parseAppleJobs({ res: { searchResults: [{ postingTitle: "Ghost" }] } } as never), []);
});

test("an empty or malformed payload yields nothing rather than throwing", () => {
  for (const payload of [{}, { res: {} }, { res: { searchResults: null } }, { res: { searchResults: [] } }]) {
    assert.doesNotThrow(() => parseAppleJobs(payload as never));
    assert.deepEqual(parseAppleJobs(payload as never), []);
  }
});

test("an Apple posting URL resolves to the Apple board", () => {
  assert.deepEqual(boardFromUrl("https://jobs.apple.com/en-us/details/200313970/in-business-expert"), {
    source: "apple",
    token: "apple",
  });
  assert.deepEqual(boardFromUrl("https://jobs.apple.com/en-gb/details/200313970"), { source: "apple", token: "apple" });
});

test("Apple's marketing pages are not the board", () => {
  assert.equal(boardFromUrl("https://www.apple.com/careers/us/"), null);
  assert.equal(boardFromUrl("https://jobs.apple.com/"), null);
});

test("property: a parsed Apple job never invents a date", () => {
  fc.assert(
    fc.property(fc.option(fc.constant("2026-08-26T16:00:00Z"), { nil: undefined }), (date) => {
      const jobs = parseAppleJobs({
        res: { searchResults: [{ positionId: "1", postingTitle: "Engineer", postDateInGMT: date }] },
      } as never);
      assert.equal(jobs[0]?.posted_at, date ? new Date(date).toISOString() : null);
    }),
  );
});

test("roles are handed to Apple's own search rather than paged past", async () => {
  // Apple posts constantly: the newest 200 postings were all from the same
  // hour, so paging newest-first answers "posted today" and cannot answer
  // "find this title". Their API takes a query, so use it.
  const asked: string[] = [];
  await fetchApple(2, ["Performance Lab and Tools", "SDET"], {
    handshake: async () => ({ token: "t", cookie: "c" }),
    search: async (body) => {
      asked.push(String((body as { query?: string }).query ?? ""));
      return { res: { searchResults: [] } };
    },
  });
  assert.deepEqual(asked.slice(0, 2), ["Performance Lab and Tools", "SDET"]);
});

test("with no roles the search is left open, and read newest first", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  await fetchApple(1, [], {
    handshake: async () => ({ token: "t", cookie: "c" }),
    search: async (body) => {
      bodies.push(body as Record<string, unknown>);
      return { res: { searchResults: [] } };
    },
  });
  assert.equal(bodies[0]!.query, "");
  assert.equal(bodies[0]!.sort, "newest");
});

test("the same posting found by two role queries is returned once", async () => {
  const job = {
    positionId: "1",
    postingTitle: "Software Engineer, Performance Lab and Tools",
    postDateInGMT: "2026-08-20T00:00:00Z",
  };
  const jobs = await fetchApple(1, ["Performance Lab", "Performance Tools"], {
    handshake: async () => ({ token: "t", cookie: "c" }),
    search: async () => ({ res: { searchResults: [job] } }),
  });
  assert.equal(jobs?.length, 1);
});

test("a failed handshake is an unreadable board, not an empty one", async () => {
  const jobs = await fetchApple(1, [], {
    handshake: async () => null,
    search: async () => ({ res: { searchResults: [] } }),
  });
  assert.equal(jobs, null, "null means could not read; [] would mean Apple is not hiring");
});
