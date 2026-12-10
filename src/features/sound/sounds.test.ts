import { describe, expect, it } from "vitest";
import { newGame, playUci } from "@/features/game/game";
import { BUILT_IN_SOUNDS, SOUND_KINDS, soundForMove, soundUrl } from "./sounds";

describe("which sound a move makes", () => {
  it.each([
    ["e4", "move"],
    ["Nf3", "move"],
    ["e8=Q", "move"],
    ["exd5", "capture"],
    ["Bxf7", "capture"],
    ["exd6", "capture"], // en passant
    ["O-O", "castle"],
    ["O-O-O", "castle"],
    ["Bb5+", "check"],
    ["Qxf7+", "check"], // check beats capture
    ["O-O+", "check"], // check beats castling
    ["e8=Q+", "check"],
    ["Qxf7#", "checkmate"], // mate beats everything
    ["Qh4#", "checkmate"],
  ] as const)("%s: %s", (san, kind) => {
    expect(soundForMove(san)).toBe(kind);
  });

  it("matches real games' notation (fool's mate ends with the checkmate sound)", () => {
    const g = ["f2f3", "e7e5", "g2g4", "d8h4"].reduce((x, u) => playUci(x, u) ?? x, newGame());
    expect(g.moves.map((m) => soundForMove(m.san))).toEqual(["move", "move", "move", "checkmate"]);
  });
});

describe("sound files", () => {
  it("has its own built-in file for each of the five kinds", () => {
    expect(SOUND_KINDS).toEqual(["move", "capture", "castle", "check", "checkmate"]);
    for (const kind of SOUND_KINDS) expect(BUILT_IN_SOUNDS[kind]).toMatch(new RegExp(`${kind}.*\\.wav`));
    expect(new Set(Object.values(BUILT_IN_SOUNDS)).size).toBe(SOUND_KINDS.length);
  });

  it("prefers a local file when one is given (development only)", () => {
    expect(soundUrl("capture", { capture: "/sounds-local/capture.wav" })).toBe("/sounds-local/capture.wav");
    expect(soundUrl("castle", { capture: "/sounds-local/capture.wav" })).toBe(BUILT_IN_SOUNDS.castle);
    expect(soundUrl("move")).toBe(BUILT_IN_SOUNDS.move); // tests never see local files
  });
});
