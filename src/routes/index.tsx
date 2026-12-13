import { createFileRoute, Navigate } from "@tanstack/react-router";
import { PlayPage } from "@/features/game/PlayPage";
import { boardsShown, useOnlineStore } from "@/features/online/onlineStore";

/** Play: the board (free, a computer game, a friend here); while online boards are open, they are under Online. */
function PlayRoute() {
  const online = useOnlineStore(boardsShown);
  return online ? <Navigate to="/online" replace /> : <PlayPage />;
}

export const Route = createFileRoute("/")({ component: PlayRoute });
