import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useErrorReportStore } from "@/features/errors/errorReportStore";
import {
  type AudioBackend,
  createWebAudioBackend,
  isAutoplayRefusal,
  KEEP_ALIVE_LEVEL,
  type MinimalAudioContext,
  MOVE_SOUND_URL,
  playMoveSound,
  playSound,
  type Sound,
  setAudioBackend,
} from "./player";
import { SOUND_GAIN } from "./sounds";

const tap: Sound = { kind: "move", url: MOVE_SOUND_URL };

function fakeContext(state: AudioContextState = "running") {
  const started: { buffer: unknown; volume: number }[] = [];
  const keepAlive: { level: number; connectedTo: unknown; started: boolean }[] = [];
  const ctx = {
    state,
    destination: {} as AudioDestinationNode,
    resume: vi.fn(async () => {
      ctx.state = "running";
    }),
    decodeAudioData: vi.fn(async (bytes: ArrayBuffer) => ({ decodedFrom: bytes }) as unknown as AudioBuffer),
    createGain: vi.fn(
      () => ({ gain: { value: 1 }, connect: vi.fn((next: unknown) => next) }) as unknown as GainNode,
    ),
    createBufferSource: vi.fn(() => {
      const source = {
        buffer: null as unknown,
        gainNode: null as null | { gain: { value: number } },
        connect: vi.fn((gain: { gain: { value: number } }) => {
          source.gainNode = gain;
          return gain;
        }),
        start: vi.fn(() =>
          started.push({ buffer: source.buffer, volume: source.gainNode?.gain.value ?? -1 }),
        ),
      };
      return source as unknown as AudioBufferSourceNode;
    }),
    createConstantSource: vi.fn(() => {
      const node = { level: 0, connectedTo: null as unknown, started: false };
      keepAlive.push(node);
      return {
        offset: {
          set value(v: number) {
            node.level = v;
          },
        },
        connect: vi.fn((to: unknown) => {
          node.connectedTo = to;
        }),
        start: vi.fn(() => {
          node.started = true;
        }),
      } as unknown as ConstantSourceNode;
    }),
  };
  return { ctx: ctx as unknown as MinimalAudioContext, started, keepAlive, raw: ctx };
}

const loader = () => vi.fn(async () => new ArrayBuffer(8));

describe("Web Audio backend", () => {
  it("loads and decodes each sound once, then plays it at the given volume", async () => {
    const { ctx, started, raw } = fakeContext();
    const load = loader();
    const backend = createWebAudioBackend(() => ctx, load);

    await backend.play(tap, 0.5);
    await backend.play(tap, 0.25);
    await backend.play({ kind: "capture", url: "/capture.wav" }, 1);

    expect(load.mock.calls).toEqual([[MOVE_SOUND_URL], ["/capture.wav"]]);
    expect(raw.decodeAudioData).toHaveBeenCalledTimes(2);
    expect(started.map((s) => s.volume)).toEqual([0.5, 0.25, 1]);
  });

  it("keeps the output from ever being exactly silent (WebKitGTK cut the start of sounds after silence)", async () => {
    const { ctx, keepAlive } = fakeContext();
    const backend = createWebAudioBackend(() => ctx, loader());
    await backend.play(tap, 1);
    await backend.play(tap, 1);
    expect(keepAlive).toEqual([{ level: KEEP_ALIVE_LEVEL, connectedTo: ctx.destination, started: true }]);
    expect(20 * Math.log10(KEEP_ALIVE_LEVEL)).toBeLessThanOrEqual(-120); // far below hearing
  });

  it("resumes a suspended audio context (browsers start it suspended)", async () => {
    const { ctx, raw } = fakeContext("suspended");
    await createWebAudioBackend(() => ctx, loader()).play(tap, 1);
    expect(raw.resume).toHaveBeenCalledOnce();
  });

  it("retries loading if it failed before", async () => {
    const { ctx } = fakeContext();
    let fail = true;
    const load = vi.fn(async () => {
      if (fail) throw new Error("offline");
      return new ArrayBuffer(8);
    });
    const backend = createWebAudioBackend(() => ctx, load);
    await expect(backend.play(tap, 1)).rejects.toThrow("offline");
    fail = false;
    await expect(backend.play(tap, 1)).resolves.toBeUndefined();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("playSound", () => {
  const calls: number[] = [];
  const kinds: string[] = [];
  const recording: AudioBackend = {
    play: async (sound, volume) => {
      calls.push(volume);
      kinds.push(sound.kind);
    },
  };

  beforeEach(() => {
    calls.length = 0;
    kinds.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });
  afterEach(() => setAudioBackend(undefined));

  /** The reports offered (errorReportStore's capture), as kind, module and message. */
  function captured() {
    const offered: string[] = [];
    useErrorReportStore.setState({
      capture: async (kind, module, error) => {
        offered.push(`${kind} ${module} ${(error as Error).message}`);
      },
    });
    return offered;
  }

  it("converts the 0–100 volume setting and caps it", async () => {
    setAudioBackend(recording);
    await playMoveSound(70);
    await playMoveSound(250);
    expect(calls).toEqual([0.7, 1]);
  });

  it("plays the kind asked for, with its file", async () => {
    setAudioBackend(recording);
    await playSound("checkmate", 50);
    await playMoveSound(50);
    expect(kinds).toEqual(["checkmate", "move"]);
  });

  it("evens out the recordings: each kind plays at the volume setting times its own gain", async () => {
    setAudioBackend(recording);
    await playSound("check", 50);
    await playSound("castle", 50);
    expect(calls).toEqual([0.5 * SOUND_GAIN.check, 0.5 * SOUND_GAIN.castle]);
  });

  it("stays silent at volume 0", async () => {
    setAudioBackend(recording);
    await playMoveSound(0);
    expect(calls).toEqual([]);
  });

  it("never throws, and warns only once, when audio fails", async () => {
    const offered = captured();
    setAudioBackend({ play: () => Promise.reject(new Error("no audio device")) });
    await expect(playMoveSound(50)).resolves.toBeUndefined();
    await expect(playMoveSound(50)).resolves.toBeUndefined();
    expect(console.warn).toHaveBeenCalledOnce();
    expect(offered).toHaveLength(1);
  });

  it("a sound that cannot be played is offered as an error report, once per start (0.3.2's silent AppImage)", async () => {
    const offered = captured();
    setAudioBackend({
      play: () => Promise.reject(new DOMException("Unable to decode audio data", "EncodingError")),
    });
    await playSound("capture", 50);
    await playMoveSound(50);
    expect(offered).toEqual([
      "js sound The capture sound could not be played: EncodingError: Unable to decode audio data",
    ]);
  });

  it("the browser refusing to play before a click is not a fault, and is not reported", async () => {
    const offered = captured();
    setAudioBackend({
      play: () => Promise.reject(new DOMException("play() needs a user gesture", "NotAllowedError")),
    });
    await playMoveSound(50);
    expect(offered).toEqual([]);
    expect(isAutoplayRefusal(new DOMException("x", "NotAllowedError"))).toBe(true);
    expect(isAutoplayRefusal(new DOMException("x", "EncodingError"))).toBe(false);
  });

  it("does nothing where there is no Web Audio", async () => {
    setAudioBackend(undefined);
    const saved = (globalThis as { AudioContext?: unknown }).AudioContext;
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
    await expect(playMoveSound(50)).resolves.toBeUndefined();
    (globalThis as { AudioContext?: unknown }).AudioContext = saved;
  });

  it("uses the real Web Audio API when it exists", async () => {
    setAudioBackend(undefined);
    const { ctx, started } = fakeContext();
    (globalThis as { AudioContext?: unknown }).AudioContext = vi.fn(function makeFakeAudioContext() {
      return ctx;
    });
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => new Response(new ArrayBuffer(4)));
    await playMoveSound(40);
    expect(started).toEqual([{ buffer: expect.anything(), volume: 0.4 }]);
    expect(fetchMock).toHaveBeenCalledWith(MOVE_SOUND_URL);
    delete (globalThis as { AudioContext?: unknown }).AudioContext;
  });
});

describe("the shipped sound", () => {
  const dir = join(process.cwd(), "src", "assets", "sounds");

  it("every sound file is credited with its source and licence", () => {
    const credits = readFileSync(join(dir, "CREDITS.md"), "utf8");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".wav"))) {
      expect(credits, `${file} must be listed in CREDITS.md`).toContain(file);
    }
    // Every row states a licence or a permission.
    for (const row of credits.split("\n").filter((line) => /^\| `/.test(line))) {
      expect(row, row).toMatch(/CC0|Creative Commons|Pixabay Content License|written permission/);
    }
  });

  it("ships exactly the seven sounds: move, capture, castle, check, checkmate, a puzzle's wrong move and game over", () => {
    expect(
      readdirSync(dir)
        .filter((f) => f.endsWith(".wav"))
        .sort(),
    ).toEqual([
      "capture.wav",
      "castle.wav",
      "check.wav",
      "checkmate.wav",
      "chime.wav",
      "game_over.wav",
      "move.wav",
      "ring.wav",
      "wrong_move_puzzle.wav",
    ]);
  });

  it.each(["move", "capture", "castle", "check", "checkmate"])(
    "%s.wav is a short 16-bit WAV that starts at once",
    (name) => {
      const wav = readFileSync(join(dir, `${name}.wav`));
      const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
      expect(wav.subarray(0, 4).toString()).toBe("RIFF");
      expect(wav.subarray(8, 12).toString()).toBe("WAVE");
      expect(view.getUint16(34, true)).toBe(16);
      const seconds = wav.byteLength / view.getUint32(28, true);
      expect(seconds).toBeGreaterThan(0.05);
      expect(seconds).toBeLessThan(0.5); // no long silence before or after
    },
  );

  it("wrong_move_puzzle.wav is a short 16-bit WAV that starts at once (a cue, so up to 1.5 s)", () => {
    const wav = readFileSync(join(dir, "wrong_move_puzzle.wav"));
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(wav.subarray(0, 4).toString()).toBe("RIFF");
    expect(view.getUint16(34, true)).toBe(16);
    const seconds = wav.byteLength / view.getUint32(28, true);
    expect(seconds).toBeGreaterThan(0.3);
    expect(seconds).toBeLessThan(1.5); // the owner's file had 2 s of silence after it, now trimmed
    // Its first 10 ms are already loud (above −20 dBFS): it is heard the moment the move is wrong.
    let at = 12;
    while (wav.toString("ascii", at, at + 4) !== "data") at += 8 + view.getUint32(at + 4, true);
    const firstTenMs = Math.round(view.getUint32(24, true) * 0.01) * view.getUint16(32, true);
    let peak = 0;
    for (let i = at + 8; i < at + 8 + firstTenMs; i += 2)
      peak = Math.max(peak, Math.abs(view.getInt16(i, true)));
    expect(20 * Math.log10(peak / 32768)).toBeGreaterThan(-20);
  });
});
