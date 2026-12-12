import { describe, expect, it } from "vitest";
import { isAllowedLink } from "@/lib/links";
import {
  aboutLine,
  characters,
  encodeValue,
  MAX_NEW_ISSUE_URL,
  MAX_TITLE,
  NEW_ISSUE_FORM,
  newIssueUrl,
  wellFormed,
} from "./newIssueUrl";

const ABOUT = { version: "0.6.0", os: "windows", arch: "x86_64" };

/** The form's fields, decoded, in order. */
function fields(url: string): [string, string][] {
  expect(url.startsWith(`${NEW_ISSUE_FORM}&`)).toBe(true);
  return [...new URL(url).searchParams.entries()];
}

describe("the GitHub form filled in by Report an issue", () => {
  it("has the bug form's fields in order: the title, what happened with what the app adds, the version, the system", () => {
    const { url, shortened } = newIssueUrl("  Clock runs on  ", "After the mate (5+3)\nit ran on!", ABOUT);
    expect(shortened).toBe(false);
    expect(fields(url)).toEqual([
      ["template", "bug_report.yml"],
      ["title", "Clock runs on"],
      ["what", "After the mate (5+3)\nit ran on!\n\n8th Rank 0.6.0 · Windows · x86_64"],
      ["version", "0.6.0"],
      ["os", "Windows"],
    ]);
    expect(isAllowedLink(url)).toBe(true);
  });

  it("names each system as the form's list does; without what the app adds, the version is empty and the system Other", () => {
    expect(fields(newIssueUrl("t", "d", { ...ABOUT, os: "macos" }).url).at(-1)).toEqual(["os", "macOS"]);
    expect(fields(newIssueUrl("t", "d", { ...ABOUT, os: "linux" }).url).at(-1)).toEqual(["os", "Linux"]);
    const unknown = fields(newIssueUrl("", "", null).url);
    expect(unknown).toEqual([
      ["template", "bug_report.yml"],
      ["title", ""],
      ["what", ""],
      ["version", ""],
      ["os", "Other"],
    ]);
  });

  it("encodes everything but letters, digits and -._~ (also !'()*, which encodeURIComponent leaves)", () => {
    expect(encodeValue("a-b._~ !'()*&=#?/+%")).toBe("a-b._~%20%21%27%28%29%2A%26%3D%23%3F%2F%2B%25");
    expect(encodeValue("é🙂")).toBe("%C3%A9%F0%9F%99%82");
  });

  it("long text in other scripts is cut, at a whole character, to fit GitHub's limit, and ends with …", () => {
    // Devanagari (3 UTF-8 bytes, 9 characters encoded) and emoji (4 bytes, 12).
    const description = "शतरंज की घड़ी 🙂 ".repeat(150); // 2,400 characters
    const title = "घड़ी🙂".repeat(20); // 100 characters
    const { url, shortened } = newIssueUrl(title, description, ABOUT);
    expect(shortened).toBe(true);
    expect(url.length).toBeLessThanOrEqual(MAX_NEW_ISSUE_URL);
    expect(url.length).toBeGreaterThan(MAX_NEW_ISSUE_URL - 13); // as much as fits
    expect(isAllowedLink(url)).toBe(true);
    const what = fields(url).find(([name]) => name === "what")?.[1] ?? "";
    const [kept = "", line] = what.split("\n\n");
    expect(line).toBe(aboutLine(ABOUT));
    expect(kept.endsWith("…")).toBe(true);
    expect(description.trim().startsWith(kept.slice(0, -1))).toBe(true);
    expect(wellFormed(kept)).toBe(kept); // no half of a surrogate pair
    expect(fields(url).find(([name]) => name === "title")?.[1]).toBe(title);
  });

  it("text that fits exactly is not cut; the title never passes its limit", () => {
    // Each more "a" adds one character to the address.
    const most = 1 + MAX_NEW_ISSUE_URL - newIssueUrl("t", "a", ABOUT).url.length;
    const fits = newIssueUrl("t", "a".repeat(most), ABOUT);
    expect(fits.url.length).toBe(MAX_NEW_ISSUE_URL);
    expect(fits.shortened).toBe(false);
    expect(newIssueUrl("t", "a".repeat(most + 1), ABOUT).shortened).toBe(true);
    const long = newIssueUrl("x".repeat(MAX_TITLE + 50), "d", ABOUT);
    expect(fields(long.url).find(([name]) => name === "title")?.[1]).toBe("x".repeat(MAX_TITLE));
  });

  it("half of a surrogate pair (it cannot be encoded) becomes U+FFFD; characters are code points", () => {
    const broken = `a${String.fromCharCode(0xd83d)}b${String.fromCharCode(0xde42)}`;
    expect(wellFormed(broken)).toBe("a\uFFFDb\uFFFD");
    expect(wellFormed("🙂")).toBe("🙂");
    expect(() => newIssueUrl(broken, broken, ABOUT)).not.toThrow();
    expect(isAllowedLink(newIssueUrl(broken, broken, ABOUT).url)).toBe(true);
    expect(characters("🙂🙂")).toBe(2);
    expect("🙂🙂".length).toBe(4);
  });
});

describe("which new-issue addresses open", () => {
  const filled = (rest: string) => `${NEW_ISSUE_FORM}&${rest}`;
  it("only the form filled in exactly as above, and not too long", () => {
    expect(isAllowedLink(filled("title=a&what=b%20c&version=0.6.0&os=Linux"))).toBe(true);
    for (const refused of [
      filled("title=a&what=b c&version=0.6.0&os=Linux"),
      filled("title=a&what=b&version=0.6.0&os=Linux&labels=bug"),
      filled("title=a&what=b&version=0.6.0"),
      filled("what=b&title=a&version=0.6.0&os=Linux"),
      filled("title=a&what=(b)&version=0.6.0&os=Linux"),
      filled("title=a&what=%2&version=0.6.0&os=Linux"),
      filled("title=a&what=b#x&version=0.6.0&os=Linux"),
      filled(`title=a&what=${"b".repeat(MAX_NEW_ISSUE_URL)}&version=0.6.0&os=Linux`),
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?title=a&body=b",
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/new?template=other.yml&title=a&what=b&version=0.6.0&os=Linux",
      "https://github.com/someone/else/issues/new?template=bug_report.yml&title=a&what=b&version=0.6.0&os=Linux",
    ]) {
      expect(isAllowedLink(refused), refused).toBe(false);
    }
  });
});
