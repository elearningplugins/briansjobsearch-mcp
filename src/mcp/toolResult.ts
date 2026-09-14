/** Maximum JSON text size returned from a tool call (bytes). */
export function maxToolResultBytes(): number {
  return Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);
}

/** Evaluated at module load; prefer maxToolResultBytes() when env may change. */
export const MAX_TOOL_RESULT_BYTES = maxToolResultBytes();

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
  return { content: [{ type: "text" as const, text: serializePayload(payload) }] };
}

/** JSON text plus structuredContent for tools that declare outputSchema. */
export function structuredResult(payload: Record<string, unknown>) {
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
    content: [{ type: "text" as const, text: message }],
  };
}
