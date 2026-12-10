import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mockCommands } from "@/lib/bindings";
import {
  type MinimalSynthesis,
  nativeSpeechBackend,
  pickVoice,
  say,
  setSpeechBackend,
  stopSpeaking,
  webSpeechBackend,
} from "./speech";

const voice = (name: string, lang: string, localService: boolean, isDefault = false) =>
  ({ name, lang, localService, default: isDefault, voiceURI: name }) as SpeechSynthesisVoice;

afterEach(() => {
  setSpeechBackend(undefined);
  clearMocks();
  vi.restoreAllMocks();
});

describe("choosing a voice", () => {
  it("prefers the default English voice on this computer, then any local English one", () => {
    const online = voice("Google US English", "en-US", false);
    const german = voice("Anna", "de-DE", true, true);
    const david = voice("Microsoft David", "en-US", true);
    const zira = voice("Microsoft Zira", "en-US", true, true);
    expect(pickVoice([online, german, david, zira])).toBe(zira);
    expect(pickVoice([online, german, david])).toBe(david);
    expect(pickVoice([online, german])).toBe(online); // only an online English voice: still English
    expect(pickVoice([german])).toBeUndefined();
    expect(pickVoice([])).toBeUndefined();
  });
});

describe("the webview's speech (Windows, macOS)", () => {
  it("cuts off what is being said, then says the text in the chosen voice", async () => {
    const calls: string[] = [];
    const daniel = voice("Daniel", "en-GB", true, true);
    const synth: MinimalSynthesis = {
      cancel: () => calls.push("cancel"),
      speak: (u) => calls.push(`speak ${u.text} (${u.voice?.name}, ${u.lang})`),
      getVoices: () => [daniel],
    };
    const make = (text: string) => ({ text, voice: null, lang: "" }) as unknown as SpeechSynthesisUtterance;
    await webSpeechBackend(synth, make).say("Stockfish 19 played knight f3");
    expect(calls).toEqual(["cancel", "speak Stockfish 19 played knight f3 (Daniel, en-GB)"]);
  });

  it("with no voices listed yet, the system default is left to choose", async () => {
    const spoken: SpeechSynthesisUtterance[] = [];
    const synth: MinimalSynthesis = { cancel: () => {}, speak: (u) => spoken.push(u), getVoices: () => [] };
    const make = (text: string) => ({ text, voice: null, lang: "" }) as unknown as SpeechSynthesisUtterance;
    await webSpeechBackend(synth, make).say("e4");
    expect(spoken[0]).toMatchObject({ text: "e4", voice: null, lang: "" });
  });
});

describe("the app's own speech (Linux)", () => {
  it("asks the Rust side to say the text", async () => {
    const said: string[] = [];
    mockCommands({
      speechSay: ({ text }) => {
        said.push(text);
        return null;
      },
    });
    await nativeSpeechBackend.say("White played e4");
    expect(said).toEqual(["White played e4"]);
  });
});

describe("say", () => {
  it("never throws: a broken voice is reported once on the console", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setSpeechBackend({
      say: () => Promise.reject(new Error("no speech service")),
    });
    await expect(say("e4")).resolves.toBeUndefined();
    await expect(say("e5")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("says nothing for empty text, and nothing at all when speech is switched off", async () => {
    const said: string[] = [];
    setSpeechBackend({ say: async (t) => void said.push(t) });
    await say("");
    await say("Nf3");
    setSpeechBackend(null);
    await say("e4");
    expect(said).toEqual(["Nf3"]);
  });

  it("without the webview's speech (jsdom, like WebKitGTK) it uses the app's own", async () => {
    const said: string[] = [];
    mockCommands({
      speechSay: ({ text }) => {
        said.push(text);
        return null;
      },
    });
    expect("speechSynthesis" in globalThis).toBe(false);
    await say("Black played e5");
    expect(said).toEqual(["Black played e5"]);
  });
});

describe("stopping speech before listening", () => {
  it("cancels the webview's speech, and asks the Rust side on Linux", async () => {
    let cancelled = 0;
    const synth: MinimalSynthesis = { cancel: () => void cancelled++, speak: () => {}, getVoices: () => [] };
    setSpeechBackend(webSpeechBackend(synth));
    await stopSpeaking();
    expect(cancelled).toBe(1);

    const calls: string[] = [];
    mockCommands({
      speechStop: () => {
        calls.push("stop");
        return null;
      },
    });
    setSpeechBackend(nativeSpeechBackend);
    await stopSpeaking();
    expect(calls).toEqual(["stop"]);
  });

  it("never throws, and does nothing when speech is off", async () => {
    setSpeechBackend({ say: async () => {}, stop: () => Promise.reject(new Error("no service")) });
    await expect(stopSpeaking()).resolves.toBeUndefined();
    setSpeechBackend(null);
    await expect(stopSpeaking()).resolves.toBeUndefined();
  });
});
