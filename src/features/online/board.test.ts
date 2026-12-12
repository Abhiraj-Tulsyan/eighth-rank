// The board check (protocol 2): fingerprints as Rust and the friend's window
// work them out, the comparison of moves and syncs, and a property test of two
// simulated windows playing random legal games: their boards always match;
// any single corrupted fingerprint, or a window whose board went wrong, is
// found at once.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  currentPosition,
  type Game,
  legalDests,
  needsPromotion,
  newGame,
  outcomeOf,
  playMove,
  playUci,
} from "@/features/game/game";
import { BOARD_BYTES, boardAfter, boardOfFen, fen4, moveMismatch, syncMismatch } from "./board";
import { type GameSetup, type LogEvent, rematchSetup, replay, type Seat, seatOf } from "./log";

const SETUP: GameSetup = { timeControl: { minutes: 5, increment: 3 }, creatorColor: "white" };

/** A log of honest moves: each carries the board after it, as the mover's window has it. */
function honest(ucis: readonly string[], setup: GameSetup = SETUP): LogEvent[] {
  let game = newGame();
  const seqs: Record<Seat, number> = { creator: 0, joiner: 0 };
  return ucis.map((uci, ply) => {
    const next = playUci(game, uci);
    if (!next) throw new Error(`${uci} is not legal here`);
    const sender = seatOf(setup, currentPosition(game).turn);
    game = next;
    seqs[sender] += 1;
    return {
      sender,
      seq: seqs[sender],
      stamp: 1_000 * (ply + 1),
      body: { type: "move", ply, uci, thinkMs: 500, board: boardAfter(next, ply + 1) },
    };
  });
}

describe("fingerprints", () => {
  it("are the SHA-256 of the FEN's first four fields, 8 bytes, as Rust's (message.rs) and Python's hashlib", () => {
    expect(BOARD_BYTES).toBe(8);
    // The starting position: the same value Rust's golden test has (board_of(START_FEN4)).
    expect(boardOfFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")).toBe("05bd4852088c5cfd");
    expect(boardAfter(newGame(), 0)).toBe("05bd4852088c5cfd");
    // The clocks are not part of it: the same position later in a game has the same board.
    expect(boardOfFen("8/8/8/8/8/8/8/K6k w - - 99 120")).toBe(boardOfFen("8/8/8/8/8/8/8/K6k w - - 0 1"));
    expect(fen4("8/8/8/8/8/8/8/K6k w - - 99 120")).toBe("8/8/8/8/8/8/8/K6k w - -");
    // Side to move, castling and en passant are.
    expect(boardOfFen("8/8/8/8/8/8/8/K6k b - - 0 1")).not.toBe(boardOfFen("8/8/8/8/8/8/8/K6k w - - 0 1"));
    expect(boardOfFen("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1")).not.toBe(
      boardOfFen("r3k2r/8/8/8/8/8/8/R3K2R w Kkq - 0 1"),
    );
  });

  it("write en passant as chessops does: only when a pawn can really take", () => {
    // 1. e4: no black pawn can take on e3, so the FEN has no en passant square.
    const e4 = playUci(newGame(), "e2e4");
    expect(e4?.moves[0]?.fenAfter.split(" ")[3]).toBe("-");
    // 1. e4 d5 2. e5 f5: the e5 pawn can take on f6, so it is written.
    let g: Game | null = newGame();
    for (const uci of ["e2e4", "d7d5", "e4e5", "f7f5"]) g = g && playUci(g, uci);
    expect(g?.moves[3]?.fenAfter.split(" ")[3]).toBe("f6");
    expect(boardAfter(g as Game, 4)).toBe(
      boardOfFen("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6"),
    );
  });

  it("cost a few microseconds each (measured)", () => {
    const fens: string[] = [];
    let g: Game | null = newGame();
    for (const uci of ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6", "b5a4", "g8f6"]) {
      g = g && playUci(g, uci);
      if (g) fens.push(g.moves.at(-1)?.fenAfter ?? "");
    }
    const runs = 20_000;
    const t0 = performance.now();
    for (let i = 0; i < runs; i++) boardOfFen(fens[i % fens.length] ?? "");
    const perBoard = ((performance.now() - t0) * 1000) / runs;
    // biome-ignore lint/suspicious/noConsole: the measured cost, for the record (docs/online-play.md §7)
    console.info(`[board] ${perBoard.toFixed(2)} µs per fingerprint`);
    // Generous: under coverage instrumentation on a slow machine it stays far below a frame.
    expect(perBoard).toBeLessThan(500);
  });
});

describe("comparing", () => {
  const LINE = ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "g8f6"];
  const gameOf = (events: LogEvent[]) => replay(SETUP, events).game;

  it("finds nothing when both windows play the same moves", () => {
    const events = honest(LINE);
    expect(moveMismatch(gameOf(events), events)).toBeNull();
    expect(syncMismatch(gameOf(events), { plies: 0, board: "05bd4852088c5cfd" })).toBeNull();
    expect(syncMismatch(gameOf(events), { plies: 6, board: boardAfter(gameOf(events), 6) })).toBeNull();
  });

  it("finds the first move whose board is not this window's, and a move with none", () => {
    for (let ply = 0; ply < LINE.length; ply++) {
      const events = honest(LINE);
      const body = events[ply]?.body;
      if (body?.type !== "move") throw new Error("a move");
      events[ply] = { ...(events[ply] as LogEvent), body: { ...body, board: "0123456789abcdef" } };
      expect(moveMismatch(gameOf(events), events)).toEqual({ ply: ply + 1, on: "move" });
      const { board: _, ...without } = body;
      events[ply] = { ...(events[ply] as LogEvent), body: without };
      expect(moveMismatch(gameOf(events), events), "no board").toEqual({ ply: ply + 1, on: "move" });
    }
  });

  it("a sync's board is compared once this window has played as far; a different one is found", () => {
    const events = honest(LINE.slice(0, 3));
    const game = gameOf(events);
    // The friend is ahead: nothing to compare yet.
    expect(syncMismatch(game, { plies: 5, board: "0000000000000000" })).toBeNull();
    expect(syncMismatch(game, { plies: 2, board: "0000000000000000" })).toEqual({ ply: 2, on: "sync" });
    expect(syncMismatch(game, null)).toBeNull();
  });

  it("only the move the game took counts: a second copy of a ply (a changed app) is not compared", () => {
    const events = honest(LINE.slice(0, 2));
    const copy: LogEvent = {
      sender: "creator",
      seq: 9,
      stamp: 900,
      body: { type: "move", ply: 0, uci: "d2d4", thinkMs: 1, board: "ffffffffffffffff" },
    };
    expect(moveMismatch(gameOf([...events, copy]), [...events, copy])).toBeNull();
  });

  it("a move that is not legal ends the game there; nothing after it is compared", () => {
    const events = honest(LINE.slice(0, 2));
    const bad: LogEvent = {
      sender: "creator",
      seq: 2,
      stamp: 5_000,
      body: { type: "move", ply: 2, uci: "a1a8", thinkMs: 1, board: "0000000000000000" },
    };
    const state = replay(SETUP, [...events, bad]);
    expect(state.end?.kind).toBe("illegal");
    expect(moveMismatch(state.game, [...events, bad])).toBeNull();
  });

  it("after a resume (the log replayed from scratch) and in a rematch (colours swapped), the same", () => {
    const events = honest(LINE);
    // A window that comes back replays the whole log again.
    expect(moveMismatch(replay(SETUP, [...events]).game, events)).toBeNull();
    const second = rematchSetup(SETUP);
    const rematch = honest(LINE, second);
    expect(rematch[0]?.sender).toBe("joiner");
    expect(moveMismatch(replay(second, rematch).game, rematch)).toBeNull();
  });
});

/** A legal move from `game` picked by `choice`, or null when the game is over. */
function pickMove(game: Game, choice: number): Game | null {
  if (outcomeOf(game)) return null;
  const pos = currentPosition(game);
  const all = [...legalDests(pos)].flatMap(([from, tos]) => tos.map((to) => [from, to] as const)).sort();
  const move = all[choice % all.length];
  if (!move) return null;
  return playMove(game, move[0], move[1], needsPromotion(pos, move[0], move[1]) ? "queen" : undefined);
}

describe("two windows play random legal games (property)", () => {
  /** Window A plays the moves and sends each with its board; window B replays the log and compares. */
  function play(choices: readonly number[]): { events: LogEvent[]; game: Game } {
    let game = newGame();
    const events: LogEvent[] = [];
    const seqs: Record<Seat, number> = { creator: 0, joiner: 0 };
    for (const choice of choices) {
      const next = pickMove(game, choice);
      const played = next?.moves.at(-1);
      if (!next || !played) break;
      const sender = seatOf(SETUP, currentPosition(game).turn);
      seqs[sender] += 1;
      events.push({
        sender,
        seq: seqs[sender],
        stamp: 1_000 * (events.length + 1),
        body: {
          type: "move",
          ply: game.moves.length,
          uci: played.uci,
          thinkMs: 100,
          board: boardOfFen(played.fenAfter),
        },
      });
      game = next;
    }
    return { events, game };
  }

  it("the boards always match, move by move and in every sync", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 120 }), (choices) => {
        const { events, game } = play(choices);
        const seen = replay(SETUP, events).game;
        expect(seen.moves.length).toBe(game.moves.length);
        expect(moveMismatch(seen, events)).toBeNull();
        for (let plies = 0; plies <= game.moves.length; plies++) {
          expect(syncMismatch(seen, { plies, board: boardAfter(game, plies) })).toBeNull();
        }
      }),
      { numRuns: 200 },
    );
  });

  it("any single corrupted fingerprint is found at its move; a sync's at its ply", () => {
    fc.assert(
      fc.property(
        fc.array(fc.nat(), { minLength: 1, maxLength: 80 }),
        fc.nat(),
        fc.integer({ min: 1, max: 255 }),
        (choices, which, flip) => {
          const { events, game } = play(choices);
          if (events.length === 0) return;
          const at = which % events.length;
          const e = events[at] as LogEvent;
          if (e.body.type !== "move" || !e.body.board) throw new Error("a move with a board");
          const bytes = e.body.board.match(/../g)?.map((h) => Number.parseInt(h, 16)) ?? [];
          bytes[which % BOARD_BYTES] = ((bytes[which % BOARD_BYTES] ?? 0) ^ flip) & 0xff;
          const corrupted = bytes.map((b) => b.toString(16).padStart(2, "0")).join("");
          const bad = [...events];
          bad[at] = { ...e, body: { ...e.body, board: corrupted } };
          expect(moveMismatch(replay(SETUP, bad).game, bad)).toEqual({ ply: at + 1, on: "move" });
          const plies = (which % (game.moves.length + 1)) as number;
          expect(syncMismatch(game, { plies, board: corrupted })).toEqual({ ply: plies, on: "sync" });
        },
      ),
      { numRuns: 300 },
    );
  });

  it("a window whose own board went wrong after some move (a bug in its chess) finds it at that move", () => {
    fc.assert(
      fc.property(fc.array(fc.nat(), { minLength: 1, maxLength: 60 }), fc.nat(), (choices, which) => {
        const { events } = play(choices);
        if (events.length === 0) return;
        const at = which % events.length;
        // Window B replays the same moves, but its position after move `at` is not the real one.
        const seen = replay(SETUP, events).game;
        const moves = seen.moves.map((m, ply) =>
          ply === at
            ? { ...m, fenAfter: m.fenAfter.replace(/ [wb] /, (side) => (side === " w " ? " b " : " w ")) }
            : m,
        );
        expect(moveMismatch({ ...seen, moves }, events)).toEqual({ ply: at + 1, on: "move" });
        // And its sync, compared by the friend at that ply, does not match either.
        expect(syncMismatch({ ...seen, moves }, { plies: at + 1, board: boardAfter(seen, at + 1) })).toEqual({
          ply: at + 1,
          on: "sync",
        });
      }),
      { numRuns: 200 },
    );
  });
});
