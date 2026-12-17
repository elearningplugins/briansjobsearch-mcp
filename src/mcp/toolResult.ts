/** Maximum JSON text size returned from a tool call (bytes). */
export function maxToolResultBytes(): number {
  return Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);
}

/** Evaluated at module load; prefer maxToolResultBytes() when env may change. */
export const MAX_TOOL_RESULT_BYTES = maxToolResultBytes();

/** Invisible characters that hide or reorder text for a person while a model still reads it: Unicode tags, zero-width and bidi controls, BOM, C0 controls bar tab and newlines. */
const HIDDEN_TEXT =
  // eslint-disable-next-line no-control-regex -- matching control characters is the purpose of this pattern
  /[\u{E0000}-\u{E007F}\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/gu;

/** Removes HIDDEN_TEXT from every string in a payload; job titles and snippets are third-party text, and this is where all of it leaves the server. */
export function stripHiddenText<T>(value: T): T {
  if (typeof value === "string") return value.replace(HIDDEN_TEXT, "") as T;
  if (Array.isArray(value)) return value.map((item: unknown) => stripHiddenText(item)) as T;
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [
        stripHiddenText(key),
        stripHiddenText(item),
      ]),
    ) as T;
  }
  return value;
}

export function jsonByteSize(payload: unknown): number {
  return Buffer.byteLength(JSON.stringify(payload, null, 2), "utf8");
}

function serializePayload(payload: unknown): string {
  const limit = maxToolResultBytes();
  const text = JSON.stringify(payload, null, 2);
  if (jsonByteSize(payload) > limit) {
    return JSON.stringify(
      {
        error: "tool result truncated",
        max_bytes: limit,
        hint: "Narrow filters, paginate, or pass a lower limit.",
      },
      null,
      2,
    );
  }
  return text;
}

export function textResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: serializePayload(stripHiddenText(payload)) }] };
}

/** JSON text plus structuredContent for tools that declare outputSchema. */
export function structuredResult(raw: Record<string, unknown>) {
  const payload = stripHiddenText(raw);
  if (jsonByteSize(payload) > maxToolResultBytes()) {
    return errorResult("Tool result exceeded the size limit. Narrow filters, paginate, or pass a lower limit.");
  }
  const text = JSON.stringify(payload, null, 2);
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: payload,
  };
}

export function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: stripHiddenText(message) }],
  };
}
