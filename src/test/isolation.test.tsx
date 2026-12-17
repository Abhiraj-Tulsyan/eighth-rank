/** Exercise the same cleanup the test runner uses without relying on file order. */
import { notifications, notificationsStore } from "@mantine/notifications";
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
import { isolate } from "./setup";

const { storeRegistry } = (await import("zustand")) as unknown as {
  storeRegistry: Map<{ getState: () => unknown }, unknown>;
};

const fakeTransport = { start: async () => {}, send: async () => {}, stop: async () => {} };

describe("every test stands alone", () => {
  it("clears both visible and queued notifications", () => {
    const limit = notificationsStore.getState().limit;
    for (let i = 0; i <= limit; i++) notifications.show({ message: `Test ${i}` });
    expect(notificationsStore.getState().notifications).toHaveLength(limit);
    expect(notificationsStore.getState().queue).toHaveLength(1);
    isolate();
    expect(notificationsStore.getState().notifications).toHaveLength(0);
    expect(notificationsStore.getState().queue).toHaveLength(0);
  });
  it("finds everything as new after resetting a used app", async () => {
    const said: string[] = [];
    const played: string[] = [];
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

    isolate();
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
    // Confirm IPC cleanup before installing a silent stand-in for native speech.
    await expect(invoke("app_info")).rejects.toBeDefined();
    const speak = vi.fn(async () => null);
    mockCommands({ speechSay: speak });
    await say("y");
    expect(speak).toHaveBeenCalledOnce();
    await playSound("move", 50);
    expect(said).toEqual(["x"]);
    expect(played).toEqual(["move"]);

    // No storage, fake timers or rendered output left over.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(vi.isFakeTimers()).toBe(false);
    expect(screen.queryByText("left on screen")).toBeNull();
  });
});
