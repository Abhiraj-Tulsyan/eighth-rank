/**
 * Listening for blindfold play: the app's Rust side records one phrase from
 * the microphone (it stops by itself when the player stops talking) and
 * turns it into words with Whisper, on this computer. The words then go
 * through the same matching as a typed move (spokenMoves.ts).
 *
 * The speech model is downloaded once, when the player first turns
 * listening on; nothing is sent anywhere while listening.
 */
import { Channel } from "@tauri-apps/api/core";
import {
  type AudioDevices_Serialize,
  commands,
  type ListenEvent,
  type VoiceModelStatus,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type { ListenEvent, VoiceModelStatus };
export type AudioDevices = AudioDevices_Serialize;

export interface ListeningBackend {
  modelStatus(): Promise<VoiceModelStatus>;
  /** `onProgress` gets the percentage done. */
  downloadModel(onProgress: (percent: number) => void): Promise<void>;
  /** One phrase; "" when nothing was said or it was cancelled. */
  listen(onEvent: (event: ListenEvent) => void): Promise<string>;
  cancel(): Promise<void>;
  /** The microphone and speaker in use, by name. */
  devices(): Promise<AudioDevices>;
  /** A short tone before listening starts, so it is heard with the board hidden. */
  cue(): Promise<void>;
}

/** A short rising tone (Web Audio), finished before the microphone opens. */
async function playCue(): Promise<void> {
  const Ctor = (globalThis as { AudioContext?: new () => AudioContext }).AudioContext;
  if (!Ctor) return;
  const ctx = new Ctor();
  try {
    const gain = ctx.createGain();
    gain.connect(ctx.destination);
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.25, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    const tone = ctx.createOscillator();
    tone.frequency.setValueAtTime(660, now);
    tone.frequency.linearRampToValueAtTime(990, now + 0.12);
    tone.connect(gain);
    tone.start(now);
    tone.stop(now + 0.17);
    await new Promise((done) => setTimeout(done, 200));
  } finally {
    void ctx.close();
  }
}

export const nativeListening: ListeningBackend = {
  modelStatus: () => commands.voiceModelStatus(),
  async downloadModel(onProgress) {
    const channel = new Channel<number>();
    channel.onmessage = onProgress;
    await commands.voiceModelDownload(channel);
  },
  async listen(onEvent) {
    const channel = new Channel<ListenEvent>();
    channel.onmessage = onEvent;
    return commands.voiceListen(channel);
  },
  async cancel() {
    await commands.voiceCancel();
  },
  devices: () => commands.voiceDevices(),
  cue: playCue,
};

let backend: ListeningBackend = nativeListening;

onTestReset(() => setListeningBackend(undefined));

/** Tests swap in a fake; `undefined` restores the real one. */
export function setListeningBackend(next: ListeningBackend | undefined): void {
  backend = next ?? nativeListening;
}

export function listening(): ListeningBackend {
  return backend;
}

/** The message for an error from listening, for the panel. */
export function listeningError(err: unknown): string {
  const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
  return `Listening failed: ${message}`;
}

/**
 * A microphone level (RMS, 0–1) as a meter position, 0–100, on a decibel
 * scale: -60 dB (silence) is 0, 0 dB (full scale) is 100. Room hiss sits
 * around a third, normal speech around the middle.
 */
export function meterPercent(level: number | null): number {
  if (!level || level <= 0) return 0;
  const db = 20 * Math.log10(level);
  return Math.max(0, Math.min(100, ((db + 60) / 60) * 100));
}
