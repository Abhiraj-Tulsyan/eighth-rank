/**
 * Guards the rule in docs/testing.md, "Every test stands alone": the first
 * test leaves a mess everywhere a test can, the second checks that the global
 * hooks in src/test/setup.ts cleaned all of it up. Tests in a file run in
 * order, so the second always runs after the first.
 */

import { invoke } from "@tauri-apps/api/core";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useAppStore } from "@/app/appStore";
import { createTransport, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { useAnalysisStore } from "@/features/analysis/analysis";
import { useBlindfoldStore } from "@/features/blindfold/blindfold";
import { listening, nativeListening, setListeningBackend } from "@/features/blindfold/listening";
import { say, setSpeechBackend } from "@/features/blindfold/speech";
import { useBoardView } from "@/features/game/boardView";
import { useGameStore } from "@/features/game/gameStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { playSound, setAudioBackend } from "@/features/sound/player";
import { mockCommands } from "@/lib/bindings";

const { storeRegistry } = (await import("zustand")) as unknown as {
  storeRegistry: Map<{ getState: () => unknown }, unknown>;
};

const fakeTransport = { start: async () => {}, send: async () => {}, stop: async () => {} };
const said: string[] = [];
const played: string[] = [];

describe("every test stands alone", () => {
  it("1. leaves a mess everywhere", async () => {
    useGameStore.getState().tryMove("e2", "e4");
    useBlindfoldStore.getState().setOn(true);
    useSettingsStore.setState({
      settings: { ...DEFAULT_SETTINGS, listenKey: "j", soundVolume: 3 },
      loaded: true,
    });
    useAppStore.setState({ started: true });
    useAnalysisStore.setState({ hintStep: 2 });
    useBoardView.setState({ ply: 0 });
    useEngineStore.setState({ status: { kind: "error", engineName: "x", message: "left behind" } });
    setTransportFactory(() => fakeTransport as never);
    setSpeechBackend({ say: async (t) => void said.push(t) });
    setListeningBackend({ ...nativeListening, cue: async () => {} });
    setAudioBackend({ play: async (s) => void played.push(s.kind) });
    mockCommands({ appInfo: () => ({}) as never });
    localStorage.setItem("left", "behind");
    sessionStorage.setItem("left", "behind");
    vi.useFakeTimers();
    render(<p>left on screen</p>);
    await say("x");
    await playSound("move", 50);
    expect(said).toEqual(["x"]);
    expect(played).toEqual(["move"]);
    expect(screen.getByText("left on screen")).toBeInTheDocument();
  });

  it("2. finds everything as new", async () => {
    // Every store this file loaded is registered, and every registered store
    // (including ones added after this test was written) is at its start.
    for (const store of [
      useGameStore,
      useBlindfoldStore,
      useSettingsStore,
      useAppStore,
      useAnalysisStore,
      useBoardView,
      useEngineStore,
    ])
      expect(storeRegistry.has(store)).toBe(true);
    for (const [store, initial] of storeRegistry) expect(store.getState()).toEqual(initial);
    expect(useGameStore.getState().game.moves).toEqual([]);
    expect(useBlindfoldStore.getState().on).toBe(false);
    expect(useSettingsStore.getState().settings).toEqual(DEFAULT_SETTINGS);

    // The swappable parts are the real ones again.
    expect(createTransport(1)).not.toBe(fakeTransport);
    expect(listening()).toBe(nativeListening);
    await say("y"); // the real speech (none in jsdom) — not the fake from test 1
    await playSound("move", 50);
    expect(said).toEqual(["x"]);
    expect(played).toEqual(["move"]);

    // No IPC mocks, storage, fake timers or rendered output left over.
    await expect(invoke("app_info")).rejects.toBeDefined();
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(vi.isFakeTimers()).toBe(false);
    expect(screen.queryByText("left on screen")).toBeNull();
  });
});
