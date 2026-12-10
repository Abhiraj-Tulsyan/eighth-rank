/**
 * A fake engine that replays recorded output of a real engine. Used by unit
 * tests and by the browser-only e2e build (no Rust, no real engine).
 */
import type { EngineTransport, TransportHandlers } from "../transport";

export interface EngineScript {
  /** Lines the engine prints as soon as it starts (e.g. Stockfish's banner). */
  onStart: string[];
  /** Replies to exact commands. */
  replies: Record<string, string[]>;
}

export interface ScriptedTransportOptions {
  /** Exit with this code when the given command arrives. */
  exitOn?: { command: string; code: number | null };
  /** Make `start()` fail with this message. */
  failStart?: string;
  /** Make `send()` fail with this message. */
  failSend?: string;
  /** Wait this long (ms) before delivering each reply. Default 0. */
  delayMs?: number;
}

/**
 * Builds a script from a recorded handshake (`uci` then `isready`):
 * everything before `id name` is printed at start, the rest answers `uci`.
 */
export function scriptFromHandshake(transcript: string): EngineScript {
  const lines = transcript.split(/\r?\n/).filter((l) => l.length > 0);
  const firstId = lines.findIndex((l) => l.startsWith("id name"));
  const uciok = lines.indexOf("uciok");
  if (firstId < 0 || uciok < firstId) throw new Error("not a UCI handshake transcript");
  return {
    onStart: lines.slice(0, firstId),
    replies: {
      uci: lines.slice(firstId, uciok + 1),
      isready: ["readyok"],
    },
  };
}

export class ScriptedTransport implements EngineTransport {
  readonly sent: string[] = [];
  stopped = false;
  #handlers: TransportHandlers | null = null;
  #exited = false;

  constructor(
    private readonly script: EngineScript,
    private readonly options: ScriptedTransportOptions = {},
  ) {}

  async start(handlers: TransportHandlers): Promise<void> {
    if (this.options.failStart) throw new Error(this.options.failStart);
    this.#handlers = handlers;
    this.#deliver(this.script.onStart);
  }

  async send(line: string): Promise<void> {
    if (this.options.failSend) throw new Error(this.options.failSend);
    if (this.#exited) throw new Error("the engine is not running");
    this.sent.push(line);
    if (this.options.exitOn?.command === line) {
      this.exit(this.options.exitOn.code);
      return;
    }
    if (line === "quit") {
      this.exit(0);
      return;
    }
    this.#deliver(this.script.replies[line] ?? []);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (!this.#exited) this.exit(0);
  }

  /** Simulates the process ending (e.g. a crash). */
  exit(code: number | null): void {
    if (this.#exited) return;
    this.#exited = true;
    const handlers = this.#handlers;
    setTimeout(() => handlers?.onExit(code), this.options.delayMs ?? 0);
  }

  /** Simulates a stderr line. */
  stderr(line: string): void {
    this.#handlers?.onStderr(line);
  }

  #deliver(lines: string[]): void {
    const handlers = this.#handlers;
    if (!handlers || lines.length === 0) return;
    // Real engines answer asynchronously; never reply inside send().
    setTimeout(() => {
      for (const line of lines) handlers.onLine(line);
    }, this.options.delayMs ?? 0);
  }
}
