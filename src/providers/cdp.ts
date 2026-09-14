import { log } from "../log.js";

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/**
 * A minimal Chrome DevTools Protocol client over the browser's WebSocket
 * endpoint. Deliberately dependency-free: Node 20+ ships a global WebSocket, and
 * pulling in puppeteer to open a tab would be a heavy price for one feature.
 */
export class CdpClient {
  private socket?: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, PendingCall>();

  private constructor(private readonly wsUrl: string) {}

  static async connect(endpoint: string, timeoutMs = 5_000): Promise<CdpClient> {
    const response = await fetch(new URL("/json/version", endpoint), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`CDP endpoint ${endpoint} returned ${response.status}`);

    const version = (await response.json()) as { webSocketDebuggerUrl?: string };
    if (!version.webSocketDebuggerUrl) throw new Error("CDP endpoint exposed no browser WebSocket");

    const client = new CdpClient(version.webSocketDebuggerUrl);
    await client.open(timeoutMs);
    return client;
  }

  private open(timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(this.wsUrl);
      const timer = setTimeout(() => reject(new Error("CDP websocket timed out")), timeoutMs);

      socket.addEventListener("open", () => {
        clearTimeout(timer);
        this.socket = socket;
        resolve();
      });
      socket.addEventListener("error", () => {
        clearTimeout(timer);
        reject(new Error("CDP websocket failed to open"));
      });
      socket.addEventListener("message", (event) => this.receive(String(event.data)));
      socket.addEventListener("close", () => {
        for (const call of this.pending.values()) call.reject(new Error("CDP connection closed"));
        this.pending.clear();
      });
    });
  }

  private receive(raw: string) {
    let message: { id?: number; error?: { message?: string }; result?: unknown };
    try {
      message = JSON.parse(raw) as typeof message;
    } catch {
      return;
    }
    if (typeof message.id !== "number") return; // an event, not a reply
    const call = this.pending.get(message.id);
    if (!call) return;
    this.pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message ?? "CDP error"));
    else call.resolve(message.result);
  }

  send<T = unknown>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (!this.socket) throw new Error("CDP client is not connected");
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });

    return new Promise<T>((resolve, reject) => {
      // The reply is whatever Chrome sends; the caller's T is its claim about that, not a check.
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      this.socket!.send(payload);
      setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`CDP ${method} timed out`));
      }, 45_000);
    });
  }

  close() {
    try {
      this.socket?.close();
    } catch {
      // Closing a socket that is already gone is not worth reporting.
    }
  }
}

/** An open tab that can be evaluated against more than once. */
export interface PageHandle {
  targetId: string;
  sessionId: string;
  evaluate<T = unknown>(expression: string): Promise<T | undefined>;
  currentUrl(): Promise<string>;
  /** Raises the window and focuses this tab so a person can interact with it. */
  bringToFront(): Promise<void>;
  close(): Promise<void>;
}

/** Opens a tab and navigates it, leaving it open for the caller to work with. */
export async function openPage(client: CdpClient, url: string, settleMs = 1_200): Promise<PageHandle> {
  const { targetId } = await client.send<{ targetId: string }>("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await client.send<{ sessionId: string }>("Target.attachToTarget", {
    targetId,
    flatten: true,
  });

  await client.send("Page.enable", {}, sessionId);
  await client.send("Runtime.enable", {}, sessionId);
  await client.send("Page.navigate", { url }, sessionId);

  const evaluate = async <T>(expression: string): Promise<T | undefined> => {
    const evaluated = await client.send<{ result?: { value?: T } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    return evaluated.result?.value;
  };

  // Poll for readiness rather than racing a load event we may miss.
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    if ((await evaluate<string>("document.readyState")) === "complete") break;
    await new Promise((r) => setTimeout(r, 250));
  }
  // Give client-rendered result lists a moment to paint.
  await new Promise((r) => setTimeout(r, settleMs));

  return {
    targetId,
    sessionId,
    evaluate,
    currentUrl: async () => (await evaluate<string>("location.href")) ?? url,
    bringToFront: async () => {
      try {
        // Page.bringToFront only raises the tab inside its own window. If that
        // window is minimised or buried behind other apps -- the usual case for
        // a browser launched in the background -- the user is told to look at
        // something they cannot see. Restore the window first.
        const { windowId } = await client.send<{ windowId: number }>("Browser.getWindowForTarget", { targetId });
        await client.send("Browser.setWindowBounds", {
          windowId,
          bounds: { windowState: "normal" },
        });
        await client.send("Page.bringToFront", {}, sessionId);
      } catch (error) {
        log.debug("could not raise the window", String(error));
      }
    },
    close: async () => {
      try {
        await client.send("Target.closeTarget", { targetId });
      } catch (error) {
        log.debug("failed to close CDP target", String(error));
      }
    },
  };
}

export interface RenderedPage {
  url: string;
  html: string;
  /** Whatever the injected extractor returned. */
  extracted: unknown;
}

/** Opens a tab, extracts once, and closes it again. */
export async function renderAndExtract(
  client: CdpClient,
  url: string,
  expression: string,
  settleMs = 1_200,
): Promise<RenderedPage> {
  const page = await openPage(client, url, settleMs);
  try {
    return {
      url: await page.currentUrl(),
      html: "",
      extracted: await page.evaluate(expression),
    };
  } finally {
    await page.close();
  }
}
