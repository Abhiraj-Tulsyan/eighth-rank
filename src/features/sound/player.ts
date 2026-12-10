/**
 * Plays the game's sounds with the Web Audio API (low latency, and fast moves
 * can overlap). Sound must never break the game: every failure is swallowed
 * and reported once on the console.
 *
 * Which sound a move makes, and the files, are in sounds.ts; the recordings
 * and their licences are listed in src/assets/sounds/CREDITS.md.
 */
import { BUILT_IN_SOUNDS, type SoundKind, soundUrl } from "./sounds";

export type { SoundKind } from "./sounds";

/** The built-in move tap (the e2e build checks that browsers can decode it). */
export const MOVE_SOUND_URL = BUILT_IN_SOUNDS.move;

export interface Sound {
  kind: SoundKind;
  url: string;
}

export interface AudioBackend {
  /** `volume` is 0–1. */
  play(sound: Sound, volume: number): Promise<void>;
}

/** The parts of AudioContext we use (so tests can provide a fake). */
export type MinimalAudioContext = Pick<
  AudioContext,
  "state" | "resume" | "decodeAudioData" | "createBufferSource" | "createGain" | "destination"
>;

export function createWebAudioBackend(
  createContext: () => MinimalAudioContext,
  load: (url: string) => Promise<ArrayBuffer> = (url) => fetch(url).then((r) => r.arrayBuffer()),
): AudioBackend {
  let context: MinimalAudioContext | null = null;
  /** Each file is loaded and decoded once. */
  const buffers = new Map<string, Promise<AudioBuffer>>();

  return {
    async play({ url }, volume) {
      context ??= createContext();
      const ctx = context;
      let buffer = buffers.get(url);
      if (!buffer) {
        buffer = load(url).then((bytes) => ctx.decodeAudioData(bytes));
        buffers.set(url, buffer);
        // Allow a retry next time if loading failed.
        buffer.catch(() => buffers.delete(url));
      }
      if (ctx.state === "suspended") await ctx.resume();
      const source = ctx.createBufferSource();
      source.buffer = await buffer;
      const gain = ctx.createGain();
      gain.gain.value = volume;
      source.connect(gain).connect(ctx.destination);
      source.start();
    },
  };
}

let backend: AudioBackend | null | undefined;
let warned = false;

/** Tests swap in a fake backend; `undefined` restores the default. */
export function setAudioBackend(next: AudioBackend | null | undefined): void {
  backend = next;
  warned = false;
}

function defaultBackend(): AudioBackend | null {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  return Ctor ? createWebAudioBackend(() => new Ctor()) : null;
}

/** Plays a sound at `volumePercent` (0–100). Never throws. */
export async function playSound(kind: SoundKind, volumePercent: number): Promise<void> {
  if (volumePercent <= 0) return;
  try {
    if (backend === undefined) backend = defaultBackend();
    if (!backend) return;
    await backend.play({ kind, url: soundUrl(kind) }, Math.min(100, volumePercent) / 100);
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn("sound effects are unavailable:", err);
    }
  }
}

/** The move tap, e.g. to try the volume in Settings. */
export function playMoveSound(volumePercent: number): Promise<void> {
  return playSound("move", volumePercent);
}
