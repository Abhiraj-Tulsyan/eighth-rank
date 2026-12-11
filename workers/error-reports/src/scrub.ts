/**
 * Removes personal details from a report's text, a second time (the app has
 * already done it; see src-tauri/src/error_reports.rs): paths in someone's home
 * folder, e-mail addresses and long tokens. A path into the app's sources keeps
 * its part from `src/` (or `src-tauri/`) on. The placeholders are the app's.
 *
 * Every pattern only starts where a match can start (a lookbehind or a fixed
 * first character) and has no nested choices, so even 8,000 characters of
 * crafted text take linear time.
 */

// Characters that end a path in text and stack traces.
const STOP = String.raw`\s"'\x60<>()|`;

/** /home/<user>/…, /Users/<user>/…, /media/<user>/…, /root/… (any case, as macOS allows). */
const UNIX_HOME = new RegExp(
  `(?:/home|/users|/media)/+[^${STOP}/]+(?:/[^${STOP}/]*)*|/root(?![^${STOP}/])(?:/[^${STOP}/]*)*`,
  "gi",
);

/** C:\Users\<user>\… with either slash, doubled backslashes (escaped text) and user names with spaces. */
const WINDOWS_HOME =
  /[a-z]:[\\/]+users[\\/]+[^\\/\r\n"'`<>|:*?()[\];,=+]+(?:[\\/]+[^\\/\r\n"'`<>|:*?()]*)*/gi;

const EMAIL = /(?<![\w.%+-])[\w.%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}/gi;

/**
 * A run of 32 or more base64url or hex characters with both letters and
 * digits: keys, tokens, hashes, UUIDs. Long names (no digits) and file names
 * (`Name-hash.js`) stay; so do addresses and paths, as a run stops at `/` (a
 * whole word of base64 is already replaced by the app).
 */
const TOKEN = /(?<![\w+=-])[\w+=-]{32,}(?![\w+=-])(?!\.(?:[cm]?[jt]sx?|rs|wasm)\b)/g;

/** A home path becomes `src/…` when it leads into sources, otherwise `<path>`. */
function cutPath(path: string): string {
  const unified = path.replace(/[\\/]+/g, "/");
  for (const marker of ["/src-tauri/", "/src/"]) {
    const at = unified.lastIndexOf(marker);
    if (at >= 0) return unified.slice(at + 1);
  }
  return "<path>";
}

export function scrub(text: string): string {
  return text
    .replace(WINDOWS_HOME, cutPath)
    .replace(UNIX_HOME, cutPath)
    .replace(EMAIL, "<e-mail>")
    .replace(TOKEN, (run) => (/\d/.test(run) && /[a-z]/i.test(run) ? "<token>" : run));
}
