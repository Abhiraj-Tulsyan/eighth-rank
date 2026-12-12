/**
 * A person's words as plain text in a public issue (plain.ts). What counts as
 * Markdown syntax is CommonMark 0.31's: an escaped ASCII punctuation character
 * is an ordinary character (2.4), so a text whose every punctuation character
 * is escaped, with no indented line, has no syntax left in it. What GitHub
 * links after rendering (mentions, references, addresses) is broken with a
 * zero-width joiner.
 */

import { describe, expect, test } from "vitest";
import { linksNothing, shownText } from "../test/plainText";
import { breakLinks, plainMarkdown, plainTitle } from "./plain";

const ZWJ = "\u200D";
const NBSP = "\u00A0";

describe("plain text", () => {
  test("ordinary words stay as they are; punctuation is escaped, and shown as written", () => {
    const text = "After the mate, the clock kept running (5+3). Why?";
    const markdown = plainMarkdown(text);
    expect(markdown).toBe("After the mate\\, the clock kept running \\(5\\+3\\)\\. Why\\?");
    expect(shownText(markdown)).toBe(text);
  });

  test.each([
    ["a picture", "![cat](https://example.com/cat.png)"],
    ["a reference-style picture", "![cat][1]\n\n[1]: https://example.com/cat.png"],
    ["a picture in HTML", '<img src="https://example.com/cat.png" width=900>'],
    ["a picture as an entity-encoded tag", "&lt;img src=x&gt; &#60;img&#62;"],
    ["a link", "[free prize](https://example.com/win)"],
    ["an autolink", "<https://example.com/win>"],
    ["a bare address", "see https://example.com/win and www.example.com and ftp://x.example"],
    ["an uploaded video", "https://github.com/user-attachments/assets/2f7c6e5a-0000-4000-8000-000000000000"],
    ["raw HTML", "<b>bold</b><script>alert(1)</script><details open><summary>x</summary></details>"],
    ["an HTML comment", "<!-- hidden --> text"],
    ["a mention and a team", "thanks @octocat and @github/security"],
    ["an entity mention", "&#64;octocat &#x40;octocat &commat;octocat"],
    ["issue references", "like #12, GH-34, gh-5 and octo/repo#56"],
    ["an entity reference", "&#35;12"],
    ["a task list", "- [ ] one\n- [x] two\n* three\n+ four\n1. five\n2) six"],
    ["a heading and a quote", "# Big\n## Bigger\n> quoted\n> [!WARNING]\n> careful"],
    ["setext headings and rules", "Title\n=====\nOther\n-----\n***\n___"],
    ["a table", "| a | b |\n|---|---|\n| 1 | 2 |"],
    ["fences", "```js\nalert(1)\n```\n~~~\nx\n~~~"],
    ["inline code and emphasis", "`code` *em* _em_ **strong** ~~gone~~ ==mark=="],
    ["math", "$x^2$ and $$\\int x$$ and $`y`$"],
    ["a footnote", "text[^1]\n\n[^1]: https://example.com"],
    ["an indented code block", "    indented four\n\tand a tab"],
    ["a hard break", "line with a backslash\\\nnext"],
    ["a colour", "`#ff0000`"],
  ])("%s is shown as written, as text only", (_, text) => {
    const markdown = plainMarkdown(text);
    const shown = shownText(markdown);
    linksNothing(shown);
    // Only zero-width joiners and no-break spaces (for indentation) were added.
    expect(shown.replaceAll(ZWJ, "").replaceAll(NBSP, " ")).toBe(
      text
        .split("\n")
        .map((l) => l.replace(/\t/g, "    ").trimEnd())
        .join("\n"),
    );
  });

  test("indentation is kept as no-break spaces; line breaks and blank lines stay", () => {
    expect(plainMarkdown("first\n  second\n\tthird\r\n\r\n\n\nlast  ")).toBe(
      `first\n${NBSP.repeat(2)}second\n${NBSP.repeat(4)}third\n\n\n\nlast`,
    );
    expect(plainMarkdown("\n\n  \nonly\n \n")).toBe("only");
  });

  test("links break inside the scheme and after www, in any case", () => {
    expect(breakLinks("HTTPS://x.example WWW.x.example")).toBe(`HTTPS:${ZWJ}//x.example WWW${ZWJ}.x.example`);
    expect(breakLinks("a: b // c")).toBe("a: b // c");
  });

  test("a title keeps its words: no mention, reference or link, on one line", () => {
    expect(plainTitle("  Crash   when @octocat opens #12 from https://x.example  ")).toBe(
      `Crash when @${ZWJ}octocat opens #${ZWJ}12 from https:${ZWJ}//x.example`,
    );
  });

  test("the largest description is handled at once (linear patterns)", () => {
    const text = "@a#1://www.<![](".repeat(125); // 2,000 characters of syntax
    const started = performance.now();
    const shown = shownText(plainMarkdown(text));
    expect(performance.now() - started).toBeLessThan(200);
    linksNothing(shown);
  });
});
