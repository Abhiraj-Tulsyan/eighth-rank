import { useEffect, useRef } from "react";
import type { Game } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "./player";
import { soundForMove } from "./sounds";

/**
 * Plays the latest move's sound (capture, castle, check, checkmate or a plain
 * move) when one or two moves were added (two: a move and an
 * instant reply rendered together). Starting a new game, loading a position
 * or a whole game, or changing settings makes no sound.
 */
export function useMoveSounds(game: Game): void {
  const enabled = useSettingsStore((s) => s.settings.soundEnabled);
  const volume = useSettingsStore((s) => s.settings.soundVolume);
  const lastCount = useRef(game.moves.length);

  useEffect(() => {
    const previous = lastCount.current;
    lastCount.current = game.moves.length;
    const added = game.moves.length - previous;
    if (!enabled || added < 1 || added > 2) return;
    const last = game.moves.at(-1);
    if (last) void playSound(soundForMove(last.san), volume);
  }, [game, enabled, volume]);
}
