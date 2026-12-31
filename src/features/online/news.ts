/**
 * What a friend does on a board that is not on the screen: another page is open, another board, or the
 * screen was left. It is said once, by a short notice with the soft chime, and a press on it opens the
 * board (#172): on a phone in OnlineAlerts.tsx, on a computer in OnlineNews.tsx.
 */
import { useEffect } from "react";
import { currentPosition } from "@/features/game/game";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import type { GameId } from "./backend";
import { friendIn } from "./friendName";
import { endMessage } from "./messages";
import { onlineOverText } from "./OnlineGame";
import {
  type Board,
  endKey,
  inProgress,
  isFinal,
  type Session,
  shownState,
  stampedState,
  useOnlineStore,
  yourMove,
} from "./onlineStore";

export type News = "joined" | "move" | "draw" | "over" | "rematch";

/** The friend's offer that waits for your answer: a draw during the game, a rematch after it. */
function offered(s: Session): "draw" | "rematch" | null {
  if (s.ended) return null;
  const { end, drawOffer, rematch } = shownState(s);
  const offer = end ? rematch.offer : drawOffer;
  return offer && offer.by !== s.role ? (end ? "rematch" : "draw") : null;
}

/** The game ended by what you did yourself: you aborted it, resigned, agreed to a draw, or your move ended it. */
function endedByYou(s: Session): boolean {
  const { end, game } = stampedState(s);
  if (end?.kind === "aborted") return end.by === s.role;
  if (end?.kind !== "over") return false;
  switch (end.outcome.kind) {
    case "resignation":
      return end.outcome.winner !== s.you;
    case "drawAgreed":
      return s.log.some((e) => e.sender === s.role && e.body.type === "drawAccept");
    // Nobody does that: yours is news to you as well.
    case "timeout":
    case "timeoutDraw":
      return false;
    // Checkmate, stalemate and the other draws by the rules: the last move made it.
    default:
      return currentPosition(game).turn !== s.you;
  }
}

/** What happened on a board between two states of it. */
export function newsOf(before: Board, now: Board): News | null {
  const [old, s] = [before.session, now.session];
  if (!s) return null;
  if (!old) return before.waiting ? "joined" : null;
  if (old.catchingUp) return null;
  const over = inProgress(old) && !inProgress(s) && s.oldEnd !== endKey(stampedState(s));
  if (over && !endedByYou(s)) return "over";
  const offer = offered(s);
  if (offer && offer !== offered(old)) return offer;
  return yourMove(now) && !yourMove(before) ? "move" : null;
}

/** Whether a notice of it is still true (the offer was answered, the move made). */
export function stillNews(news: News, board: Board): boolean {
  if (news === "move") return yourMove(board);
  if (news === "draw" || news === "rematch") return !!board.session && offered(board.session) === news;
  return true;
}

export function newsWords(news: News, { name, friendName, session: s }: Board): string {
  const friend = friendIn(friendName, true);
  if (news === "joined") return `${friend} joined ${name}.`;
  if (news === "move") return `Your move against ${friendIn(friendName)}`;
  if (news === "draw") return `${friend} offers a draw`;
  if (news === "rematch") return `${friend} wants a rematch`;
  const text = s && isFinal(s) ? onlineOverText(stampedState(s), s, friendName) : null;
  if (text) return `${text.title}${text.title.endsWith("!") ? "" : "."} ${text.reason}`;
  return s?.ended ? endMessage(s.ended, true, friendName) : "Game over";
}

export function chime(): void {
  const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
  if (soundEnabled) void playSound("chime", soundVolume);
}

/** Calls `say` once for each thing that happens on an open board. */
export function useOnlineNews(say: (id: GameId, news: News) => void): void {
  useEffect(
    () =>
      useOnlineStore.subscribe((s, prev) => {
        if (s.boards === prev.boards) return;
        for (const id of s.order) {
          const before = prev.boards[id];
          const board = s.boards[id];
          const news = before && board && before !== board ? newsOf(before, board) : null;
          if (news) say(id, news);
        }
      }),
    [say],
  );
}
