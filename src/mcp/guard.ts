import { log } from "../log.js";
import { checkRateLimit, RateLimitError } from "./rateLimit.js";
import { type McpExtra, notifyProgress, withMcpSignal } from "./mcpContext.js";
import { errorResult, structuredResult, textResult } from "./toolResult.js";

export interface GuardOptions {
  /** When set, runs under the client abort signal. */
  signal?: boolean;
  /** Optional progress messages at start and end of the call. */
  progress?: { start: string; done: string };
  /** Return structuredContent alongside JSON text (requires outputSchema on the tool). */
  structured?: boolean;
}

/** Shared rate-limit, error, signal, and optional progress wrapper for tool handlers. */
export async function guarded<T>(
  tool: string,
  extra: McpExtra | undefined,
  fn: () => T | Promise<T>,
  opts: GuardOptions = {},
) {
  try {
    checkRateLimit(tool);
    if (opts.progress && extra) {
      await notifyProgress(extra, { progress: 0, message: opts.progress.start });
    }
    const run = opts.signal && extra ? () => withMcpSignal(extra, () => Promise.resolve(fn())) : fn;
    const result = await Promise.resolve(run());
    if (opts.progress && extra) {
      await notifyProgress(extra, { progress: 1, total: 1, message: opts.progress.done });
    }
    if (opts.structured && result !== null && typeof result === "object" && !Array.isArray(result)) {
      return structuredResult(result as Record<string, unknown>);
    }
    return textResult(result);
  } catch (error) {
    if (error instanceof RateLimitError) return errorResult(error.message);
    log.error(`${tool} failed`, String(error));
    return errorResult(`${tool} failed: ${String(error)}`);
  }
}
