import { describe, expect, it } from "vitest";
import { isAllowedLink } from "@/lib/links";
import {
  aboutLine,
  characters,
  encodeValue,
  FEATURE_REQUEST_FORM,
  MAX_NEW_ISSUE_URL,
  MAX_TITLE,
  NEW_ISSUE_FORM,
  newIssueUrl,
  wellFormed,
} from "./newIssueUrl";

const ABOUT = { version: "0.6.0", os: "windows", arch: "x86_64" };

/** The form's fields, decoded, in order. */
function fields(url: string, form = NEW_ISSUE_FORM): [string, string][] {
  expect(url.startsWith(`${form}&`)).toBe(true);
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

describe("the GitHub form filled in by Request a feature", () => {
  it("is the feature-request form: the idea as the title and as Your idea, what it would help to do with what the app adds", () => {
    const { url, shortened } = newIssueUrl(
      "  Endgames on the clock ",
      "I lose won endgames (5+3)\nwhen time runs low!",
      ABOUT,
      "feature",
    );
    expect(shortened).toBe(false);
    expect(fields(url, FEATURE_REQUEST_FORM)).toEqual([
      ["template", "feature_request.yml"],
      ["title", "Endgames on the clock"],
      ["problem", "I lose won endgames (5+3)\nwhen time runs low!\n\n8th Rank 0.6.0 · Windows · x86_64"],
      ["idea", "Endgames on the clock"],
    ]);
    expect(isAllowedLink(url)).toBe(true);
    // Without what the app adds: only the words.
    expect(fields(newIssueUrl("", "", null, "feature").url, FEATURE_REQUEST_FORM)).toEqual([
      ["template", "feature_request.yml"],
      ["title", ""],
      ["problem", ""],
      ["idea", ""],
    ]);
    // The default is Report an issue's form.
    expect(newIssueUrl("t", "d", ABOUT).url).toBe(newIssueUrl("t", "d", ABOUT, "issue").url);
  });

  it("long text in other scripts is cut to fit, at a whole character, with …; the idea is never cut", () => {
    const description = "शतरंज की घड़ी 🙂 ".repeat(150);
    const title = "घड़ी🙂".repeat(20); // 100 characters, in the address twice
    const { url, shortened } = newIssueUrl(title, description, ABOUT, "feature");
    expect(shortened).toBe(true);
    expect(url.length).toBeLessThanOrEqual(MAX_NEW_ISSUE_URL);
    expect(url.length).toBeGreaterThan(MAX_NEW_ISSUE_URL - 13);
    expect(isAllowedLink(url)).toBe(true);
    const all = Object.fromEntries(fields(url, FEATURE_REQUEST_FORM));
    expect([all.title, all.idea]).toEqual([title, title]);
    const [kept = "", line] = (all.problem ?? "").split("\n\n");
    expect(line).toBe(aboutLine(ABOUT));
    expect(kept.endsWith("…")).toBe(true);
    expect(description.trim().startsWith(kept.slice(0, -1))).toBe(true);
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

  it("the feature form only filled in as Request a feature fills it, and not too long", () => {
    const feature = (rest: string) => `${FEATURE_REQUEST_FORM}&${rest}`;
    expect(isAllowedLink(feature("title=a&problem=b%20c&idea=a"))).toBe(true);
    for (const refused of [
      feature("title=a&problem=b c&idea=a"),
      feature("title=a&problem=b&idea=a&labels=bug"),
      feature("title=a&problem=b&idea=a&alternatives=c"),
      feature("title=a&problem=b"),
      feature("title=a&idea=a&problem=b"),
      feature("title=a&problem=(b)&idea=a"),
      feature("title=a&problem=b#x&idea=a"),
      feature("title=a&what=b&version=0.6.0&os=Linux"),
      feature(`title=a&problem=${"b".repeat(MAX_NEW_ISSUE_URL)}&idea=a`),
      `${NEW_ISSUE_FORM}&title=a&problem=b&idea=a`,
      "https://github.com/someone/else/issues/new?template=feature_request.yml&title=a&problem=b&idea=a",
    ]) {
      expect(isAllowedLink(refused), refused).toBe(false);
    }
  });
});
