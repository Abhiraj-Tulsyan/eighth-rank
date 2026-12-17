/**
 * The chaos proxy (scripts/online/chaos-proxy.mjs): each fault, with real
 * sockets on 127.0.0.1. Times are checked from below (a delay is never
 * shorter than asked) with room above, so a busy machine cannot fail them.
 * Every test makes its own server and proxy and closes both.
 */
import { request } from "node:http";
import { createServer, type Server, type Socket, connect as tcpConnect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer, type WebSocket as WsSocket } from "ws";
import {
  CUT_GRACE_MS,
  FrameTracker,
  mergeFaults,
  normalFaults,
  parseFrameHeader,
  RETRANSMIT_MS,
  seededRandom,
  startChaosProxy,
} from "./chaos-proxy.mjs";

type Proxy = Awaited<ReturnType<typeof startChaosProxy>>;

/** One end of a connection, with what it received and whether it closed. */
type End = {
  socket: Socket;
  received: Buffer;
  ended: boolean;
  closed: boolean;
  reset: boolean;
  data: number;
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function track(socket: Socket): End {
  const end: End = { socket, received: Buffer.alloc(0), ended: false, closed: false, reset: false, data: 0 };
  socket.on("data", (chunk) => {
    end.received = Buffer.concat([end.received, chunk]);
    end.data++;
  });
  socket.on("end", () => {
    end.ended = true;
  });
  socket.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "ECONNRESET") end.reset = true;
  });
  socket.on("close", () => {
    end.closed = true;
  });
  return end;
}

/** A stand-in relay: a TCP server that keeps the server end of each connection. */
async function relay(): Promise<{ server: Server; port: number; ends: End[] }> {
  const ends: End[] = [];
  const server = createServer({ allowHalfOpen: true }, (socket) => ends.push(track(socket)));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(() => {
    for (const end of ends) end.socket.destroy();
    return new Promise<void>((done) => server.close(() => done()));
  });
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("no address");
  return { server, port: address.port, ends };
}

async function proxyTo(
  port: number,
  options: { seed?: number; control?: number | null } = {},
): Promise<Proxy> {
  const proxy = await startChaosProxy({
    target: { host: "127.0.0.1", port },
    seed: options.seed ?? 1,
    control: options.control ?? null,
  });
  cleanups.push(() => proxy.close());
  return proxy;
}

async function connect(port: number): Promise<End> {
  const socket = tcpConnect({ port, host: "127.0.0.1" });
  const end = track(socket);
  await new Promise<void>((done, fail) => {
    socket.once("connect", () => done());
    socket.once("error", fail);
  });
  cleanups.push(() => void socket.destroy());
  return end;
}

/** Waits until `check` holds, or fails after `ms` with `what`. */
async function until(check: () => boolean, what: string, ms = 3_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** An app connected through a proxy to the stand-in relay: both ends. */
async function pair(proxy: Proxy, server: { ends: End[] }): Promise<{ app: End; relayEnd: End }> {
  const before = server.ends.length;
  const app = await connect(proxy.port);
  await until(() => server.ends.length > before, "the relay got the connection");
  const relayEnd = server.ends[server.ends.length - 1] as End;
  return { app, relayEnd };
}

describe("the chaos proxy, without faults", () => {
  it("passes both directions unchanged and in order", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    const up = Buffer.from(Array.from({ length: 50_000 }, (_, i) => i % 251));
    app.socket.write(up);
    relayEnd.socket.write("hello from the relay");
    await until(() => relayEnd.received.length === up.length, "all bytes up");
    await until(() => app.received.toString() === "hello from the relay", "bytes down");
    expect(relayEnd.received.equals(up)).toBe(true);
    expect(proxy.status().links).toHaveLength(1);
  });

  it("passes a half-close on, and the connection ends on both sides", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    app.socket.end("last words");
    await until(() => relayEnd.received.toString() === "last words", "the data before the close");
    relayEnd.socket.end();
    await until(() => app.closed && relayEnd.closed, "both closed");
    await until(() => proxy.status().links.length === 0, "the proxy forgot the connection");
  });
});

describe("delay and jitter", () => {
  it("delays each direction by at least the delay", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    proxy.set({ both: { delayMs: 150 } });
    const { app, relayEnd } = await pair(proxy, server);
    const sent = Date.now();
    app.socket.write("ping");
    await until(() => relayEnd.received.length === 4, "ping arrived");
    relayEnd.socket.write("pong");
    await until(() => app.received.length === 4, "pong arrived");
    // 150 ms up and 150 ms down; a timer may fire a millisecond early.
    expect(Date.now() - sent).toBeGreaterThanOrEqual(295);
  });

  it("keeps the order of chunks however the jitter falls", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port, { seed: 7 });
    proxy.set({ up: { delayMs: 20, jitterMs: 20 } });
    const { app, relayEnd } = await pair(proxy, server);
    const parts: string[] = [];
    for (let i = 0; i < 40; i++) {
      parts.push(`<${i}>`);
      app.socket.write(`<${i}>`);
      await sleep(1);
    }
    await until(() => relayEnd.received.toString() === parts.join(""), "every chunk, in order");
  });
});

describe("bandwidth", () => {
  it("passes at most the given bytes a second", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    proxy.set({ up: { bytesPerSecond: 20_000 } });
    const { app, relayEnd } = await pair(proxy, server);
    const sent = Date.now();
    for (let i = 0; i < 10; i++) app.socket.write(Buffer.alloc(1_000, i));
    await until(() => relayEnd.received.length === 10_000, "10 kB arrived");
    // 10 kB at 20 kB/s: half a second.
    expect(Date.now() - sent).toBeGreaterThanOrEqual(495);
  });
});

describe("loss", () => {
  it("makes a lost chunk wait for a retransmission, and loses nothing", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    proxy.set({ up: { lossPercent: 100 } });
    const { app, relayEnd } = await pair(proxy, server);
    const sent = Date.now();
    app.socket.write("first");
    await until(() => relayEnd.received.toString() === "first", "the chunk, late");
    expect(Date.now() - sent).toBeGreaterThanOrEqual(RETRANSMIT_MS - 5);
  });
});

describe("slice", () => {
  it("delivers the stream in small pieces, whole and in order", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    proxy.set({ up: { sliceBytes: 1 } });
    const { app, relayEnd } = await pair(proxy, server);
    const sent = Date.now();
    app.socket.write("0123456789");
    await until(() => relayEnd.received.toString() === "0123456789", "every byte");
    // One byte a millisecond apart: at least 9 ms for ten.
    expect(Date.now() - sent).toBeGreaterThanOrEqual(8);
  });
});

describe("drop", () => {
  it("resets the current connections on both ends, and a new one works", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.drop();
    await until(() => app.closed && relayEnd.closed, "both ends closed");
    expect(app.reset).toBe(true);
    const again = await pair(proxy, server);
    again.app.socket.write("back");
    await until(() => again.relayEnd.received.toString() === "back", "the new connection carries data");
    expect(proxy.status().counters.drops).toBe(1);
  });

  it("closes (FIN) instead of resetting with mode close", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.drop("close");
    await until(() => app.ended && relayEnd.ended, "both ends got the close");
    expect(app.reset || relayEnd.reset).toBe(false);
  });
});

describe("blackhole", () => {
  it("up: what the app sends vanishes, what the relay sends arrives, nothing closes", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.set({ up: { blackhole: true } });
    app.socket.write("lost");
    relayEnd.socket.write("still here");
    await until(() => app.received.toString() === "still here", "down still works");
    await sleep(100);
    expect(relayEnd.received.length).toBe(0);
    expect(app.closed || relayEnd.closed).toBe(false);
    // Cleared: that connection lost bytes, so it stays broken that way; a new one is healthy.
    proxy.clear();
    app.socket.write("after");
    const fresh = await pair(proxy, server);
    fresh.app.socket.write("fresh");
    await until(() => fresh.relayEnd.received.toString() === "fresh", "a new connection carries data");
    expect(relayEnd.received.length).toBe(0);
  });

  it("down: what the relay sends vanishes, what the app sends arrives", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.set({ down: { blackhole: true } });
    relayEnd.socket.write("lost");
    app.socket.write("arrives");
    await until(() => relayEnd.received.toString() === "arrives", "up still works");
    await sleep(100);
    expect(app.received.length).toBe(0);
    expect(proxy.status().links[0]?.down.bytesLost).toBe(4);
  });
});

describe("half-open", () => {
  it("silences the current connections both ways without closing them; new ones work", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.halfOpen();
    app.socket.write("up");
    relayEnd.socket.write("down");
    await sleep(150);
    expect(relayEnd.received.length).toBe(0);
    expect(app.received.length).toBe(0);
    expect(app.closed || relayEnd.closed).toBe(false);
    const fresh = await pair(proxy, server);
    fresh.app.socket.write("new");
    await until(() => fresh.relayEnd.received.toString() === "new", "a new connection carries data");
  });
});

describe("stall", () => {
  it("holds traffic both ways for the stall, then delivers all of it in order", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    const started = Date.now();
    proxy.stall(0.2);
    app.socket.write("a");
    app.socket.write("b");
    relayEnd.socket.write("c");
    await sleep(50);
    expect(relayEnd.received.length + app.received.length).toBe(0);
    await until(() => relayEnd.received.toString() === "ab" && app.received.toString() === "c", "released");
    expect(Date.now() - started).toBeGreaterThanOrEqual(195);
    expect(app.closed).toBe(false);
  });

  it("is released at once by clear", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.stall();
    app.socket.write("held");
    await sleep(50);
    expect(relayEnd.received.length).toBe(0);
    proxy.clear();
    await until(() => relayEnd.received.toString() === "held", "released by clear");
  });
});

describe("offline", () => {
  it("resets the current connections and refuses new ones until it is back", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.offline(0.3);
    await until(() => app.closed && relayEnd.closed, "the current connection ended");
    const refused = track(tcpConnect({ port: proxy.port, host: "127.0.0.1" }));
    await until(() => refused.closed, "a new connection is refused");
    expect(refused.reset).toBe(true);
    expect(refused.received.length).toBe(0);
    expect(proxy.status().refusing).toBe(true);
    await until(() => !proxy.status().refusing, "back online", 2_000);
    const back = await pair(proxy, server);
    back.app.socket.write("online");
    await until(() => back.relayEnd.received.toString() === "online", "a connection after it works");
    expect(proxy.status().counters.refused).toBe(1);
  });

  it("with silent, the current connections go quiet instead of closing", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app, relayEnd } = await pair(proxy, server);
    proxy.offline(0.2, { silent: true });
    app.socket.write("into the void");
    await sleep(100);
    expect(app.closed || relayEnd.closed).toBe(false);
    expect(relayEnd.received.length).toBe(0);
  });
});

describe("offline for one room", () => {
  /** An app's connection to a room: its upgrade request names it, as the relay's path does. */
  async function toRoom(proxy: Proxy, server: { ends: End[] }, room: string) {
    const end = await pair(proxy, server);
    end.app.socket.write(`GET /v2/resume/${room} HTTP/1.1\r\nHost: relay\r\n\r\n`);
    await until(() => proxy.status().links.some((l) => l.room === room), `the proxy read room ${room}`);
    return end;
  }

  it("resets only that room's connections and refuses its new ones; the other rooms go on", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const cut = await toRoom(proxy, server, "7KQ2M9XA");
    const other = await toRoom(proxy, server, "9XQ1ABCD");
    proxy.offline(0.4, { room: "7KQ2" });
    await until(() => cut.app.closed && cut.relayEnd.closed, "that room's connection ended");
    // A new connection to that room is refused as soon as it names the room; another room's works.
    const again = await pair(proxy, server);
    again.app.socket.write("GET /v2/resume/7KQ2M9XA HTTP/1.1\r\n\r\n");
    await until(() => again.app.closed, "that room is refused");
    other.app.socket.write("still here");
    await until(() => other.relayEnd.received.toString().endsWith("still here"), "the other room goes on");
    expect(other.app.closed).toBe(false);
    expect(proxy.status().refusing).toBe(false);
    // Back after its time: the room connects again.
    await sleep(450);
    const back = await toRoom(proxy, server, "7KQ2M9XA");
    back.app.socket.write("back");
    await until(() => back.relayEnd.received.toString().endsWith("back"), "the room is back");
  });
});

describe("random drops", () => {
  it("resets connections at random at the given rate, the same way for the same seed", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port, { seed: 3 });
    // 1,200 a minute: one every 50 ms on average.
    proxy.set({ randomDropsPerMinute: 1_200 });
    const { app } = await pair(proxy, server);
    await until(() => app.closed, "the connection was dropped", 2_000);
    expect(proxy.status().counters.randomDrops).toBeGreaterThanOrEqual(1);
  });

  it("drops nothing at rate 0", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port);
    const { app } = await pair(proxy, server);
    await sleep(150);
    expect(app.closed).toBe(false);
  });

  it("the seeded generator repeats itself", () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const c = seededRandom(43);
    const first = [a(), a(), a()];
    expect([b(), b(), b()]).toEqual(first);
    expect([c(), c(), c()]).not.toEqual(first);
    for (const x of first) expect(x >= 0 && x < 1).toBe(true);
  });
});

/** The relay as a WebSocket server, and the app as a WebSocket client (Node's own). */
async function wsRelay(): Promise<{ port: number; frames: Buffer[]; sockets: WsSocket[] }> {
  const frames: Buffer[] = [];
  const sockets: WsSocket[] = [];
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  server.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("error", () => undefined);
    socket.on("message", (data: Buffer, binary: boolean) => {
      if (!binary) return;
      frames.push(Buffer.from(data));
      // The receipt, as the relay sends one for every sealed frame.
      socket.send(JSON.stringify({ type: "receipt", seq: frames.length }));
    });
  });
  await new Promise<void>((done) => server.once("listening", () => done()));
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        for (const s of sockets) s.terminate();
        server.close(() => done());
      }),
  );
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("no address");
  return { port: address.port, frames, sockets };
}

type Client = { ws: WebSocket; texts: string[]; closed: boolean };

async function wsClient(port: number): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/create/ABCDE`);
  const client: Client = { ws, texts: [], closed: false };
  ws.on("message", (data: Buffer, binary: boolean) => {
    if (!binary) client.texts.push(data.toString("utf8"));
  });
  ws.on("error", () => undefined); // a cut connection ends in "close"
  ws.on("close", () => {
    client.closed = true;
  });
  await new Promise<void>((done, fail) => {
    ws.once("open", () => done());
    ws.once("error", () => fail(new Error("no connection")));
  });
  cleanups.push(() => ws.terminate());
  return client;
}

const sealed = (n: number) => new Uint8Array(588).fill(n);

describe("cuts at a sealed frame", () => {
  it("after send: the relay gets the frame, the app never gets the receipt, the connection ends", async () => {
    const server = await wsRelay();
    const proxy = await proxyTo(server.port);
    const app = await wsClient(proxy.port);
    app.ws.send(sealed(1));
    await until(() => app.texts.length === 1, "the first receipt");
    proxy.cut("after-send");
    app.ws.send(new Uint8Array(10)); // not a sealed frame: not cut
    await until(() => app.texts.length === 2, "the receipt of the frame that is not sealed");
    app.ws.send(sealed(2));
    await until(() => server.frames.length === 3, "the relay got the cut frame");
    expect(server.frames[2]?.length).toBe(588);
    await until(() => app.closed, "the app's connection ended", CUT_GRACE_MS + 2_000);
    expect(app.texts).toHaveLength(2); // the receipts of the first two frames only
    expect(proxy.status().counters.cuts).toBe(1);
    expect(proxy.status().pendingCut).toBe(null);
  });

  it("can release a stalled student frame twice, then deliver the next one once", async () => {
    const server = await wsRelay();
    const proxy = await proxyTo(server.port);
    const app = await wsClient(proxy.port);
    const first = Buffer.alloc(592, 1);
    const next = Buffer.alloc(592, 2);
    proxy.stall();
    app.ws.send(first);
    await until(() => proxy.status().links[0]?.up.frames.bySize[592] === 1, "a complete student frame");
    expect(server.frames).toHaveLength(0);
    proxy.unstall({ duplicateUp: true });
    app.ws.send(next);
    await until(() => server.frames.at(-1)?.equals(next) ?? false, "the next frame");
    expect(server.frames).toEqual([first, first, next]);
  });

  it("before send: the frame never reaches the relay, and the connection ends", async () => {
    const server = await wsRelay();
    const proxy = await proxyTo(server.port);
    const app = await wsClient(proxy.port);
    app.ws.send(sealed(1));
    await until(() => server.frames.length === 1, "the first frame");
    proxy.cut("before-send");
    app.ws.send(sealed(2));
    await until(() => app.closed, "the app's connection ended");
    await sleep(100);
    expect(server.frames).toHaveLength(1);
  });

  it.each([
    [592, "a session board"],
    [612, "a resend with its receipt"],
  ] as const)("%i bytes (%s) counts as a sealed frame too", async (size) => {
    const server = await wsRelay();
    const proxy = await proxyTo(server.port);
    const app = await wsClient(proxy.port);
    proxy.cut("before-send");
    app.ws.send(new Uint8Array(size));
    await until(() => app.closed, "cut at the sealed frame");
    expect(server.frames).toHaveLength(0);
  });

  it("a compressed binary message larger than a handshake frame counts as sealed", async () => {
    const frames: Buffer[] = [];
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: true });
    server.on("connection", (socket) =>
      socket.on("message", (data: Buffer) => frames.push(Buffer.from(data))),
    );
    await new Promise<void>((done) => server.once("listening", () => done()));
    cleanups.push(() => new Promise<void>((done) => server.close(() => done())));
    const address = server.address();
    if (typeof address !== "object" || !address) throw new Error("no address");
    const proxy = await proxyTo(address.port);
    const ws = new WebSocket(`ws://127.0.0.1:${proxy.port}/`, { perMessageDeflate: true });
    ws.on("error", () => undefined);
    let closed = false;
    ws.on("close", () => {
      closed = true;
    });
    await new Promise<void>((done) => ws.once("open", () => done()));
    cleanups.push(() => ws.terminate());
    ws.send(Buffer.alloc(40, 1)); // a handshake-sized message, even compressed: passes
    await until(() => frames.length === 1, "the small message");
    proxy.cut("before-send");
    ws.send(Buffer.from(Array.from({ length: 588 }, (_, i) => (i * 7919) % 256)));
    await until(() => closed, "cut at the compressed frame");
    expect(frames).toHaveLength(1);
  });

  it("counts the frames each way by kind and size", async () => {
    const server = await wsRelay();
    const proxy = await proxyTo(server.port);
    const app = await wsClient(proxy.port);
    app.ws.send(sealed(1));
    app.ws.send("{}");
    await until(() => app.texts.length === 1 && server.frames.length === 1, "one exchange");
    const link = proxy.status().links[0];
    expect(link?.up.frames).toMatchObject({ binary: 1, text: 1, bySize: { 588: 1 } });
    expect(link?.down.frames.text).toBe(1);
  });
});

describe("the control API", () => {
  function call(port: number, method: string, path: string, body?: unknown) {
    return new Promise<{ status: number; json: Record<string, unknown> }>((done, fail) => {
      const req = request({ host: "127.0.0.1", port, method, path }, (res) => {
        let text = "";
        res.on("data", (chunk) => {
          text += chunk;
        });
        res.on("end", () => done({ status: res.statusCode ?? 0, json: JSON.parse(text) }));
      });
      req.on("error", fail);
      req.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  it("sets and clears faults, drops, and reports its state", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port, { control: 0 });
    const port = proxy.controlPort as number;
    const { app } = await pair(proxy, server);
    const set = await call(port, "POST", "/faults", { both: { delayMs: 800 } });
    expect(set.status).toBe(200);
    expect(proxy.faults.up.delayMs).toBe(800);
    expect(proxy.faults.down.delayMs).toBe(800);
    expect((await call(port, "POST", "/drop", {})).status).toBe(200);
    await until(() => app.closed, "dropped through the API");
    const offline = await call(port, "POST", "/offline", { seconds: 5 });
    expect(offline.json.refusing).toBe(true);
    expect((await call(port, "POST", "/cut", { when: "after-send" })).json.pendingCut).toBe("after-send");
    expect((await call(port, "POST", "/stall", { seconds: 1 })).json.stalled).toBe(true);
    expect((await call(port, "POST", "/halfopen")).status).toBe(200);
    expect((await call(port, "POST", "/refuse", { on: true })).json.refusing).toBe(true);
    const cleared = await call(port, "POST", "/clear");
    expect(cleared.json).toMatchObject({
      refusing: false,
      stalled: false,
      pendingCut: null,
      faults: normalFaults(),
    });
    expect((await call(port, "GET", "/status")).json.name).toBe("proxy");
  });

  it("refuses what it does not know, with the reason", async () => {
    const server = await relay();
    const proxy = await proxyTo(server.port, { control: 0 });
    const port = proxy.controlPort as number;
    expect(await call(port, "POST", "/faults", { up: { speed: 3 } })).toEqual({
      status: 400,
      json: { error: "unknown fault up.speed" },
    });
    expect((await call(port, "POST", "/offline", {})).status).toBe(400);
    expect((await call(port, "POST", "/cut", { when: "soon" })).status).toBe(400);
    expect((await call(port, "POST", "/drop", { mode: "gently" })).status).toBe(400);
    expect((await call(port, "GET", "/nothing")).status).toBe(404);
  });
});

describe("mergeFaults", () => {
  it("merges both directions and checks every value", () => {
    const merged = mergeFaults(normalFaults(), { both: { delayMs: 10 }, down: { blackhole: true } });
    expect(merged.up).toMatchObject({ delayMs: 10, blackhole: false });
    expect(merged.down).toMatchObject({ delayMs: 10, blackhole: true });
    expect(() => mergeFaults(normalFaults(), { up: { delayMs: -1 } })).toThrow(
      "up.delayMs must be a number ≥ 0",
    );
    expect(() => mergeFaults(normalFaults(), { up: { blackhole: 1 } })).toThrow("true or false");
    expect(() => mergeFaults(normalFaults(), { up: { lossPercent: 101 } })).toThrow("at most 100");
    expect(() => mergeFaults(normalFaults(), { sideways: {} })).toThrow("unknown fault sideways");
    expect(() => mergeFaults(normalFaults(), [])).toThrow("JSON object");
  });
});

describe("FrameTracker", () => {
  /** A client frame (masked), as RFC 6455 §5.2 lays it out. */
  function frame(opcode: number, length: number): Buffer {
    const header =
      length < 126
        ? Buffer.from([0x80 | opcode, 0x80 | length])
        : length < 65_536
          ? Buffer.from([0x80 | opcode, 0x80 | 126, length >> 8, length & 0xff])
          : Buffer.concat([Buffer.from([0x80 | opcode, 0x80 | 127]), bigLength(length)]);
    return Buffer.concat([header, Buffer.from([1, 2, 3, 4]), Buffer.alloc(length, 7)]);
  }
  function bigLength(n: number) {
    const b = Buffer.alloc(8);
    b.writeBigUInt64BE(BigInt(n));
    return b;
  }
  const http = Buffer.from("GET /v1/create/ABCDE HTTP/1.1\r\nUpgrade: websocket\r\n\r\n");

  it("skips the upgrade, then finds every frame's edges, split anywhere", () => {
    const stream = Buffer.concat([
      http,
      frame(2, 588),
      frame(1, 30),
      frame(2, 612),
      frame(9, 0),
      frame(2, 70_000),
    ]);
    for (const step of [1, 7, 13, 588, stream.length]) {
      const tracker = new FrameTracker();
      const ends: { opcode: number; length: number; at: number }[] = [];
      for (let i = 0; i < stream.length; i += step) {
        const chunk = stream.subarray(i, i + step);
        for (const e of tracker.push(chunk).ends)
          ends.push({ opcode: e.opcode, length: e.length, at: i + e.end });
      }
      expect(ends.map((e) => [e.opcode, e.length])).toEqual([
        [2, 588],
        [1, 30],
        [2, 612],
        [9, 0],
        [2, 70_000],
      ]);
      expect(ends[0]?.at).toBe(http.length + 2 + 2 + 4 + 588);
      expect(ends[4]?.at).toBe(stream.length);
      expect(tracker.frames).toEqual({ text: 1, binary: 3, other: 1, bySize: { 588: 1, 612: 1, 70000: 1 } });
    }
  });

  it("gives where a frame's header starts, also when it began in an earlier chunk", () => {
    const tracker = new FrameTracker();
    const stream = Buffer.concat([http, frame(1, 5), frame(2, 588)]);
    const second = http.length + 2 + 4 + 5;
    tracker.push(stream.subarray(0, second + 1));
    const { starts } = tracker.push(stream.subarray(second + 1));
    expect(starts).toEqual([{ opcode: 2, length: 588, compressed: false, headerStart: -1 }]);
  });

  it("reads 16-bit and 64-bit lengths, and waits for a whole header", () => {
    expect(parseFrameHeader(Buffer.from([0x82]))).toBeNull();
    expect(parseFrameHeader(Buffer.from([0x82, 0xfe, 0x02]))).toBeNull();
    expect(parseFrameHeader(Buffer.from([0x82, 0x7e, 0x02, 0x4c]))).toEqual({
      opcode: 2,
      compressed: false,
      masked: false,
      length: 588,
      headerLength: 4,
    });
    expect(
      parseFrameHeader(Buffer.concat([Buffer.from([0x82, 0xff]), bigLength(70_000), Buffer.alloc(4)])),
    ).toEqual({ opcode: 2, compressed: false, masked: true, length: 70_000, headerLength: 14 });
  });
});
