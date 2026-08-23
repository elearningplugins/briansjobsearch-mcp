import { log } from "../log.js";

interface PendingCall {
  resolve: (value: any) => void;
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
      message = JSON.parse(raw);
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

  send<T = any>(method: string, params: object = {}, sessionId?: string): Promise<T> {
    if (!this.socket) throw new Error("CDP client is not connected");
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });

    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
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

export interface RenderedPage {
  url: string;
  html: string;
  /** Whatever the injected extractor returned. */
  extracted: unknown;
}

/**
 * Opens a tab, navigates, waits for the page to settle, runs `expression`
 * against the loaded document, and closes the tab again.
 */
export async function renderAndExtract(
  client: CdpClient,
  url: string,
  expression: string,
  settleMs = 1_200,
): Promise<RenderedPage> {
  const { targetId } = await client.send<{ targetId: string }>("Target.createTarget", {
    url: "about:blank",
  });

  try {
    const { sessionId } = await client.send<{ sessionId: string }>("Target.attachToTarget", {
      targetId,
      flatten: true,
    });

    await client.send("Page.enable", {}, sessionId);
    await client.send("Runtime.enable", {}, sessionId);
    await client.send("Page.navigate", { url }, sessionId);

    // Poll for document readiness rather than racing a load event we may miss.
    const deadline = Date.now() + 25_000;
    while (Date.now() < deadline) {
      const state = await client.send<{ result?: { value?: string } }>(
        "Runtime.evaluate",
        { expression: "document.readyState", returnByValue: true },
        sessionId,
      );
      if (state.result?.value === "complete") break;
      await new Promise((r) => setTimeout(r, 250));
    }
    // Give client-rendered result lists a moment to paint.
    await new Promise((r) => setTimeout(r, settleMs));

    const evaluated = await client.send<{ result?: { value?: unknown } }>(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    const location = await client.send<{ result?: { value?: string } }>(
      "Runtime.evaluate",
      { expression: "location.href", returnByValue: true },
      sessionId,
    );

    return {
      url: location.result?.value ?? url,
      html: "",
      extracted: evaluated.result?.value,
    };
  } finally {
    try {
      await client.send("Target.closeTarget", { targetId });
    } catch (error) {
      log.debug("failed to close CDP target", String(error));
    }
  }
}
