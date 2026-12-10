/**
 * Moves raw UCI text lines between the app and one engine process.
 *
 * Desktop: `TauriTransport` (Rust starts the engine and pipes lines).
 * Later:   a WASM transport (Stockfish in a Web Worker) for web / Android.
 * Tests:   `ScriptedTransport` replays recordings of real engines.
 *
 * Everything above this interface (UCI parsing, the engine service) is shared.
 */
export interface TransportHandlers {
  /** One line of engine output, without its line ending. */
  onLine(line: string): void;
  /** One line the engine wrote to stderr (diagnostics only). */
  onStderr(line: string): void;
  /** The engine process ended. `null` if it was killed. */
  onExit(code: number | null): void;
}

export interface EngineTransport {
  /** Starts the engine. Output is delivered to `handlers`, in order. */
  start(handlers: TransportHandlers): Promise<void>;
  /** Sends one command line. Must not contain line breaks. */
  send(line: string): Promise<void>;
  /** Asks the engine to quit (it is killed if it does not). Safe to call twice. */
  stop(): Promise<void>;
}
