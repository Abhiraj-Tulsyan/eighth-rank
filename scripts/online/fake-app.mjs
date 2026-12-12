/**
 * A scripted stand-in for the app on the wire: it speaks the relay contract
 * (docs/online-relay-protocol.md) with real WebSockets, but its frames are
 * filler bytes with valid headers (the relay never opens a sealed frame). It
 * lets the relay, the chaos proxies and the launcher be tested before the
 * real apps can play, and it is the "peer" a soak can run against.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import WebSocket from "ws";

/** The protocol the relay serves (2: the only one; 0.6.0's 1 is refused). */
export const VERSION = 2;
export const SUBPROTOCOL = `eighth-rank.${VERSION}`;
export const SEALED_SIZE = 296;
export const RECEIPT_SIZE = 24;
export const STAMPED_SIZE = RECEIPT_SIZE + SEALED_SIZE;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ROLE = { creator: 0, joiner: 1 };

/** A random room: 5 symbols of Crockford's base32, as the first part of a game code. */
export function randomRoom() {
  return Array.from({ length: 5 }, () => ALPHABET[randomInt(32)]).join("");
}

/** A handshake frame (contract §3.1) of join attempt `attempt`: header, then `payloadLength` filler bytes. */
export function handshakeFrame(role, attempt, payloadLength = 33) {
  const bytes = randomBytes(4 + payloadLength);
  bytes.set([VERSION, 1, ROLE[role], attempt]);
  return bytes;
}

/** A sealed frame (contract §3.2): header, game, seq, then filler where the nonce and ciphertext go. */
export function sealedFrame(role, game, seq) {
  const bytes = randomBytes(SEALED_SIZE);
  bytes.set([VERSION, 2, ROLE[role], 0]);
  bytes.writeUInt32BE(game, 4);
  bytes.writeBigUInt64BE(BigInt(seq), 8);
  return bytes;
}

/** What a stamped frame from the relay holds (contract §3.3). */
export function readStamped(bytes) {
  if (bytes.length !== STAMPED_SIZE)
    throw new Error(`a stamped frame has ${STAMPED_SIZE} bytes, not ${bytes.length}`);
  const frame = bytes.subarray(RECEIPT_SIZE);
  return {
    stamp: Number(bytes.readBigUInt64BE(0)),
    receipt: bytes.subarray(0, RECEIPT_SIZE),
    frame,
    sender: frame[2] === 0 ? "creator" : "joiner",
    game: frame.readUInt32BE(4),
    seq: Number(frame.readBigUInt64BE(8)),
  };
}

/** A stamp floor for `resume` (contract §4.1): a receipt, then its frame's SHA-256, in base64url. */
export function stampFloor(receipt, frame) {
  return Buffer.concat([receipt, createHash("sha256").update(frame).digest()]).toString("base64url");
}

/**
 * One connection of the fake app. Everything the relay sends is queued, and
 * read in order with `next()` (or `json()`, `binary()`, `closed()`).
 */
export class FakeConnection {
  constructor(ws) {
    this.ws = ws;
    this.events = [];
    this.waiters = [];
    this.closeEvent = null;
    ws.on("message", (data, isBinary) =>
      this.push(
        isBinary ? { kind: "binary", bytes: Buffer.from(data) } : { kind: "text", text: data.toString() },
      ),
    );
    ws.on("error", () => undefined); // a lost connection ends in "close"
    ws.on("close", (code, reason) => {
      this.closeEvent = { kind: "close", code, reason: reason.toString() };
      this.push(this.closeEvent);
    });
  }

  /** Connects to `<base>/v2/<endpoint>/<room>` (`version`: another protocol's address, as an older app). */
  static open(base, endpoint, room, { timeoutMs = 10_000, version = VERSION } = {}) {
    return new Promise((resolve, reject) => {
      // No compression, as the app (tokio-tungstenite without its deflate feature).
      const ws = new WebSocket(`${base}/v${version}/${endpoint}/${room}`, [`eighth-rank.${version}`], {
        handshakeTimeout: timeoutMs,
        perMessageDeflate: false,
      });
      const connection = new FakeConnection(ws);
      ws.once("open", () => resolve(connection));
      ws.once("unexpected-response", (_req, res) =>
        reject(new Error(`HTTP ${res.statusCode} instead of a WebSocket`)),
      );
      ws.once("error", (err) => reject(err));
    });
  }

  push(event) {
    const waiter = this.waiters.shift();
    if (waiter) waiter(event);
    else this.events.push(event);
  }

  /** The next event, or undefined after `ms`. */
  next(ms = 10_000) {
    const event = this.events.shift();
    if (event) return Promise.resolve(event);
    return new Promise((resolve) => {
      const waiter = (e) => {
        clearTimeout(timer);
        resolve(e);
      };
      const timer = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(waiter), 1);
        resolve(undefined);
      }, ms);
      this.waiters.push(waiter);
    });
  }

  /** The next message; it must be JSON (of `type`, if given). */
  async json(type, ms) {
    const event = await this.next(ms);
    if (event?.kind !== "text") throw new Error(`expected ${type ?? "JSON"}, got ${describe(event)}`);
    const value = JSON.parse(event.text);
    if (type && value.type !== type) throw new Error(`expected ${type}, got ${event.text}`);
    return value;
  }

  /** The next message; it must be binary. */
  async binary(ms) {
    const event = await this.next(ms);
    if (event?.kind !== "binary") throw new Error(`expected a binary frame, got ${describe(event)}`);
    return event.bytes;
  }

  /** Waits for the close (skipping messages before it) and returns `{code, reason}`. */
  async closed(ms = 10_000) {
    const end = Date.now() + ms;
    for (;;) {
      const event = await this.next(Math.max(1, end - Date.now()));
      if (!event) throw new Error("the connection did not close");
      if (event.kind === "close") return { code: event.code, reason: event.reason };
    }
  }

  /** Whether nothing arrives within `ms`. */
  async quiet(ms = 300) {
    const event = await this.next(ms);
    if (event) this.events.unshift(event);
    return !event;
  }

  sendJson(value) {
    this.ws.send(JSON.stringify(value));
  }

  send(bytes) {
    this.ws.send(bytes);
  }

  /** A text `ping`, which the relay's runtime answers `pong` (contract §8). */
  ping() {
    this.ws.send("ping");
  }

  close(code = 1000) {
    this.ws.close(code);
  }

  /** The connection is gone without a close frame. */
  terminate() {
    this.ws.terminate();
  }
}

function describe(event) {
  if (!event) return "nothing";
  if (event.kind === "text") return `text ${event.text}`;
  if (event.kind === "binary") return `${event.bytes.length} binary bytes`;
  return `close ${event.code} ${event.reason}`;
}

/**
 * Two fake apps start a game in a fresh room: create through `creatorBase`,
 * join through `joinerBase`, a handshake, `start`, and the seat tickets.
 * Returns both connections and tickets.
 */
export async function startGame(creatorBase, joinerBase, room = randomRoom()) {
  const creator = await FakeConnection.open(creatorBase, "create", room);
  const created = await creator.json("created");
  const joiner = await FakeConnection.open(joinerBase, "join", room);
  const { attempt } = await joiner.json("joined");
  const joining = await creator.json("peer");
  if (joining.state !== "joining" || joining.attempt !== attempt)
    throw new Error(`expected peer joining (attempt ${attempt}), got ${JSON.stringify(joining)}`);
  // The key exchange (opaque to the relay): each side's message, then the joiner's confirmation.
  creator.send(handshakeFrame("creator", attempt));
  joiner.send(handshakeFrame("joiner", attempt));
  await joiner.binary();
  await creator.binary();
  joiner.send(handshakeFrame("joiner", attempt, 32));
  await creator.binary();
  // Right: the creator's confirmation first, then start.
  creator.send(handshakeFrame("creator", attempt, 32));
  await joiner.binary();
  creator.sendJson({ type: "start", attempt });
  const creatorTicket = await creator.json("ticket");
  const joinerTicket = await joiner.json("ticket");
  return { room, creator, joiner, created, creatorTicket, joinerTicket };
}

/** Sends a sealed frame and waits for its receipt; returns the frame and the receipt message. */
export async function sendSealed(connection, role, game, seq) {
  const frame = sealedFrame(role, game, seq);
  connection.send(frame);
  for (;;) {
    const message = await connection.json(undefined);
    if (message.type === "receipt" && message.seq === seq && message.game === game)
      return { frame, receipt: message };
    if (message.type !== "peer") throw new Error(`expected a receipt, got ${JSON.stringify(message)}`);
  }
}

/** Takes a seat again on a new connection with its seat ticket (contract §5.4). */
export async function resume(base, room, ticket, floor) {
  const connection = await FakeConnection.open(base, "resume", room);
  connection.sendJson(floor ? { type: "resume", ticket, floor } : { type: "resume", ticket });
  const resumed = await connection.json("resumed");
  return { connection, resumed };
}
