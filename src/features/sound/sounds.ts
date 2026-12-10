/**
 * Which sound a move makes, and the file for each sound.
 *
 * Built-in sounds ship with the app and must be listed with their licence in
 * src/assets/sounds/CREDITS.md.
 *
 * Trying other sounds (development only): files named move / capture /
 * castle / check / checkmate (.wav, .mp3 or .ogg) in the git-ignored
 * sounds-local/ folder replace the built-in ones in `pnpm dev` /
 * `pnpm tauri dev`. They are never part of a build.
 */
import localSounds from "virtual:local-sounds";
import captureUrl from "@/assets/sounds/capture.wav?url";
import castleUrl from "@/assets/sounds/castle.wav?url";
import checkUrl from "@/assets/sounds/check.wav?url";
import checkmateUrl from "@/assets/sounds/checkmate.wav?url";
import moveUrl from "@/assets/sounds/move.wav?url";

/** Five sounds, the same for both sides: a move, a capture, castling, check and checkmate. */
export type SoundKind = "move" | "capture" | "castle" | "check" | "checkmate";

export const SOUND_KINDS: readonly SoundKind[] = ["move", "capture", "castle", "check", "checkmate"];

export const BUILT_IN_SOUNDS: Readonly<Record<SoundKind, string>> = {
  move: moveUrl,
  capture: captureUrl,
  castle: castleUrl,
  check: checkUrl,
  checkmate: checkmateUrl,
};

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
