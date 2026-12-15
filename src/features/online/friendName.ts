/**
 * The friend's name in the online screens (owner, 2026-12-15): the name they
 * chose (Settings → Your name on their computer), which their app sends
 * (0.8.4 and later; Rust: online/message.rs, "Names"); else the words used
 * before names: "Friend", "your friend".
 */

/** The friend in a sentence: "Asha", else "your friend" ("Your friend" to begin one). */
export function friendIn(name: string | null, start = false): string {
  return name ?? (start ? "Your friend" : "your friend");
}

/** The friend's, in a sentence: "Asha's", else "your friend's" ("Your friend's" to begin one). */
export function friendsOf(name: string | null, start = false): string {
  return name ? `${name}'s` : start ? "Your friend's" : "your friend's";
}

/** A short label (by a clock, a chat line): "Asha", else "Friend". */
export function friendLabel(name: string | null): string {
  return name ?? "Friend";
}
