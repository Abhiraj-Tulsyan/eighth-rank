// The chat's limits in the window (owner, 2026-12-12): 100 characters or 200 bytes of UTF-8,
// whichever comes first, one line, not blank. The expected values are the owner's limits and
// the UTF-8 sizes of the characters (1 byte for ASCII, 2 for é, 3 for Devanagari, 4 for emoji);
// Rust's tests (message.rs) check the same examples on its side.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { CHAT_MAX_BYTES, CHAT_MAX_CHARS, chatFits, chatLeft, chatSize, chatToSend, fitChat } from "./chat";

const KA = "क"; // U+0915 DEVANAGARI LETTER KA: three bytes of UTF-8
const WAVE = "👋"; // U+1F44B: four bytes, one character (two UTF-16 units)

describe("the size of a message", () => {
  it("counts characters as Unicode scalar values and bytes as UTF-8", () => {
    expect(chatSize("gg")).toEqual({ chars: 2, bytes: 2 });
    expect(chatSize("é")).toEqual({ chars: 1, bytes: 2 });
    expect(chatSize(KA)).toEqual({ chars: 1, bytes: 3 });
    expect(chatSize(WAVE)).toEqual({ chars: 1, bytes: 4 });
    // A family is five scalar values (three people, two joiners), as Rust counts it.
    expect(chatSize("👨‍👩‍👧")).toEqual({ chars: 5, bytes: 18 });
  });

  it("fits 100 ASCII characters, not 101", () => {
    expect(chatFits("a".repeat(100))).toBe(true);
    expect(chatFits("a".repeat(101))).toBe(false);
  });

  it("fits 66 Hindi characters (198 bytes), not 67 (201 bytes, though under 100 characters)", () => {
    expect(chatSize(KA.repeat(66))).toEqual({ chars: 66, bytes: 198 });
    expect(chatFits(KA.repeat(66))).toBe(true);
    expect(chatSize(KA.repeat(67))).toEqual({ chars: 67, bytes: 201 });
    expect(chatFits(KA.repeat(67))).toBe(false);
  });

  it("fits 50 emoji (200 bytes), not 51; and 101 characters within 200 bytes do not fit", () => {
    expect(chatFits(WAVE.repeat(50))).toBe(true);
    expect(chatFits(WAVE.repeat(51))).toBe(false);
    const text = `${"a".repeat(99)}éé`;
    expect(chatSize(text)).toEqual({ chars: 101, bytes: 103 });
    expect(chatFits(text)).toBe(false);
  });
});

describe("the counter", () => {
  it("shows the room left: 100 when empty, 0 when full by either limit", () => {
    expect(chatLeft("")).toBe(100);
    expect(chatLeft("gg")).toBe(98);
    expect(chatLeft("a".repeat(100))).toBe(0);
    // Each two bytes take a place: é one, a Hindi letter one and a half, an emoji two.
    expect(chatLeft("é")).toBe(99);
    expect(chatLeft(KA.repeat(2))).toBe(97);
    expect(chatLeft(WAVE)).toBe(98);
    expect(chatLeft(WAVE.repeat(50))).toBe(0);
    // 66 Hindi letters, 198 bytes: one place left, which an ASCII letter still fits.
    expect(chatLeft(KA.repeat(66))).toBe(1);
    expect(chatFits(`${KA.repeat(66)}!`)).toBe(true);
    expect(chatLeft(`${KA.repeat(66)}!`)).toBe(0);
  });
});

describe("what the box takes", () => {
  it("stops at whichever limit comes first", () => {
    expect(fitChat("a".repeat(150))).toBe("a".repeat(100));
    expect(fitChat(KA.repeat(80))).toBe(KA.repeat(66));
    expect(fitChat(WAVE.repeat(60))).toBe(WAVE.repeat(50));
    // An emoji never splits in half.
    expect(fitChat(`${"a".repeat(98)}${WAVE}`)).toBe(`${"a".repeat(98)}${WAVE}`);
    expect(fitChat(`${"a".repeat(197)}${WAVE}`)).toBe("a".repeat(100));
    expect(fitChat(`${"a".repeat(97)}${WAVE}${WAVE}`)).toBe(`${"a".repeat(97)}${WAVE}${WAVE}`);
  });

  it("makes a pasted line break, tab or other control character a space", () => {
    expect(fitChat("two\nlines")).toBe("two lines");
    expect(fitChat("a\tb\r\nc\u0000d\u0085e")).toBe("a b  c d e");
  });

  it("replaces half an emoji standing alone, which UTF-8 cannot carry", () => {
    expect(fitChat("a\uD83Db")).toBe("a�b");
    expect(fitChat("\uDC4B")).toBe("�");
    expect(fitChat(WAVE)).toBe(WAVE);
  });

  it("sends the text trimmed, and nothing for a blank box", () => {
    expect(chatToSend("  gg  ")).toBe("gg");
    expect(chatToSend("")).toBeNull();
    expect(chatToSend(" \t\n ")).toBeNull();
    expect(chatToSend("<b>bold</b>")).toBe("<b>bold</b>");
  });

  it("whatever is typed or pasted, what goes fits both limits, is one line and not blank (as Rust requires)", () => {
    fc.assert(
      fc.property(fc.string({ unit: "binary", maxLength: 300 }), (typed) => {
        const boxed = fitChat(typed);
        expect(chatFits(boxed)).toBe(true);
        expect(fitChat(boxed)).toBe(boxed);
        expect(chatLeft(boxed)).toBeGreaterThanOrEqual(0);
        const sent = chatToSend(typed);
        if (sent === null) return;
        const { chars, bytes } = chatSize(sent);
        expect(chars).toBeLessThanOrEqual(CHAT_MAX_CHARS);
        expect(bytes).toBeLessThanOrEqual(CHAT_MAX_BYTES);
        expect(sent.trim()).not.toBe("");
        expect(/\p{Cc}/u.test(sent)).toBe(false);
        // UTF-8 round trip: what Rust reads is what was typed.
        expect(new TextDecoder().decode(new TextEncoder().encode(sent))).toBe(sent);
      }),
      { numRuns: 500 },
    );
  });
});
