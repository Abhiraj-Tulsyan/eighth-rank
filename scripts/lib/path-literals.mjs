/**
 * Unix-style absolute paths written into Rust code ("/home/…", "/tmp/…").
 *
 * The app runs on Windows, macOS and Linux, and a path built with Path::join
 * is written with "\" on Windows: a test that expects "/home/a/b" passes on
 * Linux and fails on Windows (it happened in 0.4.0's start-up settings test,
 * found only by CI). So every such literal must say why it is fine, with
 * `// path-ok: <reason>` on its line or up to 5 lines above: an input value,
 * a file only Linux reads, text being searched. An expected value built from
 * a joined path is never fine: build it with Path::join as the code does.
 * A file whose every such path is of one kind (e.g. environment text inside
 * an AppImage) may say so once: `// path-ok-file: <reason>`.
 */
export const PATH_LITERAL =
  /"\/(home|tmp|Users|usr|var|opt|etc|proc|root|mnt|run|srv|Applications|Volumes|private)\//;
export const MARKER = /\/\/\s*path-ok:\s*\S/;
// [ \t]*, not \s*: a reason must be on the marker's own line.
export const FILE_MARKER = /^[ \t]*\/\/!?[ \t]*path-ok-file:[ \t]*\S/m;

/** The lines (1-based) of `text` with an unmarked path literal. */
export function unmarkedPathLiterals(text) {
  if (FILE_MARKER.test(text)) return [];
  const lines = text.split("\n");
  const found = [];
  lines.forEach((line, i) => {
    if (!PATH_LITERAL.test(line)) return;
    if (line.trimStart().startsWith("//")) return; // a comment, not code
    if (lines.slice(Math.max(0, i - 5), i + 1).some((l) => MARKER.test(l))) return;
    found.push({ line: i + 1, text: line.trim() });
  });
  return found;
}
