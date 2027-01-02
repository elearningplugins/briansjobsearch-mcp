import { titleMatches } from "../../src/core/expandBoards.js";
import { searchRolesForFullSweep } from "../../src/core/fullSweepRoles.js";
import { widenRoles, type RoleBreadth } from "../../src/core/roleSynonyms.js";

/** Representative searches the recall baseline holds, by name. */
export const RECALL_SEARCHES: Record<string, { roles: string[]; breadth?: RoleBreadth }> = {
  "QA (five roles)": { roles: ["QA Engineer", "Quality Assurance Engineer", "SDET", "Test Engineer", "QA Analyst"] },
  "QA Engineer": { roles: ["QA Engineer"] },
  "QA Engineer (near)": { roles: ["QA Engineer"], breadth: "near" },
  SDET: { roles: ["SDET"] },
  "QA Lead": { roles: ["QA Lead"] },
  "QA Manager": { roles: ["QA Manager"] },
  "Software Engineer": { roles: ["Software Engineer"] },
  "Software Engineering Manager": { roles: ["Software Engineering Manager"] },
  "Engineering Manager": { roles: ["Engineering Manager"] },
  "Data Engineer": { roles: ["Data Engineer"] },
  "Data Scientist": { roles: ["Data Scientist"] },
  "Product Manager": { roles: ["Product Manager"] },
  "Product Designer": { roles: ["Product Designer"] },
  "DevOps Engineer": { roles: ["DevOps Engineer"] },
};

/** The matcher's two role lists: what expand_boards widens to and what a sweep matches against. */
export function recallPaths(roles: string[], breadth: RoleBreadth = "broad"): Record<string, string[]> {
  return {
    expand_boards: widenRoles(roles, breadth),
    sweep: searchRolesForFullSweep(roles, breadth),
  };
}

/** IDs of the postings whose titles a role list matches. */
export function matchingIds(postings: Array<{ id: string; title: string }>, roles: string[]): Set<string> {
  return new Set(postings.filter((posting) => titleMatches(posting.title, roles)).map((posting) => posting.id));
}
