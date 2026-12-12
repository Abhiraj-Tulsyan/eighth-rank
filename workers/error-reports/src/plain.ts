/**
 * A person's own words in a public issue that the relay's bot posts
 * (docs/error-reports.md, "Report an issue"): shown as written, but as plain
 * text only. Nothing in them may ping anyone, link an issue, show a picture,
 * make a link, run HTML or change the page around them.
 *
 * - `@name`, `#123` and `GH-123` get a zero-width joiner (issue.ts `neutralise`):
 *   GitHub finds mentions and references in the text after rendering, so an
 *   escape alone would not stop them.
 * - `://` and `www.` get one too, so no address becomes a link (GitHub's
 *   autolinks, and its pictures and videos for bare `user-attachments` links).
 * - Every ASCII punctuation character is escaped with a backslash (CommonMark
 *   0.31, 2.4: "Any ASCII punctuation character may be backslash-escaped", and
 *   is then an ordinary character): no `![picture](…)`, `[link](…)`,
 *   `[ref]: …`, `<img>`, `<b>`, `&#64;` entities, `$math$`, tables, lists,
 *   task lists, headings, quotes, fences or emphasis.
 * - Indentation becomes no-break spaces, so no line turns into a code block
 *   (which would show the backslashes).
 */

import { neutralise } from "./issue";

const ZWJ = "\u200D";
const NBSP = "\u00A0";

/** `https://…` and `www.…` with a zero-width joiner inside: no link. */
export function breakLinks(text: string): string {
  return text.replace(/:(?=\/\/)/g, `:${ZWJ}`).replace(/(www)\./gi, `$1${ZWJ}.`);
}

/** CommonMark 0.31, 2.1: an "ASCII punctuation character". */
const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/g;

/** Leading spaces and tabs as no-break spaces (a tab as four). */
function keepIndent(line: string): string {
  const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
  return NBSP.repeat(indent.replace(/\t/g, "    ").length) + line.slice(indent.length);
}

/** One line of a title, safe as a GitHub issue's title: no mention, reference or link. */
export function plainTitle(text: string): string {
  return breakLinks(neutralise(text.replace(/\s+/g, " ").trim()));
}

/** `text` as Markdown that GitHub shows as exactly that text, and nothing more. */
export function plainMarkdown(text: string): string {
  return breakLinks(neutralise(text))
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line.trim() === "" ? "" : keepIndent(line.trimEnd())))
    .join("\n")
    .replace(ASCII_PUNCTUATION, (c) => `\\${c}`)
    .replace(/^\n+|\n+$/g, "");
}
