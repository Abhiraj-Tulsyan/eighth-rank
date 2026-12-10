/**
 * The engine layer against the REAL bundled Stockfish 19 (downloaded by
 * `pnpm fetch-engines`). Skipped locally if it is missing; required in CI.
 * Stockfish 19 exits on an invalid option, so configuring every level here
 * also proves the level table is valid for the real engine.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMPUTER_LEVELS } from "@/features/play/levels";
import { EngineConnection } from "./engineService";
import type { EngineTransport, TransportHandlers } from "./transport";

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
const available = binary !== "" && existsSync(binary);
if (!available && process.env.CI)
  throw new Error(`Stockfish missing at ${binary}: CI must run pnpm fetch-engines`);

/** Runs a program as a child process (tests only; the app goes through Rust). */
class NodeTransport implements EngineTransport {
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

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe.skipIf(!available)("real Stockfish 19", () => {
  it("accepts every computer level and plays a legal move at each", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    expect(conn.info.name).toBe("Stockfish 19");
    for (const level of COMPUTER_LEVELS) {
      await conn.newGame();
      await conn.configure(level.options);
      const move = await conn.bestMove({ startFen: START, moves: ["e2e4"], limits: level.limits });
      expect(move, `level ${level.level}`).toMatch(/^[a-h][1-8][a-h][1-8][qrbn]?$/);
    }
    await conn.close();
  }, 30_000);

  it("finds mate in one at full strength", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    const move = await conn.bestMove({
      startFen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1",
      moves: [],
      limits: { depth: 8 },
    });
    expect(move).toBe("d1d8");
    await conn.close();
  }, 30_000);

  it("stops a long search on request", async () => {
    const conn = await EngineConnection.connect(new NodeTransport());
    const started = Date.now();
    const search = conn.bestMove({ startFen: START, moves: [], limits: { movetime: 20_000 } });
    await new Promise((r) => setTimeout(r, 200));
    await conn.stop();
    expect(await search).toMatch(/^[a-h][1-8][a-h][1-8]$/);
    expect(Date.now() - started).toBeLessThan(5_000);
    await conn.close();
  }, 30_000);
});
