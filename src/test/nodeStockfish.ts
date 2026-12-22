/**
 * The REAL bundled Stockfish 19 for tests (downloaded by `pnpm fetch-engines`),
 * run as a child process. Tests only: the app goes through Rust.
 * Required in CI; tests using it are skipped locally if it is missing.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { join } from "node:path";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";
import type { SystemResources } from "@/lib/bindings";

const TRIPLES: Record<string, string> = {
  "linux-x64": "x86_64-unknown-linux-gnu",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "win32-x64": "x86_64-pc-windows-msvc",
  "win32-arm64": "aarch64-pc-windows-msvc",
};

const triple = TRIPLES[`${process.platform}-${process.arch}`];
const binary = triple
  ? join(
      process.cwd(),
      "src-tauri",
      "binaries",
      `stockfish-${triple}${process.platform === "win32" ? ".exe" : ""}`,
    )
  : "";
export const stockfishAvailable = binary !== "" && existsSync(binary);
if (!stockfishAvailable && process.env.CI)
  throw new Error(`Stockfish missing at ${binary}: CI must run pnpm fetch-engines`);

/**
 * The engines tests started that are still running: neither stopped nor
 * exited. One list for the whole test file, kept on globalThis: a copy of
 * this module loaded again (after vi.resetModules) adds to the list that
 * setup.ts checks, not to a list of its own.
 */
const RUNNING: unique symbol = Symbol.for("8th-rank.test.runningEngines");
const shared = globalThis as typeof globalThis & { [RUNNING]?: Set<ChildProcess> };
const running = shared[RUNNING] ?? new Set<ChildProcess>();
shared[RUNNING] = running;

/** Runs a program as a child process (tests only; the app goes through Rust). */
export class NodeTransport implements EngineTransport {
  #child: ChildProcess | null = null;
  async start(h: TransportHandlers): Promise<void> {
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    running.add(child);
    let buffered = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? "";
      for (const line of lines) h.onLine(line);
    });
    // A line written as the engine exits (EPIPE); onExit tells the test it is gone.
    child.stdin?.on("error", () => undefined);
    child.on("exit", (code) => {
      running.delete(child);
      h.onExit(code);
    });
  }
  async send(line: string): Promise<void> {
    this.#child?.stdin?.write(`${line}\n`);
  }
  async stop(): Promise<void> {
    if (this.#child) running.delete(this.#child);
    this.#child?.stdin?.write("quit\n");
    this.#child?.kill();
  }
}

/** The engines running now. */
export function runningEngines(): ReadonlySet<ChildProcess> {
  return new Set(running);
}

/**
 * Stops the engines running now that were not running `before`, and throws,
 * naming them, if there were any (src/test/setup.ts calls it after every test
 * and every file): an engine left running would go on using processors under
 * the tests after it.
 */
export function stopEnginesLeftRunning(before: ReadonlySet<ChildProcess>, by: string): void {
  const left = [...running].filter((child) => !before.has(child));
  for (const child of left) {
    running.delete(child);
    child.kill();
  }
  if (left.length > 0) {
    throw new Error(
      `${by} left Stockfish running (process ${left.map((c) => c.pid).join(", ")}): ` +
        "close every engine it starts (connection.close() in a finally, or in onTestFinished)",
    );
  }
}

/**
 * This computer as the desktop app sees it (src-tauri/src/system.rs): the
 * threads the system lets it use and its memory, so a real-engine test can
 * give Stockfish the sizes the app gives it here (engine/resources.ts).
 */
export function thisComputer(): SystemResources {
  return { platform: "desktop", threads: availableParallelism(), memoryBytes: totalmem() };
}
