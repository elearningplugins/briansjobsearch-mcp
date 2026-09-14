/**
 * Narrowing for external JSON.
 *
 * ATS payloads arrive as `unknown` and stay that way until a field is read
 * through one of these, which state what shape was expected and hand back a
 * harmless default when the platform sends something else. None of them
 * throw: a board with one malformed posting still yields the rest.
 */

export type JsonRecord = Record<string, unknown>;

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value as an object, or an empty one. */
export function rec(value: unknown): JsonRecord {
  return isRecord(value) ? value : {};
}

/** The value as an array, or an empty one. */
export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** The array's object entries; anything else in it is dropped. */
export function records(value: unknown): JsonRecord[] {
  return list(value).filter(isRecord);
}

/** A string, or a number or boolean spelled out; anything else — including an object — is "". */
export function text(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  return "";
}

/** A finite number, from a number or a numeric string; otherwise null. */
export function num(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}
