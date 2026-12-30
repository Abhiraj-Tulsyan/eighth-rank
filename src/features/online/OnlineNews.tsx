import { UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect } from "react";
import type { GameId } from "./backend";
import { useCallStore } from "./callStore";
import { friendLabel } from "./friendName";
import { chime, newsWords, useOnlineNews } from "./news";
import { boardsShown, useOnlineStore } from "./onlineStore";

const noticeId = (id: GameId) => `online-${id}`;

/**
 * The computer's notices of online boards not on the screen (news.ts), a few seconds at the top right: as
 * narrow as the rail of small boards, never over the board being played. With the boards on the screen
 * only a friend who joined another one is told: the rest shows on its small board.
 */
export function OnlineNews({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  const open = useOnlineStore(boardsShown);
  const onScreen = open && pathname === "/online";
  const shown = useOnlineStore((s) => (onScreen ? s.main : null));
  // You went to its board: seen.
  useEffect(() => {
    if (shown) notifications.hide(noticeId(shown));
  }, [shown]);
  const ringing = useCallStore((s) =>
    Object.keys(s.calls).find((id) => s.calls[id]?.view?.phase === "ringing"),
  );
  const call = onScreen ? undefined : ringing;
  const caller = useOnlineStore((s) =>
    call && s.boards[call] ? friendLabel(s.boards[call].friendName) : null,
  );

  const notice = useCallback(
    (id: GameId, words: string, autoClose: number | false) => {
      // One a board: the newest takes the place of the one before.
      notifications.hide(noticeId(id));
      notifications.show({
        id: noticeId(id),
        message: (
          <UnstyledButton
            fz="sm"
            w="100%"
            onClick={() => {
              notifications.hide(noticeId(id));
              const store = useOnlineStore.getState();
              store.show(id);
              if (store.hidden) void store.returnToGame();
              void navigate({ to: "/online" });
            }}
          >
            {words}
          </UnstyledButton>
        ),
        autoClose,
        position: "top-right",
        style: { width: 210, marginLeft: "auto" },
      });
    },
    [navigate],
  );
  useOnlineNews(
    useCallback(
      (id, news) => {
        const { main, boards } = useOnlineStore.getState();
        const board = boards[id];
        if (!board || (onScreen && (id === main || news !== "joined"))) return;
        if (!onScreen) chime();
        notice(id, newsWords(news, board), 4_000);
      },
      [onScreen, notice],
    ),
  );
  // As long as it rings (callStore plays the ring).
  useEffect(() => {
    if (!call || !caller) return;
    notice(call, `${caller} is calling`, false);
    return () => {
      notifications.hide(noticeId(call));
    };
  }, [call, caller, notice]);
  return null;
}
