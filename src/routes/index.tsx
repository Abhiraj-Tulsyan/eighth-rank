import { createFileRoute } from "@tanstack/react-router";
import { PlayPage } from "@/features/game/PlayPage";

export const Route = createFileRoute("/")({ component: PlayPage });
