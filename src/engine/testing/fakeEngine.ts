/**
 * A fake UCI engine for tests and the browser-only e2e build. It speaks the
 * protocol like Stockfish 19 (same strength options) and always answers a
 * search with a legal move, chosen deterministically, so whole games can be
 * played without a real engine.
 */
import { Chess, castlingSide } from "chessops/chess";
import { INITIAL_FEN, parseFen } from "chessops/fen";
import type { NormalMove } from "chessops/types";
import { makeSquare, makeUci, parseUci, squareRank } from "chessops/util";
import type { EngineTransport, TransportHandlers } from "../transport";

export interface FakeEngineOptions {
  /** The name it reports (`id name`). Default "Fake Engine 1.0". */
  name?: string;
  /** How long a search takes before answering, in ms. Default 10. */
  thinkMs?: number;
  /** Picks the reply from the legal moves (UCI, sorted). Default: the first. */
  choose?: (legalMoves: string[]) => string;
  /** Never answer `go` (to test timeouts). */
  silentSearch?: boolean;
  /**
   * Report every depth from 1 up, like a real engine deepening its search;
   * the score at each depth is `scoreAtDepth(depth, materialScore)`.
   * By default only the final depth is reported.
   */
  scoreAtDepth?: (depth: number, materialScore: number) => number;
  /**
   * Deepen slowly, like a real engine on a hard position: one depth every
   * `depthMs`, each reported as it is finished, and `bestmove` once the depth
   * asked for is reached (`thinkMs` is then not used). `stop` answers at
   * once, and first reports the depth it was searching, as Stockfish does:
   * a depth it did not finish.
   */
  depthMs?: number;
  /** The options it announces (`option name …` lines). Default: Stockfish 19's, as below. */
  options?: readonly string[];
}

/** Options it announces, matching Stockfish 19's strength settings. */
const OPTIONS = [
  "option name Threads type spin default 1 min 1 max 1024",
  "option name Hash type spin default 16 min 1 max 33554432",
  "option name MultiPV type spin default 1 min 1 max 256",
  "option name Skill Level type spin default 20 min 0 max 20",
  "option name UCI_LimitStrength type check default false",
  "option name UCI_Elo type spin default 1320 min 1320 max 3190",
];

/** Legal moves in standard UCI notation (castling as the king's two-square move). */
export function legalUciMoves(pos: Chess): string[] {
  const moves: string[] = [];
  for (const [from, dests] of pos.allDests()) {
    for (const to of dests) {
      const move: NormalMove = { from, to };
      const piece = pos.board.get(from);
      const lastRank = piece?.color === "white" ? 7 : 0;
      if (piece?.role === "pawn" && squareRank(to) === lastRank) {
        moves.push(makeUci({ ...move, promotion: "queen" }));
        continue;
      }
      const side = castlingSide(pos, move);
      if (side) {
        // chessops lists castling as king-takes-rook; engines write the king's
        // move: to the g- or c-file on the king's own rank.
        const kingTo = squareRank(from) * 8 + (side === "h" ? 6 : 2);
        moves.push(`${makeSquare(from)}${makeSquare(kingTo)}`);
        continue;
      }
      moves.push(makeUci(move));
    }
  }
  return [...new Set(moves)].sort();
}

export class FakeEngineTransport implements EngineTransport {
  readonly sent: string[] = [];
  readonly options = new Map<string, string>();
  readonly errors: string[] = [];
  newGames = 0;
  stopped = false;

  #handlers: TransportHandlers | null = null;
  #position: Chess = Chess.default();
  #search: { timer: ReturnType<typeof setTimeout>; answer: () => void } | null = null;
  #exited = false;

  constructor(private readonly opts: FakeEngineOptions = {}) {}

  async start(handlers: TransportHandlers): Promise<void> {
    this.#handlers = handlers;
    this.#emit(["Fake Engine 1.0 by the 8th Rank tests"]);
  }

  async send(line: string): Promise<void> {
    if (this.#exited) throw new Error("the engine is not running");
    this.sent.push(line);
    const [command = "", ...rest] = line.trim().split(/\s+/);
    switch (command) {
      case "uci":
        this.#emit([
          `id name ${this.opts.name ?? "Fake Engine 1.0"}`,
          "id author 8th Rank tests",
          ...(this.opts.options ?? OPTIONS),
          "uciok",
        ]);
        return;
      case "isready":
        this.#emit(["readyok"]);
        return;
      case "ucinewgame":
        this.newGames++;
        return;
      case "setoption":
        this.#setOption(line);
        return;
      case "position":
        this.#setPosition(rest);
        return;
      case "go":
        this.#go(rest);
        return;
      case "stop":
        this.#search?.answer();
        return;
      case "quit":
        this.exit(0);
        return;
      default:
        this.errors.push(`unknown command: ${line}`);
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.exit(0);
  }

  /** Simulates the process ending (e.g. a crash). */
  exit(code: number | null): void {
    if (this.#exited) return;
    this.#exited = true;
    if (this.#search) clearTimeout(this.#search.timer);
    this.#search = null;
    const handlers = this.#handlers;
    setTimeout(() => handlers?.onExit(code), 0);
  }

  #emit(lines: string[]): void {
    const handlers = this.#handlers;
    setTimeout(() => {
      for (const line of lines) handlers?.onLine(line);
    }, 0);
  }

  #setOption(line: string): void {
    const m = /^setoption name (.+?) value (.+)$/.exec(line.trim());
    const known = (this.opts.options ?? OPTIONS).map((o) => /^option name (.+?) type/.exec(o)?.[1]);
    if (!m || !known.includes(m[1])) {
      this.errors.push(`bad setoption: ${line}`);
      return;
    }
    this.options.set(m[1] as string, m[2] as string);
  }

  #setPosition(args: string[]): void {
    let fen = INITIAL_FEN;
    let i = 0;
    if (args[0] === "fen") {
      const end = args.indexOf("moves");
      fen = args.slice(1, end < 0 ? undefined : end).join(" ");
      i = end < 0 ? args.length : end;
    } else if (args[0] === "startpos") {
      i = 1;
    }
    const setup = parseFen(fen);
    const pos = setup.isOk ? Chess.fromSetup(setup.value) : null;
    if (!pos || pos.isErr) {
      this.errors.push(`bad position: ${args.join(" ")}`);
      return;
    }
    const position = pos.value;
    for (const uci of args[i] === "moves" ? args.slice(i + 1) : []) {
      const move = parseUci(uci);
      if (!move || !position.isLegal(move)) {
        this.errors.push(`illegal move in position: ${uci}`);
        return;
      }
      position.play(move);
    }
    this.#position = position;
  }

  /**
   * Answers a search like a real engine: one `info` line per MultiPV line
   * (the legal moves in UCI order, each followed by the first legal reply),
   * scored by material from the side to move's point of view, then `bestmove`.
   */
  #go(args: string[]): void {
    if (this.opts.silentSearch) return;
    const legal = legalUciMoves(this.#position);
    const depthArg = args.indexOf("depth");
    const depth = depthArg >= 0 ? Number(args[depthArg + 1]) : 1;
    const multiPv = Number(this.options.get("MultiPV") ?? 1);
    const position = this.#position.clone();
    /** The `info` lines of depth `d`, one per MultiPV line. */
    const linesAt = (d: number) =>
      legal.slice(0, multiPv).map((first, i) => {
        const after = position.clone();
        after.play(parseUci(first) as NonNullable<ReturnType<typeof parseUci>>);
        const reply = legalUciMoves(after)[0];
        const material = -materialForSideToMove(after) - i * 10;
        const cp = this.opts.scoreAtDepth ? this.opts.scoreAtDepth(d, material) : material;
        return `info depth ${d} seldepth ${d} multipv ${i + 1} score cp ${cp} nodes ${1000 * d} pv ${first}${reply ? ` ${reply}` : ""}`;
      });
    const finish = (lines: string[]) => {
      // Called once: by the timer, or by "stop" (which clears the timer).
      if (this.#search) clearTimeout(this.#search.timer);
      this.#search = null;
      if (legal.length === 0) {
        this.#emit(["info depth 0 score mate 0", "bestmove (none)"]);
        return;
      }
      const move = (this.opts.choose ?? ((m) => m[0] as string))(legal);
      this.#emit([...lines, `bestmove ${move}`]);
    };
    const { depthMs } = this.opts;
    if (depthMs !== undefined && legal.length > 0) {
      let reached = 0;
      const deepen = () => {
        reached++;
        if (reached >= depth) {
          finish(linesAt(reached));
          return;
        }
        this.#emit(linesAt(reached));
        this.#search = { timer: setTimeout(deepen, depthMs), answer: () => finish(linesAt(reached + 1)) };
      };
      this.#search = { timer: setTimeout(deepen, depthMs), answer: () => finish(linesAt(1)) };
      return;
    }
    const answer = () => {
      const depths = this.opts.scoreAtDepth ? Array.from({ length: depth }, (_, d) => d + 1) : [depth];
      finish(depths.flatMap(linesAt));
    };
    this.#search = { timer: setTimeout(() => answer(), this.opts.thinkMs ?? 10), answer };
  }
}

const PIECE_VALUES = { pawn: 100, knight: 300, bishop: 300, rook: 500, queen: 900, king: 0 } as const;

/** Material balance in centipawns from the side to move's point of view. */
export function materialForSideToMove(pos: Chess): number {
  let total = 0;
  for (const [, piece] of pos.board) {
    total += (piece.color === pos.turn ? 1 : -1) * PIECE_VALUES[piece.role];
  }
  return total;
}
