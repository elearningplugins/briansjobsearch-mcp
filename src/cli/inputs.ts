import { BOARD_SOURCES, type BoardRef, type BoardSource, type ExpandBoardsInput } from "../core/expandBoards.js";
import { CliUsageError, listFlag, numberFlag, stringFlag, type Flags } from "./args.js";

/** The remote filter both ways, as the MCP tools take it: --remote keeps remote jobs, --no-remote the rest, neither keeps both. */
export function remoteFlag(flags: Flags): boolean | undefined {
  if (flags.remote && flags["no-remote"]) throw new CliUsageError("--remote and --no-remote cannot be combined");
  return flags["no-remote"] ? false : flags.remote ? true : undefined;
}

/** `source:token` pairs, each checked against the platforms expand can read. */
function boardRefs(values: string[] | undefined): BoardRef[] | undefined {
  return values?.map((value) => {
    const at = value.indexOf(":");
    if (at <= 0 || at === value.length - 1)
      throw new CliUsageError(`--boards takes source:token pairs, got "${value}"`);
    const source = value.slice(0, at).toLowerCase();
    if (!(BOARD_SOURCES as readonly string[]).includes(source)) {
      throw new CliUsageError(`--boards names "${source}", which expand cannot read; see \`bjs sources\``);
    }
    return { source: source as BoardSource, token: value.slice(at + 1) };
  });
}

/** What `bjs expand` asks for, with the same inputs and filters expand_boards takes over MCP. */
export function expandInputFromFlags(flags: Flags, urls: string[]): ExpandBoardsInput {
  const boards = boardRefs(listFlag(flags, "boards"));
  const companies = listFlag(flags, "companies");
  const allUrls = [...(listFlag(flags, "urls") ?? []), ...urls];
  if (!allUrls.length && !boards?.length && !companies?.length) {
    throw new CliUsageError("expand needs --urls, --boards or --companies, or URLs on stdin");
  }
  const breadth = stringFlag(flags, "role-breadth");
  if (breadth !== undefined && breadth !== "near" && breadth !== "broad") {
    throw new CliUsageError(`--role-breadth must be near or broad, got "${breadth}"`);
  }
  return {
    ...(allUrls.length ? { urls: allUrls } : {}),
    ...(boards?.length ? { boards } : {}),
    ...(companies?.length ? { companies } : {}),
    roles: listFlag(flags, "roles"),
    ...(breadth ? { role_breadth: breadth } : {}),
    ...(flags["no-widen"] ? { widen_roles: false } : {}),
    ...(flags["drop-undated"] ? { include_undated: false } : {}),
    keywords: listFlag(flags, "keywords"),
    exclude: listFlag(flags, "exclude"),
    ...(stringFlag(flags, "location") ? { location: stringFlag(flags, "location") } : {}),
    remote: remoteFlag(flags),
    freshness_hours: numberFlag(flags, "freshness", { min: 1, integer: true }),
    limit: numberFlag(flags, "limit", { min: 0, integer: true }),
  };
}
