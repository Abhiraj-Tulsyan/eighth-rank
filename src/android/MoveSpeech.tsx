import { notifications } from "@mantine/notifications";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef } from "react";
import { lastMover, lastMoveSaid } from "@/features/blindfold/blindfold";
import type { Game } from "@/features/game/game";

export function announcement(game: Game) {
  const phrase = lastMoveSaid(game);
  return phrase ? (lastMover(game) === "white" ? "White " : "Black ") + phrase.spoken : "";
}
const readMove = (text: string) => invoke<void>("speak_move", { text });
const stopSpeaking = () => {
  void invoke("stop_speaking").catch(() => {});
};

/** Only newly played moves go to Android's offline queue. No microphone is used. */
export function MoveSpeech({
  game,
  say = readMove,
  stop = stopSpeaking,
}: {
  game: Game;
  say?: (text: string) => Promise<void>;
  stop?: () => void;
}) {
  const previous = useRef(game.moves.length);
  const failed = useRef(false);
  const warned = useRef(false);
  useEffect(() => {
    const last = previous.current;
    previous.current = game.moves.length;
    if (last > game.moves.length) stop();
    if (last >= game.moves.length || document.hidden || failed.current) return;
    const text = announcement(game);
    if (!text) return;
    void say(text).catch((error: unknown) => {
      if (failed.current) return;
      // A timeout drops stale announcements. Retry with the next new move.
      if (error !== "timeout") failed.current = true;
      if (warned.current) return;
      warned.current = true;
      notifications.show({
        id: "offline-voice",
        message: "Offline voice unavailable. Moves will still appear on the board.",
      });
    });
  }, [game, say, stop]);
  useEffect(() => stop, [stop]);
  return null;
}
