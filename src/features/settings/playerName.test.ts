import { describe, expect, it } from "vitest";
import { cleanName, MAX_NAME_CHARS } from "./playerName";

describe("cleanName: the rule Rust's clean_name follows (src-tauri/src/online/message.rs)", () => {
  // The same cases as that file's test, character for character.
  it.each([
    ["Asha", "Asha"],
    ["  Asha   Rao  ", "Asha Rao"],
    ["Asha\tRao\n", "Asha Rao"],
    ["अभिराज", "अभिराज"],
    // Devanagari keeps its joiners; emoji sequences too.
    ["क्\u{200D}ष", "क्\u{200D}ष"],
    ["👩\u{200D}💻 Asha", "👩\u{200D}💻 Asha"],
    // Text that hides or reorders itself loses those characters.
    ["Asha\u{202E}ahsA", "AshaahsA"],
    ["\u{2066}Asha\u{2069}", "Asha"],
    ["A\u{200B}sha\u{FEFF}", "Asha"],
    ["Asha\u0007", "Asha"],
    // At most 20 characters, never ending with a space.
    ["abcdefghijklmnopqrstuvwxyz", "abcdefghijklmnopqrst"],
    ["abcdefghijklmnopqrs tuv", "abcdefghijklmnopqrs"],
    ["abcdefghijklmnopqr stuv", "abcdefghijklmnopqr s"],
    ["😀".repeat(25), "😀".repeat(20)],
    ["", null],
    ["   ", null],
    ["\u{202E}\u{200B}", null],
  ])("%j → %j", (raw, shown) => {
    expect(cleanName(raw)).toBe(shown);
  });

  it("a lone surrogate half (a broken paste; Rust's strings cannot hold one) is dropped", () => {
    expect(cleanName("Asha\uD83D")).toBe("Asha");
    expect(cleanName("\uDE00Asha")).toBe("Asha");
  });

  it("counts characters, not UTF-16 units: 20 emoji fit", () => {
    expect(MAX_NAME_CHARS).toBe(20);
    expect([...(cleanName("😀".repeat(20)) ?? "")]).toHaveLength(20);
  });
});
