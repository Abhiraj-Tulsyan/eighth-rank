import { useEffect, useRef } from "react";
import type { Game, GameOutcome } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "./player";
import { gameOverDelayMs, soundForGameEnd } from "./sounds";

/**
 * True when `now` is `before` played on: the same start and the same moves,
 * then at most two more (a move and an instant reply) or a resignation.
 * Opening another game (a saved one that has already ended, or a new one) is not.
 */
export function continues(before: Game, now: Game): boolean {
  if (before.startFen !== now.startFen) return false;
  const added = now.moves.length - before.moves.length;
  if (added < 0 || added > 2) return false;
  return before.moves.every((m, i) => now.moves[i]?.san === m.san);
}

/**
 * The game-over sound when a game being played ends other than by checkmate
 * (soundForGameEnd), once the last move's sound has finished
 * (gameOverDelayMs). Opening a game that has already ended, or stepping
 * through one, makes no sound; nor does a game left before the sound starts.
 * `serial` changes whenever a different game is started or opened.
 */
export function useGameEndSound(game: Game, outcome: GameOutcome | null, serial: number): void {
  const enabled = useSettingsStore((s) => s.settings.soundEnabled);
  const volume = useSettingsStore((s) => s.settings.soundVolume);
  const last = useRef({ game, ended: outcome !== null, serial });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const before = last.current;
    last.current = { game, ended: outcome !== null, serial };
    if (!enabled || !outcome || before.ended) return;
    if (before.serial !== serial || !continues(before.game, game)) return;
    const kind = soundForGameEnd(outcome);
    if (!kind) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      void playSound(kind, volume);
    }, gameOverDelayMs(game));
  }, [game, outcome, serial, enabled, volume]);

  // Leaving the page before the sound starts cancels it.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
}
