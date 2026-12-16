/**
 * Receipts, tickets and stamp floors (docs/online-relay-protocol.md §3.4–3.6).
 * Expected bytes are built independently with Node's own HMAC and SHA-256
 * (node:crypto), and the MAC against RFC 4231's published test vectors.
 */

import { createHash, createHmac } from "node:crypto";
import { describe, expect, test } from "vitest";
import { concat, u64 } from "./protocol";
import { mac, readFloor, readReceipt, readTicket, sameSecret, signReceipt, signTicket } from "./signing";

const SECRET = "test-secret-0123456789abcdef0123456789abcdef";
const OLD = "the-previous-secret-0123456789abcdef";
const ROOM = "7KQ2M";
const ascii = (text: string) => Buffer.from(text, "ascii");
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** HMAC-SHA256 truncated to 16 bytes, by node:crypto. */
const nodeMac = (secret: string, ...parts: Uint8Array[]) =>
  new Uint8Array(
    createHmac("sha256", Buffer.from(secret, "utf8")).update(Buffer.concat(parts)).digest(),
  ).slice(0, 16);
const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());

function frame(seed = 1) {
  const f = new Uint8Array(588);
  for (let i = 0; i < f.length; i++) f[i] = (i * 31 + seed * 7) & 0xff;
  f.set([1, 2, 0, 0]);
  return f;
}

describe("the MAC: HMAC-SHA256, first 16 bytes", () => {
  test("RFC 4231 test case 2 (key 'Jefe'), truncated", async () => {
    const tag = await mac("Jefe", new TextEncoder().encode("what do ya want for nothing?"));
    expect(hex(tag)).toBe("5bdcc146bf60754e6a042426089575c7");
  });

  test("RFC 4231 test case 5, which is itself a truncation to 128 bits", async () => {
    // The key is twenty 0x0c bytes: as text, twenty U+000C characters (one byte each in UTF-8).
    const tag = await mac("\f".repeat(20), new TextEncoder().encode("Test With Truncation"));
    expect(hex(tag)).toBe("a3b6167473100ee06e0c796c2955552b");
  });
});

describe("tickets (28 bytes)", () => {
  test("the layout: version 1, kind, role, 0, issued (u64), then the MAC of label ‖ room ‖ bytes 0–11", async () => {
    const issued = Date.UTC(2026, 11, 11, 12);
    for (const [kind, role, roleByte] of [
      [1, "creator", 0],
      [1, "joiner", 1],
      [2, "creator", 0],
      [2, "joiner", 1],
    ] as const) {
      const ticket = await signTicket(SECRET, ROOM, { kind, role, issued });
      const head = concat(new Uint8Array([1, kind, roleByte, 0]), u64(issued));
      expect(ticket).toEqual(concat(head, nodeMac(SECRET, ascii("eighth-rank ticket 1"), ascii(ROOM), head)));
      expect(await readTicket([SECRET], ROOM, ticket)).toEqual({ kind, role, issued });
    }
  });

  test("any changed byte makes it invalid", async () => {
    const ticket = await signTicket(SECRET, ROOM, { kind: 2, role: "joiner", issued: 1796990400002 });
    for (let i = 0; i < ticket.length; i++) {
      const bad = ticket.slice();
      bad[i] = (bad[i] ?? 0) ^ 0x01;
      expect(await readTicket([SECRET], ROOM, bad), `byte ${i}`).toBeNull();
    }
  });

  test("another room, another secret, or a wrong length: invalid; the old secret is still accepted", async () => {
    const ticket = await signTicket(OLD, ROOM, { kind: 2, role: "creator", issued: 5 });
    expect(await readTicket([SECRET], ROOM, ticket)).toBeNull();
    expect(await readTicket([SECRET, OLD], ROOM, ticket)).toEqual({ kind: 2, role: "creator", issued: 5 });
    expect(await readTicket([SECRET, OLD], "7KQ2N", ticket)).toBeNull();
    expect(await readTicket([SECRET, OLD], ROOM, ticket.slice(0, 27))).toBeNull();
    expect(await readTicket([SECRET, OLD], ROOM, concat(ticket, new Uint8Array(1)))).toBeNull();
    expect(await readTicket([], ROOM, ticket)).toBeNull();
  });

  test("a correctly signed ticket with a wrong version, kind, role, reserved byte or time is refused", async () => {
    const signed = (head: Uint8Array) =>
      concat(head, nodeMac(SECRET, ascii("eighth-rank ticket 1"), ascii(ROOM), head));
    const issued = u64(1000);
    for (const [label, head] of [
      ["version 2", concat(new Uint8Array([2, 2, 0, 0]), issued)],
      ["kind 0", concat(new Uint8Array([1, 0, 0, 0]), issued)],
      ["kind 3", concat(new Uint8Array([1, 3, 0, 0]), issued)],
      ["role 2", concat(new Uint8Array([1, 2, 2, 0]), issued)],
      ["reserved 1", concat(new Uint8Array([1, 2, 0, 1]), issued)],
      ["issued past 2^53", concat(new Uint8Array([1, 2, 0, 0]), new Uint8Array([0, 0x20, 0, 0, 0, 0, 0, 0]))],
    ] as const) {
      expect(await readTicket([SECRET], ROOM, signed(head)), label).toBeNull();
    }
    expect(
      await readTicket([SECRET], ROOM, signed(concat(new Uint8Array([1, 2, 0, 0]), issued))),
    ).not.toBeNull();
  });
});

describe("receipts (24 bytes) and stamp floors (56 bytes)", () => {
  const session = 1796990400002;
  const stamp = 1796990412345;

  test("the layout: the stamp (u64), then the MAC of label ‖ room ‖ session ‖ stamp ‖ SHA-256(frame)", async () => {
    const f = frame();
    const receipt = await signReceipt(SECRET, ROOM, session, stamp, f);
    const expected = concat(
      u64(stamp),
      nodeMac(SECRET, ascii("eighth-rank receipt 1"), ascii(ROOM), u64(session), u64(stamp), sha256(f)),
    );
    expect(receipt).toEqual(expected);
    expect(await readReceipt([SECRET], ROOM, session, f, receipt)).toBe(stamp);
  });

  test("a receipt is bound to its frame, stamp, room, session and secret", async () => {
    const f = frame();
    const receipt = await signReceipt(SECRET, ROOM, session, stamp, f);
    for (let i = 0; i < receipt.length; i++) {
      const bad = receipt.slice();
      bad[i] = (bad[i] ?? 0) ^ 0x80;
      expect(await readReceipt([SECRET], ROOM, session, f, bad), `byte ${i}`).toBeNull();
    }
    for (const i of [0, 2, 4, 8, 16, 40, f.length - 1]) {
      const other = f.slice();
      other[i] = (other[i] ?? 0) ^ 1;
      expect(await readReceipt([SECRET], ROOM, session, other, receipt), `frame byte ${i}`).toBeNull();
    }
    expect(await readReceipt([SECRET], "7KQ2N", session, f, receipt)).toBeNull();
    expect(await readReceipt([SECRET], ROOM, session + 1, f, receipt)).toBeNull();
    expect(await readReceipt([OLD], ROOM, session, f, receipt)).toBeNull();
    expect(await readReceipt([OLD, SECRET], ROOM, session, f, receipt)).toBe(stamp);
    expect(await readReceipt([SECRET], ROOM, session, f.slice(0, -1), receipt)).toBeNull();
    expect(await readReceipt([SECRET], ROOM, session, f, receipt.slice(0, 23))).toBeNull();
  });

  test("a floor is a receipt followed by its frame's SHA-256", async () => {
    const f = frame(3);
    const receipt = await signReceipt(SECRET, ROOM, session, stamp, f);
    expect(await readFloor([SECRET], ROOM, session, concat(receipt, sha256(f)))).toBe(stamp);
    expect(await readFloor([SECRET], ROOM, session, concat(receipt, sha256(frame(4))))).toBeNull();
    expect(await readFloor([SECRET], ROOM, session + 1, concat(receipt, sha256(f)))).toBeNull();
    expect(await readFloor([SECRET], ROOM, session, concat(receipt, sha256(f)).slice(0, 55))).toBeNull();
    // A stamp past 2^53 cannot come from the relay.
    const huge = concat(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), receipt.slice(8));
    expect(await readFloor([SECRET], ROOM, session, concat(huge, sha256(f)))).toBeNull();
  });
});

test("sameSecret compares whole secrets, of any length", async () => {
  expect(await sameSecret("token-1", "token-1")).toBe(true);
  expect(await sameSecret("token-1", "token-2")).toBe(false);
  expect(await sameSecret("token", "token-1")).toBe(false);
  expect(await sameSecret("", "token")).toBe(false);
  expect(await sameSecret("", "")).toBe(true);
});
