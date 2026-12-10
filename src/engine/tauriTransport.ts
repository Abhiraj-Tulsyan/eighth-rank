import { Channel } from "@tauri-apps/api/core";
import { commands, type EngineEvent_Serialize } from "@/lib/bindings";
import type { EngineTransport, TransportHandlers } from "./transport";

/** Runs a registered engine through the Rust backend (desktop). */
export class TauriTransport implements EngineTransport {
  #sessionId: number | null = null;
  #started = false;

  constructor(readonly engineId: number) {}

  async start(handlers: TransportHandlers): Promise<void> {
    if (this.#started) throw new Error("this transport was already started");
    this.#started = true;

    const channel = new Channel<EngineEvent_Serialize>();
    channel.onmessage = (event) => {
      switch (event.type) {
        case "line":
          handlers.onLine(event.line);
          break;
        case "stderr":
          handlers.onStderr(event.line);
          break;
        case "exited":
          this.#sessionId = null;
          handlers.onExit(event.code ?? null);
          break;
      }
    };
    this.#sessionId = await commands.engineStart(this.engineId, channel);
  }

  async send(line: string): Promise<void> {
    if (this.#sessionId === null) throw new Error("the engine is not running");
    await commands.engineSend(this.#sessionId, line);
  }

  async stop(): Promise<void> {
    const id = this.#sessionId;
    if (id === null) return;
    this.#sessionId = null;
    await commands.engineStop(id);
  }
}
