/**
 * How GitHub shows a person's words in an issue (src/plain.ts), checked
 * without a Markdown renderer: CommonMark 0.31 (2.4) makes an escaped ASCII
 * punctuation character an ordinary character, so a text whose every
 * punctuation character is escaped, with no indented line, has no syntax.
 */

import { expect } from "vitest";

/** CommonMark 0.31, 2.1. */
const isPunctuation = (c: string) => /^[!-/:-@[-`{-~]$/.test(c);

/**
 * What GitHub shows for `markdown`, if it is only escaped punctuation and
 * other characters; throws at the first character that would be syntax.
 */
export function shownText(markdown: string): string {
  let shown = "";
  for (let i = 0; i < markdown.length; i++) {
    const c = markdown[i] ?? "";
    if (c === "\\") {
      const next = markdown[i + 1] ?? "";
      if (!isPunctuation(next)) throw new Error(`a lone backslash at ${i}: ${markdown}`);
      shown += next;
      i++;
    } else if (isPunctuation(c)) {
      throw new Error(`unescaped ${JSON.stringify(c)} at ${i}: ${markdown}`);
    } else {
      shown += c;
    }
  }
  for (const line of markdown.split("\n")) {
    // An indented line would be a code block, which shows the backslashes.
    if (/^[ \t]/.test(line)) throw new Error(`an indented line: ${JSON.stringify(line)}`);
  }
  return shown;
}

/** Nothing GitHub would link after rendering: mentions, references, addresses. */
export function linksNothing(shown: string): void {
  expect(shown).not.toMatch(/@[a-z0-9]/i); // @someone, @org/team, a@b.org
  expect(shown).not.toMatch(/#\d/); // #12, owner/repo#12
  expect(shown).not.toMatch(/\bGH-\d/i);
  expect(shown).not.toMatch(/:\/\//); // https://, ftp://
  expect(shown).not.toMatch(/www\./i);
}
