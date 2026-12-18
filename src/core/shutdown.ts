/** Process-wide stop switch: once the host has gone away, no request may start and every one in flight is aborted. */
const controller = new AbortController();

/** Aborted when the process is shutting down; httpFetch refuses to start a request after this. */
export const shutdownSignal: AbortSignal = controller.signal;

/** Idempotent: trips the switch once, with a reason requests in flight reject with. */
export function beginShutdown(reason = "the server is shutting down"): void {
  if (!controller.signal.aborted) controller.abort(new ShutdownError(reason));
}

export class ShutdownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ShutdownError";
  }
}
