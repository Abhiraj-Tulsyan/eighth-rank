import { createFileRoute } from "@tanstack/react-router";
import { AnalysisPage } from "@/features/analysis/AnalysisPage";

function AnalysisRoute() {
  const { game } = Route.useSearch();
  return <AnalysisPage gameId={game} />;
}

export const Route = createFileRoute("/analysis")({
  // ?game=<id> opens a saved game (the "Analyse" button on the Games page).
  validateSearch: (search: Record<string, unknown>): { game?: string } =>
    typeof search.game === "string" ? { game: search.game } : {},
  component: AnalysisRoute,
});
