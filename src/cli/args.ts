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
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const key = token.slice(2, eq < 0 ? undefined : eq);
    if (eq >= 0) {
      if (BOOLEAN_FLAGS.has(key)) throw new CliUsageError(`--${key} is a switch and takes no value`);
      flags[key] = token.slice(eq + 1);
      continue;
    }
    if (BOOLEAN_FLAGS.has(key)) {
      flags[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) throw new CliUsageError(`--${key} needs a value`);
    flags[key] = next;
    i++;
  }
  return { flags, positionals };
}

/** A string flag's value, or undefined when absent. */
export function stringFlag(flags: Flags, key: string): string | undefined {
  const value = flags[key];
  return typeof value === "string" ? value : undefined;
}

/** A comma-separated flag as trimmed, non-empty items. */
export function listFlag(flags: Flags, key: string): string[] | undefined {
  const value = stringFlag(flags, key);
  return value
    ?.split(",")
    .map((item) => item.trim())
    .filter(Boolean);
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
