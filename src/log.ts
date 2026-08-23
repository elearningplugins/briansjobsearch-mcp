/**
 * Every byte of stdout belongs to JSON-RPC. All human-facing output goes to stderr.
 */
const LEVELS = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 } as const;
type Level = keyof typeof LEVELS;

const configured = (process.env.BJS_LOG_LEVEL as Level) ?? "info";
const threshold = LEVELS[configured] ?? LEVELS.info;

function emit(level: Level, msg: string, extra?: unknown) {
  if (LEVELS[level] > threshold) return;
  const line = `[bjs] ${level} ${msg}`;
  process.stderr.write(extra === undefined ? `${line}\n` : `${line} ${safe(extra)}\n`);
}

function safe(value: unknown): string {
  try {
    return typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export const log = {
  error: (m: string, e?: unknown) => emit("error", m, e),
  warn: (m: string, e?: unknown) => emit("warn", m, e),
  info: (m: string, e?: unknown) => emit("info", m, e),
  debug: (m: string, e?: unknown) => emit("debug", m, e),
};
