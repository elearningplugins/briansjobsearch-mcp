import { locationJudge, type LocationFit } from "./location.js";
import type { Job } from "./types.js";

const LEVELS = ["intern", "junior", "mid", "senior", "lead", "staff", "director"] as const;

const LEVEL_WORDS: Array<[(typeof LEVELS)[number], RegExp]> = [
  ["director", /\b(director|vice president|vp|head of|chief)\b/i],
  ["staff", /\b(staff|principal|distinguished)\b/i],
  ["lead", /\b(lead|manager of)\b/i],
  ["senior", /\b(senior|sr)\b/i],
  ["mid", /\b(mid|mid-level|intermediate)\b/i],
  ["junior", /\b(junior|jr|entry[- ]level|new grad|graduate)\b/i],
  ["intern", /\b(intern|internship|working student)\b/i],
];

/** The level a title states, or null when it states none, which says nothing either way. */
export function titleLevel(title: string): (typeof LEVELS)[number] | null {
  return LEVEL_WORDS.find(([, words]) => words.test(title))?.[0] ?? null;
}

const words = (value: string) =>
  ` ${value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, " ")
    .trim()} `;

export interface SearchFit {
  /** Where the posting sits against the requested location, or null when none was requested. */
  location: (job: Job) => LocationFit | null;
  /** Sorts what the search asked for ahead of widened titles, other places and contradicted levels. */
  compare: (a: Job, b: Job) => number;
}

/** Ranks postings by what the caller asked for, because the indexes and the catalog match widened titles and know nothing of place or level. */
export function searchFit(input: { roles: string[]; location?: string; seniority?: string }): SearchFit {
  const judge = locationJudge(input.location);
  const phrases = input.roles.map(words).filter((phrase) => phrase.trim());
  const wanted = LEVELS.indexOf(input.seniority as (typeof LEVELS)[number]);
  const place = { match: 0, possible: 1, elsewhere: 2, abroad: 3 } as const;

  const location = (job: Job) => judge?.(job.location, job.remote) ?? null;
  const score = (job: Job): number[] => {
    const fit = location(job);
    const level = titleLevel(job.title);
    // One step apart is a title convention; two or more is a different job.
    const contradicted = wanted >= 0 && level !== null && Math.abs(LEVELS.indexOf(level) - wanted) > 1;
    return [
      fit ? place[fit] : 0,
      job.posted_at ? 0 : 1,
      contradicted ? 1 : 0,
      phrases.some((phrase) => words(job.title).includes(phrase)) ? 0 : 1,
    ];
  };
  return {
    location,
    compare: (a, b) => {
      const left = score(a);
      const right = score(b);
      const at = left.findIndex((value, index) => value !== right[index]);
      return at < 0 ? 0 : left[at]! - right[at]!;
    },
  };
}
