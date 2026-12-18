import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";

/** The part of a spawned child the opener uses. */
interface OpenerChild {
  once(event: "spawn", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  unref(): void;
}

/** spawn's shape as the opener calls it, so tests can stand in for it. */
export type Spawner = (
  bin: string,
  args: readonly string[],
  options: { stdio: "ignore"; detached: boolean; shell?: boolean; windowsHide?: boolean },
) => OpenerChild;

interface OpenDeps {
  platform?: NodeJS.Platform;
  spawn?: Spawner;
}

/** Opens a written report in the desktop's default browser; best-effort, never throws, and says why when it did not open. */
export async function openInBrowser(path: string, deps: OpenDeps = {}): Promise<{ opened: boolean; reason?: string }> {
  const platform = deps.platform ?? process.platform;
  // Only a local HTML file goes to the opener, so the default handler is always a browser and never a script runner.
  const absolute = isAbsolute(path) || (platform === "win32" && /^[A-Za-z]:[\\/]/.test(path));
  if (!absolute || !/\.html$/i.test(path))
    return { opened: false, reason: "only an absolute .html report path is opened" };

  const command = openerFor(platform);
  if (!command) return { opened: false, reason: `no known opener for platform ${platform}` };

  // Without a display server, xdg-open exits 0 having done nothing, which would otherwise be reported as success.
  if (platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) {
    return { opened: false, reason: "no DISPLAY or WAYLAND_DISPLAY; assuming headless" };
  }

  const launch = deps.spawn ?? (spawn as unknown as Spawner);
  try {
    // Detached so the window outlives this process; no shell, so nothing in the path is ever parsed as a command.
    const child = launch(command.bin, [path], { stdio: "ignore", detached: true, windowsHide: true });
    return await new Promise((done) => {
      child.once("spawn", () => {
        child.unref();
        done({ opened: true });
      });
      child.once("error", (error) => done({ opened: false, reason: String(error) }));
    });
  } catch (error) {
    return { opened: false, reason: String(error) };
  }
}

/** The platform's own opener, run directly: explorer.exe on Windows rather than cmd's start, which is a shell. */
function openerFor(platform: NodeJS.Platform): { bin: string } | null {
  if (platform === "darwin") return { bin: "open" };
  if (platform === "win32") return { bin: "explorer.exe" };
  if (platform === "linux") return { bin: "xdg-open" };
  return null;
}
