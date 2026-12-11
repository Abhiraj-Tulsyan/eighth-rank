/**
 * "Analyse": a game from anywhere in the app (a finished game, an opening
 * line, a World Championship game, an endgame played out, a puzzle) opened on
 * the analysis board, and the page switched to it.
 */
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";
import type { Color, Game } from "@/features/game/game";
import { useAnalysisBoard } from "./analysisBoard";
import { treeFromGame } from "./tree";

/** Opens `game` on the analysis board at the position after `ply` moves, seen from `orientation`. */
export function useOpenInAnalysis(): (game: Game, ply: number, orientation: Color) => void {
  const navigate = useNavigate();
  return useCallback(
    (game, ply, orientation) => {
      const current = game.moves
        .slice(0, ply)
        .map((m) => m.uci)
        .join(" ");
      useAnalysisBoard.getState().load(treeFromGame(game), orientation, current);
      void navigate({ to: "/analysis" });
    },
    [navigate],
  );
}
