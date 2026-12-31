import { UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef } from "react";
import type { GameId } from "./backend";
import { useCallStore } from "./callStore";
import { friendLabel } from "./friendName";
import { chime, type News, newsWords, stillNews, useOnlineNews } from "./news";
import { boardsShown, useOnlineStore } from "./onlineStore";

/**
 * The computer's notices of online boards not on the screen (news.ts), a few seconds at the top right: as
 * narrow as the rail of small boards, never over the board being played. With the boards on the screen
 * only a friend who joined another one is told: the rest shows on its small board.
 */
export function OnlineNews({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  // The notice each board shows now, and the one of its call. Each has an id of its own: with the id of
  // the one before it would go when that one's time is up.
  const notices = useRef(new Map<string, { id: string; news: News | "call" }>());
  const hide = useCallback((board: GameId, call = false) => {
    const now = notices.current.get(call ? `call ${board}` : board);
    if (now) notifications.hide(now.id);
  }, []);
  const open = useOnlineStore(boardsShown);
  const onScreen = open && pathname === "/online";
  const shown = useOnlineStore((s) => (onScreen ? s.main : null));
  // You went to its board: seen.
  useEffect(() => {
    if (shown) hide(shown);
  }, [shown, hide]);
  const ringing = useCallStore((s) =>
    Object.keys(s.calls).find((id) => s.calls[id]?.view?.phase === "ringing"),
  );
  const call = onScreen ? undefined : ringing;
  const caller = useOnlineStore((s) =>
    call && s.boards[call] ? friendLabel(s.boards[call].friendName) : null,
  );

  const notice = useCallback(
    (board: GameId, words: string, news: News | "call") => {
      const call = news === "call";
      const key = call ? `call ${board}` : board;
      // One a board, and one for its call: the newest takes the place of the one before.
      hide(board, call);
      const id = notifications.show({
        message: (
          <UnstyledButton
            fz="sm"
            w="100%"
            onClick={() => {
              hide(board, call);
              const store = useOnlineStore.getState();
              store.show(board);
              if (store.hidden) void store.returnToGame();
              void navigate({ to: "/online" });
            }}
          >
            {words}
          </UnstyledButton>
        ),
        // A call as long as it rings (callStore plays the ring).
        autoClose: call ? false : 4_000,
        onClose: () => notices.current.delete(key),
        position: "top-right",
        style: { width: 210, marginLeft: "auto" },
      });
      notices.current.set(key, { id, news });
    },
    [navigate, hide],
  );
  useOnlineNews(
    useCallback(
      (id, news) => {
        const { main, boards } = useOnlineStore.getState();
        const board = boards[id];
        if (!board || (onScreen && (id === main || news !== "joined"))) return;
        if (!onScreen) chime();
        // A move does not take the place of a draw offer that is still open.
        const offer = notices.current.get(id)?.news === "draw" && stillNews("draw", board);
        if (news !== "move" || !offer) notice(id, newsWords(news, board), news);
      },
      [onScreen, notice],
    ),
  );
  // An offer that is no longer open (answered, or the friend left) takes its notice with it.
  useEffect(
    () =>
      useOnlineStore.subscribe(({ boards }) => {
        for (const [id, { news }] of notices.current)
          if (news !== "call" && !(boards[id] && stillNews(news, boards[id]))) hide(id);
      }),
    [hide],
  );
  useEffect(() => {
    if (!call || !caller) return;
    notice(call, `${caller} is calling`, "call");
    return () => hide(call, true);
  }, [call, caller, notice, hide]);
  return null;
}
