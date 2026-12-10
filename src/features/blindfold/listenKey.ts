/**
 * The key that starts listening in blindfold mode: I by default, any other
 * key the player chooses in Settings, except the keys the app already uses.
 */

/** Keys the app uses (or that typing and buttons need), never offered for listening. */
export const RESERVED_KEYS: ReadonlySet<string> = new Set([
  "ArrowLeft", // step through the moves (Play, Analysis)
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "Escape", // close an engine line; stop listening
  "Enter", // send a typed move
  "Tab", // move between controls
  " ", // typing, and pressing buttons
  "Backspace",
  "Delete",
  "PageUp",
  "PageDown",
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
  "Fn",
  "Dead",
  "Unidentified",
]);

export const DEFAULT_LISTEN_KEY = "i";

/** A key as stored: single characters in lower case ("I" and "i" are one key). */
export function normaliseKey(key: string): string {
  return key.length === 1 ? key.toLowerCase() : key;
}

export function isAllowedListenKey(key: string): boolean {
  return key.length > 0 && !RESERVED_KEYS.has(key) && normaliseKey(key) === key;
}

/** How a key is shown: "I", "F2", "`". */
export function keyLabel(key: string): string {
  return key.length === 1 ? key.toUpperCase() : key;
}

/**
 * Whether a typed move or command can begin with this key. In the move box,
 * such a key types; any other listening key (I, J, M, V, Y, Z, F2…) starts
 * listening there too, while the box is empty.
 */
export function canStartPhrase(key: string): boolean {
  return /^[a-hklnopqrstuwx0-9]$/.test(normaliseKey(key));
}

/** Whether this key press should start listening. */
export function startsListening(
  e: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat">,
  listenKey: string,
  where: "page" | "empty-move-box" | "other-field",
): boolean {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
  if (normaliseKey(e.key) !== listenKey) return false;
  if (where === "page") return true;
  if (where === "empty-move-box") return !canStartPhrase(listenKey);
  return false;
}
