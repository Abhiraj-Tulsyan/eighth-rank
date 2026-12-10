/**
 * The REAL bundled Stockfish 19 for tests (downloaded by `pnpm fetch-engines`),
 * run as a child process. Tests only: the app goes through Rust.
 * Required in CI; tests using it are skipped locally if it is missing.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";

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

/** Runs a program as a child process (tests only; the app goes through Rust). */
export class NodeTransport implements EngineTransport {
  #child: ChildProcess | null = null;
  async start(h: TransportHandlers): Promise<void> {
    const child = spawn(binary, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.#child = child;
    let buffered = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      buffered += chunk;
      const lines = buffered.split(/\r?\n/);
      buffered = lines.pop() ?? "";
      for (const line of lines) h.onLine(line);
    });
    child.on("exit", (code) => h.onExit(code));
  }
  async send(line: string): Promise<void> {
    this.#child?.stdin?.write(`${line}\n`);
  }
  async stop(): Promise<void> {
    this.#child?.stdin?.write("quit\n");
    this.#child?.kill();
  }
}
