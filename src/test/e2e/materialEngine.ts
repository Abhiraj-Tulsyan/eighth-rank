/**
 * A tiny UCI engine for the browser tests' game reviews: it looks two plies
 * ahead and counts material (pawn 100, knight and bishop 300, rook 500, queen
 * 900), so it sees a piece left where it can be taken, and a mate in one. It
 * answers at once, the same way every time. The play engine of the browser
 * tests (FakeEngineTransport) stays as it is: it always plays its first
 * legal move, which the play tests rely on.
 */
import { Chess } from "chessops/chess";
import { INITIAL_FEN, parseFen } from "chessops/fen";
import { parseUci } from "chessops/util";
import { legalUciMoves, materialForSideToMove } from "@/engine/testing/fakeEngine";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";

interface Scored {
  move: string;
  /** Centipawns for the side to move, or a mate in one. */
  cp: number;
  mate: boolean;
  reply: string | null;
}

function play(pos: Chess, uci: string): Chess {
  const next = pos.clone();
  const move = parseUci(uci);
  if (move) next.play(move);
  return next;
}

/** Every legal move of `pos`, best first: material after the opponent's best reply. */
export function searchMaterial(pos: Chess): Scored[] {
  const scored = legalUciMoves(pos).map((move): Scored => {
    const after = play(pos, move);
    if (after.isCheckmate()) return { move, cp: 0, mate: true, reply: null };
    const replies = legalUciMoves(after);
    if (replies.length === 0) return { move, cp: 0, mate: false, reply: null }; // stalemate
    let worst = Number.POSITIVE_INFINITY;
    let reply: string | null = null;
    for (const r of replies) {
      const answered = play(after, r);
      // The mover's material once the opponent replied (the mover is to move again).
      const value = answered.isCheckmate() ? -100_000 : materialForSideToMove(answered);
      if (value < worst) {
        worst = value;
        reply = r;
      }
    }
    return { move, cp: worst, mate: false, reply };
  });
  return scored.sort((a, b) => Number(b.mate) - Number(a.mate) || b.cp - a.cp || (a.move < b.move ? -1 : 1));
}

export class MaterialEngineTransport implements EngineTransport {
  #handlers: TransportHandlers | null = null;
  #position: Chess = Chess.default();
  #multiPv = 1;

  async start(handlers: TransportHandlers): Promise<void> {
    this.#handlers = handlers;
  }

  #emit(lines: string[]): void {
    const handlers = this.#handlers;
    setTimeout(() => {
      for (const line of lines) handlers?.onLine(line);
    }, 0);
  }

  async send(line: string): Promise<void> {
    const [command = "", ...rest] = line.trim().split(/\s+/);
    switch (command) {
      case "uci":
        this.#emit([
          "id name Stockfish 19",
          "id author the 8th Rank browser tests",
          "option name Threads type spin default 1 min 1 max 1024",
          "option name MultiPV type spin default 1 min 1 max 256",
          "uciok",
        ]);
        return;
      case "isready":
        this.#emit(["readyok"]);
        return;
      case "setoption": {
        const m = /^setoption name MultiPV value (\d+)$/.exec(line.trim());
        if (m) this.#multiPv = Number(m[1]);
        return;
      }
      case "position":
        this.#setPosition(rest);
        return;
      case "go":
        this.#go(Number(rest[rest.indexOf("depth") + 1] ?? 1));
        return;
      case "quit":
        this.#handlers?.onExit(0);
        return;
      default: // ucinewgame, stop: nothing to do (answers come at once)
        return;
    }
  }

  async stop(): Promise<void> {
    this.#handlers?.onExit(0);
  }

  #setPosition(args: string[]): void {
    const at = args.indexOf("moves");
    const fen = args[0] === "fen" ? args.slice(1, at < 0 ? undefined : at).join(" ") : INITIAL_FEN;
    const setup = parseFen(fen);
    let pos = setup.isOk ? Chess.fromSetup(setup.value).unwrap() : Chess.default();
    for (const uci of at < 0 ? [] : args.slice(at + 1)) pos = play(pos, uci);
    this.#position = pos;
  }

  #go(depth: number): void {
    const lines = searchMaterial(this.#position);
    const best = lines[0];
    if (!best) {
      this.#emit(["info depth 0 score mate 0", "bestmove (none)"]);
      return;
    }
    this.#emit([
      ...lines.slice(0, this.#multiPv).map((l, i) => {
        const score = l.mate ? "mate 1" : `cp ${l.cp}`;
        return `info depth ${depth} seldepth ${depth} multipv ${i + 1} score ${score} nodes 1000 pv ${l.move}${l.reply ? ` ${l.reply}` : ""}`;
      }),
      `bestmove ${best.move}`,
    ]);
  }
}
