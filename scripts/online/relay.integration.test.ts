/**
 * The local set-up for online play, before the apps can play: the real relay
 * (`wrangler dev --local`, scripts/online/relay.mjs), one chaos proxy per side
 * and two scripted fake apps that speak the relay contract
 * (scripts/online/fake-app.mjs). Each test starts its own relay and proxies on
 * free ports, in a fresh folder, and stops them by process id.
 *
 * Run with `pnpm online:integration` (not part of `pnpm test`: each test
 * starts a workerd). Skipped when this checkout has no relay.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startChaosProxy } from "./chaos-proxy.mjs";
import {
  FakeConnection,
  randomRoom,
  readStamped,
  resume,
  sealedFrame,
  sendSealed,
  stampFloor,
  startGame,
} from "./fake-app.mjs";
import { freePorts, groupMembers } from "./processes.mjs";
import { relayAvailable, startRelay } from "./relay.mjs";

type Relay = Awaited<ReturnType<typeof startRelay>>;
type Proxy = Awaited<ReturnType<typeof startChaosProxy>>;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A relay, and a proxy for each side in front of it. */
async function setUp(): Promise<{ relay: Relay; a: Proxy; b: Proxy; viaA: string; viaB: string }> {
  const runDir = mkdtempSync(join(tmpdir(), "eighth-rank-online-relay-"));
  cleanups.push(() => rmSync(runDir, { recursive: true, force: true }));
  const relay = await startRelay({ runDir });
  cleanups.push(async () => {
    const pid = relay.pid;
    await relay.stop();
    // Nothing of wrangler's is left (workerd, esbuild).
    if (pid) expect(groupMembers(pid)).toEqual([]);
  });
  const target = { host: "127.0.0.1", port: relay.port };
  const a = await startChaosProxy({ target, name: "A", seed: 1 });
  const b = await startChaosProxy({ target, name: "B", seed: 2 });
  cleanups.push(
    () => a.close(),
    () => b.close(),
  );
  return { relay, a, b, viaA: `ws://127.0.0.1:${a.port}`, viaB: `ws://127.0.0.1:${b.port}` };
}

/**
 * Ports another program holds, answering every request Forbidden as one of
 * wrangler's own servers does (closed after the test, with its connections).
 */
async function takenPorts(count: number): Promise<number[]> {
  const holders: Server[] = [];
  for (const port of await freePorts(count)) {
    const server = createServer((_req, res) => res.writeHead(403).end("Forbidden"));
    await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
    holders.push(server);
  }
  cleanups.push(async () => {
    for (const s of holders) s.closeAllConnections();
    await Promise.all(holders.map((s) => new Promise<void>((done) => s.close(() => done()))));
  });
  return holders.map((s) => (s.address() as AddressInfo).port);
}

describe.runIf(relayAvailable())("starting the relay on ports picked free", () => {
  it("ports picked free but taken before wrangler opens them: it starts again on others, and works", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "eighth-rank-online-relay-"));
    cleanups.push(() => rmSync(runDir, { recursive: true, force: true }));
    const taken = await takenPorts(2);
    let picks = 0;
    const relay = await startRelay({
      runDir,
      pickPorts: async (n) => (picks++ === 0 ? taken.slice(0, n) : freePorts(n)),
    });
    cleanups.push(async () => {
      const pid = relay.pid;
      await relay.stop();
      if (pid) expect(groupMembers(pid)).toEqual([]);
    });
    expect(picks).toBe(2);
    expect(taken).not.toContain(relay.port);
    expect(readFileSync(relay.logFile, "utf8")).toContain("Address already in use");
    // It works: two fake apps start a game through it.
    const game = await startGame(relay.url, relay.url);
    expect(game.creatorTicket.started).toBe(game.joinerTicket.started);
  });

  it("a port given that another program answers on: never taken for the relay, and the error says why", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "eighth-rank-online-relay-"));
    cleanups.push(() => rmSync(runDir, { recursive: true, force: true }));
    const [port] = await takenPorts(1);
    await expect(startRelay({ runDir, port, readyMs: 20_000 })).rejects.toThrow(/Address already in use/);
  });
});

describe.runIf(relayAvailable())("the relay, the chaos proxies and two fake apps", () => {
  it("start a game through both proxies; frames get receipts and arrive stamped", async () => {
    const { a, viaA, viaB } = await setUp();
    const game = await startGame(viaA, viaB);
    expect(game.creatorTicket.started).toBe(game.joinerTicket.started);
    const { frame, receipt } = await sendSealed(game.creator, "creator", 1, 1);
    expect(receipt.peer).toBe("here");
    const arrived = readStamped(await game.joiner.binary());
    expect(arrived.frame.equals(frame)).toBe(true);
    expect(arrived.stamp).toBe(receipt.stamp);
    expect(arrived.receipt.toString("base64url")).toBe(receipt.receipt);
    // A's link is slow: a receipt takes at least the two delays.
    a.set({ both: { delayMs: 250 } });
    const sent = Date.now();
    await sendSealed(game.creator, "creator", 1, 2);
    expect(Date.now() - sent).toBeGreaterThanOrEqual(495);
    const later = readStamped(await game.joiner.binary());
    expect(later.seq).toBe(2);
    expect(later.stamp).toBeGreaterThan(arrived.stamp);
  });

  it("a receipt lost with the connection: the friend has the frame once, the resend gets a new stamp", async () => {
    const { a, viaA, viaB } = await setUp();
    const game = await startGame(viaA, viaB);
    a.cut("after-send");
    const frame = sealedFrame("creator", 1, 1);
    game.creator.send(frame);
    const first = readStamped(await game.joiner.binary());
    expect(first.frame.equals(frame)).toBe(true);
    // The creator never sees the receipt: its connection ends first.
    const closed = await game.creator.closed();
    expect(closed.code).toBe(1006);
    expect(await game.joiner.json("peer")).toMatchObject({ state: "away" });
    // Back with the seat ticket; the friend hears it.
    const back = await resume(viaA, game.room, game.creatorTicket.ticket);
    expect(back.resumed).toMatchObject({ role: "creator", state: "started", peer: "here" });
    expect(await game.joiner.json("peer")).toMatchObject({ state: "here" });
    // Sent again without its receipt (it never came): stamped again, later (H4/P7 in online-testing.md).
    back.connection.send(frame);
    const again = readStamped(await game.joiner.binary());
    expect(again.frame.equals(frame)).toBe(true);
    expect(again.stamp).toBeGreaterThan(first.stamp);
  });

  it("offline: the friend is told away, connections are refused, and a resend with its receipt keeps its stamp", async () => {
    const { b, viaA, viaB } = await setUp();
    const game = await startGame(viaA, viaB);
    const { frame, receipt } = await sendSealed(game.joiner, "joiner", 1, 1);
    const delivered = readStamped(await game.creator.binary());
    b.offline(2);
    expect((await game.joiner.closed()).code).toBe(1006);
    expect(await game.creator.json("peer")).toMatchObject({ state: "away" });
    await expect(FakeConnection.open(viaB, "resume", game.room)).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 2_100));
    const back = await resume(
      viaB,
      game.room,
      game.joinerTicket.ticket,
      stampFloor(delivered.receipt, frame),
    );
    expect(back.resumed).toMatchObject({ role: "joiner", peer: "here" });
    expect(await game.creator.json("peer")).toMatchObject({ state: "here" });
    back.connection.send(Buffer.concat([frame, Buffer.from(receipt.receipt, "base64url")]));
    const resent = readStamped(await game.creator.binary());
    expect(resent.frame.equals(frame)).toBe(true);
    expect(resent.stamp).toBe(receipt.stamp);
  });

  it("half-open: the relay keeps the dead seat, a ping gets no pong, and resuming replaces it", async () => {
    const { a, viaA, viaB } = await setUp();
    const game = await startGame(viaA, viaB);
    a.halfOpen();
    game.creator.ping();
    expect(await game.creator.quiet(1_000)).toBe(true); // no pong: the app would reconnect now
    // The relay does not know: a frame to the creator is "delivered" into the void.
    const { receipt } = await sendSealed(game.joiner, "joiner", 1, 1);
    expect(receipt.peer).toBe("here");
    const back = await resume(viaA, game.room, game.creatorTicket.ticket);
    expect(back.resumed.peer).toBe("here");
    back.connection.ping();
    expect(await back.connection.next(5_000)).toEqual({ kind: "text", text: "pong" });
  });

  it("the relay restarts: both apps lose the connection and resume with their tickets", async () => {
    const { relay, viaA, viaB } = await setUp();
    const game = await startGame(viaA, viaB);
    await relay.restart();
    expect((await game.creator.closed()).code).toBe(1006);
    expect((await game.joiner.closed()).code).toBe(1006);
    const creator = await resume(viaA, game.room, game.creatorTicket.ticket);
    expect(creator.resumed).toMatchObject({ state: "started", peer: "away" });
    const joiner = await resume(viaB, game.room, game.joinerTicket.ticket);
    expect(joiner.resumed.peer).toBe("here");
    expect(await creator.connection.json("peer")).toMatchObject({ state: "here" });
    await sendSealed(joiner.connection, "joiner", 1, 1);
    expect(readStamped(await creator.connection.binary()).seq).toBe(1);
  });

  it("a code nobody created is not found, and a second join while one is in progress is busy", async () => {
    const { viaA, viaB } = await setUp();
    const nobody = await FakeConnection.open(viaB, "join", randomRoom());
    expect(await nobody.json("error")).toMatchObject({ code: "not-found" });
    expect(await nobody.closed()).toEqual({ code: 4404, reason: "not-found" });
    const room = randomRoom();
    const creator = await FakeConnection.open(viaA, "create", room);
    await creator.json("created");
    const joiner = await FakeConnection.open(viaB, "join", room);
    await joiner.json("joined");
    const second = await FakeConnection.open(viaB, "join", room);
    expect(await second.json("error")).toMatchObject({ code: "busy" });
    expect((await second.closed()).code).toBe(4423);
  });

  it("0.6.0's protocol 1 is refused 4426 (its update message), whatever it asks; protocol 2 goes on", async () => {
    const { viaA, viaB } = await setUp();
    const room = randomRoom();
    for (const endpoint of ["create", "join", "resume"]) {
      const old = await FakeConnection.open(viaA, endpoint, room, { version: 1 });
      expect(old.ws.protocol).toBe("eighth-rank.1");
      expect(await old.json("error")).toMatchObject({ code: "version" });
      expect(await old.closed()).toEqual({ code: 4426, reason: "version" });
    }
    const creator = await FakeConnection.open(viaB, "create", room);
    await creator.json("created");
  });
});
