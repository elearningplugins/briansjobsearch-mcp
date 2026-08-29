import { adjacentRoles } from "./roleSynonyms.js";

/** Widened titles for an exhaustive sweep and full-sweep search plans (always broad). */
export function searchRolesForFullSweep(roles: string[]): string[] {
  return [...new Set([...roles, ...adjacentRoles(roles, "broad")])];
}
