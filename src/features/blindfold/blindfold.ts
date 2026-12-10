/**
 * Blindfold play: the pieces are hidden and moves are typed (or, later, said).
 * This file holds the mode's state and the small pure helpers the panel uses;
 * understanding what was typed or said lives in spokenMoves.ts.
 */
import { create } from "zustand";
import type { Color, Game } from "@/features/game/game";
import { currentFen, positionFromFen } from "@/features/game/game";
import { legalMoveInfos, type SpokenMoveInfo, spokenMove } from "./spokenMoves";

interface BlindfoldState {
  /** Blindfold mode is on: the board shows no pieces. */
  on: boolean;
  /** The player asked to see the pieces for a moment. */
  revealed: boolean;
  /** Moves and answers are said out loud, not only shown. */
  speak: boolean;
  setOn(on: boolean): void;
  setRevealed(revealed: boolean): void;
  setSpeak(speak: boolean): void;
}

export const useBlindfoldStore = create<BlindfoldState>((set) => ({
  on: false,
  revealed: false,
  speak: true,
  setOn: (on) => set({ on, revealed: false }),
  setRevealed: (revealed) => set({ revealed }),
  setSpeak: (speak) => set({ speak }),
}));

/** The last move played in `game`, with what is needed to say it; null at the start. */
export function lastMoveInfo(game: Game): SpokenMoveInfo | null {
  const last = game.moves.at(-1);
  if (!last) return null;
  const before = game.moves.at(-2)?.fenAfter ?? game.startFen;
  return legalMoveInfos(before).find((m) => m.uci === last.uci) ?? null;
}

/** The side that played the last move. */
export function lastMover(game: Game): Color {
  return positionFromFen(currentFen(game)).turn === "white" ? "black" : "white";
}

/** A spoken move written down: "knight f 3" reads better as "knight f3". */
export function writtenMove(spoken: string): string {
  return spoken.replace(/\b([a-h]) ([1-8])\b/g, "$1$2");
}

/** "Stockfish 19 played knight f3, check", or null before the first move. */
export function announcement(game: Game, playedBy: (color: Color) => string): string | null {
  const move = lastMoveInfo(game);
  if (!move) return null;
  return `${playedBy(lastMover(game))} played ${writtenMove(spokenMove(move))}`;
}
