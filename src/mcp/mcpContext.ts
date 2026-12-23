import type { ServerContext } from "@modelcontextprotocol/server";

import { withAbortSignal } from "../core/deadline.js";

export type McpExtra = ServerContext;

/** Runs work under the client abort signal (threads through httpFetch via deadline ALS). */
export async function withMcpSignal<T>(extra: McpExtra, fn: () => Promise<T>): Promise<T> {
  return withAbortSignal(extra.mcpReq.signal, fn);
}

/** Sends a progress notification when the client requested one. */
export async function notifyProgress(
  extra: McpExtra,
  progress: { progress: number; total?: number; message?: string },
): Promise<void> {
  const token = extra.mcpReq._meta?.progressToken;
  if (token === undefined) return;
  await extra.mcpReq.notify({
    method: "notifications/progress",
    params: { progressToken: token, ...progress },
  });
}
