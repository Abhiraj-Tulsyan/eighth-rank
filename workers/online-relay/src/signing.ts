/**
 * Receipts and tickets (docs/online-relay-protocol.md §3.4–3.6): what the relay
 * signs so it can check it later without having stored it. HMAC-SHA256 under
 * RELAY_SECRET, truncated to 16 bytes; RELAY_SECRET_OLD is also accepted.
 */

import {
  type Bytes,
  concat,
  FLOOR_SIZE,
  MAC_SIZE,
  RECEIPT_SIZE,
  type Role,
  readU64,
  roleIndex,
  SEALED_SIZE,
  TICKET_SIZE,
  u64,
} from "./protocol";

/**
 * A ticket's own format (byte 0). It is not the protocol version: the tickets
 * of protocol 1 and 2 rooms are the same, so a game of 0.6.0 that was going
 * when the relay learned protocol 2 can still be resumed.
 */
export const TICKET_FORMAT = 1;

const ascii = (text: string) => new TextEncoder().encode(text);
const RECEIPT_LABEL = ascii("eighth-rank receipt 1");
const TICKET_LABEL = ascii("eighth-rank ticket 1");

/** The first 16 bytes of HMAC-SHA256(secret, data). */
export async function mac(secret: string, data: Bytes): Promise<Bytes> {
  const key = await crypto.subtle.importKey("raw", ascii(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data)).slice(0, MAC_SIZE);
}

/** Compares without stopping at the first difference. */
function same(a: Bytes, b: Bytes): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Whether two secrets are equal, in a time that tells nothing about them (both are hashed first). */
export async function sameSecret(given: string, expected: string): Promise<boolean> {
  return same(await sha256(ascii(given)), await sha256(ascii(expected)));
}

/** Whether `tag` is the MAC of `data` under one of `secrets`. */
async function verifies(secrets: string[], data: Bytes, tag: Bytes): Promise<boolean> {
  for (const secret of secrets) if (same(await mac(secret, data), tag)) return true;
  return false;
}

// ---------------------------------------------------------------- receipts

function receiptData(room: string, session: number, stamp: number, frameHash: Bytes) {
  return concat(RECEIPT_LABEL, ascii(room), u64(session), u64(stamp), frameHash);
}

const sha256 = async (bytes: Bytes) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));

/** The 24-byte receipt for a 296-byte sealed frame stamped `stamp` in this room session. */
export async function signReceipt(
  secret: string,
  room: string,
  session: number,
  stamp: number,
  frame: Bytes,
): Promise<Bytes> {
  return concat(u64(stamp), await mac(secret, receiptData(room, session, stamp, await sha256(frame))));
}

/** The stamp a receipt gives this frame, or null if the receipt is not the relay's for it. */
export async function readReceipt(
  secrets: string[],
  room: string,
  session: number,
  frame: Bytes,
  receipt: Bytes,
): Promise<number | null> {
  if (frame.byteLength !== SEALED_SIZE) return null;
  return checkStamp(secrets, room, session, await sha256(frame), receipt);
}

/**
 * A stamp floor (`resume`): a receipt followed by the SHA-256 of its frame. The
 * stamp, if the relay gave it in this room session; else null.
 */
export async function readFloor(
  secrets: string[],
  room: string,
  session: number,
  floor: Bytes,
): Promise<number | null> {
  if (floor.byteLength !== FLOOR_SIZE) return null;
  return checkStamp(secrets, room, session, floor.subarray(RECEIPT_SIZE), floor.subarray(0, RECEIPT_SIZE));
}

async function checkStamp(
  secrets: string[],
  room: string,
  session: number,
  frameHash: Bytes,
  receipt: Bytes,
): Promise<number | null> {
  if (receipt.byteLength !== RECEIPT_SIZE) return null;
  const stamp = readU64(receipt, 0);
  if (stamp > Number.MAX_SAFE_INTEGER) return null;
  const data = receiptData(room, session, stamp, frameHash);
  return (await verifies(secrets, data, receipt.subarray(8))) ? stamp : null;
}

// ---------------------------------------------------------------- tickets

/** Kind 1: a code ticket (before the game starts); kind 2: a seat ticket. */
export interface Ticket {
  kind: 1 | 2;
  role: Role;
  issued: number;
}

function ticketHead(ticket: Ticket): Bytes {
  return concat(new Uint8Array([TICKET_FORMAT, ticket.kind, roleIndex(ticket.role), 0]), u64(ticket.issued));
}

export async function signTicket(secret: string, room: string, ticket: Ticket): Promise<Bytes> {
  const head = ticketHead(ticket);
  return concat(head, await mac(secret, concat(TICKET_LABEL, ascii(room), head)));
}

/** The ticket, or null if these 28 bytes are not a ticket the relay gave for this room. */
export async function readTicket(secrets: string[], room: string, bytes: Bytes): Promise<Ticket | null> {
  if (bytes.byteLength !== TICKET_SIZE) return null;
  const [version, kind, role, reserved] = bytes;
  if (
    version !== TICKET_FORMAT ||
    (kind !== 1 && kind !== 2) ||
    (role !== 0 && role !== 1) ||
    reserved !== 0
  ) {
    return null;
  }
  const issued = readU64(bytes, 4);
  if (issued > Number.MAX_SAFE_INTEGER) return null;
  const head = bytes.subarray(0, 12);
  if (!(await verifies(secrets, concat(TICKET_LABEL, ascii(room), head), bytes.subarray(12)))) return null;
  return { kind, role: role === 0 ? "creator" : "joiner", issued };
}
