/**
 * Which sound a move makes, and the file for each sound.
 *
 * Built-in sounds ship with the app and must be listed with their licence in
 * src/assets/sounds/CREDITS.md.
 *
 * Trying other sounds (development only): files named move / capture /
 * castle / check / checkmate / wrong_move_puzzle / game_over (.wav, .mp3 or .ogg) in the
 * git-ignored sounds-local/ folder replace the built-in ones in `pnpm dev` /
 * `pnpm tauri dev`. They are never part of a build.
 */
import localSounds from "virtual:local-sounds";
import captureUrl from "@/assets/sounds/capture.wav?url";
import castleUrl from "@/assets/sounds/castle.wav?url";
import checkUrl from "@/assets/sounds/check.wav?url";
import checkmateUrl from "@/assets/sounds/checkmate.wav?url";
import chimeUrl from "@/assets/sounds/chime.wav?url";
import gameOverUrl from "@/assets/sounds/game_over.wav?url";
import moveUrl from "@/assets/sounds/move.wav?url";
import ringUrl from "@/assets/sounds/ring.wav?url";
import wrongMoveUrl from "@/assets/sounds/wrong_move_puzzle.wav?url";
import type { Game, GameOutcome } from "@/features/game/game";

/**
 * Five sounds for moves, the same for both sides (a move, a capture,
 * castling, check and checkmate), one for a move that is not the solution of
 * a puzzle, one for a game that ends other than by checkmate, a soft
 * chime when a friend moves on an online board not shown, and a ring (once)
 * when a friend asks to talk.
 */
export type SoundKind =
  | "move"
  | "capture"
  | "castle"
  | "check"
  | "checkmate"
  | "wrongMove"
  | "gameOver"
  | "chime"
  | "ring";

export const SOUND_KINDS: readonly SoundKind[] = [
  "move",
  "capture",
  "castle",
  "check",
  "checkmate",
  "wrongMove",
  "gameOver",
  "chime",
  "ring",
];

/** The file of each sound, in src/assets/sounds (and its name in sounds-local/). */
export const SOUND_FILES: Readonly<Record<SoundKind, string>> = {
  move: "move",
  capture: "capture",
  castle: "castle",
  check: "check",
  checkmate: "checkmate",
  wrongMove: "wrong_move_puzzle",
  gameOver: "game_over",
  chime: "chime",
  ring: "ring",
};

export const BUILT_IN_SOUNDS: Readonly<Record<SoundKind, string>> = {
  move: moveUrl,
  capture: captureUrl,
  castle: castleUrl,
  check: checkUrl,
  checkmate: checkmateUrl,
  wrongMove: wrongMoveUrl,
  gameOver: gameOverUrl,
  chime: chimeUrl,
  ring: ringUrl,
};

/**
 * How loud each built-in recording plays, so that every sound peaks at the
 * same level as the move sound: the recordings themselves differ by up to
 * 3 dB (check is the quietest). sounds.test.ts measures the files and checks
 * these numbers, so a changed file cannot go unnoticed.
 */
export const SOUND_GAIN: Readonly<Record<SoundKind, number>> = {
  move: 1,
  capture: 0.941,
  castle: 0.905,
  check: 1.266,
  checkmate: 1.056,
  wrongMove: 0.622,
  gameOver: 1.065,
  chime: 1.002,
  ring: 0.828,
};

/** How long each built-in recording lasts, in milliseconds (sounds.test.ts checks them against the files). */
export const SOUND_LENGTH_MS: Readonly<Record<SoundKind, number>> = {
  move: 76,
  capture: 144,
  castle: 167,
  check: 81,
  checkmate: 217,
  wrongMove: 516,
  gameOver: 175,
  chime: 300,
  ring: 420,
};

/** The gain for a sound: 1 for a local file being tried out, else the built-in one's. */
export function soundGain(kind: SoundKind, local: Partial<Record<SoundKind, string>> = localSounds): number {
  return local[kind] ? 1 : SOUND_GAIN[kind];
}

/** The file each sound plays: a local one when present (development), else the built-in one. */
export function soundUrl(kind: SoundKind, local: Partial<Record<SoundKind, string>> = localSounds): string {
  return local[kind] ?? BUILT_IN_SOUNDS[kind];
}

/**
 * The sound for a move written in SAN, whoever made it. Checkmate and check
 * win over castling and captures ("O-O+" sounds as check, "Qxf7#" as mate).
 */
export function soundForMove(san: string): SoundKind {
  if (san.endsWith("#")) return "checkmate";
  if (san.endsWith("+")) return "check";
  if (san.startsWith("O-O")) return "castle";
  if (san.includes("x")) return "capture";
  return "move";
}

/**
 * The sound for the end of a game, or null. Checkmate has its own sound on
 * the mating move, which already says the game is over; every other end
 * (resigning, running out of time, an agreed draw, stalemate, a draw by
 * repetition, by the 50-move rule or for lack of material) plays the
 * game-over sound.
 */
export function soundForGameEnd(outcome: GameOutcome): SoundKind | null {
  return outcome.kind === "checkmate" ? null : "gameOver";
}

/** The pause between the last move's sound ending and the game-over sound, in milliseconds. */
export const GAME_OVER_GAP_MS = 60;

/**
 * When the game-over sound starts, in milliseconds after the game ended, so
 * that it never plays over the last move's sound: at once after a
 * resignation, a time-out or an agreed draw (no move was made), else once
 * the move's sound has finished.
 */
export function gameOverDelayMs(game: Game): number {
  const last = game.moves.at(-1);
  if (game.resigned || game.flagged || game.drawAgreed || !last) return 0;
  return SOUND_LENGTH_MS[soundForMove(last.san)] + GAME_OVER_GAP_MS;
}
