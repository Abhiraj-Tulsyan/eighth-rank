/**
 * A player's name (Settings → Your name; owner, 2026-12-15): what friends see
 * when they play online. Rust sends it to each friend whose app takes names
 * (src-tauri/src/online/message.rs, "Names") and shows friends' names the same
 * way: `cleanName` is that file's `clean_name`, rule for rule.
 */

/** At most this many characters (Unicode code points), as Rust's MAX_NAME_CHARS. */
export const MAX_NAME_CHARS = 20;

/** Rust's `char::is_whitespace` (Unicode White_Space): a gap between words. */
const SPACE =
  /^[\t\n\v\f\r \u0085\u{00A0}\u{1680}\u{2000}-\u{200A}\u{2028}\u{2029}\u{202F}\u{205F}\u{3000}]$/u;
/**
 * Control characters, and the invisible ones that hide or reorder text:
 * direction marks, embeddings, overrides and isolates, zero-width spaces, a
 * byte order mark, a soft hyphen. The joiners (U+200C, U+200D) stay:
 * Devanagari and emoji need them. A lone surrogate half (a broken paste) goes
 * too: Rust's strings cannot hold one, so it would never reach the friend.
 */
const HIDDEN =
  /^[\p{Cs}\p{Cc}\u{00AD}\u{061C}\u{180E}\u{200B}\u{200E}\u{200F}\u{202A}-\u{202E}\u{2060}-\u{2064}\u{2066}-\u{2069}\u{FEFF}]$/u;

/**
 * A name as both apps show it: hidden characters gone, white space as single
 * spaces, none at either end, at most 20 characters; null when nothing is left.
 */
export function cleanName(raw: string): string | null {
  let name = "";
  let count = 0;
  let gap = false;
  for (const c of raw) {
    if (SPACE.test(c)) {
      gap = count > 0;
      continue;
    }
    if (HIDDEN.test(c)) continue;
    // A space only with the character after it: a name never ends with one.
    if (count + (gap ? 2 : 1) > MAX_NAME_CHARS) break;
    if (gap) {
      name += " ";
      count += 1;
      gap = false;
    }
    name += c;
    count += 1;
  }
  return count > 0 ? name : null;
}
