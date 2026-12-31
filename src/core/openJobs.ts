import { normalizeToken } from "./catalog.js";
import { boardFromUrl } from "./expandBoards.js";
import type { BoardRef } from "./expandBoards.js";
import { isExcludedBoard } from "./sources.js";
import { rec } from "./json.js";

/** open-jobs' board list (CC0) at its final commit: the project shut down in October 2026, so the file will not change. */
export const OPEN_JOBS_SLUGS =
  "https://raw.githubusercontent.com/elliottdehn/open-jobs/a6bb3ab9a96d87d02e4369cb97f55a8399e2d965/slugs.json";

/** The name its progress is saved under, and the credit the list carries once every board on it is settled. */
export const OPEN_JOBS_RUN = "open-jobs-2026-09-08";
export const OPEN_JOBS_CREDIT = "elliottdehn/open-jobs slugs.json 2026-09-08 (CC0)";

/** A board address per open-jobs platform name, which boardFromUrl then reads as it reads any link; platforms this version has no reader for are absent. */
const ADDRESS: Record<string, (slug: string) => string> = {
  greenhouse: (s) => `https://job-boards.greenhouse.io/${s}`,
  lever: (s) => `https://jobs.lever.co/${s}`,
  ashby: (s) => `https://jobs.ashbyhq.com/${s}`,
  workable: (s) => `https://apply.workable.com/${s}/`,
  smartrecruiters: (s) => `https://jobs.smartrecruiters.com/${s}`,
  breezy: (s) => `https://${s}.breezy.hr/`,
  bamboohr: (s) => `https://${s}.bamboohr.com/careers`,
  recruitee: (s) => `https://${s}.recruitee.com/`,
  personio: (s) => `https://${s}.jobs.personio.de/`,
  paylocity: (s) => `https://recruiting.paylocity.com/recruiting/jobs/All/${s}`,
  join: (s) => `https://join.com/companies/${s}`,
  jazzhr: (s) => `https://${s}.applytojob.com/apply`,
  pinpoint: (s) => `https://${s}.pinpointhq.com/`,
  jobscore: (s) => `https://careers.jobscore.com/careers/${s}`,
  jobvite: (s) => `https://jobs.jobvite.com/${s}`,
  recruiterbox: (s) => `https://${s}.hire.trakstar.com/`,
  teamtailor: (s) => `https://${s}/jobs`,
  dayforce: (s) => `https://jobs.dayforcehcm.com/en-US/${s}/CANDIDATEPORTAL/jobs`,
  ukg: (s) => {
    const [host, tenant, id] = s.split(":");
    return `https://${host}/${tenant}/JobBoard/${id}`;
  },
};

/** The live boards slugs.json names on platforms this version reads, keyed source:token; its `gone` lists are left out, and excluded boards are dropped. */
export function openJobsBoards(slugs: unknown): Map<string, BoardRef> {
  const file = rec(slugs);
  if (Array.isArray(slugs) || file.schema !== 2) throw new Error("open-jobs slugs.json: expected schema 2");
  const ats = file.ats;
  if (!ats || typeof ats !== "object" || Array.isArray(ats)) throw new Error("open-jobs slugs.json: no ats lists");
  const boards = new Map<string, BoardRef>();
  for (const [platform, list] of Object.entries(ats as Record<string, unknown>)) {
    const address = ADDRESS[platform];
    if (!address || !Array.isArray(list)) continue;
    for (const slug of list) {
      if (typeof slug !== "string" || !slug.trim()) continue;
      let ref: BoardRef | null = null;
      try {
        ref = boardFromUrl(address(slug.trim()));
      } catch {
        // A slug that makes no address is one board fewer, not a failed import.
      }
      if (!ref) continue;
      const token = normalizeToken(ref.source, ref.token);
      if (isExcludedBoard(ref.source, token)) continue;
      boards.set(`${ref.source}:${token}`, { source: ref.source, token });
    }
  }
  return boards;
}
