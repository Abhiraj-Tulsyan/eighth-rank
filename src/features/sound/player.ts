/**
 * Plays the game's sounds with the Web Audio API (low latency, and fast moves
 * can overlap). Sound must never break the game, but a failure must not go
 * unnoticed either (0.3.2's AppImage was silent and nobody was told): the
 * first failure in a start is offered as an error report (errorReportStore),
 * except the browser's refusal to play before a click, which is not a fault.
 *
 * Which sound a move makes, and the files, are in sounds.ts; the recordings
 * and their licences are listed in src/assets/sounds/CREDITS.md.
 */

import { useErrorReportStore } from "@/features/errors/errorReportStore";
import { onTestReset } from "@/lib/resettable";
import { BUILT_IN_SOUNDS, type SoundKind, soundGain, soundUrl } from "./sounds";

export type { SoundKind } from "./sounds";

/** The built-in move tap (the e2e build checks that browsers can decode it). */
export const MOVE_SOUND_URL = BUILT_IN_SOUNDS.move;

export interface Sound {
  kind: SoundKind;
  url: string;
}

export interface AudioBackend {
  /** `volume` is 0–1, times the sound's own gain (up to about 1.3). */
  play(sound: Sound, volume: number): Promise<void>;
}

/** The parts of AudioContext we use (so tests can provide a fake). */
export type MinimalAudioContext = Pick<
  AudioContext,
  | "state"
  | "resume"
  | "decodeAudioData"
  | "createBufferSource"
  | "createGain"
  | "createConstantSource"
  | "destination"
>;

/**
 * A signal far below hearing (−120 dB) that the app plays all the time once
 * sound is used. WebKitGTK (the Linux desktop app) treats stretches of exact
 * silence specially and dropped the first 5–20 ms of a sound that began in
 * one; the click's loudest part is its first milliseconds, so moves sounded
 * weak and dull, each by a different amount. With this the output is never
 * exactly silent. e2e-app/sound.test.ts records the real app to check it.
 */
export const KEEP_ALIVE_LEVEL = 1e-6;

export function createWebAudioBackend(
  createContext: () => MinimalAudioContext,
  load: (url: string) => Promise<ArrayBuffer> = (url) => fetch(url).then((r) => r.arrayBuffer()),
): AudioBackend {
  let context: MinimalAudioContext | null = null;
  /** Each file is loaded and decoded once. */
  const buffers = new Map<string, Promise<AudioBuffer>>();

  return {
    async play({ url }, volume) {
      if (!context) {
        context = createContext();
        const keepAlive = context.createConstantSource();
        keepAlive.offset.value = KEEP_ALIVE_LEVEL;
        keepAlive.connect(context.destination);
        keepAlive.start();
      }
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

onTestReset(() => setAudioBackend(undefined));

/** Tests swap in a fake backend; `undefined` restores the default. */
export function setAudioBackend(next: AudioBackend | null | undefined): void {
  backend = next;
  warned = false;
}

function defaultBackend(): AudioBackend | null {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  return Ctor ? createWebAudioBackend(() => new Ctor()) : null;
}

/** The browser refusing to start audio before a click or key (autoplay rules): not a fault of the app. */
export function isAutoplayRefusal(err: unknown): boolean {
  return typeof err === "object" && err !== null && "name" in err && err.name === "NotAllowedError";
}

let soundReported = false;
onTestReset(() => {
  soundReported = false;
});

/**
 * Offers a sound that could not be played as an error report: the first one
 * in a start only (the start-up check and a move's sound failing are one problem).
 */
export function reportSoundFailure(what: string, err: unknown): void {
  if (soundReported) return;
  soundReported = true;
  const cause = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  const error = new Error(`${what}: ${cause}`);
  if (err instanceof Error && err.stack) error.stack = `${error.name}: ${error.message}\n${err.stack}`;
  void useErrorReportStore.getState().capture("js", "sound", error);
}

/** Plays a sound at `volumePercent` (0–100). Never throws; the first failure is reported. */
export async function playSound(kind: SoundKind, volumePercent: number): Promise<void> {
  if (volumePercent <= 0) return;
  try {
    if (backend === undefined) backend = defaultBackend();
    if (!backend) return;
    // Every sound as loud as the move sound, then the player's volume.
    await backend.play({ kind, url: soundUrl(kind) }, (Math.min(100, volumePercent) / 100) * soundGain(kind));
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn("sound effects are unavailable:", err);
      if (!isAutoplayRefusal(err)) reportSoundFailure(`The ${kind} sound could not be played`, err);
    }
  }
}

/** The move tap, e.g. to try the volume in Settings. */
export function playMoveSound(volumePercent: number): Promise<void> {
  return playSound("move", volumePercent);
}
