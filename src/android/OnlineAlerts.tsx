import { IconChess, IconMessage, IconPhoneCall } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import type { GameId } from "@/features/online/backend";
import { useCallStore } from "@/features/online/callStore";
import { friendLabel } from "@/features/online/friendName";
import { useOnlineStore, yourMove } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { useFamily } from "@/lib/family";
import classes from "./AndroidApp.module.css";

type BoardAlert = { id: GameId; kind: "invite" | "message" | "move" };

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
  const current = useOnlineStore((s) => (playing && !s.hidden ? s.main : null));
  const call = ringing && ringing !== current ? ringing : null;
  const id = call ?? notice?.id;
  const board = useOnlineStore((s) => (id ? s.boards[id] : undefined));
  const reading = useOnlineStore((s) => s.chatPopup === id);
  const boardNumber = useOnlineStore((s) => (id && s.order.length > 1 ? s.order.indexOf(id) + 1 : 0));

  useEffect(
    () =>
      useOnlineStore.subscribe((s, prev) => {
        if (s.boards === prev.boards) return;
        for (const key of s.order) {
          const before = prev.boards[key];
          const next = s.boards[key];
          if (!before?.session || !next?.session || next.session.ended || s.chatPopup === key) continue;
          if (s.order.length > 1 && key !== s.main && !yourMove(before) && yourMove(next)) {
            // useChime already plays the sound. Keep a pending chat invitation visible.
            setNotice((old) => {
              if (old && s.chatPopup !== old.id) {
                const previous = s.boards[old.id];
                if (old.kind === "invite" && previous?.chatConsent?.phase === "invited") return old;
                if (old.kind === "message" && previous?.session?.chat.unread) return old;
              }
              return { id: key, kind: "move" };
            });
          }
          const invite = next.chatConsent?.phase === "invited" && before.chatConsent?.phase !== "invited";
          if (!invite && next.session.chat.unread <= before.session.chat.unread) continue;
          setNotice({ id: key, kind: invite ? "invite" : "message" });
          const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
          if (soundEnabled) void playSound("chime", soundVolume);
        }
      }),
    [],
  );
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  if (!ready || inClass || !id || !board?.session || board.session.ended) return null;
  const move = !call && notice?.kind === "move";
  if (move && (id === current || !boardNumber || !yourMove(board))) return null;
  const invite = notice?.kind === "invite";
  if (
    !call &&
    !move &&
    (reading || (invite ? board.chatConsent?.phase !== "invited" : !board.session.chat.unread))
  )
    return null;

  const who = friendLabel(board.friendName);
  const message = call
    ? `${who} is calling`
    : move
      ? "Your move on Board " + boardNumber
      : invite
        ? `${who} wants to chat`
        : `New message from ${who}`;
  return (
    <div role="status" className={classes.onlineAlert}>
      <button
        type="button"
        data-testid="phone-online-alert"
        onClick={() => {
          const store = useOnlineStore.getState();
          if (useClassroom.getState().phase !== "idle" || !store.order.includes(id)) return;
          store.show(id);
          if (store.hidden) void store.returnToGame();
          if (!call) {
            if (!move) store.setChatPopup(id);
            setNotice(null);
          }
          openPlay();
        }}
      >
        {call ? <IconPhoneCall size={19} /> : move ? <IconChess size={19} /> : <IconMessage size={19} />}
        <span>{message}</span>
        {!move && boardNumber > 0 && <small>Board {boardNumber}</small>}
      </button>
    </div>
  );
}
