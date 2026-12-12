import { createFileRoute } from "@tanstack/react-router";
import { PlayPage } from "@/features/game/PlayPage";
import { OnlineGame } from "@/features/online/OnlineGame";
import { useOnlineStore } from "@/features/online/onlineStore";

/** Play: an online game while one is open, otherwise the board (free, a computer game, a friend here). */
function PlayRoute() {
  const online = useOnlineStore((s) => s.session !== null && !s.session.hidden);
  return online ? <OnlineGame /> : <PlayPage />;
}

export const Route = createFileRoute("/")({ component: PlayRoute });
