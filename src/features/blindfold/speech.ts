/**
 * Saying things out loud, for blindfold play. Never throws: speech is a help,
 * and the same words are always on screen.
 *
 * Where the voice comes from:
 * - Windows (WebView2) and macOS (WKWebView): the webview's speechSynthesis,
 *   which uses the system's own offline voices.
 * - Linux (WebKitGTK has no speechSynthesis): the app asks its Rust side,
 *   which uses the system speech service (speech-dispatcher).
 */
import { commands } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";

export interface SpeechBackend {
  /** Says `text`, cutting off anything still being said. */
  say(text: string): Promise<void>;
  /** Stops speaking (before listening, so the microphone does not hear the app). */
  stop?(): Promise<void>;
}

/** The parts of the Web Speech API used here (so tests can provide a fake). */
export interface MinimalSynthesis {
  cancel(): void;
  speak(utterance: SpeechSynthesisUtterance): void;
  getVoices(): SpeechSynthesisVoice[];
}

/** An English voice that runs on this computer, if there is one. */
export function pickVoice(voices: readonly SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  return (
    english.find((v) => v.localService && v.default) ?? english.find((v) => v.localService) ?? english[0]
  );
}

export function webSpeechBackend(
  synth: MinimalSynthesis,
  makeUtterance: (text: string) => SpeechSynthesisUtterance = (text) => new SpeechSynthesisUtterance(text),
): SpeechBackend {
  return {
    async say(text) {
      synth.cancel();
      const utterance = makeUtterance(text);
      const voice = pickVoice(synth.getVoices());
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      }
      synth.speak(utterance);
    },
    async stop() {
      synth.cancel();
    },
  };
}

/** The Rust side speaks (Linux). */
export const nativeSpeechBackend: SpeechBackend = {
  async say(text) {
    await commands.speechSay(text);
  },
  async stop() {
    await commands.speechStop();
  },
};

let backend: SpeechBackend | null | undefined;
let warned = false;

onTestReset(() => setSpeechBackend(undefined));

/** Tests swap in a fake; `undefined` restores the default. */
export function setSpeechBackend(next: SpeechBackend | null | undefined): void {
  backend = next;
  warned = false;
}

function defaultBackend(): SpeechBackend {
  const synth = (globalThis as { speechSynthesis?: MinimalSynthesis }).speechSynthesis;
  return synth ? webSpeechBackend(synth) : nativeSpeechBackend;
}

/** Stops anything being said. Never throws. */
export async function stopSpeaking(): Promise<void> {
  try {
    if (backend === undefined) backend = defaultBackend();
    await backend?.stop?.();
  } catch {
    // nothing was being said, or speech is unavailable: either way, quiet
  }
}

/** Says `text` out loud. Never throws. */
export async function say(text: string): Promise<void> {
  if (!text) return;
  try {
    if (backend === undefined) backend = defaultBackend();
    if (!backend) return;
    await backend.say(text);
  } catch (err) {
    if (!warned) {
      warned = true;
      console.warn("speech is unavailable:", err);
    }
  }
}
