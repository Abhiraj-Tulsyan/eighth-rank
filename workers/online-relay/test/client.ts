/**
 * A small fake app that speaks the relay contract (docs/online-relay-protocol.md),
 * over any `Link`: the Node model of the runtime (test/fakes.ts) or a real
 * WebSocket to workerd (test/workerd/harness.ts). The same scenarios run on
 * both (test/scenarios.ts), so the model cannot drift from the real runtime, and
 * the Rust client can be checked against the same behaviour.
 *
 * Nothing here knows the relay's secret: an app only stores tickets and receipts.
 */

import { expect } from "vitest";
import {
  CLOSE_CODES,
  type ErrorCode,
  fromBase64url,
  KIND_HANDSHAKE,
  KIND_SEALED,
  RECEIPT_SIZE,
  type Role,
  readU64,
  roleIndex,
  SEALED_SIZE,
  STAMPED_SIZE,
  SUBPROTOCOL,
  toBase64url,
  VERSION,
} from "../src/protocol";
import type { FakeRealtime } from "./fake-realtime";

export type ClientEvent =
  | { kind: "text"; text: string }
  | { kind: "binary"; bytes: Uint8Array }
  | { kind: "close"; code: number; reason: string };

/** One connection, from the app's side. */
export interface Link {
  /** The subprotocol the relay answered with ("" for none). */
  readonly protocol: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** The connection is lost without a close frame. */
  drop(): void;
  /** The app stops reading (TCP backpressure in workerd); what the relay sends waits. */
  stopReading(): void;
  startReading(): void;
  /** The next event, or undefined if none comes. */
  next(): Promise<ClientEvent | undefined>;
  /** Whether no event comes (soon). */
  quiet(): Promise<boolean>;
}

/** A relay under test: the Node model or workerd. */
export interface Relay {
  readonly name: "model" | "workerd";
  readonly secret: string;
  /** Opens a WebSocket (`path` like /v2/create/7KQ2M); throws HttpRefusal if the answer is not an upgrade. */
  open(
    path: string,
    options?: { protocols?: string[]; ip?: string; country?: string; headers?: Record<string, string> },
  ): Promise<Link>;
  /** A plain HTTP request to the Worker. */
  http(path: string, init?: { method?: string; headers?: Record<string, string> }): Promise<Response>;
  /** Waits until the relay has handled what was sent (model: all events done; workerd: a short wait). */
  settle(): Promise<void>;
  /** The relay's clock (frozen at this time until moved). */
  setTime(ms: number): Promise<void>;
  advance(ms: number): Promise<void>;
  /** Every object leaves memory (hibernation); sockets stay. Slow in workerd (it waits for it). */
  hibernate(): Promise<void>;
  /** Cloudflare restarts the relay: every socket closes, the objects start empty. */
  restart(): Promise<void>;
  /** These connections are lost (no close frame); resolves once the relay has handled every close. */
  dropped(links: Link[]): Promise<void>;
  /** Cloudflare restarts (evicts) one room's object: its sockets close (1006), it starts empty. */
  restartRoom(room: string): Promise<void>;
  /**
   * From now on (until `false`) one room's object fails at every event, as a
   * bug would (an unexpected error): the relay answers 4500 there.
   */
  failRoom(room: string, failing: boolean): Promise<void>;
  /** The Budget object stops answering the rooms (overloaded, slow), until `false`. */
  stallBudget(stalled: boolean): Promise<void>;
  /**
   * Waits, if need be, so that the next `ms` of real time fall in one window
   * of the per-address limits (workerd's windows follow the wall clock; the
   * model counts by its frozen clock).
   */
  freshLimitWindow(ms: number): Promise<void>;
  /** How many times a Room object was built (after hibernation it is built again). */
  roomConstructions(): Promise<number>;
  /** The budget's view of today (GET /state of the Budget object). */
  budget(): Promise<BudgetState>;
  /** Adds measured use to today's budget, as a room's report would. */
  report(used: { connections?: number; messages?: number; end?: boolean }): Promise<void>;
  /** Cloudflare Realtime's API as this relay sees it: a fake, with every request it got. */
  readonly realtime: FakeRealtime;
  /**
   * Runs the Budget's alarm if one is set and due (`force`: anyway, as a second
   * delivery would). Returns whether it ran.
   */
  alarm(options?: { force?: boolean }): Promise<boolean>;
  /** Sets a voice period's totals in the Budget's ledger (a month already partly used). */
  voicePeriod(row: { period: string; reserved?: number; ended?: number; calls?: number }): Promise<void>;
  /** Every row of every table of the Budget's storage (to scan what it keeps). */
  budgetRows(): Promise<Record<string, Record<string, unknown>[]>>;
}

export interface BudgetState {
  day: string;
  games: number;
  ended: number;
  connections: number;
  messages: number;
  calls: number;
  cap: number;
  allowance: number;
  measured: number;
  stats: Record<string, number>;
  countries: Record<string, number>;
  verdict: { ok: boolean; reason?: string; opensAt?: number };
  voice: {
    period: string;
    reserved: number;
    ended: number;
    calls: number;
    leases: number;
    limitBytes: number | null;
    /** Cloudflare's last measure of the voice egress, and what a check takes as used now (src/usage.ts). */
    measuredBytes: number | null;
    measuredAt: number | null;
    measuredNow: number;
  };
}

export class HttpRefusal extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`HTTP ${status}: ${body}`);
  }
}

export type Json = { type: string } & Record<string, unknown>;

/** A WebSocket close event, as the app sees it. */
export interface Closed {
  code: number;
  reason: string;
}

/** The fake app on one connection. */
export class App {
  constructor(readonly link: Link) {}

  async event(): Promise<ClientEvent> {
    const event = await this.link.next();
    if (!event) throw new Error("expected a message from the relay, none came");
    return event;
  }

  /** The next message, which must be JSON (of this `type`, if given). */
  async json(type?: string): Promise<Json> {
    const event = await this.event();
    if (event.kind !== "text")
      throw new Error(`expected JSON${type ? ` ${type}` : ""}, got ${describe(event)}`);
    const value = JSON.parse(event.text) as Json;
    if (type && value.type !== type) throw new Error(`expected ${type}, got ${event.text}`);
    return value;
  }

  async binary(): Promise<Uint8Array> {
    const event = await this.event();
    if (event.kind !== "binary") throw new Error(`expected a binary frame, got ${describe(event)}`);
    return event.bytes;
  }

  async closed(): Promise<Closed> {
    const event = await this.event();
    if (event.kind !== "close") throw new Error(`expected the socket to close, got ${describe(event)}`);
    return { code: event.code, reason: event.reason };
  }

  /** The relay's refusal: `error` with this code, then the close with its code and reason (§7). */
  async refused(code: ErrorCode): Promise<Json> {
    const error = await this.json("error");
    expect(error.code).toBe(code);
    expect(typeof error.now).toBe("number");
    expect(await this.closed()).toEqual({ code: CLOSE_CODES[code], reason: code });
    return error;
  }

  async quiet(): Promise<void> {
    if (!(await this.link.quiet())) throw new Error(`expected nothing, got ${describe(await this.event())}`);
  }

  sendJson(value: Record<string, unknown>): void {
    this.link.send(JSON.stringify(value));
  }

  send(bytes: Uint8Array | string): void {
    this.link.send(bytes);
  }
}

function describe(event: ClientEvent): string {
  if (event.kind === "text") return `text ${event.text}`;
  if (event.kind === "binary") return `${event.bytes.byteLength} binary bytes`;
  return `close ${event.code} ${event.reason}`;
}

// ---------------------------------------------------------------- frames

let seed = 1;
/** Starts the filler bytes again from the beginning (for runs that must send the same bytes). */
export function resetFiller(): void {
  seed = 1;
}

/** Deterministic filler bytes (the tests need no real cryptography: the relay never opens frames). */
export function filler(length: number, start = seed++): Uint8Array {
  const bytes = new Uint8Array(length);
  let x = start * 2654435761;
  for (let i = 0; i < length; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    bytes[i] = x >>> 24;
  }
  return bytes;
}

export function header(kind: number, role: Role): Uint8Array {
  return new Uint8Array([VERSION, kind, roleIndex(role), 0]);
}

/** A handshake frame of join attempt `attempt` (byte 3), and a payload (a SPAKE2 message is 33 bytes). */
export function handshake(role: Role, payloadLength = 33, attempt = 1): Uint8Array {
  const bytes = new Uint8Array(4 + payloadLength);
  bytes.set(header(KIND_HANDSHAKE, role));
  bytes[3] = attempt;
  bytes.set(filler(payloadLength), 4);
  return bytes;
}

/** A sealed frame (588 bytes) with this game and sequence number, the rest filler. */
export function sealed(role: Role, game: number, seq: number): Uint8Array {
  const bytes = filler(SEALED_SIZE);
  bytes.set(header(KIND_SEALED, role));
  const view = new DataView(bytes.buffer);
  view.setUint32(4, game);
  view.setBigUint64(8, BigInt(seq));
  return bytes;
}

/** A frame the relay forwarded (612 bytes): its receipt (stamp, MAC) and the frame. */
export function readStamped(bytes: Uint8Array) {
  expect(bytes.byteLength).toBe(STAMPED_SIZE);
  return {
    stamp: readU64(new Uint8Array(bytes), 0),
    receipt: bytes.slice(0, RECEIPT_SIZE),
    frame: bytes.slice(RECEIPT_SIZE),
  };
}

export function receiptBytes(receipt: Json): Uint8Array {
  const bytes = typeof receipt.receipt === "string" ? fromBase64url(receipt.receipt) : null;
  if (!bytes) throw new Error(`not a receipt: ${JSON.stringify(receipt)}`);
  return bytes;
}

/** A resend: the frame followed by its receipt. */
export function resend(frame: Uint8Array, receipt: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(frame.byteLength + receipt.byteLength);
  bytes.set(frame);
  bytes.set(receipt, frame.byteLength);
  return bytes;
}

/** A stamp floor for `resume`: a receipt and the SHA-256 of its frame, base64url. */
export async function floor(receipt: Uint8Array, frame: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(frame)));
  const bytes = new Uint8Array(receipt.byteLength + hash.byteLength);
  bytes.set(receipt);
  bytes.set(hash, receipt.byteLength);
  return toBase64url(bytes);
}

// ---------------------------------------------------------------- flows

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let roomCounter = 0;
/** A room no other test in this process uses. */
export function newRoom(): string {
  let n = (process.pid * 7919 + roomCounter++ * 104729) % 32 ** 5;
  let room = "";
  for (let i = 0; i < 5; i++) {
    room = (ALPHABET[n % 32] ?? "0") + room;
    n = Math.floor(n / 32);
  }
  return room;
}

export async function create(relay: Relay, room: string, ip?: string, country?: string) {
  const app = new App(await relay.open(`/v${VERSION}/create/${room}`, { ip, country }));
  const created = await app.json("created");
  return { app, created, ticket: created.ticket as string };
}

export async function join(relay: Relay, room: string, ip?: string, country?: string) {
  const app = new App(await relay.open(`/v${VERSION}/join/${room}`, { ip, country }));
  const joined = await app.json("joined");
  return { app, joined, ticket: joined.ticket as string };
}

/**
 * Create, join, the four handshake frames (each checked to arrive unchanged), `start`, tickets.
 * `ip`: both players' address, or each one's.
 */
export async function startGame(
  relay: Relay,
  room: string,
  countries: [string?, string?] = [],
  ip?: string | { creator?: string; joiner?: string },
) {
  const ips = typeof ip === "object" ? ip : { creator: ip, joiner: ip };
  const c = await create(relay, room, ips.creator, countries[0]);
  const j = await join(relay, room, ips.joiner, countries[1]);
  expect(await c.app.json("peer")).toMatchObject({ state: "joining", attempt: 1 });
  expect(j.joined.attempt).toBe(1);
  const exchange = async (from: App, to: App, frame: Uint8Array) => {
    from.send(frame);
    expect(await to.binary()).toEqual(frame);
  };
  await exchange(c.app, j.app, handshake("creator", 33)); // SPAKE2 A
  await exchange(j.app, c.app, handshake("joiner", 33)); // SPAKE2 B
  await exchange(j.app, c.app, handshake("joiner", 32)); // the joiner's confirmation
  await exchange(c.app, j.app, handshake("creator", 32)); // the creator's confirmation, before start
  c.app.sendJson({ type: "start", attempt: 1 });
  const creatorTicket = await c.app.json("ticket");
  const joinerTicket = await j.app.json("ticket");
  expect(creatorTicket.role).toBe("creator");
  expect(joinerTicket.role).toBe("joiner");
  expect(creatorTicket.started).toBe(joinerTicket.started);
  return {
    room,
    creator: c.app,
    joiner: j.app,
    codeTickets: { creator: c.ticket, joiner: j.ticket },
    tickets: { creator: creatorTicket.ticket as string, joiner: joinerTicket.ticket as string },
    started: creatorTicket.started as number,
  };
}

/** `promise`, or an error if it does not settle within `ms` (real time). */
export async function within<T>(ms: number, promise: Promise<T>, what = "an answer"): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not come within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What one seat sees when both seats sent a sealed frame at once: its own
 * receipt and the other seat's frame, in whichever order they came.
 */
export async function receiptAndFrame(app: App) {
  let receipt: Json | null = null;
  let forwarded: ReturnType<typeof readStamped> | null = null;
  while (!receipt || !forwarded) {
    const event = await app.event();
    if (event.kind === "binary" && !forwarded) forwarded = readStamped(event.bytes);
    else if (event.kind === "text" && !receipt) {
      const value = JSON.parse(event.text) as Json;
      if (value.type !== "receipt") throw new Error(`expected a receipt, got ${event.text}`);
      receipt = value;
    } else throw new Error(`unexpected ${describe(event)}`);
  }
  return { receipt, forwarded };
}

/**
 * The stamps of `receipts` receipts for a seat's own frames and of `frames`
 * frames forwarded from its friend, in the order they reach the seat. The
 * apps' finality relies on this order (docs/online-testing.md §4.4, #69): on
 * one socket, the relay's new stamps only rise.
 */
export async function stampsAsTheyCome(app: App, receipts: number, frames: number) {
  const came: { what: "receipt" | "frame"; stamp: number }[] = [];
  let ownSeen = 0;
  let friendSeen = 0;
  while (ownSeen < receipts || friendSeen < frames) {
    const event = await app.event();
    if (event.kind === "binary" && friendSeen < frames) {
      came.push({ what: "frame", stamp: readStamped(event.bytes).stamp });
      friendSeen += 1;
    } else if (event.kind === "text" && ownSeen < receipts) {
      const value = JSON.parse(event.text) as Json;
      if (value.type !== "receipt") throw new Error(`expected a receipt, got ${event.text}`);
      came.push({ what: "receipt", stamp: value.stamp as number });
      ownSeen += 1;
    } else throw new Error(`unexpected ${describe(event)}`);
  }
  return came;
}

/** Sends a sealed frame and reads its receipt, and (if the other seat is there) the forwarded frame. */
export async function move(from: App, to: App | null, role: Role, game: number, seq: number) {
  const frame = sealed(role, game, seq);
  from.send(frame);
  const receipt = await from.json("receipt");
  expect(receipt).toMatchObject({ game, seq, peer: to ? "here" : "away" });
  const forwarded = to ? readStamped(await to.binary()) : null;
  if (forwarded) {
    expect(forwarded.frame).toEqual(frame);
    expect(forwarded.stamp).toBe(receipt.stamp);
    expect(forwarded.receipt).toEqual(receiptBytes(receipt));
  }
  return { frame, receipt, stamp: receipt.stamp as number, receiptBytes: receiptBytes(receipt), forwarded };
}

export async function resume(
  relay: Relay,
  room: string,
  ticket: string,
  extra: Record<string, unknown> = {},
) {
  const app = new App(await relay.open(`/v${VERSION}/resume/${room}`));
  app.sendJson({ type: "resume", ticket, ...extra });
  return app;
}

/** A join up to the creator's `start`: the handshake done, `start` not sent yet. */
export async function upToStart(relay: Relay) {
  const room = newRoom();
  const c = await create(relay, room);
  const j = await join(relay, room);
  await c.app.json("peer");
  for (const [from, to, frame] of [
    [c.app, j.app, handshake("creator", 33)],
    [j.app, c.app, handshake("joiner", 33)],
    [j.app, c.app, handshake("joiner", 32)],
    [c.app, j.app, handshake("creator", 32)],
  ] as const) {
    from.send(frame);
    await to.binary();
  }
  return { room, c, j };
}

// ---------------------------------------------------------------- voice

/** A call's tag as an app makes it (22 base64url characters); `n` makes it unique in the test. */
export function callTag(n: number): string {
  return `call${String(n).padStart(4, "0")}${"x".repeat(14)}`;
}

/** An audio offer as an app would publish it (only its mid matters to the relay). */
export function offerSdp(mid = "0", pad = 0): string {
  return [
    "v=0",
    "o=- 4611731400430051336 2 IN IP4 0.0.0.0",
    "s=-",
    "t=0 0",
    `a=group:BUNDLE ${mid}`,
    "m=audio 9 UDP/TLS/RTP/SAVPF 111",
    "c=IN IP4 0.0.0.0",
    `a=mid:${mid}`,
    "a=sendonly",
    "a=rtpmap:111 opus/48000/2",
    ...(pad > 0 ? [`a=x-pad:${"p".repeat(pad)}`] : []),
    "",
  ].join("\r\n");
}

/** An app's answer to the SFU's offer. */
export const ANSWER_SDP =
  "v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:r1\r\na=recvonly\r\n";

/** Both seats of a started game open `call`; each answers its offer. Returns the messages of the way. */
export async function startCall(g: { creator: App; joiner: App }, call: string) {
  g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
  const creatorAnswer = await g.creator.json("voice-answer");
  g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
  const joinerAnswer = await g.joiner.json("voice-answer");
  const joinerOffer = await g.joiner.json("voice-offer");
  const creatorOffer = await g.creator.json("voice-offer");
  g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
  expect(await g.creator.json("voice-peer")).toMatchObject({ call, state: "on" });
  g.joiner.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
  expect(await g.joiner.json("voice-peer")).toMatchObject({ call, state: "on" });
  return { creatorAnswer, joinerAnswer, creatorOffer, joinerOffer };
}

export { SUBPROTOCOL };
