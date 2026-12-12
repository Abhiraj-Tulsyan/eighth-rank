/**
 * The wire contract, protocols 2 and 1 (docs/online-relay-protocol.md):
 * addresses, sizes, limits, close codes, and checks of what an app sends.
 * Pure: no I/O. Protocol 2 differs from 1 only inside the sealed frames
 * (every move and sync carries the board's fingerprint), which the relay never
 * reads: here the two differ in their version byte and subprotocol only. A
 * room keeps the version it was made with.
 */

import type { RelaySocket } from "./env";

/** Bytes backed by an ArrayBuffer (what Web Crypto takes). */
export type Bytes = Uint8Array<ArrayBuffer>;

/** The protocol apps speak now. */
export const VERSION = 2;
/** The protocol of 0.6.0, served until `PROTOCOL_1_UNTIL` (see `servesVersion`). */
export const OLD_VERSION = 1;
/** The WebSocket subprotocol of protocol `version`. */
export const subprotocolOf = (version: number) => `eighth-rank.${version}`;
export const SUBPROTOCOL = subprotocolOf(VERSION);

/**
 * Whether protocol `version` is served at `now`: protocol 2 always; protocol 1
 * until the time in the Worker setting PROTOCOL_1_UNTIL (an ISO 8601 time).
 * With no setting protocol 1 is still served, so the relay can be deployed
 * before the release that speaks protocol 2; at the release the setting is
 * the release time plus 12 hours. A setting that does not read as a time
 * counts as passed: the board check is compulsory, and a typo must not keep
 * the old protocol alive.
 */
export function servesVersion(version: number, until: string | undefined, now: number): boolean {
  if (version === VERSION) return true;
  if (version !== OLD_VERSION) return false;
  if (until === undefined || until.trim() === "") return true;
  const at = Date.parse(until);
  return Number.isFinite(at) && now < at;
}

/** Whether a PROTOCOL_1_UNTIL setting is missing or reads as a time (else it counts as passed). */
export const readableUntil = (until: string | undefined) =>
  until === undefined || until.trim() === "" || Number.isFinite(Date.parse(until));
/** A room: 5 characters of Crockford's base32, uppercase (the app normalises codes). */
export const ROOM_PATTERN = /^[0-9A-HJKMNP-TV-Z]{5}$/;

export const ROLES = ["creator", "joiner"] as const;
export type Role = (typeof ROLES)[number];
export const roleIndex = (role: Role) => (role === "creator" ? 0 : 1);
export const otherRole = (role: Role): Role => (role === "creator" ? "joiner" : "creator");

// Frames (§3).
export const KIND_HANDSHAKE = 1;
export const KIND_SEALED = 2;
export const HEADER_SIZE = 4;
export const HANDSHAKE_MIN = HEADER_SIZE + 1;
export const HANDSHAKE_MAX = 64;
export const SEALED_SIZE = 296;
export const RECEIPT_SIZE = 24;
/** A resend from the app: the frame, then its receipt. */
export const RESEND_SIZE = SEALED_SIZE + RECEIPT_SIZE;
/** A frame from the relay: its receipt (stamp and MAC), then the frame. */
export const STAMPED_SIZE = RECEIPT_SIZE + SEALED_SIZE;
export const STAMP_SIZE = 8;
/** A stamp floor in `resume`: a receipt, then the SHA-256 of its frame. */
export const FLOOR_SIZE = RECEIPT_SIZE + 32;
export const TICKET_SIZE = 28;
export const MAC_SIZE = 16;
/** Control messages from the app: UTF-8 JSON, at most this many bytes… */
export const CONTROL_MAX = 256;
/** …except voice messages (they carry an SDP offer or answer): at most this many. */
export const VOICE_CONTROL_MAX = 4096;
/** The voice messages an app may send (docs/online-relay-protocol.md, "Voice"). */
export const VOICE_TYPES = [
  "voice-check",
  "voice-open",
  "voice-answer",
  "voice-replace",
  "voice-close",
] as const;
export type VoiceType = (typeof VOICE_TYPES)[number];
export const isVoiceType = (type: string): type is VoiceType =>
  (VOICE_TYPES as readonly string[]).includes(type);

// Room rules (design §5.2, §5.3).
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
/** A code works for 30 minutes after create. */
export const CODE_LIFE_MS = 30 * MINUTE;
/** A room lives 12 hours after its game starts (seat tickets expire then). */
export const ROOM_LIFE_MS = 12 * HOUR;
export const JOIN_ATTEMPTS = 3;
/** A join in progress older than this gives way to a new joiner. */
export const JOIN_STALE_MS = MINUTE;
/**
 * After a restart, a joiner's code ticket finds an empty room until the creator
 * is back: it is told to resume again ("not-yet") for this long after its join.
 */
export const SEAT_WAIT_MS = 5 * MINUTE;
/** A /resume socket must send its ticket within this time. */
export const RESUME_WITHIN_MS = 10_000;
/** Per connection: bursts of up to 20 messages, 5 a second after that. */
export const BUCKET_SIZE = 20;
export const BUCKET_PER_SECOND = 5;
/** Messages over the rate are dropped (with an `error` "rate"); this many in a row close the socket. */
export const MAX_DROPPED = 50;
/** A running room reports its requests to the budget at least this often (when a message arrives). */
export const REPORT_EVERY_MS = 30 * MINUTE;

/** The `code` of an `error` message (and the close reason) → the close code (§7). */
export const CLOSE_CODES = {
  replaced: 4001,
  "bad-frame": 4400,
  "bad-json": 4400,
  "not-allowed": 4400,
  "too-fast": 4400,
  "bad-first": 4400,
  "wrong-code": 4401,
  "creator-away": 4402,
  "bad-ticket": 4403,
  "not-found": 4404,
  timeout: 4408,
  "not-yet": 4408,
  "in-use": 4409,
  expired: 4410,
  "used-up": 4410,
  cancelled: 4410,
  busy: 4423,
  started: 4424,
  version: 4426,
  /** The room was made by an app of an older protocol: the friend must update. */
  "friend-version": 4427,
  "rate-limited": 4429,
  "relay-error": 4500,
  "not-configured": 4500,
  full: 4503,
} as const;
export type ErrorCode = keyof typeof CLOSE_CODES;
/** The normal close after a creator's `cancel` or `failed`: no `error` message first. */
export const CLOSE_DONE = 1000;

/** The WebSocket's readyState while it is open (the same number in every runtime). */
export const OPEN = 1;

/**
 * A control message from the app: a JSON object with a string `type`, or null.
 * At most 256 bytes; a voice message (`VOICE_TYPES`) at most 4,096.
 *
 * The runtime takes text messages of up to 32 MiB, so the length is checked
 * before anything is encoded or parsed: UTF-8 never has fewer bytes than the
 * text has UTF-16 units, so a text longer than 4,096 units is over the limit.
 */
export function readControl(message: string): ({ type: string } & Record<string, unknown>) | null {
  if (message.length > VOICE_CONTROL_MAX) return null;
  const size = new TextEncoder().encode(message).byteLength;
  if (size > VOICE_CONTROL_MAX) return null;
  let value: unknown;
  try {
    value = JSON.parse(message);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const type = (value as { type?: unknown }).type;
  if (typeof type !== "string") return null;
  if (size > CONTROL_MAX && !isVoiceType(type)) return null;
  return value as { type: string } & Record<string, unknown>;
}

/** Whether `bytes` starts with the header of protocol `version`, this kind and this sender, and byte 3 is 0. */
export function hasHeader(bytes: Bytes, kind: number, role: Role, version: number = VERSION): boolean {
  return bytes[0] === version && bytes[1] === kind && bytes[2] === roleIndex(role) && bytes[3] === 0;
}

/**
 * A handshake frame from `role`: the join attempt it belongs to (byte 3, 1 to 3),
 * or null if it is not a handshake frame of protocol `version` from that sender.
 */
export function handshakeAttempt(bytes: Bytes, role: Role, version: number = VERSION): number | null {
  const attempt = bytes[3] ?? 0;
  const ok =
    bytes.byteLength >= HANDSHAKE_MIN &&
    bytes.byteLength <= HANDSHAKE_MAX &&
    bytes[0] === version &&
    bytes[1] === KIND_HANDSHAKE &&
    bytes[2] === roleIndex(role) &&
    attempt >= 1 &&
    attempt <= JOIN_ATTEMPTS;
  return ok ? attempt : null;
}

/** The join attempt a control message names (`attempt`: a whole number), or null. */
export function attemptOf(control: Record<string, unknown> | null): number | null {
  const attempt = control?.attempt;
  return typeof attempt === "number" && Number.isInteger(attempt) ? attempt : null;
}

/** A sealed frame (296 bytes) or a resend (296 + receipt): its parts, or null. */
export function readSealed(bytes: Bytes, role: Role, version: number = VERSION) {
  if (bytes.byteLength !== SEALED_SIZE && bytes.byteLength !== RESEND_SIZE) return null;
  if (!hasHeader(bytes, KIND_SEALED, role, version)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seq = view.getBigUint64(8);
  if (seq > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return {
    frame: bytes.subarray(0, SEALED_SIZE),
    receipt: bytes.byteLength === RESEND_SIZE ? bytes.subarray(SEALED_SIZE) : null,
    game: view.getUint32(4),
    seq: Number(seq),
  };
}

/** An unsigned 64-bit big-endian integer. */
export function u64(value: number): Bytes {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value));
  return bytes;
}

export function readU64(bytes: Bytes, at: number): number {
  return Number(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(at));
}

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

const B64URL = /^[A-Za-z0-9_-]*$/;

/** RFC 4648 §5, without padding. */
export function toBase64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The bytes of unpadded base64url text, or null if it is not exactly that. */
export function fromBase64url(text: string): Bytes | null {
  if (!B64URL.test(text) || text.length % 4 === 1) return null;
  const padded = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  let binary: string;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  // Only the canonical spelling: unused low bits must be zero.
  return toBase64url(bytes) === text ? bytes : null;
}

/** The next 00:00 UTC after `now`. */
export function nextUtcMidnight(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

/** A relay message (JSON text), `type` first. */
export function message(type: string, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({ type, ...fields });
}

/**
 * A refused WebSocket: accepted (not hibernatable), told why, and closed, so
 * the app reads one close code whatever went wrong (§7). `protocol` is the
 * subprotocol to answer with, if the app offered one we may name.
 */
export function refusal(code: ErrorCode, extra: Record<string, unknown> = {}, protocol?: string): Response {
  const pair = new WebSocketPair();
  const server = pair[1];
  server.accept();
  sayError(server, code, extra);
  return new Response(null, {
    status: 101,
    webSocket: pair[0],
    headers: protocol ? { "Sec-WebSocket-Protocol": protocol } : {},
  });
}

/** Sends `error` and closes with its code (§7); does nothing to a socket that is already closed. */
export function sayError(ws: RelaySocket, code: ErrorCode, extra: Record<string, unknown> = {}): void {
  trySend(ws, message("error", { code, ...extra, now: Date.now() }));
  tryClose(ws, CLOSE_CODES[code], code);
}

/** Sends to an open socket; false if it is not open any more. */
export function trySend(ws: RelaySocket, data: string | Bytes): boolean {
  if (ws.readyState !== OPEN) return false;
  try {
    ws.send(data);
    return true;
  } catch {
    return false;
  }
}

export function tryClose(ws: RelaySocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    // Already closing or closed.
  }
}
