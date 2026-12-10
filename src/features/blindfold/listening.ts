/**
 * Listening for blindfold play: the app's Rust side records one phrase from
 * the microphone (it stops by itself when the player stops talking) and
 * turns it into words with Cohere Transcribe 2.0 Nano, on this computer. The words then go
 * through the same matching as a typed move (spokenMoves.ts).
 *
 * The voice pack (the listening model and the app's own voice) is
 * downloaded once, in Settings → Blindfold → Voice setup; nothing is sent
 * anywhere while listening.
 */
import { Channel } from "@tauri-apps/api/core";
import { create } from "zustand";
import {
  type AudioDevices_Serialize,
  commands,
  type ListenEvent,
  type VoiceStatus_Serialize,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export type { ListenEvent };
export type AudioDevices = AudioDevices_Serialize;
/** What blindfold voice has on this computer: listening, and the app's own voice (null where the system voice is used). */
export type VoiceStatus = VoiceStatus_Serialize;

export interface ListeningBackend {
  status(): Promise<VoiceStatus>;
  /** Downloads what is missing, once; `onProgress` gets the overall percentage. */
  download(onProgress: (percent: number) => void): Promise<void>;
  /** Two seconds of the room while the player is quiet; returns its level (RMS, 0–1). */
  calibrate(onLevel: (level: number | null) => void): Promise<number>;
  /** One phrase; "" when nothing was said or it was cancelled. */
  listen(onEvent: (event: ListenEvent) => void): Promise<string>;
  cancel(): Promise<void>;
  /** The microphone and speaker in use, by name. */
  devices(): Promise<AudioDevices>;
  /** The speech sounds (IPA) of each phrase, for matching what was heard by sound. */
  sounds(texts: string[]): Promise<string[]>;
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
  status: () => commands.voiceStatus(),
  async download(onProgress) {
    const channel = new Channel<number>();
    channel.onmessage = onProgress;
    await commands.voiceDownload(channel);
  },
  async calibrate(onLevel) {
    const channel = new Channel<ListenEvent>();
    channel.onmessage = (event) => {
      if (event.kind === "level") onLevel(event.level);
    };
    return (await commands.voiceCalibrate(channel)) ?? 0;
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
  sounds: (texts) => commands.voiceSounds(texts),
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

/** How the room sounds, from its level (RMS): what the setup tells the player. */
export function roomLabel(level: number): "quiet" | "some noise" | "noisy" {
  if (level < 0.005) return "quiet";
  if (level < 0.03) return "some noise";
  return "noisy";
}

interface VoiceStore {
  /** null until asked (or when asking failed). */
  status: VoiceStatus | null;
  /** The voice pack download, 0–100, while one runs. */
  downloading: number | null;
  /** Why the last download failed. */
  downloadError: string | null;
  refresh(): Promise<void>;
  /**
   * Downloads what is missing; true once it is all there. Only one download
   * runs: a second call waits for the first. It goes on when the dialog or the
   * page that started it closes.
   */
  download(): Promise<boolean>;
}

let running: Promise<boolean> | null = null;
onTestReset(() => {
  running = null;
});

/** What is downloaded for blindfold voice, shared by the panel, the setup, speech and the first-start offer. */
export const useVoiceStore = create<VoiceStore>((set, get) => ({
  status: null,
  downloading: null,
  downloadError: null,
  async refresh() {
    try {
      set({ status: await listening().status() });
    } catch {
      set({ status: null });
    }
  },
  download() {
    if (running) return running;
    set({ downloading: 0, downloadError: null });
    running = (async () => {
      try {
        await listening().download((percent) => set({ downloading: percent }));
        await get().refresh();
        return true;
      } catch (err) {
        set({ downloadError: listeningError(err).replace("Listening failed", "The download failed") });
        return false;
      } finally {
        set({ downloading: null });
        running = null;
      }
    })();
    return running;
  },
}));

/** The whole voice pack is on this computer. */
export function voicePackInstalled(status: VoiceStatus | null): boolean {
  return !!status && status.listening.installed && (status.speaking?.installed ?? true);
}

/** Megabytes still to download. */
export function voicePackMissingMb(status: VoiceStatus | null): number {
  if (!status) return 0;
  return status.listening.downloadMb + (status.speaking?.downloadMb ?? 0);
}
