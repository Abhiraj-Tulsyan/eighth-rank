/**
 * The contract's pure parts (docs/online-relay-protocol.md): sizes, headers,
 * control messages, integers, base64url, close codes. Expected values come from
 * the contract and RFC 4648, not from the code.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vitest";
import {
  attemptOf,
  CLOSE_CODES,
  CONTROL_MAX,
  concat,
  fromBase64url,
  handshakeAttempt,
  hasHeader,
  isVoiceType,
  nextUtcMidnight,
  ROOM_PATTERN,
  readableUntil,
  readControl,
  readSealed,
  readU64,
  SUBPROTOCOL,
  servesVersion,
  subprotocolOf,
  toBase64url,
  u64,
  VOICE_CONTROL_MAX,
  VOICE_TYPES,
} from "./protocol";

const bytes = (...values: number[]) => new Uint8Array(values);
/** ASCII text as bytes (built in this realm, as the relay builds its own). */
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

describe("control messages: JSON objects with a string type, at most 256 bytes", () => {
  test.each([
    ['{"type":"start"}', "start"],
    ['{"type":"resume","ticket":"x","floor":"y","extra":1}', "resume"],
    ['  {"type":""}  ', ""],
  ])("%s is read", (text, type) => {
    expect(readControl(text)?.type).toBe(type);
  });

  test.each([
    ["not JSON", "start"],
    ["an array", "[1]"],
    ["null", "null"],
    ["a number", "5"],
    ["a string", '"start"'],
    ["no type", '{"kind":"start"}'],
    ["a type that is not a string", '{"type":1}'],
    ["a truncated object", '{"type":"start"'],
  ])("%s is refused", (_, text) => {
    expect(readControl(text)).toBeNull();
  });

  test("256 bytes are allowed, 257 are not, counting UTF-8 bytes rather than characters", () => {
    const sized = (n: number, char = "a") => {
      const base = '{"type":"x","p":""}';
      return `${base.slice(0, -2)}${char.repeat(n - base.length)}"}`;
    };
    expect(Buffer.byteLength(sized(CONTROL_MAX), "utf8")).toBe(256);
    expect(readControl(sized(CONTROL_MAX))).not.toBeNull();
    expect(readControl(sized(CONTROL_MAX + 1))).toBeNull();
    // 80 euro signs are 80 characters but 240 bytes: with the rest, over 256.
    const euros = `{"type":"x","p":"${"€".repeat(80)}"}`;
    expect(euros.length).toBeLessThan(CONTROL_MAX);
    expect(Buffer.byteLength(euros, "utf8")).toBeGreaterThan(CONTROL_MAX);
    expect(readControl(euros)).toBeNull();
  });
});

describe("voice messages (§11): the five voice types may be up to 4,096 bytes", () => {
  const sized = (type: string, n: number, char = "a") => {
    const base = `{"type":"${type}","sdp":""}`;
    return `${base.slice(0, -2)}${char.repeat(n - base.length)}"}`;
  };

  test("the types", () => {
    expect(VOICE_TYPES).toEqual([
      "voice-check",
      "voice-open",
      "voice-answer",
      "voice-replace",
      "voice-close",
    ]);
    expect(VOICE_CONTROL_MAX).toBe(4096);
    for (const type of VOICE_TYPES) expect(isVoiceType(type)).toBe(true);
    for (const type of ["voice-ready", "voice-offer", "voice", "start", ""])
      expect(isVoiceType(type)).toBe(false);
  });

  test.each(VOICE_TYPES)("%s: 4,096 bytes are read, 4,097 are not (UTF-8 bytes)", (type) => {
    expect(Buffer.byteLength(sized(type, 4096), "utf8")).toBe(4096);
    expect(readControl(sized(type, 4096))?.type).toBe(type);
    expect(readControl(sized(type, 4097))).toBeNull();
    // Two-byte characters: under 4,096 characters, over 4,096 bytes.
    const wide = `{"type":"${type}","sdp":"${"é".repeat(2100)}"}`;
    expect(wide.length).toBeLessThan(VOICE_CONTROL_MAX);
    expect(readControl(wide)).toBeNull();
  });

  test("any other type over 256 bytes is still refused, even one that starts with voice-", () => {
    expect(readControl(sized("voice-ready", 257))).toBeNull();
    expect(readControl(sized("start", 257))).toBeNull();
    expect(readControl(sized("voice-check", 257))?.type).toBe("voice-check");
  });
});

describe("a huge text (the runtime takes up to 32 MiB): refused by its length, before it is encoded or parsed", () => {
  test("8 MiB of text is refused without encoding or parsing it", () => {
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const parse = vi.spyOn(JSON, "parse");
    try {
      const huge = `{"type":"voice-open","sdp":"${"a".repeat(8 * 1024 * 1024)}"}`;
      expect(readControl(huge)).toBeNull();
      expect(encode).not.toHaveBeenCalled();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
      parse.mockRestore();
    }
  });

  test("4,097 characters are over the limit whatever they are; 4,096 one-byte characters are read", () => {
    const sized = (n: number) => `{"type":"voice-open","sdp":"${"a".repeat(n - 30)}"}`;
    expect(sized(4096)).toHaveLength(4096);
    expect(readControl(sized(4096))?.type).toBe("voice-open");
    expect(readControl(sized(4097))).toBeNull();
  });
});

describe("frame headers (§3)", () => {
  const handshake = (length: number, head = [2, 1, 0, 1]) => {
    const b = new Uint8Array(length);
    b.set(head.slice(0, length));
    return b;
  };

  test("a handshake frame is 5 to 64 bytes: version 2, kind 1, its sender, and its join attempt (1 to 3)", () => {
    expect(handshakeAttempt(handshake(4), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(5), "creator")).toBe(1);
    expect(handshakeAttempt(handshake(64), "creator")).toBe(1);
    expect(handshakeAttempt(handshake(65), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(37, [2, 1, 1, 2]), "joiner")).toBe(2);
    expect(handshakeAttempt(handshake(37, [2, 1, 1, 3]), "joiner")).toBe(3);
    expect(handshakeAttempt(handshake(37, [2, 1, 1, 1]), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(37, [3, 1, 0, 1]), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(37, [2, 2, 0, 1]), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(37, [2, 1, 0, 0]), "creator")).toBeNull();
    expect(handshakeAttempt(handshake(37, [2, 1, 0, 4]), "creator")).toBeNull();
  });

  test("each room reads frames of its own protocol only: 1 (0.6.0) or 2", () => {
    const v1 = handshake(37, [1, 1, 0, 1]);
    expect(handshakeAttempt(v1, "creator")).toBeNull();
    expect(handshakeAttempt(v1, "creator", 1)).toBe(1);
    expect(handshakeAttempt(handshake(37), "creator", 1)).toBeNull();
    const frame = new Uint8Array(296);
    frame.set([1, 2, 0, 0, 0, 0, 0, 1]);
    expect(readSealed(frame, "creator")).toBeNull();
    expect(readSealed(frame, "creator", 1)).toMatchObject({ game: 1, seq: 0 });
    frame[0] = 2;
    expect(readSealed(frame, "creator", 1)).toBeNull();
    expect(readSealed(frame, "creator")).toMatchObject({ game: 1, seq: 0 });
    expect(hasHeader(bytes(1, 2, 1, 0), 2, "joiner", 1)).toBe(true);
    expect(hasHeader(bytes(1, 2, 1, 0), 2, "joiner")).toBe(false);
  });

  test("protocol 2 always; protocol 1 until PROTOCOL_1_UNTIL (none: still; not a time: passed)", () => {
    const at = Date.parse("2026-12-20T12:00:00Z");
    expect(servesVersion(2, undefined, at)).toBe(true);
    expect(servesVersion(2, "2000-01-01T00:00:00Z", at)).toBe(true);
    expect(servesVersion(1, undefined, at)).toBe(true);
    expect(servesVersion(1, "", at)).toBe(true);
    expect(servesVersion(1, "2026-12-20T12:00:00Z", at - 1)).toBe(true);
    expect(servesVersion(1, "2026-12-20T12:00:00Z", at)).toBe(false);
    expect(servesVersion(1, "not a time", at)).toBe(false);
    expect(readableUntil("not a time")).toBe(false);
    expect(readableUntil("2026-12-20T12:00:00Z")).toBe(true);
    expect(readableUntil(undefined)).toBe(true);
    for (const v of [0, 3, 10]) expect(servesVersion(v, undefined, at)).toBe(false);
    expect(subprotocolOf(1)).toBe("eighth-rank.1");
    expect(SUBPROTOCOL).toBe("eighth-rank.2");
  });

  test("a control message names its attempt as a whole number", () => {
    expect(attemptOf({ type: "start", attempt: 2 })).toBe(2);
    expect(attemptOf({ type: "start" })).toBeNull();
    expect(attemptOf({ type: "start", attempt: "2" })).toBeNull();
    expect(attemptOf({ type: "start", attempt: 1.5 })).toBeNull();
    expect(attemptOf(null)).toBeNull();
  });

  test("hasHeader checks all four bytes", () => {
    expect(hasHeader(bytes(2, 2, 1, 0), 2, "joiner")).toBe(true);
    expect(hasHeader(bytes(2, 2, 1, 0, 9), 2, "joiner")).toBe(true);
    expect(hasHeader(bytes(2, 2, 1), 2, "joiner")).toBe(false);
  });

  test("a sealed frame is 296 bytes, or 320 with its receipt; game and sequence are big-endian", () => {
    const frame = new Uint8Array(296);
    frame.set([2, 2, 0, 0, 0x01, 0x02, 0x03, 0x04, 0, 0, 0, 0, 0, 0, 0x01, 0x02]);
    expect(readSealed(frame, "creator")).toMatchObject({ game: 0x01020304, seq: 0x0102, receipt: null });
    const resend = concat(frame, new Uint8Array(24).fill(7));
    const read = readSealed(resend, "creator");
    expect(read?.frame).toEqual(frame);
    expect(read?.receipt).toEqual(new Uint8Array(24).fill(7));
    for (const size of [0, 4, 295, 297, 304, 319, 321, 400]) {
      const other = new Uint8Array(size);
      other.set(frame.subarray(0, Math.min(size, 16)));
      expect(readSealed(other, "creator"), `${size} bytes`).toBeNull();
    }
    expect(readSealed(frame, "joiner")).toBeNull();
  });

  test("sequence 0 (a sync) is valid; sequence numbers must fit a JSON number (below 2^53)", () => {
    const frame = new Uint8Array(296);
    frame.set([2, 2, 1, 0]);
    expect(readSealed(frame, "joiner")?.seq).toBe(0);
    const view = new DataView(frame.buffer);
    view.setBigUint64(8, 2n ** 53n - 1n);
    expect(readSealed(frame, "joiner")?.seq).toBe(Number.MAX_SAFE_INTEGER);
    view.setBigUint64(8, 2n ** 53n);
    expect(readSealed(frame, "joiner")).toBeNull();
    view.setBigUint64(8, 2n ** 64n - 1n);
    expect(readSealed(frame, "joiner")).toBeNull();
  });
});

describe("integers and bytes", () => {
  test("u64 is big-endian (network order)", () => {
    expect(u64(1)).toEqual(bytes(0, 0, 0, 0, 0, 0, 0, 1));
    expect(u64(0x0102030405)).toEqual(bytes(0, 0, 0, 1, 2, 3, 4, 5));
    expect(u64(Number.MAX_SAFE_INTEGER)).toEqual(bytes(0, 0x1f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff));
    expect(readU64(concat(bytes(9), u64(1796990400000)), 1)).toBe(1796990400000);
  });

  test("concat joins in order", () => {
    expect(concat(bytes(1), bytes(), bytes(2, 3))).toEqual(bytes(1, 2, 3));
  });
});

describe("base64url without padding (RFC 4648 §5, test vectors of §10)", () => {
  test.each([
    ["", ""],
    ["f", "Zg"],
    ["fo", "Zm8"],
    ["foo", "Zm9v"],
    ["foob", "Zm9vYg"],
    ["fooba", "Zm9vYmE"],
    ["foobar", "Zm9vYmFy"],
  ])("%j ↔ %j", (text, encoded) => {
    expect(toBase64url(ascii(text))).toBe(encoded);
    expect(fromBase64url(encoded)).toEqual(ascii(text));
  });

  test("the URL alphabet: - and _ instead of + and /", () => {
    expect(toBase64url(bytes(0xfb, 0xff))).toBe("-_8");
    expect(fromBase64url("-_8")).toEqual(bytes(0xfb, 0xff));
  });

  test.each([
    ["padding", "Zg=="],
    ["the standard alphabet", "+/8"],
    ["a length that cannot be", "Zm9vY"],
    ["unused bits that are not zero", "Zh"],
    ["spaces", "Zm 9v"],
  ])("%s is refused", (_, text) => {
    expect(fromBase64url(text)).toBeNull();
  });
});

describe("rooms and days", () => {
  test("a room is 5 uppercase characters of Crockford's base32 (no I, L, O, U)", () => {
    for (const ok of ["7KQ2M", "00000", "ZZZZZ", "ABCDE"]) expect(ROOM_PATTERN.test(ok), ok).toBe(true);
    for (const bad of ["7kq2m", "ABCDI", "ABCDL", "ABCDO", "ABCDU", "ABCD", "ABCDEF", "AB-DE", ""]) {
      expect(ROOM_PATTERN.test(bad), bad).toBe(false);
    }
  });

  test("the budget opens again at the next 00:00 UTC", () => {
    expect(nextUtcMidnight(Date.UTC(2026, 11, 11, 12))).toBe(Date.UTC(2026, 11, 12));
    expect(nextUtcMidnight(Date.UTC(2026, 11, 11, 23, 59, 59, 999))).toBe(Date.UTC(2026, 11, 12));
    expect(nextUtcMidnight(Date.UTC(2026, 11, 12))).toBe(Date.UTC(2026, 11, 13));
    expect(nextUtcMidnight(Date.UTC(2026, 11, 31, 18))).toBe(Date.UTC(2027, 0, 1));
  });
});

test("the close codes are the contract's table (§7), code for code", () => {
  const doc = readFileSync(join(process.cwd(), "docs", "online-relay-protocol.md"), "utf8");
  const section = doc.slice(doc.indexOf("## 7. Close codes"), doc.indexOf("## 8."));
  const fromDoc: Record<string, number> = {};
  for (const line of section.split("\n")) {
    const row = /^\| (\d{4}) \| ([^|]+) \|/.exec(line);
    if (!row?.[1] || !row[2]) continue;
    for (const code of row[2].matchAll(/`([a-z-]+)`/g)) if (code[1]) fromDoc[code[1]] = Number(row[1]);
  }
  expect(fromDoc).toEqual({ ...CLOSE_CODES, done: 1000 });
});
