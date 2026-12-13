/**
 * The online game the window shows (its id): Rust may run up to ten at once,
 * and this window shows one at a time. The parts outside the store that act on
 * the shown game (the call bar, Copy diagnostics) ask for it here; the store
 * sets it whenever the game it follows changes.
 */
import { onTestReset } from "@/lib/resettable";

let current: string | null = null;
onTestReset(() => {
  current = null;
});

export function setCurrentGame(id: string | null): void {
  current = id;
}

export function currentGame(): string | null {
  return current;
}

/** An id no game has (Rust answers for it as for no game: "no online game"). */
export const NO_GAME = "0".repeat(32);
