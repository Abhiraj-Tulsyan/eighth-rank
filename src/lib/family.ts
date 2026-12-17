import { create } from "zustand";
import { commands } from "@/lib/bindings";

// Set only for the Google Play Android entry point. Other builds don't read or
// write family preferences, even when someone has used the same device before.
export const playEdition = import.meta.env.VITE_ANDROID_PLAY === "1";
const KEY = "play.family.v1";
type Pin = { salt: string; hash: string; failures: number; retryAt: number };
type Family = { age: "child" | "older" | null; safety: boolean; enabled: boolean; pin: Pin | null };
export const unanswered: Family = { age: null, safety: false, enabled: false, pin: null };
export const lockedMessage = "Chat and Talk are off. A parent can enable them in Settings → Parent controls.";

export function readFamily(data?: string): Family {
  try {
    const saved = JSON.parse(data ?? "null");
    if (saved?.age !== "child" && saved?.age !== "older") return unanswered;
    const p = saved.pin;
    const pin =
      p &&
      typeof p.salt === "string" &&
      /^[a-f0-9]{32}$/.test(p.salt) &&
      typeof p.hash === "string" &&
      /^[a-f0-9]{64}$/.test(p.hash) &&
      Number.isInteger(p.failures) &&
      Number.isFinite(p.retryAt)
        ? p
        : null;
    return { age: saved.age, safety: saved.safety === true, enabled: !!pin && saved.enabled === true, pin };
  } catch {
    return unanswered;
  }
}
export const useFamily = create<Family>()(() =>
  playEdition ? unanswered : { ...unanswered, age: "older", safety: true },
);
export function allowed(f: Family) {
  return f.age === "older" || (f.age === "child" && !!f.pin && f.enabled);
}
export function canCommunicate() {
  return allowed(useFamily.getState());
}
export async function loadFamily() {
  if (!playEdition) return;
  const entries = await commands.settingsGetAll();
  useFamily.setState(readFamily(entries.find((e) => e.key === KEY)?.valueJson));
}
async function save(changes: Partial<Family>) {
  const next = { ...useFamily.getState(), ...changes };
  await commands.settingsSet(KEY, JSON.stringify(next));
  useFamily.setState(next);
}
export async function answerAge(older: boolean) {
  if (useFamily.getState().age === null) await save({ age: older ? "older" : "child" });
}
export function acknowledgeSafety() {
  return save({ safety: true });
}
function hex(bytes: Uint8Array) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function verifier(digits: string, salt: string) {
  const utf = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", utf.encode(digits), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: utf.encode(salt), iterations: 600000, hash: "SHA-256" },
    key,
    256,
  );
  return hex(new Uint8Array(bits));
}
// Only a salted PIN verifier is retained on the device.
export async function changePermission(digits: string, confirm: string) {
  const before = useFamily.getState();
  if (before.age !== "child") return "Parent controls are unavailable.";
  const pin = before.pin;
  if (pin && pin.retryAt > Date.now()) return "Wait a minute before trying again.";
  if (!/^\d{6}$/.test(digits)) return "Enter a six-digit PIN.";
  if (!pin && digits !== confirm) return "The PINs do not match.";
  const salt = pin?.salt ?? hex(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await verifier(digits, salt);
  if (before !== useFamily.getState()) return "Settings changed. Try again.";
  if (pin && hash !== pin.hash) {
    const failures = pin.failures + 1;
    await save({ pin: { ...pin, failures: failures % 5, retryAt: failures >= 5 ? Date.now() + 60000 : 0 } });
    return failures >= 5 ? "Wait a minute before trying again." : "Incorrect PIN.";
  }
  await save({ pin: { salt, hash, failures: 0, retryAt: 0 }, enabled: !before.enabled });
  return null;
}
