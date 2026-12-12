/**
 * Chat in an online game (owner, 2026-12-12; docs/online-play.md §7): one
 * line of plain text, at most 100 characters and at most 200 bytes of UTF-8,
 * whichever comes first, and at most one message a second from each player.
 * Rust checks the same rule (`src-tauri/src/online/message.rs`, `chat_ok`):
 *
 * - a **character** is a Unicode scalar value (what Rust's `chars()` counts,
 *   and what `[...text]` gives here); an emoji with a skin tone is two;
 * - **bytes** are UTF-8: one for English letters, two for é, three for most
 *   Indian scripts (Hindi), four for emoji;
 * - not blank, and no control characters (a pasted line break or tab becomes
 *   a space as it is typed).
 *
 * Chat is not part of the game: `log.ts` ignores it, and it is never saved
 * (not in Games, not in the PGN, not in the session file's words).
 */

export const CHAT_MAX_CHARS = 100;
export const CHAT_MAX_BYTES = 200;
/** At most one message a second from each player. */
export const CHAT_GAP_MS = 1000;
/** The most chat lines kept in memory for one room (older ones scroll away). */
export const CHAT_KEEP = 200;

const encoder = new TextEncoder();

/** Control characters (Unicode Cc), as Rust's `char::is_control`. */
const CONTROL = /\p{Cc}/gu;
/** A UTF-16 half of a pair standing alone (it cannot be sent as UTF-8). */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Characters (Unicode scalar values) and UTF-8 bytes of a text. */
export function chatSize(text: string): { chars: number; bytes: number } {
  return { chars: [...text].length, bytes: encoder.encode(text).length };
}

/** Whether a text is within both limits. */
export function chatFits(text: string): boolean {
  const { chars, bytes } = chatSize(text);
  return chars <= CHAT_MAX_CHARS && bytes <= CHAT_MAX_BYTES;
}

/**
 * The room left, as the counter shows it: 100 places, a character taking
 * one, or more when it is long in bytes (each two bytes count one place), so
 * the counter reaches 0 exactly when the message is full by either limit.
 */
export function chatLeft(text: string): number {
  const { chars, bytes } = chatSize(text);
  return CHAT_MAX_CHARS - Math.max(chars, Math.ceil(bytes / 2));
}

/**
 * What the box holds after typing or pasting `text`: control characters
 * become spaces, and the text stops where the next character would not fit
 * (whichever limit comes first).
 */
export function fitChat(text: string): string {
  const clean = text.replace(CONTROL, " ").replace(LONE_SURROGATE, "�");
  if (chatFits(clean)) return clean;
  let out = "";
  let bytes = 0;
  let chars = 0;
  for (const c of clean) {
    const size = encoder.encode(c).length;
    if (chars + 1 > CHAT_MAX_CHARS || bytes + size > CHAT_MAX_BYTES) break;
    out += c;
    bytes += size;
    chars += 1;
  }
  return out;
}

/** The message to send for what was typed (trimmed), or null when there is nothing to send. */
export function chatToSend(text: string): string | null {
  const trimmed = fitChat(text).trim();
  return trimmed === "" ? null : trimmed;
}
