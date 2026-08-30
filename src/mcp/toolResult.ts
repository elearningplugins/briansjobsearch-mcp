/** Maximum JSON text size returned from a tool call (bytes). */
export const MAX_TOOL_RESULT_BYTES = Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);

function serializePayload(payload: unknown): string {
  let text = JSON.stringify(payload, null, 2);
  if (Buffer.byteLength(text, "utf8") > MAX_TOOL_RESULT_BYTES) {
    return JSON.stringify({
      error: "tool result truncated",
      max_bytes: MAX_TOOL_RESULT_BYTES,
      hint: "Narrow filters, paginate, or pass a lower limit.",
    }, null, 2);
  }
  return text;
}

export function textResult(payload: unknown) {
  return { content: [{ type: "text" as const, text: serializePayload(payload) }] };
}

/** JSON text plus structuredContent for tools that declare outputSchema. */
export function structuredResult(payload: Record<string, unknown>) {
  const text = serializePayload(payload);
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (parsed.error === "tool result truncated") {
    return textResult(parsed);
  }
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: parsed,
  };
}

export function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}
