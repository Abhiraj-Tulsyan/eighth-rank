/**
 * Game codes as the tests need them (docs/online-bindings.md, "Codes"): 12
 * symbols of Crockford's base32, the last one a Luhn mod 32 check, so that a
 * test can make a code that passes the typing check but has the wrong secret.
 */
export const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** The symbols' values, or null if a character is not a symbol (I and L read as 1, O as 0). */
export function codeValues(code) {
  const values = [];
  for (const c of code.replace(/[-\s]/g, "").toUpperCase()) {
    const v = ALPHABET.indexOf(c === "I" || c === "L" ? "1" : c === "O" ? "0" : c);
    if (v < 0) return null;
    values.push(v);
  }
  return values;
}

/** True when the values end with a correct check symbol (Luhn mod 32). */
export function luhn32Valid(values) {
  let factor = 1;
  let sum = 0;
  for (let i = values.length - 1; i >= 0; i--) {
    const p = factor * values[i];
    sum += Math.floor(p / 32) + (p % 32);
    factor = factor === 2 ? 1 : 2;
  }
  return sum % 32 === 0;
}

/** Whether `code` is 12 symbols with a correct check symbol. */
export function codeValid(code) {
  const values = codeValues(code);
  return values !== null && values.length === 12 && luhn32Valid(values);
}

/** Shown as the app shows it: three groups of four. */
export function formatCode(values) {
  const s = values.map((v) => ALPHABET[v]).join("");
  return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
}

/**
 * A code for the same room as `code` (symbols 1–5) with another secret
 * (symbol 6 changed) and the right check symbol: it passes the typing check,
 * reaches the creator, and fails the key exchange, as a wrong code does.
 */
export function wrongCodeFor(code) {
  const values = codeValues(code);
  if (values?.length !== 12) throw new Error(`not a game code: ${code}`);
  values[5] = (values[5] + 1) % 32;
  for (let check = 0; check < 32; check++) {
    values[11] = check;
    if (luhn32Valid(values)) return formatCode(values);
  }
  throw new Error("no check symbol fits"); // cannot happen: Luhn mod 32 always has one
}
