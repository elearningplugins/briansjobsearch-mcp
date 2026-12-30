/** A mistake in how the CLI was called: reported with usage and exit status 2, never as a crash. */
export class CliUsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CliUsageError";
  }
}

/** Flags that are switches: they never take a value, so the word after one stays a positional. */
export const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  "help",
  "json",
  "remote",
  "no-remote",
  "no-catalog",
  "all",
  "widen",
  "industries",
  "export-learned",
  "report",
  "yes",
  "no-follow",
  "no-liveness",
  "drop-undated",
  "no-widen",
  "allow-unfiltered",
  "include-unclassified",
]);

export type Flags = Record<string, string | boolean>;

export interface ParsedArgs {
  flags: Flags;
  /** Words that are neither a flag nor a flag's value, in order. */
  positionals: string[];
}

/** Parses argv once, so a flag's value is never also read as a site, URL or other positional. */
export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Flags = {};
  const positionals: string[] = [];
  const set = (key: string, value: string) => {
    if (key in flags)
      throw new CliUsageError(`--${key} is given more than once; put several values in one, separated by commas`);
    // A blank value used to count as no filter at all, which ran a far wider search than the one asked for.
    if (!value.replace(/[\s,]/g, "")) throw new CliUsageError(`--${key} needs a value`);
    flags[key] = value;
  };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) {
      // Read as a stray word, a one-dash flag would be dropped and the search silently widened.
      const name = token.match(/^-([a-z][\w-]*)/i)?.[1];
      if (name) throw new CliUsageError(`${token} is not a flag; did you mean --${name}?`);
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const key = token.slice(2, eq < 0 ? undefined : eq);
    if (eq >= 0) {
      if (BOOLEAN_FLAGS.has(key)) throw new CliUsageError(`--${key} is a switch and takes no value`);
      set(key, token.slice(eq + 1));
      continue;
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new CliUsageError(`--${key} needs a value`);
    set(key, next);
    i++;
  }
  return { flags, positionals };
}

const SEARCH_FLAGS =
  "roles keywords location remote no-remote freshness seniority sources exclude limit no-catalog search-budget catalog-budget catalog-country catalog-industry include-unclassified json";

/** Every flag each command reads, so a misspelled one is refused instead of quietly running a different search. */
const COMMAND_FLAGS: Record<string, string> = {
  find: SEARCH_FLAGS,
  plan: SEARCH_FLAGS,
  queries: SEARCH_FLAGS,
  verify: "urls freshness no-liveness drop-undated exclude limit json",
  expand:
    "urls boards companies roles role-breadth no-widen keywords exclude location freshness drop-undated limit remote no-remote json",
  catalog:
    "sources country industry company limit offset industries export-learned out report file-issue yes allow-unfiltered include-unclassified json",
  scan: "sites json",
  sweep: "roles all sources country industry concurrency offset freshness widen remote no-remote limit skipped",
  page: "urls roles freshness no-follow limit json",
  report: "in out title window query sponsors",
  sources: "",
};

/** Whether two words differ by one edit, or by two neighbouring letters swapped. */
function nearly(a: string, b: string): boolean {
  let start = 0;
  while (start < a.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < Math.min(a.length, b.length) - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const left = a.slice(start, a.length - end);
  const right = b.slice(start, b.length - end);
  return (left.length <= 1 && right.length <= 1) || (left.length === 2 && left[0] === right[1] && left[1] === right[0]);
}

/** Refuses flags a command does not read, naming the likely one. */
export function checkFlags(command: string, flags: Flags): void {
  const allowed = COMMAND_FLAGS[command]?.split(" ").filter(Boolean);
  if (!allowed) return;
  for (const flag of Object.keys(flags)) {
    if (flag === "help" || allowed.includes(flag)) continue;
    const meant = allowed.find((name) => nearly(flag, name));
    throw new CliUsageError(`${command} has no --${flag} flag${meant ? `; did you mean --${meant}?` : ""}`);
  }
}

/** Commands whose plain words are sites or links; anywhere else a plain word is a value whose quotes are missing. */
const TAKES_WORDS = new Set(["verify", "expand", "scan", "page"]);

/** Refuses stray words, so an unquoted `--roles Software Engineer` is not run as a search for "Software". */
export function checkPositionals(command: string, { flags, positionals }: ParsedArgs): void {
  if (!positionals.length || !(command in COMMAND_FLAGS) || TAKES_WORDS.has(command)) return;
  const words = positionals.join(" ");
  const hint =
    typeof flags.roles === "string" ? `; quote a value with spaces, as in --roles "${flags.roles} ${words}"` : "";
  throw new CliUsageError(`${command} does not take "${words}"${hint}`);
}

/** A string flag's value, or undefined when absent. */
export function stringFlag(flags: Flags, key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

/** A comma-separated flag as trimmed items; an empty item such as the one after "ashby," is a usage error, as the MCP tools refuse a blank entry. */
export function listFlag(flags: Flags, key: string): string[] | undefined {
  return splitList(stringFlag(flags, key), key);
}

/** Splits a comma-separated value, refusing an empty item rather than quietly dropping it. */
export function splitList(value: unknown, key: string): string[] | undefined {
  if (typeof value !== "string") return undefined;
  const items = value.split(",").map((item) => item.trim());
  if (items.some((item) => !item)) {
    throw new CliUsageError(`--${key} has an empty item in "${value}"; list values separated by single commas`);
  }
  return items;
}

/** A numeric flag, checked: an unparseable, fractional or out-of-range value is a usage error rather than a NaN that reaches a search. */
export function numberFlag(
  flags: Flags,
  key: string,
  rules: { min?: number; max?: number; integer?: boolean } = {},
): number | undefined {
  const raw = flags[key];
  if (raw === undefined) return undefined;
  const value = typeof raw === "string" && raw.trim() !== "" ? Number(raw) : Number.NaN;
  const bounds = [
    rules.min !== undefined ? `at least ${rules.min}` : "",
    rules.max !== undefined ? `at most ${rules.max}` : "",
  ]
    .filter(Boolean)
    .join(" and ");
  if (
    !Number.isFinite(value) ||
    (rules.integer && !Number.isInteger(value)) ||
    (rules.min !== undefined && value < rules.min) ||
    (rules.max !== undefined && value > rules.max)
  ) {
    throw new CliUsageError(
      `--${key} must be ${rules.integer ? "a whole number" : "a number"}${bounds ? ` ${bounds}` : ""}, got ${JSON.stringify(raw)}`,
    );
  }
  return value;
}
