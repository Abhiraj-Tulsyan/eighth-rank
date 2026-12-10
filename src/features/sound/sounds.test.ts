import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { newGame, playUci } from "@/features/game/game";
import {
  BUILT_IN_SOUNDS,
  SOUND_FILES,
  SOUND_GAIN,
  SOUND_KINDS,
  type SoundKind,
  soundForMove,
  soundGain,
  soundUrl,
} from "./sounds";

/** The loudest sample of a sound's 16-bit PCM WAV file, from 0 to 1. */
function wavPeak(kind: SoundKind): number {
  const bytes = readFileSync(join(process.cwd(), "src/assets/sounds", `${SOUND_FILES[kind]}.wav`));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint16(34, true)).toBe(16); // bits per sample
  let at = 12;
  while (bytes.toString("ascii", at, at + 4) !== "data") at += 8 + view.getUint32(at + 4, true);
  const end = at + 8 + view.getUint32(at + 4, true);
  let peak = 0;
  for (let i = at + 8; i < end; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
  return peak / 32768;
}

describe("every sound is as loud as the move sound", () => {
  const dB = (x: number) => 20 * Math.log10(x);
  it.each(SOUND_KINDS)("%s peaks within 0.1 dB of the move sound", (kind) => {
    const played = dB(wavPeak(kind) * SOUND_GAIN[kind]);
    expect(Math.abs(played - dB(wavPeak("move")))).toBeLessThan(0.1);
  });

  it("no sound is pushed past full scale (no clipping)", () => {
    for (const kind of SOUND_KINDS) expect(wavPeak(kind) * SOUND_GAIN[kind]).toBeLessThan(1);
  });

  it("a local file being tried out plays as it is", () => {
    expect(soundGain("check", { check: "/local/check.wav" })).toBe(1);
    expect(soundGain("check", {})).toBe(SOUND_GAIN.check);
  });
});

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
  it("has its own built-in file for each of the six kinds", () => {
    expect(SOUND_KINDS).toEqual(["move", "capture", "castle", "check", "checkmate", "wrongMove"]);
    expect(SOUND_FILES.wrongMove).toBe("wrong_move_puzzle"); // the owner's name for it
    for (const kind of SOUND_KINDS)
      expect(BUILT_IN_SOUNDS[kind]).toMatch(new RegExp(`${SOUND_FILES[kind]}.*\\.wav`));
    expect(new Set(Object.values(BUILT_IN_SOUNDS)).size).toBe(SOUND_KINDS.length);
  });

  it("prefers a local file when one is given (development only)", () => {
    expect(soundUrl("capture", { capture: "/sounds-local/capture.wav" })).toBe("/sounds-local/capture.wav");
    expect(soundUrl("castle", { capture: "/sounds-local/capture.wav" })).toBe(BUILT_IN_SOUNDS.castle);
    expect(soundUrl("move")).toBe(BUILT_IN_SOUNDS.move); // tests never see local files
  });
});
