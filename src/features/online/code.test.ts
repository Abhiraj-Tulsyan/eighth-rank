// Game codes (docs/online-play.md §3). Expected check symbols are worked out by hand from the
// Luhn mod 32 algorithm as code.ts describes it, never taken from what the code returns.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ALPHABET,
  CODE_LENGTH,
  checkSymbol,
  formatCode,
  hasValidCheck,
  makeCode,
  normalizeCode,
  readCode,
} from "./code";

/** A code's twelve symbols without hyphens. */
const symbols = (code: string) => code.replaceAll("-", "");

describe("the alphabet", () => {
  it("is Crockford's base32: 32 symbols, digits first, no I, L, O or U", () => {
    expect(ALPHABET).toHaveLength(32);
    expect(ALPHABET).toBe("0123456789ABCDEFGHJKMNPQRSTVWXYZ");
    for (const missing of "ILOU") expect(ALPHABET).not.toContain(missing);
  });
});

describe("the check symbol (Luhn mod 32)", () => {
  it("matches sums worked out by hand", () => {
    // All zeros: the sum is 0, so the check value is 0.
    expect(checkSymbol("00000000000")).toBe("0");
    // The rightmost symbol is doubled: 1 × 2 = 2; (32 − 2) % 32 = 30 = "Y".
    expect(checkSymbol("00000000001")).toBe("Y");
    // Z = 31; 31 × 2 = 62 = 1·32 + 30, digits 1 + 30 = 31; (32 − 31) = 1.
    expect(checkSymbol("0000000000Z")).toBe("1");
    // Second from the right is taken once: 31; check 1.
    expect(checkSymbol("000000000Z0")).toBe("1");
    // 7KQ2M9XA3FD, from the right: D 13×2=26, F 15, 3×2=6, A 10, X 29×2=58→1+26=27, 9,
    // M 20×2=40→1+8=9, 2, Q 23×2=46→1+14=15, K 19, 7×2=14: sum 152; 152 % 32 = 24; 32 − 24 = 8.
    expect(checkSymbol("7KQ2M9XA3FD")).toBe("8");
  });

  it("accepts whole codes whose sum (factors 1, 2, 1… from the check symbol) is a multiple of 32", () => {
    expect(hasValidCheck("000000000000")).toBe(true);
    expect(hasValidCheck("00000000001Y")).toBe(true);
    expect(hasValidCheck("7KQ2M9XA3FD8")).toBe(true); // 8 + 152 = 160 = 5 × 32
    expect(hasValidCheck("7KQ2M9XA3FDR")).toBe(false); // R = 24: 176 is not a multiple of 32
    expect(hasValidCheck("7KQ2M9XA3FD")).toBe(false); // eleven symbols
    expect(hasValidCheck("7KQ2M9XA3FDU")).toBe(false); // U is not a symbol
  });

  it("refuses to make a check symbol for something that is not a code", () => {
    expect(() => checkSymbol("7KQ2M9XA3FU")).toThrow("not a code body");
  });

  it("catches every single wrong symbol, in every place, on many codes (12 × 31 mistakes each)", () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 31 }), { minLength: 11, maxLength: 11 }), (values) => {
        const body = values.map((v) => ALPHABET[v]).join("");
        const code = body + checkSymbol(body);
        expect(hasValidCheck(code)).toBe(true);
        let mistakes = 0;
        for (let place = 0; place < CODE_LENGTH; place++) {
          for (const wrong of ALPHABET) {
            if (wrong === code[place]) continue;
            const typed = code.slice(0, place) + wrong + code.slice(place + 1);
            expect(hasValidCheck(typed), typed).toBe(false);
            expect(readCode(typed).kind).toBe("typo");
            mistakes++;
          }
        }
        expect(mistakes).toBe(12 * 31);
      }),
      { numRuns: 300 },
    );
  });

  it("catches every single mistake on codes at the ends of the alphabet too", () => {
    for (const body of ["00000000000", "ZZZZZZZZZZZ", "0Z0Z0Z0Z0Z0", "Z0Z0Z0Z0Z0Z", "GGGGGGGGGGG"]) {
      const code = body + checkSymbol(body);
      for (let place = 0; place < CODE_LENGTH; place++) {
        for (const wrong of ALPHABET) {
          if (wrong === code[place]) continue;
          expect(hasValidCheck(code.slice(0, place) + wrong + code.slice(place + 1))).toBe(false);
        }
      }
    }
  });
});

describe("the codes Rust made (docs/online-bindings.md, the same fixtures as code.rs's tests)", () => {
  it.each([
    ["0000-0000-0000", true], // room 0, secret 0
    ["ZZZZ-ZZZZ-ZZZB", true], // the largest room and secret
    ["0000-1000-001W", true], // room 1, secret 1
    ["03RJ-0XDW-T5HA", true], // room 123456, secret 987654321
    ["0000-1000-001V", false], // last symbol mistyped
    ["03RJ-0XDW-T5HB", false],
    ["03RJ-0XEW-T5HA", false], // one symbol in the secret mistyped
    ["o3rj 0xdw t5ha", true], // the same as 03RJ-0XDW-T5HA
  ])("%s is %s", (code, valid) => {
    expect(readCode(code).kind).toBe(valid ? "ok" : "typo");
    expect(hasValidCheck(normalizeCode(code))).toBe(valid);
  });

  it("reads the forgiving spelling as the same code", () => {
    expect(readCode("o3rj 0xdw t5ha")).toEqual({ kind: "ok", code: "03RJ-0XDW-T5HA", room: "03RJ0" });
  });

  it("gives the same check symbols as Rust for the valid fixtures", () => {
    expect(checkSymbol("ZZZZZZZZZZZ")).toBe("B");
    expect(checkSymbol("00001000001")).toBe("W");
    expect(checkSymbol("03RJ0XDWT5H")).toBe("A");
  });
});

describe("reading what a person typed", () => {
  it("ignores case, hyphens and spaces, and reads I and L as 1 and O as 0 (Crockford)", () => {
    expect(normalizeCode("7kq2-m9xa-3fd8")).toBe("7KQ2M9XA3FD8");
    expect(normalizeCode(" 7KQ2 M9XA 3FD8 ")).toBe("7KQ2M9XA3FD8");
    expect(normalizeCode("iIlL-oO")).toBe("111100");
    // 1 and 0 typed as I, L and O are the same code.
    const body = "1100000000L";
    const code = `${normalizeCode(body)}${checkSymbol(normalizeCode(body))}`;
    expect(readCode(`IL00-oooo-OOl${code.at(-1)}`)).toEqual({
      kind: "ok",
      code: formatCode(code),
      room: "11000",
    });
  });

  it("gives the code as shown and its room (the first five symbols)", () => {
    expect(readCode("7kq2m9xa3fd8")).toEqual({ kind: "ok", code: "7KQ2-M9XA-3FD8", room: "7KQ2M" });
  });

  it("says what is wrong with anything else", () => {
    expect(readCode("")).toEqual({ kind: "empty" });
    expect(readCode(" - ")).toEqual({ kind: "empty" });
    expect(readCode("7KQ2-M9")).toEqual({ kind: "incomplete", symbols: 6 });
    expect(readCode("7KQ2-M9XA-3FD8-0")).toEqual({ kind: "tooLong" });
    expect(readCode("7KQ2-M9XA-3FDU")).toEqual({ kind: "badCharacter", character: "U" });
    expect(readCode("7KQ*")).toEqual({ kind: "badCharacter", character: "*" });
    expect(readCode("7KQ2-M9XA-3FDR")).toEqual({ kind: "typo" });
  });

  it("groups symbols by four, while typing too", () => {
    expect(formatCode("7KQ2M9XA3FD8")).toBe("7KQ2-M9XA-3FD8");
    expect(formatCode("7KQ2M")).toBe("7KQ2-M");
    expect(formatCode("")).toBe("");
  });
});

describe("making codes (tests and the browser test build)", () => {
  it("makes codes that read as valid, from any random source", () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }), { minLength: 11 }),
        (draws) => {
          let i = 0;
          const code = makeCode(() => draws[i++ % draws.length] ?? 0);
          expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
          expect(hasValidCheck(symbols(code))).toBe(true);
          expect(readCode(code).kind).toBe("ok");
        },
      ),
    );
    expect(readCode(makeCode()).kind).toBe("ok");
  });
});
