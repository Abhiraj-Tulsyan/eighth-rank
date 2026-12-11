/**
 * Checks and captures: every move that gives check and every capture for the
 * side to move, and what to say about a move tried on the board. Pure, from
 * the rules of chess as chessops applies them (FIDE Laws Art. 3: a move is
 * legal only if it does not leave one's own king in check).
 *
 * A move is counted once per from-to pair, as it is played on the board: a
 * pawn reaching the last rank is one move whatever it becomes, and gives
 * check if any piece it may become gives check. Castling is never a capture;
 * en passant always is.
 */
import type { Chess } from "chessops/chess";
import { normalizeMove, pseudoDests } from "chessops/chess";
import { chessgroundDests } from "chessops/compat";
import { makeSan } from "chessops/san";
import type { NormalMove, Role } from "chessops/types";
import { makeSquare, parseSquare, squareFile, squareRank } from "chessops/util";
import {
  type Color,
  PROMOTION_ROLES,
  positionFromFen,
  type SquareName,
  standardUci,
} from "@/features/game/game";
import positionsTsv from "../data/checks-captures.tsv?raw";

/** A position of the drill: a lichess puzzle's start, the solver to move (data/README.md). */
export interface HuntPosition {
  /** The lichess puzzle id. */
  id: string;
  fen: string;
  /** The opponent's move just played, shown as the last move. */
  last: [SquareName, SquareName];
  /** The side to move. */
  side: Color;
}

export function parsePositions(tsv: string): HuntPosition[] {
  return tsv
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [id = "", fen = "", last = ""] = line.split("\t");
      return {
        id,
        fen,
        last: [last.slice(0, 2), last.slice(2, 4)] as [SquareName, SquareName],
        side: fen.split(" ")[1] === "b" ? "black" : "white",
      };
    });
}

/** The 500 positions, in the file's order. */
export const HUNT_POSITIONS: readonly HuntPosition[] = parsePositions(positionsTsv);

const BY_ID = new Map(HUNT_POSITIONS.map((p) => [p.id, p]));

export function huntPosition(id: string): HuntPosition | undefined {
  return BY_ID.get(id);
}

/** The ids of the positions with `side` to move: the drill's items when the board is seen from that side. */
export function huntItems(side: Color): string[] {
  return HUNT_POSITIONS.filter((p) => p.side === side).map((p) => p.id);
}

export type HuntPhase = "checks" | "captures";

export interface HuntMove {
  /** From and to as played on the board ("e1g1" for short castling); a promotion is one move. */
  key: string;
  from: SquareName;
  to: SquareName;
  /**
   * As written: "Bxf7+", "O-O+", "exd6", "e8=Q+". A promotion is written with
   * the first of queen, rook, bishop and knight that gives check (else the queen).
   */
  san: string;
  check: boolean;
  capture: boolean;
  /** What it takes, for captures: "the pawn on f7" (en passant: the pawn beside, "on d5"). */
  takes: string | null;
}

export interface HuntSets {
  /** Every legal move (one per from-to pair), in board order. */
  moves: HuntMove[];
  checks: HuntMove[];
  captures: HuntMove[];
}

const ROLE_NAME: Record<Role, string> = {
  pawn: "pawn",
  knight: "knight",
  bishop: "bishop",
  rook: "rook",
  queen: "queen",
  king: "king",
};

const givesCheck = (pos: Chess, move: NormalMove): boolean => {
  const after = pos.clone();
  after.play(move);
  return after.isCheck();
};

/** The legal moves of the side to move, one per from-to pair, with which ones give check or capture. */
export function huntSets(fen: string): HuntSets {
  const pos = positionFromFen(fen);
  const moves: HuntMove[] = [];
  for (const [from, dests] of pos.allDests()) {
    const piece = pos.board.get(from);
    if (!piece) continue;
    for (const to of dests) {
      const base: NormalMove = { from, to };
      const lastRank = squareRank(to) === (piece.color === "white" ? 7 : 0);
      const variants: NormalMove[] =
        piece.role === "pawn" && lastRank
          ? PROMOTION_ROLES.map((promotion) => ({ from, to, promotion }))
          : [base];
      const checking = variants.find((m) => givesCheck(pos, m));
      const named = checking ?? (variants[0] as NormalMove);
      const target = pos.board.get(to);
      const enPassant = piece.role === "pawn" && to === pos.epSquare && squareFile(from) !== squareFile(to);
      let takes: string | null = null;
      if (target && target.color !== piece.color)
        takes = `the ${ROLE_NAME[target.role]} on ${makeSquare(to)}`;
      else if (enPassant) {
        // The pawn taken stands beside the capturing pawn, on the square the capture passes (FIDE Art. 3.7.4).
        const taken = makeSquare(squareFile(to) + 8 * squareRank(from));
        takes = `the pawn on ${taken} en passant`;
      }
      const key = standardUci(pos, base);
      moves.push({
        key,
        from: key.slice(0, 2) as SquareName,
        to: key.slice(2, 4) as SquareName,
        san: makeSan(pos, named),
        check: checking !== undefined,
        capture: takes !== null,
        takes,
      });
    }
  }
  return {
    moves,
    checks: moves.filter((m) => m.check),
    captures: moves.filter((m) => m.capture),
  };
}

/** Whether the side to move has a pawn move onto the last rank (the drill then says how it is counted). */
export function hasPromotion(fen: string, sets: HuntSets): boolean {
  const pos = positionFromFen(fen);
  return sets.moves.some((m) => {
    const sq = parseSquare(m.from);
    return sq !== undefined && pos.board.getRole(sq) === "pawn" && /[18]$/.test(m.to);
  });
}

/**
 * Where each piece of the side to move may be dropped on the board: any
 * square but its own pieces' (so no dots give the legal moves away, and a
 * move that is not legal can be tried and explained), plus castling onto the
 * rook when castling is legal.
 */
export function anywhereDests(fen: string): Map<SquareName, SquareName[]> {
  const pos = positionFromFen(fen);
  const legal = chessgroundDests(pos);
  const out = new Map<SquareName, SquareName[]>();
  for (const from of pos.board[pos.turn]) {
    const name = makeSquare(from);
    const free: SquareName[] = [];
    for (let sq = 0; sq < 64; sq++) if (!pos.board[pos.turn].has(sq)) free.push(makeSquare(sq));
    const castling = (legal.get(name) ?? []).filter((to) => !free.includes(to));
    out.set(name, [...free, ...castling]);
  }
  return out;
}

export type TryVerdict = "found" | "again" | "wrong";

/** A move tried on the board in one phase, and what was said about it. */
export interface HuntTry {
  phase: HuntPhase;
  from: SquareName;
  to: SquareName;
  /** The legal move tried; null when it is not a legal move. */
  key: string | null;
  san: string | null;
  verdict: TryVerdict;
  /** One plain sentence: "Bxf7+ gives check.", "Nf3 is not a check.", "You found Qh5+ already." */
  text: string;
}

/** The legal move for a from-to tried on the board, castling played either way (king two squares, or onto its rook). */
export function moveFor(fen: string, sets: HuntSets, from: SquareName, to: SquareName): HuntMove | null {
  const pos = positionFromFen(fen);
  const f = parseSquare(from);
  const t = parseSquare(to);
  if (f === undefined || t === undefined) return null;
  const move = normalizeMove(pos, { from: f, to: t }) as NormalMove;
  if (!pos.isLegal(move) && !pos.isLegal({ ...move, promotion: "queen" })) return null;
  const key = standardUci(pos, move);
  return sets.moves.find((m) => m.key === key) ?? null;
}

/** Why a from-to is not a legal move (FIDE Laws Art. 3). */
export function whyNotLegal(fen: string, from: SquareName, to: SquareName): string {
  const pos = positionFromFen(fen);
  const f = parseSquare(from) as number;
  const t = parseSquare(to) as number;
  const piece = pos.board.get(f);
  if (!piece) return `There is no piece on ${from}.`;
  const role = ROLE_NAME[piece.role];
  const backRank = piece.color === "white" ? 0 : 7;
  const twoSideways = squareRank(t) === squareRank(f) && Math.abs(squareFile(f) - squareFile(t)) === 2;
  if (piece.role === "king" && squareRank(f) === backRank && twoSideways)
    return "Castling is not allowed here.";
  if (pseudoDests(pos, f, pos.ctx()).has(t)) {
    // The piece could go there, but its own king would be in check (FIDE Art. 3.9).
    if (piece.role === "king") return `Your king cannot go to ${to}: it would be in check there.`;
    return `Moving your ${role} from ${from} to ${to} would leave your king in check, so it is not a legal move.`;
  }
  return `A ${role} cannot move from ${from} to ${to}.`;
}

/**
 * What a move tried on the board counts for in a phase: a check (or capture)
 * found, one found already, or a wrong try with the reason. `found` holds the
 * keys found so far in this phase.
 */
export function judgeTry(
  fen: string,
  sets: HuntSets,
  phase: HuntPhase,
  found: readonly string[],
  from: SquareName,
  to: SquareName,
): HuntTry {
  const move = moveFor(fen, sets, from, to);
  const common = { phase, from, to };
  if (!move) return { ...common, key: null, san: null, verdict: "wrong", text: whyNotLegal(fen, from, to) };
  const { key, san } = move;
  const tried = { ...common, key, san };
  if (found.includes(key)) return { ...tried, verdict: "again", text: `You found ${san} already.` };
  if (phase === "checks") {
    if (move.check) return { ...tried, verdict: "found", text: `${san} gives check.` };
    return {
      ...tried,
      verdict: "wrong",
      text: move.capture ? `${san} is a capture, not a check. Captures come next.` : `${san} is not a check.`,
    };
  }
  if (move.capture) return { ...tried, verdict: "found", text: `${san} takes ${move.takes}.` };
  return {
    ...tried,
    verdict: "wrong",
    text: move.check ? `${san} gives check but takes nothing.` : `${san} is not a capture.`,
  };
}

/** Everything found in one position, as it is saved: "checks f1b5 d1h5; captures f1b5; wrong 1". */
export interface HuntAnswer {
  checks: string[];
  captures: string[];
  wrong: number;
}

export function encodeHunt(a: HuntAnswer): string {
  return `checks ${a.checks.join(" ")}; captures ${a.captures.join(" ")}; wrong ${a.wrong}`.replace(
    / +/g,
    " ",
  );
}

export function decodeHunt(given: string): HuntAnswer {
  const part = (name: string) => {
    const m = new RegExp(`${name} ([^;]*)`).exec(given);
    return (m?.[1] ?? "").split(" ").filter((k) => /^[a-h][1-8][a-h][1-8]$/.test(k));
  };
  const wrong = Number(/wrong (\d+)/.exec(given)?.[1] ?? 0);
  return { checks: part("checks"), captures: part("captures"), wrong };
}

/**
 * The moves missed over a session's answers, position by position: each
 * position's checks and captures not found (a move missed in both lists once).
 */
export function missedMoves(answers: readonly { target: string; given: string }[]): string[] {
  const out: string[] = [];
  for (const a of answers) {
    const position = huntPosition(a.target);
    if (!position) continue;
    const r = huntResult(huntSets(position.fen), decodeHunt(a.given));
    out.push(...new Set([...r.missed.checks, ...r.missed.captures].map((m) => m.san)));
  }
  return out;
}

export interface HuntResult {
  found: { checks: HuntMove[]; captures: HuntMove[] };
  missed: { checks: HuntMove[]; captures: HuntMove[] };
  wrong: number;
  /** Everything found and no wrong try. */
  perfect: boolean;
}

export function huntResult(sets: HuntSets, answer: HuntAnswer): HuntResult {
  const split = (list: HuntMove[], keys: readonly string[]) => ({
    found: list.filter((m) => keys.includes(m.key)),
    missed: list.filter((m) => !keys.includes(m.key)),
  });
  const checks = split(sets.checks, answer.checks);
  const captures = split(sets.captures, answer.captures);
  return {
    found: { checks: checks.found, captures: captures.found },
    missed: { checks: checks.missed, captures: captures.missed },
    wrong: answer.wrong,
    perfect: checks.missed.length === 0 && captures.missed.length === 0 && answer.wrong === 0,
  };
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function list(items: readonly string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/** One plain sentence about a position's result: what was found, what was missed. */
export function huntSentence(r: HuntResult): string {
  const total = (found: number, all: number, word: string) => {
    if (found === all && all === 1) return `the one ${word}`;
    if (found === all && all === 2) return `both ${word}s`;
    return found === all && all > 2 ? `all ${all} ${word}s` : `${found} of ${plural(all, word)}`;
  };
  const checks = total(r.found.checks.length, r.found.checks.length + r.missed.checks.length, "check");
  const captures = total(
    r.found.captures.length,
    r.found.captures.length + r.missed.captures.length,
    "capture",
  );
  const missed = [...new Set([...r.missed.checks, ...r.missed.captures].map((m) => m.san))];
  const parts = [`You found ${checks} and ${captures}`];
  if (missed.length > 0) parts.push(`you missed ${list(missed)}`);
  if (r.wrong > 0) parts.push(`${r.wrong} wrong ${r.wrong === 1 ? "try" : "tries"}`);
  return `${parts.join("; ")}.`;
}
