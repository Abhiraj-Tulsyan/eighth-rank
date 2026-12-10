/**
 * Reads the engine's `info` lines during a search (UCI protocol, section
 * "info"), e.g.
 *
 *   info depth 18 seldepth 25 multipv 2 score cp -31 upperbound nodes 812345 pv e7e5 g1f3
 *
 * Scores are from the point of view of the side to move, as UCI defines them.
 */
import type { Color } from "chessops";

export type Score = { kind: "cp"; value: number } | { kind: "mate"; value: number };

export interface InfoLine {
  depth: number;
  /** 1 for the best line, 2 for the second best… */
  multipv: number;
  score: Score;
  /** Set while the engine has only a bound for this line (not a final score). */
  bound: "lower" | "upper" | null;
  /** The line itself, in UCI notation. */
  pv: string[];
  nodes: number | null;
}

const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/** Keys followed by the rest of the line, not a single value. */
const REST_OF_LINE = new Set(["pv", "string", "refutation", "currline"]);

function int(token: string | undefined): number | null {
  if (token === undefined || !/^-?\d+$/.test(token)) return null;
  return Number(token);
}

/** Parses one `info` line; null when it carries no scored line (e.g. `info string …`, `currmove`). */
export function parseInfoLine(line: string): InfoLine | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== "info") return null;
  let depth: number | null = null;
  let multipv = 1;
  let score: Score | null = null;
  let bound: InfoLine["bound"] = null;
  let nodes: number | null = null;
  let pv: string[] = [];

  for (let i = 1; i < tokens.length; i++) {
    const key = tokens[i] ?? ""; // always defined: i < tokens.length
    if (REST_OF_LINE.has(key)) {
      if (key === "pv") {
        pv = [];
        for (const move of tokens.slice(i + 1)) {
          if (!UCI_MOVE.test(move)) break;
          pv.push(move);
        }
      } else if (key === "string") {
        return null;
      }
      break;
    }
    switch (key) {
      case "depth":
        depth = int(tokens[++i]);
        break;
      case "multipv":
        multipv = int(tokens[++i]) ?? 1;
        break;
      case "nodes":
        nodes = int(tokens[++i]);
        break;
      case "score": {
        const kind = tokens[i + 1];
        const value = int(tokens[i + 2]);
        if ((kind === "cp" || kind === "mate") && value !== null) score = { kind, value };
        i += 2;
        if (tokens[i + 1] === "lowerbound" || tokens[i + 1] === "upperbound") {
          bound = tokens[i + 1] === "lowerbound" ? "lower" : "upper";
          i++;
        }
        break;
      }
      case "wdl":
        i += 3;
        break;
      default:
        i++; // every other key has one value (seldepth, time, nps, hashfull, currmove…)
    }
  }

  if (depth === null || score === null || pv.length === 0 || multipv < 1) return null;
  return { depth, multipv, score, bound, pv, nodes };
}

/**
 * How likely the side to move is to win, from -1 (lost) to +1 (won). The same
 * curve lichess uses for its evaluation bar (cp clamped to ±1000).
 */
export function winningChances(score: Score, capCp = 1000): number {
  if (score.kind === "mate") return score.value > 0 ? 1 : -1; // "mate 0": the side to move is mated
  const cp = Math.max(-capCp, Math.min(capCp, score.value));
  return 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
}

/** The same chances from White's point of view. */
export function whiteWinningChances(score: Score, turn: Color): number {
  const chances = winningChances(score);
  return turn === "white" ? chances : -chances;
}

/** A score as people read it, from White's point of view: "+0.4", "-1.2", "0.0", "#3", "#-2". */
export function formatScore(score: Score, turn: Color): string {
  const sign = turn === "white" ? 1 : -1;
  if (score.kind === "mate") {
    // "mate 0": the side to move is already mated.
    if (score.value === 0) return turn === "white" ? "#-0" : "#0";
    const moves = sign * score.value;
    return moves > 0 ? `#${moves}` : `#-${-moves}`;
  }
  const pawns = (sign * score.value) / 100;
  if (Math.abs(pawns) < 0.05) return "0.0";
  return `${pawns > 0 ? "+" : "-"}${Math.abs(pawns).toFixed(1)}`;
}
