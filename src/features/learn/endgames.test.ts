/**
 * The endgame positions: every FEN is a legal position, and each holds the
 * material its name says (as published: lichess Practice, Réti's 1921 study,
 * Saavedra's 1895 study).
 */
import type { Chess } from "chessops/chess";
import { describe, expect, it } from "vitest";
import { newGame, positionFromFen } from "@/features/game/game";
import { ENDGAMES, endgameById } from "./endgames";

/** Material as "KQ v K": White's pieces, then Black's, strongest first. */
function material(pos: Chess): string {
  const letters = { king: "K", queen: "Q", rook: "R", bishop: "B", knight: "N", pawn: "P" } as const;
  const side = (color: "white" | "black") =>
    (["king", "queen", "rook", "bishop", "knight", "pawn"] as const)
      .map((role) => letters[role].repeat(pos.board.pieces(color, role).size()))
      .join("");
  return `${side("white")} v ${side("black")}`;
}

const MATERIAL: Record<string, string> = {
  "queen-mate": "KQ v K",
  "rook-mate": "KR v K",
  "two-bishops-mate": "KBB v K",
  "bishop-knight-mate": "KBN v K",
  "key-squares": "KP v K",
  "opposition-win": "KP v K",
  "opposition-draw": "K v KP",
  reti: "KP v KP",
  "queen-vs-pawn-win": "KQ v KP",
  "queen-vs-c-pawn-draw": "KQ v KP",
  lucena: "KRP v KR",
  philidor: "KRP v KR",
  vancura: "KRP v KR",
  saavedra: "KP v KR",
};

describe("endgame positions", () => {
  it("are the fourteen standard positions, each once", () => {
    expect(ENDGAMES.map((e) => e.id)).toEqual(Object.keys(MATERIAL));
    expect(new Set(ENDGAMES.map((e) => e.fen)).size).toBe(ENDGAMES.length);
  });

  it.each(ENDGAMES.map((e) => [e.name, e] as const))("%s is a legal position with its material", (_, e) => {
    const game = newGame(e.fen);
    expect(game.startFen).toBe(e.fen);
    const pos = positionFromFen(e.fen);
    expect(pos.isEnd()).toBe(false);
    expect(material(pos)).toBe(MATERIAL[e.id]);
  });

  it("the learner plays the side to move, except where the computer starts (queen vs c-pawn)", () => {
    for (const e of ENDGAMES) {
      const turn = positionFromFen(e.fen).turn;
      if (e.id === "queen-vs-c-pawn-draw") {
        // lichess Practice's exercise: White (the queen) moves first, you hold the draw with Black.
        expect([turn, e.learner]).toEqual(["white", "black"]);
      } else {
        expect(e.learner, e.name).toBe(turn);
      }
    }
  });

  it("the two bishops stand on squares of different colours (two bishops on one colour cannot mate)", () => {
    const pos = positionFromFen(endgameById("two-bishops-mate")?.fen ?? "");
    const colours = [...pos.board.pieces("white", "bishop")].map((sq) => ((sq >> 3) + (sq & 7)) % 2);
    expect(new Set(colours).size).toBe(2);
  });

  it("the pawns stand where the positions are known for", () => {
    const pawn = (id: string, color: "white" | "black") =>
      [...positionFromFen(endgameById(id)?.fen ?? "").board.pieces(color, "pawn")].map(
        (sq) => `${"abcdefgh"[sq & 7]}${(sq >> 3) + 1}`,
      );
    expect(pawn("queen-vs-pawn-win", "black")).toEqual(["e2"]); // a centre pawn on its 7th rank
    expect(pawn("queen-vs-c-pawn-draw", "black")).toEqual(["c2"]); // a bishop's pawn on its 7th rank
    expect(pawn("lucena", "white")).toEqual(["g7"]); // on the 7th, its king in front on g8
    expect(pawn("saavedra", "white")).toEqual(["c6"]);
    expect(pawn("reti", "white")).toEqual(["c6"]);
    expect(pawn("reti", "black")).toEqual(["h5"]);
  });

  it("draw goals ask for twenty moves", () => {
    for (const e of ENDGAMES) if (e.goal.kind === "draw") expect(e.goal.moves).toBe(20);
    expect(endgameById("nowhere")).toBeUndefined();
  });
});
