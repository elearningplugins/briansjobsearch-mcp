import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerNotification, ServerRequest } from "@modelcontextprotocol/sdk/types.js";

import { withAbortSignal } from "../core/deadline.js";

export type McpExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/** Runs work under the client abort signal (threads through httpFetch via deadline ALS). */
export async function withMcpSignal<T>(extra: McpExtra, fn: () => Promise<T>): Promise<T> {
  return withAbortSignal(extra.signal, fn);
}

/** Sends a progress notification when the client requested one. */
export async function notifyProgress(
  extra: McpExtra,
  progress: { progress: number; total?: number; message?: string },
): Promise<void> {
  const token = extra._meta?.progressToken;
  if (token === undefined) return;
  await extra.sendNotification({
    method: "notifications/progress",
    params: { progressToken: token, ...progress },
  });
}
