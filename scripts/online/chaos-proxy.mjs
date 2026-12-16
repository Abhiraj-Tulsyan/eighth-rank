#!/usr/bin/env node
/**
 * A chaos proxy for online play (docs/online-testing.md §5 and §6.5): it sits
 * between one app and the relay, passes the TCP stream through unchanged, and
 * breaks it on demand. One proxy serves one app (all of its connections).
 *
 * Faults (switchable at any time, from the test or through the control API):
 *
 * | Fault            | What the two ends see                                                  |
 * |------------------|------------------------------------------------------------------------|
 * | delay + jitter   | each chunk arrives `delayMs ± jitterMs` later, in order (per direction) |
 * | bandwidth        | at most `bytesPerSecond` (per direction)                                |
 * | loss             | `lossPercent` of chunks wait for a TCP-like retransmission (200 ms, then 400 ms…): late, never lost |
 * | slice            | the stream arrives in pieces of `sliceBytes`                            |
 * | drop             | every current connection is reset (or closed) at once, on both ends     |
 * | blackhole up/down| what one side sends in that direction vanishes; the connection stays open |
 * | half-open        | the current connections go silent both ways and stay open; new ones work |
 * | stall            | all traffic is held (not lost) until the stall ends, then delivered      |
 * | random drops     | each connection is reset at random times, `perMinute` on average        |
 * | offline N s      | the current connections are reset (or go silent), new ones are refused for N s |
 * | offline N s room | the same for one room only (a game: its code's first symbols), the others untouched |
 * | cut after send   | the app's next sealed frame reaches the relay, then the connection is cut before the receipt comes back |
 * | cut before send  | the app's next sealed frame never reaches the relay; the connection is cut |
 *
 * TCP never loses bytes inside a connection: a connection that lost data (a
 * blackhole, half-open, offline --silent) stays broken that way for the rest
 * of its life, even after the fault is cleared, as a real one would. Only new
 * connections are healthy again. A stall loses nothing.
 *
 * Up = app → relay, down = relay → app. Random choices (jitter, loss, drops)
 * come from a seeded generator, so a run can be repeated.
 *
 * Control API (HTTP on 127.0.0.1): `GET /status`; `POST /faults` with a JSON
 * object merged into the faults; `POST /drop` `{mode}`; `POST /offline`
 * `{seconds, silent}`; `POST /halfopen`; `POST /stall` `{seconds}`;
 * `POST /cut` `{when: "after-send" | "before-send"}`; `POST /clear`. `{room}` in
 * `/offline` limits it to the connections of that room (read from the
 * upgrade request, `/v2/<way in>/<room>`).
 * `pnpm online:chaos` (scripts/online/chaos.mjs) is its command line.
 *
 * As a program: node scripts/online/chaos-proxy.mjs --listen 8801 --target 127.0.0.1:8799 --control 8811 [--seed 1]
 */
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer } from "node:net";
import { pathToFileURL } from "node:url";

/** Sizes of the relay's sealed frames (docs/online-relay-protocol.md §3.2): new, routed to a student, or resent with its receipt. */
export const SEALED_SIZES = [588, 588 + 4, 588 + 24];
/** A first retransmission after a lost packet, doubled for each one lost in a row (like TCP's RTO). */
export const RETRANSMIT_MS = 200;
/** After "cut after send": how long the relay has to take the frame before the connection is cut. */
export const CUT_GRACE_MS = 300;

/** A small seeded generator (mulberry32): the same seed gives the same faults. */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const direction = () => ({
  delayMs: 0,
  jitterMs: 0,
  bytesPerSecond: 0,
  lossPercent: 0,
  sliceBytes: 0,
  blackhole: false,
});

/** No faults: the stream passes unchanged. */
export function normalFaults() {
  return { up: direction(), down: direction(), randomDropsPerMinute: 0 };
}

const DIRECTION_KEYS = Object.keys(direction());

/** Checks a faults object from the control API; returns the merged faults or throws with what is wrong. */
export function mergeFaults(current, change) {
  if (typeof change !== "object" || change === null || Array.isArray(change))
    throw new Error("faults must be a JSON object");
  const next = structuredClone(current);
  for (const [key, value] of Object.entries(change)) {
    if (key === "randomDropsPerMinute") {
      next.randomDropsPerMinute = number(key, value);
    } else if (key === "both" || key === "up" || key === "down") {
      if (typeof value !== "object" || value === null) throw new Error(`${key} must be an object`);
      for (const [k, v] of Object.entries(value)) {
        if (!DIRECTION_KEYS.includes(k)) throw new Error(`unknown fault ${key}.${k}`);
        const checked = k === "blackhole" ? boolean(`${key}.${k}`, v) : number(`${key}.${k}`, v);
        if (key === "both" || key === "up") next.up[k] = checked;
        if (key === "both" || key === "down") next.down[k] = checked;
      }
    } else throw new Error(`unknown fault ${key}`);
  }
  if (next.up.lossPercent > 100 || next.down.lossPercent > 100) throw new Error("lossPercent is at most 100");
  return next;
}

function number(name, value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    throw new Error(`${name} must be a number ≥ 0`);
  return value;
}

function boolean(name, value) {
  if (typeof value !== "boolean") throw new Error(`${name} must be true or false`);
  return value;
}

/**
 * Follows the WebSocket frames (RFC 6455 §5.2) in one direction of a
 * connection: first the HTTP upgrade (up to the empty line), then frame
 * headers and lengths. It never looks into a payload. For each chunk it says
 * which frames start and end in it, with offsets in the chunk, so a fault can
 * act exactly at a frame's edge.
 */
export class FrameTracker {
  constructor() {
    this.inHttp = true;
    this.httpTail = "";
    this.header = Buffer.alloc(0);
    /** The frame being read: its opcode, payload length and payload bytes still to come. */
    this.frame = null;
    this.broken = false;
    this.frames = { text: 0, binary: 0, other: 0, bySize: {} };
  }

  /**
   * Feeds a chunk. Returns `{ starts, ends }`: `starts` are frames whose header
   * was completed in this chunk (`{opcode, length, headerStart}`, `headerStart`
   * negative when the header began in an earlier chunk); `ends` are frames
   * whose last byte is in this chunk (`{opcode, length, end}`, `end` the offset
   * just after it).
   */
  push(chunk) {
    const starts = [];
    const ends = [];
    if (this.broken) return { starts, ends };
    let i = 0;
    if (this.inHttp) {
      const text = this.httpTail + chunk.toString("latin1");
      const at = text.indexOf("\r\n\r\n");
      if (at < 0) {
        this.httpTail = text.slice(-3);
        return { starts, ends };
      }
      this.inHttp = false;
      i = at + 4 - this.httpTail.length;
      this.httpTail = "";
    }
    while (i < chunk.length) {
      if (!this.frame) {
        const headerStartedBefore = this.header.length;
        this.header = Buffer.concat([this.header, chunk.subarray(i, i + 14)]);
        const parsed = parseFrameHeader(this.header);
        if (!parsed) {
          i += Math.min(14, chunk.length - i);
          if (this.header.length >= 14) this.broken = true;
          continue;
        }
        const used = parsed.headerLength - headerStartedBefore;
        const headerStart = i - headerStartedBefore;
        i += used;
        this.header = Buffer.alloc(0);
        const { opcode, length, compressed } = parsed;
        this.frame = { opcode, length, compressed, left: length };
        starts.push({ opcode, length, compressed, headerStart });
      }
      const take = Math.min(this.frame.left, chunk.length - i);
      i += take;
      this.frame.left -= take;
      if (this.frame.left === 0) {
        const { opcode, length, compressed } = this.frame;
        this.count(opcode, length);
        ends.push({ opcode, length, compressed, end: i });
        this.frame = null;
      }
    }
    return { starts, ends };
  }

  count(opcode, length) {
    if (opcode === 1) this.frames.text++;
    else if (opcode === 2) {
      this.frames.binary++;
      this.frames.bySize[length] = (this.frames.bySize[length] ?? 0) + 1;
    } else this.frames.other++;
  }
}

/** A WebSocket frame header at the start of `bytes`, or null if it is not complete yet. */
export function parseFrameHeader(bytes) {
  if (bytes.length < 2) return null;
  const opcode = bytes[0] & 0x0f;
  // RSV1 marks a compressed message (permessage-deflate, RFC 7692): its length is not the frame's own.
  const compressed = (bytes[0] & 0x40) !== 0;
  const masked = (bytes[1] & 0x80) !== 0;
  const short = bytes[1] & 0x7f;
  const extra = short === 126 ? 2 : short === 127 ? 8 : 0;
  const headerLength = 2 + extra + (masked ? 4 : 0);
  if (bytes.length < headerLength) return null;
  const length =
    short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
  return { opcode, compressed, masked, length, headerLength };
}

/**
 * A sealed frame from the app to the relay (a move, a sync…), by its size; a
 * compressed binary message is one when it is larger than any handshake frame
 * (64 bytes). The app does not compress, but other clients may.
 */
const isSealed = (frame) =>
  frame.opcode === 2 && (frame.compressed ? frame.length > 64 : SEALED_SIZES.includes(frame.length));

/**
 * One direction of one connection: chunks wait here for their time (delay,
 * jitter, bandwidth, loss), in order, then are written out.
 */
class Pipe {
  constructor(proxy, link, dir, out) {
    this.proxy = proxy;
    this.link = link;
    this.dir = dir;
    this.out = out;
    this.queue = [];
    this.lastAt = 0;
    this.lossRun = 0;
    this.timer = null;
    this.held = [];
    this.drained = [];
    /** The connection lost data this way (blackhole, half-open): it never carries data again. */
    this.dead = false;
    this.bytesIn = 0;
    this.bytesOut = 0;
    this.bytesLost = 0;
  }

  get faults() {
    return this.proxy.faults[this.dir];
  }

  /** A chunk from the sending side; `onWritten` runs when its last byte is written out. */
  push(chunk, onWritten) {
    this.bytesIn += chunk.length;
    if (this.dead || this.faults.blackhole || this.link.silent) {
      this.dead = true;
      this.bytesLost += chunk.length;
      return;
    }
    if (this.proxy.stalled) {
      this.held.push({ chunk, onWritten });
      return;
    }
    this.schedule(chunk, onWritten);
  }

  schedule(chunk, onWritten) {
    const f = this.faults;
    const now = Date.now();
    const pieces = [];
    if (f.sliceBytes > 0)
      for (let i = 0; i < chunk.length; i += f.sliceBytes) pieces.push(chunk.subarray(i, i + f.sliceBytes));
    else pieces.push(chunk);
    pieces.forEach((piece, n) => {
      let at = now + f.delayMs + (f.jitterMs > 0 ? (2 * this.proxy.random() - 1) * f.jitterMs : 0);
      if (f.lossPercent > 0 && this.proxy.random() * 100 < f.lossPercent) {
        this.lossRun++;
        at += RETRANSMIT_MS * 2 ** Math.min(this.lossRun - 1, 5);
      } else this.lossRun = 0;
      // In order, as TCP delivers; slices one millisecond apart so they arrive as pieces.
      at = Math.max(at, this.lastAt + (f.sliceBytes > 0 ? 1 : 0), now);
      if (f.bytesPerSecond > 0) at = Math.max(at, this.lastAt) + (piece.length * 1000) / f.bytesPerSecond;
      this.lastAt = at;
      this.queue.push({ at, chunk: piece, onWritten: n === pieces.length - 1 ? onWritten : undefined });
    });
    this.kick();
  }

  /** The sending side closed its half (FIN): pass it on after the data before it. */
  end() {
    this.queue.push({ at: Math.max(this.lastAt, Date.now() + this.faults.delayMs), end: true });
    this.kick();
  }

  /** A stall ended: what was held goes out now, in order. */
  release(duplicate = false) {
    const held = this.held;
    // A test can replay exactly one sealed frame, even if TCP split it.
    const replay = duplicate ? Buffer.concat(held.map(({ chunk }) => chunk)) : null;
    if (replay) {
      const frame = parseFrameHeader(replay);
      if (!frame || !isSealed(frame) || frame.headerLength + frame.length !== replay.length)
        throw new Error("Expected one complete encrypted frame to replay");
    }
    this.held = [];
    for (const { chunk, onWritten } of held) this.schedule(chunk, onWritten);
    if (replay) this.schedule(replay);
    if (held.length === 0) this.checkDrained();
  }

  /** Calls `done` once nothing waits to be written this way. */
  whenDrained(done) {
    this.drained.push(done);
    this.checkDrained();
  }

  checkDrained() {
    if (this.queue.length > 0 || this.held.length > 0) return;
    const waiting = this.drained;
    this.drained = [];
    for (const done of waiting) done();
  }

  kick() {
    if (this.timer || this.queue.length === 0) return;
    const wait = Math.max(0, this.queue[0].at - Date.now());
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
  }

  flush() {
    const now = Date.now();
    while (this.queue.length > 0 && this.queue[0].at <= now) {
      const item = this.queue.shift();
      if (this.out.destroyed) continue;
      if (item.end) this.out.end();
      else {
        this.out.write(item.chunk);
        this.bytesOut += item.chunk.length;
        item.onWritten?.();
      }
    }
    this.kick();
    this.checkDrained();
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    this.held = [];
    this.checkDrained();
  }

  status() {
    return {
      bytesIn: this.bytesIn,
      bytesOut: this.bytesOut,
      bytesLost: this.bytesLost,
      waiting: this.queue.length + this.held.length,
      dead: this.dead,
    };
  }
}

/** One connection from the app, and its connection to the relay. */
class Link {
  constructor(proxy, id, client) {
    this.proxy = proxy;
    this.id = id;
    this.client = client;
    this.since = Date.now();
    /** Its room, from the upgrade request's path (null until it is read). */
    this.room = null;
    this.silent = false;
    this.closed = false;
    this.cutting = false;
    this.dropTimer = null;
    this.trackers = { up: new FrameTracker(), down: new FrameTracker() };
    this.upstream = createConnection({
      host: proxy.target.host,
      port: proxy.target.port,
      allowHalfOpen: true,
    });
    this.pipes = {
      up: new Pipe(proxy, this, "up", this.upstream),
      down: new Pipe(proxy, this, "down", client),
    };
    client.setNoDelay(true);
    this.upstream.setNoDelay(true);
    client.on("data", (chunk) => this.fromApp(chunk));
    this.upstream.on("data", (chunk) => this.fromRelay(chunk));
    client.on("end", () => this.pipes.up.end());
    this.upstream.on("end", () => this.pipes.down.end());
    for (const socket of [client, this.upstream]) {
      socket.on("error", () => undefined); // a reset ends in "close"
      socket.on("close", () => this.close("reset"));
    }
    this.scheduleRandomDrop();
  }

  fromApp(chunk) {
    if (this.cutting) return;
    if (this.room === null) {
      this.room = /^GET \/v\d+\/\w+\/([0-9A-Za-z]+)/.exec(chunk.toString("latin1"))?.[1] ?? "";
      // Its room is offline: refused as soon as it says which room it is for.
      if (this.proxy.roomOffline(this.room)) {
        this.proxy.counters.refused++;
        this.reset();
        return;
      }
    }
    const { starts, ends } = this.trackers.up.push(chunk);
    const cut = this.proxy.pendingCut;
    if (cut === "before-send") {
      const sealed = starts.find(isSealed);
      if (sealed) {
        this.proxy.pendingCut = null;
        this.proxy.counters.cuts++;
        this.cutting = true;
        if (sealed.headerStart > 0) this.pipes.up.push(chunk.subarray(0, sealed.headerStart));
        this.pipes.up.whenDrained(() => this.reset());
        return;
      }
    }
    if (cut === "after-send") {
      const sealed = ends.find(isSealed);
      if (sealed) {
        this.proxy.pendingCut = null;
        this.proxy.counters.cuts++;
        this.cutting = true;
        // The relay gets the whole frame; from the moment it has it, nothing comes back.
        this.pipes.up.push(chunk.subarray(0, sealed.end), () => {
          this.pipes.down.dead = true;
        });
        this.pipes.up.whenDrained(() => {
          this.pipes.down.dead = true;
          setTimeout(() => this.reset(), this.proxy.cutGraceMs);
        });
        return;
      }
    }
    this.pipes.up.push(chunk);
  }

  fromRelay(chunk) {
    this.trackers.down.push(chunk);
    this.pipes.down.push(chunk);
  }

  scheduleRandomDrop() {
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.dropTimer = null;
    const rate = this.proxy.faults.randomDropsPerMinute;
    if (this.closed || !(rate > 0)) return;
    // Exponential waits: drops at random, `rate` a minute on average.
    const wait = (-Math.log(1 - this.proxy.random()) / rate) * 60_000;
    this.dropTimer = setTimeout(() => {
      this.proxy.counters.randomDrops++;
      this.reset();
    }, wait);
  }

  /** Both ends see the connection reset (RST), or closed (FIN) with `mode` "close". */
  reset(mode = "reset") {
    if (this.closed) return;
    for (const socket of [this.client, this.upstream]) {
      if (mode === "close") socket.end();
      else if (typeof socket.resetAndDestroy === "function" && socket.readyState !== "opening")
        socket.resetAndDestroy();
      else socket.destroy();
    }
    if (mode !== "close") this.close("reset");
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    if (this.dropTimer) clearTimeout(this.dropTimer);
    this.pipes.up.stop();
    this.pipes.down.stop();
    this.client.destroy();
    this.upstream.destroy();
    this.proxy.links.delete(this.id);
  }

  status() {
    return {
      id: this.id,
      room: this.room,
      ageMs: Date.now() - this.since,
      silent: this.silent,
      up: { ...this.pipes.up.status(), frames: this.trackers.up.frames },
      down: { ...this.pipes.down.status(), frames: this.trackers.down.frames },
    };
  }
}

/**
 * Starts a proxy on `listen` (port 0: any free port) that forwards to
 * `target`, with its control API on `control` (null: none; 0: any free port).
 */
export async function startChaosProxy({
  listen = 0,
  host = "127.0.0.1",
  target,
  control = null,
  seed = 1,
  cutGraceMs = CUT_GRACE_MS,
  name = "proxy",
}) {
  const proxy = {
    name,
    target,
    faults: normalFaults(),
    random: seededRandom(seed),
    links: new Map(),
    nextId: 1,
    stalled: false,
    stallTimer: null,
    refuseUntil: 0,
    /** Rooms offline (by the start of their name), and until when. */
    roomsOffline: new Map(),
    roomOffline(room) {
      for (const [start, until] of this.roomsOffline)
        if (room.startsWith(start) && Date.now() < until) return true;
      return false;
    },
    offlineTimer: null,
    pendingCut: null,
    cutGraceMs,
    counters: { connections: 0, refused: 0, drops: 0, randomDrops: 0, cuts: 0 },
  };

  // Half-closes are passed on in order, behind the data before them (Pipe.end).
  const server = createServer({ allowHalfOpen: true }, (client) => {
    if (Date.now() < proxy.refuseUntil) {
      proxy.counters.refused++;
      client.on("error", () => undefined);
      client.resetAndDestroy();
      return;
    }
    proxy.counters.connections++;
    const id = proxy.nextId++;
    proxy.links.set(id, new Link(proxy, id, client));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(listen, host, resolve);
  });

  const api = {
    get port() {
      return server.address().port;
    },
    controlPort: null,
    get faults() {
      return structuredClone(proxy.faults);
    },
    /** Merges `change` into the faults (see `mergeFaults`). */
    set(change) {
      proxy.faults = mergeFaults(proxy.faults, change);
      for (const link of proxy.links.values()) link.scheduleRandomDrop();
      return api.status();
    },
    /** Resets (or closes, with "close") every current connection. */
    drop(mode = "reset") {
      if (mode !== "reset" && mode !== "close") throw new Error('mode must be "reset" or "close"');
      for (const link of [...proxy.links.values()]) {
        proxy.counters.drops++;
        link.reset(mode);
      }
      return api.status();
    },
    /** The current connections go silent both ways and stay open. New ones work. */
    halfOpen() {
      for (const link of proxy.links.values()) {
        link.silent = true;
        link.pipes.up.dead = true;
        link.pipes.down.dead = true;
      }
      return api.status();
    },
    /** Holds all traffic for `seconds` (or until `clear`), then delivers it. */
    stall(seconds = null) {
      proxy.stalled = true;
      if (proxy.stallTimer) clearTimeout(proxy.stallTimer);
      proxy.stallTimer =
        seconds === null ? null : setTimeout(() => api.unstall(), number("seconds", seconds) * 1000);
      return api.status();
    },
    unstall({ duplicateUp = false } = {}) {
      if (proxy.stallTimer) clearTimeout(proxy.stallTimer);
      proxy.stallTimer = null;
      if (!proxy.stalled) return;
      proxy.stalled = false;
      for (const link of proxy.links.values()) {
        link.pipes.up.release(duplicateUp);
        link.pipes.down.release();
      }
    },
    /**
     * The network is gone for `seconds`: current connections are reset (with
     * `silent`, they go silent instead, as when Wi-Fi drops without a word),
     * and new ones are refused until it is back.
     */
    offline(seconds, { silent = false, room = null } = {}) {
      number("seconds", seconds);
      if (room !== null) {
        if (typeof room !== "string" || !/^[0-9A-Za-z]+$/.test(room))
          throw new Error("room must be letters and digits");
        proxy.roomsOffline.set(room.toUpperCase(), Date.now() + seconds * 1000);
        for (const link of [...proxy.links.values()]) {
          if (!link.room?.startsWith(room.toUpperCase())) continue;
          proxy.counters.drops++;
          link.reset();
        }
        return api.status();
      }
      proxy.refuseUntil = Date.now() + seconds * 1000;
      if (silent) api.halfOpen();
      else api.drop("reset");
      if (proxy.offlineTimer) clearTimeout(proxy.offlineTimer);
      proxy.offlineTimer = setTimeout(() => {
        proxy.offlineTimer = null;
      }, seconds * 1000);
      return api.status();
    },
    /** Refuses new connections (until `clear`), or accepts them again. */
    refuse(on = true) {
      proxy.refuseUntil = on ? Number.POSITIVE_INFINITY : 0;
      return api.status();
    },
    /** Arms a one-shot cut at the app's next sealed frame: "after-send" or "before-send". */
    cut(when) {
      if (when !== "after-send" && when !== "before-send")
        throw new Error('when must be "after-send" or "before-send"');
      proxy.pendingCut = when;
      return api.status();
    },
    /** Back to normal: no faults, no stall, connections accepted. Broken connections stay broken. */
    clear() {
      proxy.faults = normalFaults();
      proxy.refuseUntil = 0;
      proxy.roomsOffline.clear();
      proxy.pendingCut = null;
      if (proxy.offlineTimer) clearTimeout(proxy.offlineTimer);
      proxy.offlineTimer = null;
      api.unstall();
      for (const link of proxy.links.values()) link.scheduleRandomDrop();
      return api.status();
    },
    status() {
      const offlineMs = proxy.refuseUntil - Date.now();
      return {
        name: proxy.name,
        port: api.port,
        target: `${proxy.target.host}:${proxy.target.port}`,
        faults: structuredClone(proxy.faults),
        stalled: proxy.stalled,
        refusing: offlineMs > 0,
        offlineMs: Number.isFinite(offlineMs) ? Math.max(0, offlineMs) : null,
        pendingCut: proxy.pendingCut,
        counters: { ...proxy.counters },
        links: [...proxy.links.values()].map((link) => link.status()),
      };
    },
    /** Stops the proxy and its control API, and closes every connection. */
    async close() {
      api.clear();
      for (const link of [...proxy.links.values()]) link.close();
      await new Promise((resolve) => server.close(() => resolve()));
      if (controlServer) await new Promise((resolve) => controlServer.close(() => resolve()));
    },
  };

  let controlServer = null;
  if (control !== null) {
    controlServer = createControlServer(api);
    await new Promise((resolve, reject) => {
      controlServer.once("error", reject);
      controlServer.listen(control, "127.0.0.1", resolve);
    });
    api.controlPort = controlServer.address().port;
  }
  return api;
}

/**
 * One control request (`method`, `path`, the JSON body as `input`) for the
 * proxy `api`: returns `{status, body}`. Shared by the proxy's own control
 * API and `pnpm online:local`'s, which puts `/A` or `/B` in front.
 */
export function handleControl(api, method, path, input) {
  try {
    switch (`${method} ${path}`) {
      case "GET /status":
        return { status: 200, body: api.status() };
      case "POST /faults":
        return { status: 200, body: api.set(input) };
      case "POST /drop":
        return { status: 200, body: api.drop(input.mode) };
      case "POST /halfopen":
        return { status: 200, body: api.halfOpen() };
      case "POST /stall":
        return { status: 200, body: api.stall(input.seconds ?? null) };
      case "POST /offline":
        return {
          status: 200,
          body: api.offline(input.seconds, { silent: input.silent === true, room: input.room ?? null }),
        };
      case "POST /refuse":
        return { status: 200, body: api.refuse(input.on !== false) };
      case "POST /cut":
        return { status: 200, body: api.cut(input.when) };
      case "POST /clear":
        return { status: 200, body: api.clear() };
      default:
        return { status: 404, body: { error: `no such request: ${method} ${path}` } };
    }
  } catch (err) {
    return { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
  }
}

/**
 * A small JSON API on 127.0.0.1: reads each request's body and passes
 * `(method, path, input)` to `handle`, which returns `{status, body}` (or a
 * promise of it).
 */
export function jsonServer(handle) {
  return createHttpServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10_000) req.destroy();
    });
    req.on("end", async () => {
      let answer;
      try {
        const input = body ? JSON.parse(body) : {};
        answer = await handle(req.method ?? "GET", new URL(req.url ?? "/", "http://x").pathname, input);
      } catch (err) {
        answer = { status: 400, body: { error: err instanceof Error ? err.message : String(err) } };
      }
      res.writeHead(answer.status, { "content-type": "application/json" });
      res.end(JSON.stringify(answer.body));
    });
  });
}

/** The proxy's own control API. */
function createControlServer(api) {
  return jsonServer((method, path, input) => handleControl(api, method, path, input));
}

/** `--name value` options from the command line. */
function options(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (!key.startsWith("--")) throw new Error(`unexpected ${key}`);
    out[key.slice(2)] = argv[++i];
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const o = options(process.argv.slice(2));
  const [host, port] = (o.target ?? "127.0.0.1:8799").split(":");
  const proxy = await startChaosProxy({
    listen: Number(o.listen ?? 0),
    target: { host, port: Number(port) },
    control: Number(o.control ?? 0),
    seed: Number(o.seed ?? 1),
    name: o.name ?? "proxy",
  });
  console.log(
    `chaos proxy ${proxy.port} → ${host}:${port}, control http://127.0.0.1:${proxy.controlPort} (Ctrl-C stops it)`,
  );
  const stop = () => void proxy.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
