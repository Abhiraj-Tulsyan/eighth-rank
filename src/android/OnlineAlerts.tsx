import { IconChess, IconMessage, IconPhoneCall } from "@tabler/icons-react";
import { useCallback, useEffect, useState } from "react";
import type { GameId } from "@/features/online/backend";
import { useCallStore } from "@/features/online/callStore";
import { friendLabel } from "@/features/online/friendName";
import { chime, type News, newsWords, stillNews, useOnlineNews } from "@/features/online/news";
import { type Board, boardsShown, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { useFamily } from "@/lib/family";
import classes from "./AndroidApp.module.css";

type BoardAlert = { id: GameId; kind: "invite" | "message" | News };

/** Whether an alert still says something true. One about chat goes once that chat is open (`reading`). */
function stillTrue({ kind }: BoardAlert, board: Board | undefined, reading: boolean): boolean {
  if (!board) return false;
  if (kind !== "invite" && kind !== "message") return stillNews(kind, board);
  if (reading || !board.session || board.session.ended) return false;
  return kind === "invite" ? board.chatConsent?.phase === "invited" : board.session.chat.unread > 0;
}

/** One foreground alert. Never switch games or accept an invitation on arrival. */
export function OnlineAlerts({ playing, openPlay }: { playing: boolean; openPlay: () => void }) {
  const [notice, setNotice] = useState<BoardAlert | null>(null);
  // Play stays on the classroom until the student leaves. Never mark a
  // hidden chat as read while the classroom owns the Play screen.
  const ready = useFamily((s) => s.age === "older" || (s.age === "child" && s.safety));
  const inClass = useClassroom((s) => s.phase !== "idle");
  // CallStore already rings once. The current board presents its own incoming call dialog.
  const ringing = useCallStore((s) =>
    Object.keys(s.calls).find((id) => s.calls[id]?.view?.phase === "ringing"),
  );
  const shown = useOnlineStore((s) => (playing && !inClass && !s.hidden ? s.main : null));
  const call = ringing && ringing !== shown ? ringing : null;
  const id = call ?? notice?.id;
  const board = useOnlineStore((s) => (id ? s.boards[id] : undefined));
  const reading = useOnlineStore((s) => s.chatPopup === id);
  const boardNumber = useOnlineStore((s) => (id && s.order.length > 1 ? s.order.indexOf(id) + 1 : 0));

  useOnlineNews(
    useCallback(
      (key, news) => {
        const s = useOnlineStore.getState();
        const onPlay = playing && boardsShown(s) && !inClass;
        // The board on the screen shows it itself. In a class only a friend who joined is told.
        if (!ready || (onPlay && s.main === key) || (inClass && news !== "joined")) return;
        // While Play shows the boards, a friend who joins another one is told without a sound.
        if (!onPlay || news !== "joined") chime();
        // A move does not take the place of an alert that says more.
        setNotice((old) =>
          old &&
          news === "move" &&
          old.kind !== "move" &&
          old.kind !== "joined" &&
          stillTrue(old, s.boards[old.id], s.chatPopup === old.id)
            ? old
            : { id: key, kind: news },
        );
      },
      [playing, ready, inClass],
    ),
  );
  useEffect(
    () =>
      useOnlineStore.subscribe((s, prev) => {
        if (s.boards === prev.boards) return;
        for (const key of s.order) {
          const before = prev.boards[key];
          const next = s.boards[key];
          if (!before?.session || !next?.session || next.session.ended || s.chatPopup === key) continue;
          const invite = next.chatConsent?.phase === "invited" && before.chatConsent?.phase !== "invited";
          if (!invite && next.session.chat.unread <= before.session.chat.unread) continue;
          setNotice({ id: key, kind: invite ? "invite" : "message" });
          chime();
        }
      }),
    [],
  );
  // Its time starts when it is seen: not under a call.
  useEffect(() => {
    if (!notice || call) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice, call]);
  const told = notice && notice.kind !== "invite" && notice.kind !== "message" ? notice.kind : null;
  const news = call ? null : told;
  // You went to its board, also while another one rings: seen, so it does not come back later.
  const seen = told !== null && notice?.id === shown;
  useEffect(() => {
    if (seen) setNotice(null);
  }, [seen]);

  if (!ready || (seen && !call) || !id || !board || (inClass && news !== "joined")) return null;
  if (call ? !board.session || board.session.ended : !notice || !stillTrue(notice, board, reading))
    return null;

  const who = friendLabel(board.friendName);
  const message = call
    ? `${who} is calling`
    : news === "move" && boardNumber > 0
      ? `Your move on Board ${boardNumber}`
      : news
        ? newsWords(news, board)
        : notice?.kind === "invite"
          ? `${who} wants to chat`
          : `New message from ${who}`;
  return (
    <div role="status" className={classes.onlineAlert}>
      <button
        type="button"
        data-testid="phone-online-alert"
        onClick={() => {
          const store = useOnlineStore.getState();
          // A class is not left by a tap: the notice only goes.
          if (useClassroom.getState().phase !== "idle") setNotice(null);
          if (useClassroom.getState().phase !== "idle" || !store.order.includes(id)) return;
          store.show(id);
          if (store.hidden) void store.returnToGame();
          if (!call) {
            if (!news) store.setChatPopup(id);
            setNotice(null);
          }
          openPlay();
        }}
      >
        {call ? <IconPhoneCall size={19} /> : news ? <IconChess size={19} /> : <IconMessage size={19} />}
        <span>{message}</span>
        {news !== "move" && news !== "joined" && boardNumber > 0 && <small>Board {boardNumber}</small>}
      </button>
    </div>
  );
}
