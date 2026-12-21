import { adjacentRoles, type RoleBreadth } from "./roleSynonyms.js";

/** Widened titles for an exhaustive sweep and full-sweep search plans, at the caller's breadth (default broad). */
export function searchRolesForFullSweep(roles: string[], breadth: RoleBreadth = "broad"): string[] {
  return [...new Set([...roles, ...adjacentRoles(roles, breadth)])];
}
