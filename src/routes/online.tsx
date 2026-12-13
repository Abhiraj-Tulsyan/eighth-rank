import { createFileRoute } from "@tanstack/react-router";
import { OnlineScreen } from "@/features/online/OnlineBoards";

export const Route = createFileRoute("/online")({ component: OnlineScreen });
