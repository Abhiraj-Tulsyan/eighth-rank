/**
 * What a friend does on a board that is not on the screen: another page is open, another board, or the
 * screen was left. It is said once, by a short notice with the soft chime, and a press on it opens the
 * board (#172): on a phone in OnlineAlerts.tsx, on a computer in OnlineNews.tsx.
 */
import { useEffect } from "react";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import type { GameId } from "./backend";
import { friendIn } from "./friendName";
import { endMessage } from "./messages";
import { onlineOverText } from "./OnlineGame";
import {
  type Board,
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

/** The game ended by what you did yourself: you aborted it, resigned, or agreed to the friend's draw. */
function endedByYou(s: Session): boolean {
  const { end } = stampedState(s);
  if (end?.kind === "aborted") return end.by === s.role;
  if (end?.kind !== "over") return false;
  if (end.outcome.kind === "resignation") return end.outcome.winner !== s.you;
  const accepted = s.log.some((e) => e.sender === s.role && e.body.type === "drawAccept");
  return end.outcome.kind === "drawAgreed" && accepted;
}

/** What happened on a board between two states of it. */
export function newsOf(before: Board, now: Board): News | null {
  const [old, s] = [before.session, now.session];
  if (!s) return null;
  if (!old) return before.waiting ? "joined" : null;
  // A game found at the start of the app comes with all its moves at once: they are old.
  if (old.log.length === 0 && s.log.length > 1) return null;
  if (inProgress(old) && !inProgress(s) && !endedByYou(s)) return "over";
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
