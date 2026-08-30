/** Maximum JSON text size returned from a tool call (bytes). */
export const MAX_TOOL_RESULT_BYTES = Number(process.env.BJS_MAX_TOOL_RESULT_BYTES ?? 2_000_000);

export function textResult(payload: unknown) {
  let text = JSON.stringify(payload, null, 2);
  if (Buffer.byteLength(text, "utf8") > MAX_TOOL_RESULT_BYTES) {
    const note = {
      error: "tool result truncated",
      max_bytes: MAX_TOOL_RESULT_BYTES,
      hint: "Narrow filters, paginate, or pass a lower limit.",
    };
    text = JSON.stringify(note, null, 2);
  }
  return { content: [{ type: "text" as const, text }] };
}

export function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}
