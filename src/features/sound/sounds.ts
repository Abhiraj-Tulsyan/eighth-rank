/**
 * Which sound a move makes, and the file for each sound.
 *
 * Built-in sounds ship with the app and must be listed with their licence in
 * src/assets/sounds/CREDITS.md.
 *
 * Trying other sounds (development only): files named move / capture /
 * castle / check / checkmate / wrong_move_puzzle (.wav, .mp3 or .ogg) in the
 * git-ignored sounds-local/ folder replace the built-in ones in `pnpm dev` /
 * `pnpm tauri dev`. They are never part of a build.
 */
import localSounds from "virtual:local-sounds";
import captureUrl from "@/assets/sounds/capture.wav?url";
import castleUrl from "@/assets/sounds/castle.wav?url";
import checkUrl from "@/assets/sounds/check.wav?url";
import checkmateUrl from "@/assets/sounds/checkmate.wav?url";
import moveUrl from "@/assets/sounds/move.wav?url";
import wrongMoveUrl from "@/assets/sounds/wrong_move_puzzle.wav?url";

/**
 * Five sounds for moves, the same for both sides (a move, a capture,
 * castling, check and checkmate), and one for a move that is not the
 * solution of a puzzle.
 */
export type SoundKind = "move" | "capture" | "castle" | "check" | "checkmate" | "wrongMove";

export const SOUND_KINDS: readonly SoundKind[] = [
  "move",
  "capture",
  "castle",
  "check",
  "checkmate",
  "wrongMove",
];

/** The file of each sound, in src/assets/sounds (and its name in sounds-local/). */
export const SOUND_FILES: Readonly<Record<SoundKind, string>> = {
  move: "move",
  capture: "capture",
  castle: "castle",
  check: "check",
  checkmate: "checkmate",
  wrongMove: "wrong_move_puzzle",
};

export const BUILT_IN_SOUNDS: Readonly<Record<SoundKind, string>> = {
  move: moveUrl,
  capture: captureUrl,
  castle: castleUrl,
  check: checkUrl,
  checkmate: checkmateUrl,
  wrongMove: wrongMoveUrl,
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
  wrongMove: 0.441,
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
