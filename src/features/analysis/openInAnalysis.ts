/**
 * "Analyse": a game from anywhere in the app (a finished game, an opening
 * line, a World Championship game, an endgame played out, a puzzle) opened on
 * the analysis board, and the page switched to it.
 */
import { useRouter } from "@tanstack/react-router";
import { createContext, useCallback, useContext } from "react";
import type { Color, Game } from "@/features/game/game";
import { useAnalysisBoard } from "./analysisBoard";
import { node, ROOT, treeFromGame } from "./tree";

/** The phone shell owns its tabs. Desktop uses the router. */
export const AnalysisTab = createContext<(() => void) | null>(null);

/** Opens `game` on the analysis board at the position after `ply` moves, seen from `orientation`. */
export function useOpenInAnalysis(): (game: Game, ply: number, orientation: Color) => void {
  const openTab = useContext(AnalysisTab);
  const router = useRouter({ warn: !openTab });
  return useCallback(
    (game, ply, orientation) => {
      loadInAnalysis(game, ply, orientation);
      if (openTab) openTab();
      else void router.navigate({ to: "/analysis" });
    },
    [router, openTab],
  );
}

export function loadInAnalysis(game: Game, ply: number, orientation: Color) {
  const current = game.moves
    .slice(0, ply)
    .map((m) => m.uci)
    .join(" ");
  const tree = treeFromGame(game);
  useAnalysisBoard.getState().load(tree, orientation, current);
  useAnalysisBoard.setState({ opened: tree });
}

/** Whether another game would take away moves of your own: a game opened here and left as it was has none. */
export function ownMovesInAnalysis(): boolean {
  const { tree, opened } = useAnalysisBoard.getState();
  return tree !== opened && node(tree, ROOT).children.length > 0;
}
