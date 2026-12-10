import { createFileRoute } from "@tanstack/react-router";
import { PuzzlesPage } from "@/features/puzzles/PuzzlesPage";

export const Route = createFileRoute("/puzzles")({
  component: () => <PuzzlesPage />,
});
