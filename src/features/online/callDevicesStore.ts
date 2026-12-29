/**
 * The microphone and speaker of voice calls (owner's choice, 2026-12-12):
 * the computer's devices as Rust lists them, the choice saved in the app's
 * settings (`call.microphone`, `call.speaker`: a device id, or null for the
 * system's default), and what Rust says when it had to use the default
 * instead (the chosen one not connected, or unplugged during the call).
 * A choice made during a call switches the call's device at once.
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { onTestReset } from "@/lib/resettable";
import { type CallDevices, type DeviceKind, type DeviceNotice, errorOf, online } from "./backend";

/** What each notice says (the owner's words for a saved device that is not there). */
export const DEVICE_NOTICES: Record<DeviceKind, Record<DeviceNotice["why"], string>> = {
  microphone: {
    missing: "Your saved microphone is not connected: using the default one.",
    lost: "Your microphone stopped working: using the default one.",
  },
  speaker: {
    missing: "Your saved speaker is not connected: using the default one.",
    lost: "Your speaker stopped working: using the default one.",
  },
};

export const SETTING_OF: Record<DeviceKind, "callMicrophone" | "callSpeaker"> = {
  microphone: "callMicrophone",
  speaker: "callSpeaker",
};

interface CallDevicesStore {
  devices: CallDevices | null;
  loading: boolean;
  /** The list could not be read, in Rust's words. */
  error: string | null;
  /** The last thing Rust said about a device during a call (until dismissed). */
  notice: DeviceNotice | null;
  /** Reads the list again (when the popover opens, and while it is open). */
  refresh(): Promise<void>;
  /** A device chosen (null: the default): saved, and switched to in a call. */
  choose(kind: DeviceKind, id: string | null): Promise<void>;
  takeNotice(notice: DeviceNotice): void;
  dismiss(): void;
  reset(): void;
}

const initial = { devices: null, loading: false, error: null, notice: null };

export const useCallDevicesStore = create<CallDevicesStore>()((set, get) => ({
  ...initial,
  async refresh() {
    set({ loading: get().devices === null });
    try {
      const devices = await online().callDevices();
      set({ devices, loading: false, error: null });
    } catch (err) {
      set({ loading: false, error: errorOf(err).message });
    }
  },
  async choose(kind, id) {
    // Not saved, it goes back to the one before: the call stays on that one too.
    if (!(await useSettingsStore.getState().update(SETTING_OF[kind], id))) return;
    if (get().notice?.kind === kind) set({ notice: null });
    try {
      await online().callDevice(kind, id);
    } catch {
      // No game running: the choice is saved for the next call all the same.
    }
  },
  takeNotice(notice) {
    set({ notice });
  },
  dismiss() {
    set({ notice: null });
  },
  reset() {
    set(initial);
  },
}));

/** The list for one kind of device. */
export function listOf(devices: CallDevices, kind: DeviceKind) {
  return kind === "microphone"
    ? { all: devices.microphones, fallback: devices.defaultMicrophone }
    : { all: devices.speakers, fallback: devices.defaultSpeaker };
}

/** Whether the saved device of this kind is not among the devices there now. */
export function savedIsMissing(devices: CallDevices | null, kind: DeviceKind, saved: string | null): boolean {
  if (!devices || saved === null) return false;
  return !listOf(devices, kind).all.some((d) => d.id === saved);
}

onTestReset(() => useCallDevicesStore.getState().reset());
