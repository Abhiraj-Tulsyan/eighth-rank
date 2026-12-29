import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, settingsFromEntries, useSettingsStore } from "@/features/settings/settingsStore";
import { mockCommands } from "@/lib/bindings";
import type { CallDevices, DeviceKind, OnlineBackend } from "./backend";
import { setOnlineBackend } from "./backend";
import { DEVICE_NOTICES, listOf, savedIsMissing, useCallDevicesStore } from "./callDevicesStore";

const LIST: CallDevices = {
  microphones: [
    { id: "pulseaudio:laptop", name: "Laptop microphone" },
    { id: "pulseaudio:usb", name: "USB microphone" },
  ],
  speakers: [{ id: "pulseaudio:speakers", name: "Speakers" }],
  defaultMicrophone: { id: "pulseaudio:laptop", name: "Laptop microphone" },
  defaultSpeaker: { id: "pulseaudio:speakers", name: "Speakers" },
};

let switched: [DeviceKind, string | null][];
let listFails: string | null;
let noGame: boolean;
let saved: Map<string, string>;

beforeEach(() => {
  switched = [];
  listFails = null;
  noGame = false;
  saved = new Map();
  mockCommands({
    settingsSet: ({ key, valueJson }) => {
      saved.set(key, valueJson);
      return null;
    },
  });
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS } });
  setOnlineBackend({
    callDevices: async () => {
      if (listFails) throw { kind: "online", message: listFails };
      return LIST;
    },
    callDevice: async (kind: DeviceKind, id: string | null) => {
      if (noGame) throw { kind: "online", message: "No online game is running." };
      switched.push([kind, id]);
    },
  } as unknown as OnlineBackend);
});

afterEach(() => setOnlineBackend(undefined));

describe("the call's devices", () => {
  it("lists them, and says so when they cannot be listed", async () => {
    const s = useCallDevicesStore.getState();
    await s.refresh();
    expect(useCallDevicesStore.getState().devices).toEqual(LIST);
    expect(useCallDevicesStore.getState().error).toBeNull();
    listFails = "the devices could not be listed";
    await s.refresh();
    expect(useCallDevicesStore.getState().error).toBe("the devices could not be listed");
    // The last list stays.
    expect(useCallDevicesStore.getState().devices).toEqual(LIST);
  });

  it("a choice that cannot be saved does not change the call's device: the settings show the one before", async () => {
    mockCommands({
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    await useCallDevicesStore.getState().choose("microphone", "pulseaudio:usb");
    expect(useSettingsStore.getState().settings.callMicrophone).toBeNull();
    expect(switched).toEqual([]);
  });

  it("a choice is saved (call.microphone, call.speaker) and passed on; with no game it is only saved", async () => {
    const s = useCallDevicesStore.getState();
    s.takeNotice({ kind: "microphone", why: "lost" });
    await s.choose("microphone", "pulseaudio:usb");
    expect(saved.get("call.microphone")).toBe('"pulseaudio:usb"');
    expect(useSettingsStore.getState().settings.callMicrophone).toBe("pulseaudio:usb");
    expect(switched).toEqual([["microphone", "pulseaudio:usb"]]);
    // Choosing a microphone answers a microphone notice.
    expect(useCallDevicesStore.getState().notice).toBeNull();
    noGame = true;
    s.takeNotice({ kind: "microphone", why: "missing" });
    await s.choose("speaker", null);
    expect(saved.get("call.speaker")).toBe("null");
    expect(useSettingsStore.getState().settings.callSpeaker).toBeNull();
    expect(useCallDevicesStore.getState().notice).toEqual({ kind: "microphone", why: "missing" });
    s.dismiss();
    expect(useCallDevicesStore.getState().notice).toBeNull();
  });

  it("a saved device that is not there now is missing; none saved never is", () => {
    expect(savedIsMissing(LIST, "microphone", "pulseaudio:usb")).toBe(false);
    expect(savedIsMissing(LIST, "microphone", "pulseaudio:headset")).toBe(true);
    expect(savedIsMissing(LIST, "speaker", null)).toBe(false);
    expect(savedIsMissing(null, "speaker", "x")).toBe(false);
    expect(listOf(LIST, "speaker").fallback?.name).toBe("Speakers");
    expect(listOf(LIST, "microphone").all).toHaveLength(2);
  });

  it("says each fallback in plain words", () => {
    expect(DEVICE_NOTICES.microphone.missing).toBe(
      "Your saved microphone is not connected: using the default one.",
    );
    expect(DEVICE_NOTICES.speaker.lost).toBe("Your speaker stopped working: using the default one.");
  });

  it("the settings read back a device id or null, and nothing else", () => {
    const read = (value: string) =>
      settingsFromEntries([{ key: "call.microphone", valueJson: value }]).callMicrophone;
    expect(read('"pulseaudio:usb"')).toBe("pulseaudio:usb");
    expect(read("null")).toBeNull();
    expect(read('""')).toBeNull();
    expect(read("7")).toBeNull();
    expect(read(JSON.stringify("x".repeat(513)))).toBeNull();
    expect(DEFAULT_SETTINGS.callSpeaker).toBeNull();
  });
});
