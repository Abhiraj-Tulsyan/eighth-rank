/**
 * Game codes for online play (docs/online-play.md §3): `7KQ2-M9XA-3FDR`.
 *
 * Twelve symbols of Crockford's base32 alphabet, shown in three groups of four:
 * the room (symbols 1–5, the only part the relay sees), the secret (6–11, only
 * the two apps) and a check symbol (12). The Rust side makes the codes
 * (`src-tauri/src/online/code.rs`); the window reads what a person types, so a
 * typing mistake is caught before anything is sent.
 *
 * **The check symbol: Luhn mod 32.** One more symbol of the same alphabet,
 * computed with the Luhn mod N algorithm (N = 32) over the first eleven symbols,
 * each standing for its place in the alphabet (`0` = 0 … `Z` = 31):
 *
 * 1. From the rightmost of the eleven symbols leftwards, multiply the values by
 *    2, 1, 2, 1, … (the rightmost by 2).
 * 2. Write each product in base 32 and add its digits:
 *    `floor(p / 32) + p % 32`.
 * 3. The check value is `(32 − sum % 32) % 32`.
 *
 * A whole code is right when the same sum over all twelve symbols, from the
 * check symbol leftwards with factors 1, 2, 1, 2, …, is a multiple of 32. Every
 * single wrong symbol changes that sum by a non-multiple of 32, so every
 * single-symbol mistake is caught (code.test.ts tries all 12 × 31 of them).
 */

/** Crockford's base32 alphabet: digits, then the letters without I, L, O and U. */
export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const N = ALPHABET.length; // 32
/** Symbols in a code, the check symbol included. */
export const CODE_LENGTH = 12;
/** Symbols naming the room (the part the relay sees). */
export const ROOM_LENGTH = 5;

/** A symbol's value (0–31), or -1 if it is not in the alphabet. */
function symbolValue(symbol: string): number {
  return ALPHABET.indexOf(symbol);
}

/** Step 2 of the algorithm: a product written in base 32, its digits added. */
function digitSum(product: number): number {
  return Math.floor(product / N) + (product % N);
}

/** The Luhn mod 32 sum of `values`, the rightmost multiplied by `firstFactor`. */
function luhnSum(values: readonly number[], firstFactor: 1 | 2): number {
  let factor = firstFactor;
  let sum = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    sum += digitSum(factor * (values[i] ?? 0));
    factor = factor === 2 ? 1 : 2;
  }
  return sum;
}

/** The check symbol for the first eleven symbols of a code (in the alphabet, upper case). */
export function checkSymbol(body: string): string {
  const values = [...body].map(symbolValue);
  if (values.some((v) => v < 0)) throw new Error(`not a code body: ${body}`);
  const check = (N - (luhnSum(values, 2) % N)) % N;
  return ALPHABET[check] as string;
}

/** Whether twelve symbols (in the alphabet, upper case) carry the right check symbol. */
export function hasValidCheck(symbols: string): boolean {
  const values = [...symbols].map(symbolValue);
  if (values.length !== CODE_LENGTH || values.some((v) => v < 0)) return false;
  return luhnSum(values, 1) % N === 0;
}

/**
 * What a person typed, as code symbols: upper case, `I` and `L` read as `1`,
 * `O` as `0`, hyphens and spaces left out (Crockford's rules). Other
 * characters are kept as they are, so the reader can say which one is wrong.
 */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");
}

/** Symbols grouped by four, as codes are shown: `7KQ2-M9XA-3FDR` (also a part of one while typing). */
export function formatCode(symbols: string): string {
  return (symbols.match(/.{1,4}/g) ?? []).join("-");
}

export type CodeReading =
  | { kind: "empty" }
  /** Fewer than twelve symbols so far. */
  | { kind: "incomplete"; symbols: number }
  | { kind: "tooLong" }
  /** A character that is not in the alphabet (such as `U` or `*`). */
  | { kind: "badCharacter"; character: string }
  /** Twelve symbols whose check symbol does not match: a typing mistake. */
  | { kind: "typo" }
  /** A code that can be used: as shown (`7KQ2-M9XA-3FDR`) and its room. */
  | { kind: "ok"; code: string; room: string };

/** Reads a code as typed (see `normalizeCode`). */
export function readCode(input: string): CodeReading {
  const symbols = normalizeCode(input);
  if (symbols === "") return { kind: "empty" };
  const bad = [...symbols].find((s) => symbolValue(s) < 0);
  if (bad !== undefined) return { kind: "badCharacter", character: bad };
  if (symbols.length < CODE_LENGTH) return { kind: "incomplete", symbols: symbols.length };
  if (symbols.length > CODE_LENGTH) return { kind: "tooLong" };
  if (!hasValidCheck(symbols)) return { kind: "typo" };
  return { kind: "ok", code: formatCode(symbols), room: symbols.slice(0, ROOM_LENGTH) };
}

/**
 * A new code from eleven random symbols (the check symbol added). The app's
 * codes come from Rust; this one is for tests and the browser test build.
 */
export function makeCode(random: () => number = Math.random): string {
  let body = "";
  for (let i = 0; i < CODE_LENGTH - 1; i++) body += ALPHABET[Math.floor(random() * N) % N];
  return formatCode(body + checkSymbol(body));
}

/** The code as typed, grouped by four as it is shown on the friend's screen. */
export function shownAsTyped(input: string): string {
  const symbols = normalizeCode(input);
  return symbols.length <= CODE_LENGTH ? formatCode(symbols) : input.toUpperCase();
}
