import { spawn } from "node:child_process";

/**
 * Opens a file in the desktop's default handler.
 *
 * Deliberately best-effort. An MCP server can be running anywhere — a container,
 * CI, a remote host over SSH, a headless box — and on all of those there is no
 * browser to open and no user watching. The report is already written to disk by
 * the time this runs, so failing to open it costs nothing: the caller still has
 * the path. Never throw, never make the tool call fail over this.
 */
export function openInBrowser(path: string): { opened: boolean; reason?: string } {
  const command = openerFor(process.platform);
  if (!command) return { opened: false, reason: `no known opener for platform ${process.platform}` };

  // A display server is the thing that actually decides whether "open" means
  // anything. Without one, xdg-open exits 0 having done nothing, which would
  // otherwise be reported as success.
  if (process.platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return { opened: false, reason: "no DISPLAY or WAYLAND_DISPLAY; assuming headless" };
  }

  try {
    const child = spawn(command.bin, [...command.args, path], {
      stdio: "ignore",
      // Outlive this process: the point is a window the user keeps looking at
      // after the tool call returns.
      detached: true,
    });
    child.on("error", () => {
      /* Opener missing entirely. Nothing to do — the path was still returned. */
    });
    child.unref();
    return { opened: true };
  } catch (error) {
    return { opened: false, reason: String(error) };
  }
}

function openerFor(platform: NodeJS.Platform): { bin: string; args: string[] } | null {
  if (platform === "darwin") return { bin: "open", args: [] };
  if (platform === "win32") return { bin: "cmd", args: ["/c", "start", ""] };
  if (platform === "linux") return { bin: "xdg-open", args: [] };
  return null;
}
