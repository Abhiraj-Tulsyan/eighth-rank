import { createFileRoute } from "@tanstack/react-router";
import { PuzzlesSection } from "@/features/puzzles/PuzzlesTabs";

export const Route = createFileRoute("/puzzles")({
  component: () => <PuzzlesSection />,
});
