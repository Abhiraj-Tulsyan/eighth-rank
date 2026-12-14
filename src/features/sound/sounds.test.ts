import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { agreeDraw, flag, type Game, type GameOutcome, newGame, playUci, resign } from "@/features/game/game";
import {
  BUILT_IN_SOUNDS,
  GAME_OVER_GAP_MS,
  gameOverDelayMs,
  SOUND_FILES,
  SOUND_GAIN,
  SOUND_KINDS,
  SOUND_LENGTH_MS,
  type SoundKind,
  soundForGameEnd,
  soundForMove,
  soundGain,
  soundUrl,
} from "./sounds";

/** A sound's 16-bit PCM WAV file: where its samples are, and its format. */
function wav(kind: SoundKind) {
  const bytes = readFileSync(join(process.cwd(), "src/assets/sounds", `${SOUND_FILES[kind]}.wav`));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  expect(view.getUint16(34, true)).toBe(16); // bits per sample
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  let at = 12;
  while (bytes.toString("ascii", at, at + 4) !== "data") at += 8 + view.getUint32(at + 4, true);
  return { view, start: at + 8, end: at + 8 + view.getUint32(at + 4, true), channels, rate };
}

/** The loudest sample of a sound's file, from 0 to 1. */
function wavPeak(kind: SoundKind): number {
  const { view, start, end } = wav(kind);
  let peak = 0;
  for (let i = start; i < end; i += 2) peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
  return peak / 32768;
}

/** How long a sound's file lasts, in milliseconds. */
function wavLengthMs(kind: SoundKind): number {
  const { start, end, channels, rate } = wav(kind);
  return ((end - start) / (2 * channels) / rate) * 1000;
}

/** How long a sound's file is silent before the sound begins (below −50 dB), in milliseconds. */
function wavLeadMs(kind: SoundKind): number {
  const { view, start, end, channels, rate } = wav(kind);
  for (let i = start; i < end; i += 2) {
    if (Math.abs(view.getInt16(i, true)) / 32768 > 10 ** (-50 / 20)) {
      return ((i - start) / (2 * channels) / rate) * 1000;
    }
  }
  return Infinity;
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

  it.each(SOUND_KINDS)("%s starts at once (no silence before it, which would make it late)", (kind) => {
    expect(wavLeadMs(kind)).toBeLessThan(5);
  });

  it.each(SOUND_KINDS)("%s lasts as long as SOUND_LENGTH_MS says (within 2 ms)", (kind) => {
    expect(Math.abs(wavLengthMs(kind) - SOUND_LENGTH_MS[kind])).toBeLessThan(2);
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

describe("the end of a game", () => {
  const play = (...uci: string[]): Game => uci.reduce((g, u) => playUci(g, u) ?? g, newGame());

  it.each<[string, GameOutcome, SoundKind | null]>([
    // Checkmate already has its own sound on the mating move.
    ["checkmate", { kind: "checkmate", winner: "white" }, null],
    ["a resignation", { kind: "resignation", winner: "black" }, "gameOver"],
    ["a loss on time", { kind: "timeout", winner: "black" }, "gameOver"],
    ["a draw on time", { kind: "timeoutDraw", flagged: "white" }, "gameOver"],
    ["an agreed draw", { kind: "drawAgreed" }, "gameOver"],
    ["stalemate", { kind: "stalemate" }, "gameOver"],
    ["a dead position", { kind: "insufficientMaterial" }, "gameOver"],
    ["threefold repetition", { kind: "threefoldRepetition" }, "gameOver"],
    ["the 50-move rule", { kind: "fiftyMoveRule" }, "gameOver"],
    ["fivefold repetition", { kind: "fivefoldRepetition" }, "gameOver"],
    ["the 75-move rule", { kind: "seventyFiveMoveRule" }, "gameOver"],
  ])("%s: %s", (_, outcome, kind) => {
    expect(soundForGameEnd(outcome)).toBe(kind);
  });

  it("after a resignation, a time-out or an agreed draw the sound starts at once: no move was made", () => {
    expect(gameOverDelayMs(resign(play("e2e4", "e7e5"), "white"))).toBe(0);
    expect(gameOverDelayMs(flag(play("e2e4", "e7e5")))).toBe(0);
    expect(gameOverDelayMs(agreeDraw(play("e2e4", "e7e5")))).toBe(0);
  });

  it("after a move that ends the game, it starts once that move's sound has finished", () => {
    const quiet = play("e2e4"); // a plain move
    expect(gameOverDelayMs(quiet)).toBe(SOUND_LENGTH_MS.move + GAME_OVER_GAP_MS);
    const taking = play("e2e4", "d7d5", "e4d5"); // a capture
    expect(gameOverDelayMs(taking)).toBe(SOUND_LENGTH_MS.capture + GAME_OVER_GAP_MS);
    // Never over the move's sound, whatever the move was.
    for (const kind of ["move", "capture", "castle", "check"] as const) {
      expect(SOUND_LENGTH_MS[kind] + GAME_OVER_GAP_MS).toBeGreaterThan(wavLengthMs(kind));
    }
  });
});

describe("sound files", () => {
  it("has its own built-in file for each of the seven kinds", () => {
    expect(SOUND_KINDS).toEqual([
      "move",
      "capture",
      "castle",
      "check",
      "checkmate",
      "wrongMove",
      "gameOver",
      "chime",
      "ring",
    ]);
    expect(SOUND_FILES.wrongMove).toBe("wrong_move_puzzle"); // the owner's name for it
    expect(SOUND_FILES.gameOver).toBe("game_over"); // the owner's name for it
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
