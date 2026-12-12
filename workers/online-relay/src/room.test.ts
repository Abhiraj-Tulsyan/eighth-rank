/**
 * The Room object's rules (design §5.2–5.3, docs/online-relay-protocol.md §5)
 * beyond the shared scenarios: no storage and no console, hibernation and
 * restarts, the budget's accounting, every health number, and the time limits.
 * On the Node model of the runtime (test/runtime.ts); each test has its own.
 */

import { readFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  App,
  type ClientEvent,
  create,
  handshake,
  join,
  move,
  newRoom,
  readStamped,
  receiptBytes,
  resend,
  resetFiller,
  resume,
  sealed,
  speak,
  startGame,
  within,
} from "../test/client";
import { counted, IP, type ModelRelay, setUp, T0, tearDown } from "../test/fakes";
import { SECRET } from "../test/runtime";
import { MINUTE } from "./protocol";
import { BUDGET_TIMEOUT_MS, type Facts, Room } from "./room";

afterEach(tearDown);

const HOUR = 60 * MINUTE;
const source = (file: string) =>
  readFileSync(joinPath(process.cwd(), "workers", "online-relay", "src", file), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");

/** The attachments of every socket the runtime still has. */
function attachments(relay: ModelRelay): Facts[] {
  return [...relay.runtime.rooms.values()].flatMap((host) =>
    host.sockets.map((s) => s.deserializeAttachment() as Facts).filter(Boolean),
  );
}

/** Ends a game the normal way: both seats leave with 1000. */
async function leave(relay: ModelRelay, ...apps: App[]) {
  for (const app of apps) app.link.close(1000, "bye");
  await relay.settle();
}

describe("no storage, no alarms, no console (design §5.2)", () => {
  test("the relay's code has no console call, and the Room's none of storage or alarms", () => {
    for (const file of [
      "room.ts",
      "index.ts",
      "budget.ts",
      "protocol.ts",
      "signing.ts",
      "stats.ts",
      "env.ts",
      "realtime.ts",
      "voice.ts",
    ]) {
      expect(source(file), file).not.toMatch(/\bconsole\b/);
    }
    expect(source("room.ts")).not.toMatch(/\bstorage\b|setAlarm|\balarm\b/);
  });

  test("the trap works: a Room that touched its storage would be recorded (and fail the test)", () => {
    const relay = setUp();
    const state = relay.runtime.host("ABCDE").state() as unknown as { storage: unknown };
    expect(() => state.storage).toThrow("a Room touched its storage");
    expect(relay.runtime.storageTouches).toEqual(["ABCDE: storage"]);
    relay.runtime.storageTouches.length = 0;
  });

  test("the console check works: a console call fails the test", async () => {
    setUp();
    // biome-ignore lint/suspicious/noConsole: proves that the console check catches a call
    console.info("a log line the relay must never write");
    await expect(tearDown()).rejects.toThrow("the relay wrote to the console");
  });

  test("attachments stay small and hold no address, secret or ticket", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    for (let seq = 1; seq <= 10; seq++) await move(g.creator, g.joiner, "creator", 1, seq);
    for (const facts of attachments(relay)) {
      const text = JSON.stringify(facts);
      expect(text.length).toBeLessThan(2048);
      expect(text).not.toContain(IP);
      expect(text).not.toContain(SECRET);
      expect(text).not.toContain(g.tickets.creator);
      expect(text).not.toContain(g.tickets.joiner);
    }
  });
});

describe("hibernation: the room is rebuilt from its attachments", () => {
  /** Plays the same short game; with `hibernate`, the room leaves memory after every event. */
  async function transcript(hibernate: boolean) {
    const relay = setUp();
    resetFiller();
    const events: string[] = [];
    const record = (who: string) => (event: ClientEvent | undefined) => {
      events.push(`${who} ${JSON.stringify(event, (_, v) => (v instanceof Uint8Array ? [...v] : v))}`);
    };
    const pause = async () => {
      if (hibernate) await relay.hibernate();
    };
    const room = "HBRN8";
    const c = new App(await relay.open(`/v2/create/${room}`));
    record("c")(await c.event());
    await pause();
    const j = new App(await relay.open(`/v2/join/${room}`));
    record("j")(await j.event());
    record("c")(await c.event());
    await pause();
    for (const [from, to, frame] of [
      [c, j, handshake("creator")],
      [j, c, handshake("joiner")],
      [j, c, handshake("joiner", 32)],
      [c, j, handshake("creator", 32)],
    ] as const) {
      from.send(frame);
      record("to")(await to.event());
      await pause();
    }
    c.sendJson({ type: "start", attempt: 1 });
    record("c")(await c.event());
    record("j")(await j.event());
    await pause();
    for (let seq = 1; seq <= 5; seq++) {
      for (const [from, to, role] of [
        [c, j, "creator"],
        [j, c, "joiner"],
      ] as const) {
        from.send(sealed(role, 1, seq));
        record("from")(await from.event());
        record("to")(await to.event());
        await pause();
      }
    }
    j.link.drop();
    record("c")(await c.event());
    await pause();
    await leave(relay, c);
    events.push(`budget ${JSON.stringify(await relay.budget())}`);
    return { events, built: await relay.roomConstructions(), relay };
  }

  test("a game played with hibernation after every event gives exactly the same messages and numbers", async () => {
    const awake = await transcript(false);
    await tearDown();
    const sleepy = await transcript(true);
    expect(sleepy.events).toEqual(awake.events);
    expect(awake.built).toBe(1);
    expect(sleepy.built).toBeGreaterThan(15);
  });

  test("stamps keep rising across hibernation on a frozen clock (the last stamp is in the attachments)", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const stamps: number[] = [];
    for (let seq = 1; seq <= 6; seq++) {
      stamps.push((await move(g.creator, g.joiner, "creator", 1, seq)).stamp);
      await relay.hibernate();
    }
    expect(stamps).toEqual(stamps.map((_, i) => (stamps[0] ?? 0) + i));
    expect(stamps[0]).toBeGreaterThan(g.started);
  });

  test("counts survive hibernation; a restart loses only what was not reported yet", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    for (let seq = 1; seq <= 3; seq++) await move(g.creator, g.joiner, "creator", 1, seq);
    const before = await counted(relay);
    await relay.hibernate();
    expect(await counted(relay)).toEqual(before);
    expect(before["frames.forwarded"]).toBe(3);

    // Reported at the start: codes.created; not reported yet: the three frames.
    await relay.restart();
    const after = await counted(relay);
    expect(after["codes.created"]).toBe(1);
    expect(after["games.started"]).toBe(1);
    expect(after["frames.forwarded"]).toBeUndefined();
  });
});

describe("the budget's accounting (design §14)", () => {
  test("a whole game: every connection, message and budget call is counted once", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom()); // 2 connections; 4 handshake frames + start = 5 messages
    for (let seq = 1; seq <= 4; seq++) {
      await move(g.creator, g.joiner, "creator", 1, seq);
      await move(g.joiner, g.creator, "joiner", 1, seq);
    } // 8 messages
    g.creator.send("ping"); // answered by the runtime: not a request
    await g.creator.event();
    await leave(relay, g.creator, g.joiner);
    expect(await relay.budget()).toMatchObject({
      games: 1,
      ended: 1,
      connections: 2,
      messages: 13,
      calls: 3, // check, start, the last seat's report
      measured: 18,
    });
    expect(relay.runtime.budgetCalls.map((c) => c.path)).toEqual(["/check", "/start", "/report"]);
  });

  test("a running game reports every 30 minutes, at its next message", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await move(g.creator, g.joiner, "creator", 1, 1);
    await relay.setTime(g.started + 30 * MINUTE - 1);
    await move(g.creator, g.joiner, "creator", 1, 2);
    expect(relay.runtime.budgetCalls.map((c) => c.path)).toEqual(["/check", "/start"]);
    await relay.setTime(g.started + 30 * MINUTE);
    await move(g.creator, g.joiner, "creator", 1, 3);
    // After the frame (forwarded first), on the room's side lane: the report includes it.
    await relay.settle();
    expect(relay.runtime.budgetCalls.map((c) => c.path)).toEqual(["/check", "/start", "/report"]);
    expect(relay.runtime.budgetCalls[2]?.body).toMatchObject({ messages: 3, end: false });
    expect((await relay.budget()).stats).toMatchObject({ "frames.forwarded": 3 });
  });

  test("a Budget that does not answer never delays a move; after 3 s the room gives up on it, counted", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await relay.setTime(g.started + 30 * MINUTE); // the room's report is due at the next message
    let answer: () => void = () => undefined;
    relay.runtime.budgetWaits = (path) =>
      path === "/report"
        ? new Promise<void>((resolve) => {
            answer = resolve;
          })
        : null;
    try {
      const arrival = Date.now();
      const frame = sealed("creator", 1, 1);
      g.creator.send(frame);
      const receipt = await within(1_500, g.creator.json("receipt"), "the receipt, while the Budget is slow");
      expect(receipt.stamp).toBe(arrival);
      expect(readStamped(await within(1_500, g.joiner.binary(), "the forwarded frame")).frame).toEqual(frame);
      // The room's report waits on the side; after 3 s (real time) the room gives up on it.
      await new Promise((resolve) => setTimeout(resolve, BUDGET_TIMEOUT_MS + 300));
      expect(await counted(relay)).toMatchObject({ "errors.budgetTimeout": 1 });
      expect(await counted(relay)).not.toHaveProperty("errors.budget");
      // The game goes on, with the next frame at once.
      await move(g.joiner, g.creator, "joiner", 1, 1);
    } finally {
      answer();
    }
  });

  test("a refused connection is counted on a socket that stays", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    await new App(await relay.open(`/v2/create/${room}`)).refused("in-use");
    expect(attachments(relay).find((f) => f.role === "creator")?.connections).toBe(2);
    await leave(relay, c.app);
    expect((await relay.budget()).connections).toBe(2);
  });

  test("the budget unreachable: create is refused 4500, and so are both seats at the start", async () => {
    const relay = setUp();
    relay.runtime.budgetFails = (path) => path === "/check";
    await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("relay-error");
    relay.runtime.budgetFails = (path) => path === "/start";
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    c.app.sendJson({ type: "start", attempt: 1 });
    await j.app.refused("relay-error");
    await c.app.refused("relay-error");
    relay.runtime.budgetFails = () => false;
    expect(await counted(relay)).toMatchObject({ "errors.budget": 2, "closes.4500": 3 });
  });

  test("a budget that is not configured answers 500: the relay refuses 4500", async () => {
    const relay = setUp({ env: { GAME_REQUEST_ESTIMATE: "" } });
    await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("relay-error");
  });
});

describe("full", () => {
  test("at the cap a create is refused; a start that finds the day full refuses both seats", async () => {
    const relay = setUp({ env: { DAILY_GAME_CAP: "1" } });
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    await startGame(relay, newRoom()); // takes the day's only game first
    c.app.sendJson({ type: "start", attempt: 1 });
    const error = await j.app.refused("full");
    expect(error).toMatchObject({ reason: "cap", opensAt: Date.UTC(2026, 11, 12) });
    await c.app.refused("full");
    expect((await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("full")).reason).toBe("cap");
    expect((await relay.budget()).stats).toMatchObject({ "budget.refusedCap": 2 });
  });
});

describe("the rate (5 a second, bursts of 20)", () => {
  test("it refills at 5 a second, up to 20", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await relay.advance(60_000);
    for (let i = 0; i < 20; i++) g.creator.send(sealed("creator", 1, i + 1));
    for (let i = 0; i < 20; i++) expect((await g.creator.json()).type).toBe("receipt");
    g.creator.send(sealed("creator", 1, 21));
    expect(await g.creator.json("error")).toMatchObject({ code: "rate", game: 1, seq: 21 });
    await relay.advance(1000); // 5 tokens
    for (let i = 0; i < 6; i++) g.creator.send(sealed("creator", 1, 22 + i));
    const types = [];
    for (let i = 0; i < 6; i++) types.push((await g.creator.json()).type);
    expect(types).toEqual(["receipt", "receipt", "receipt", "receipt", "receipt", "error"]);
  });

  test("50 drops in a row close the socket 4400 too-fast; an accepted message starts the count again", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await relay.advance(60_000);
    for (let i = 0; i < 20; i++) g.creator.send(sealed("creator", 1, i + 1));
    for (let i = 0; i < 49; i++) g.creator.send("{}"); // dropped: not even read
    for (let i = 0; i < 20; i++) await g.creator.json("receipt");
    for (let i = 0; i < 49; i++)
      expect(await g.creator.json("error")).toEqual({ type: "error", code: "rate", now: T0 + 60_000 });
    for (let i = 0; i < 20; i++) await g.joiner.binary();
    await relay.advance(200); // one token: the next message is accepted, and the drops start again from 0
    await move(g.creator, g.joiner, "creator", 1, 100);
    for (let i = 0; i < 49; i++) g.creator.send(sealed("creator", 1, 200 + i));
    for (let i = 0; i < 49; i++) await g.creator.json("error");
    g.creator.send(sealed("creator", 1, 300));
    await g.creator.refused("too-fast");
    expect(await counted(relay)).toMatchObject({ "frames.rateDropped": 98, "frames.tooFast": 1 });
    // Dropped messages are still requests for the budget.
    await leave(relay, g.joiner);
    expect((await relay.budget()).messages).toBe(5 + 20 + 49 + 1 + 49 + 1);
  });
});

describe("time limits checked when an event arrives", () => {
  test("a /resume socket that sends nothing for 10 s is closed 4408 at the next event", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const silent = new App(await relay.open(`/v2/resume/${g.room}`));
    await relay.advance(9_999);
    await move(g.creator, g.joiner, "creator", 1, 1);
    await silent.quiet();
    await relay.advance(1);
    await move(g.creator, g.joiner, "creator", 1, 2);
    await silent.refused("timeout");
  });

  test("a join idle for 60 s gives way to a new joiner (4408), and still counted as an attempt", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const first = await join(relay, room);
    await c.app.json("peer");
    const joinedAt = (first.joined.expires as number) - 30 * MINUTE;
    await relay.setTime(joinedAt + 59_999);
    await new App(await relay.open(`/v2/join/${room}`)).refused("busy");
    await relay.setTime(joinedAt + 60_000);
    const second = await join(relay, room);
    await first.app.refused("timeout");
    expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: 1 });
    expect(await c.app.json("peer")).toMatchObject({ state: "joining", attempt: 2 });
    c.app.send(handshake("creator", 33, 2));
    expect(await second.app.binary()).toHaveLength(37);
  });

  test("tickets expire: a code ticket after 30 minutes, a seat ticket after 12 hours (4410)", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    await leave(relay, c.app);
    await relay.advance(30 * MINUTE);
    await (await resume(relay, room, c.ticket)).refused("expired");

    const g = await startGame(relay, newRoom());
    await leave(relay, g.creator, g.joiner);
    await relay.setTime(g.started + 12 * HOUR - 1);
    expect(await (await resume(relay, g.room, g.tickets.creator)).json("resumed")).toMatchObject({
      peer: "away",
    });
    await relay.setTime(g.started + 12 * HOUR);
    await (await resume(relay, g.room, g.tickets.joiner)).refused("expired");
  });
});

describe("during a join", () => {
  test("after a join ended, the creator's late start, failed and handshake frames are dropped quietly", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    j.app.link.close(1000, "bye");
    await relay.settle();
    c.app.sendJson({ type: "start", attempt: 1 });
    c.app.sendJson({ type: "failed", attempt: 1 });
    c.app.send(handshake("creator", 33, 1));
    expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: 1 });
    await c.app.quiet();
    expect(await counted(relay)).toMatchObject({ "frames.late": 3 });
    c.app.send(sealed("creator", 1, 1));
    await c.app.refused("bad-frame");
  });

  test("before any join, or for an attempt that never was, they break the contract (4400)", async () => {
    const relay = setUp();
    for (const [send, code] of [
      [(a: App) => a.sendJson({ type: "start", attempt: 1 }), "not-allowed"],
      [(a: App) => a.sendJson({ type: "failed" }), "not-allowed"],
      [(a: App) => a.send(handshake("creator", 33, 1)), "bad-frame"],
    ] as const) {
      const c = await create(relay, newRoom());
      send(c.app);
      await c.app.refused(code);
    }
    const room = newRoom();
    const c = await create(relay, room);
    await join(relay, room);
    await c.app.json("peer");
    c.app.send(handshake("creator", 33, 2)); // attempt 2 has not begun
    await c.app.refused("bad-frame");
  });

  test("a joiner's handshake frame must carry its own attempt", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    j.app.send(handshake("joiner", 33, 2));
    await j.app.refused("bad-frame");
  });

  test("the joiner may only send handshake frames", async () => {
    const relay = setUp();
    for (const [send, code] of [
      [(a: App) => a.sendJson({ type: "start" }), "not-allowed"],
      [(a: App) => a.send(handshake("creator")), "bad-frame"],
      [(a: App) => a.send(sealed("joiner", 1, 1)), "bad-frame"],
      [(a: App) => a.send("{"), "bad-json"],
    ] as const) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
      await c.app.json("peer");
      send(j.app);
      await j.app.refused(code);
      expect(await c.app.json("peer")).toMatchObject({ state: "left" });
    }
  });

  test("the creator's connection drops during a join: the joiner is closed 4402", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    c.app.link.drop();
    await j.app.refused("creator-away");
  });

  test("the creator comes back during a join: the old socket 4001, the joiner 4402, the attempt used", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    const back = await resume(relay, room, c.ticket);
    await c.app.refused("replaced");
    await j.app.refused("creator-away");
    expect(await back.json("resumed")).toMatchObject({ state: "waiting" });
    for (const attempt of [2, 3]) {
      const next = await join(relay, room);
      await back.json("peer");
      next.app.link.close(1000, "bye");
      expect(await back.json("peer")).toMatchObject({ state: "left", attempts: attempt });
    }
    await back.refused("used-up");
  });

  test("a creator's code ticket into a room another creator now waits in: 4409", async () => {
    const relay = setUp();
    const room = newRoom();
    const first = await create(relay, room);
    await leave(relay, first.app);
    await relay.advance(1);
    await create(relay, room);
    await (await resume(relay, room, first.ticket)).refused("in-use");
  });

  test("a joiner's code ticket cannot resume a join, nor take a seat of another join's game", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    j.app.link.close(1000, "bye");
    await c.app.json("peer");
    await (await resume(relay, room, j.ticket)).refused("expired");
    // Another joiner makes the game: the first joiner's code ticket is not for it.
    const j2 = await join(relay, room);
    await c.app.json("peer");
    c.app.sendJson({ type: "start", attempt: 2 });
    await c.app.json("ticket");
    await j2.app.json("ticket");
    await (await resume(relay, room, j.ticket)).refused("expired");
  });

  test("a seat ticket while a creator waits in the room, or another game is there: 4409", async () => {
    const relay = setUp();
    const room = newRoom();
    const old = await startGame(relay, room);
    await leave(relay, old.creator, old.joiner);
    await relay.advance(1);
    const now = await startGame(relay, room);
    await (await resume(relay, room, old.tickets.joiner)).refused("in-use");
    await now.creator.quiet();
  });
});

describe("secrets", () => {
  test("after RELAY_SECRET changes, tickets and receipts under RELAY_SECRET_OLD still work", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const m = await move(g.creator, g.joiner, "creator", 1, 1);
    relay.runtime.env.RELAY_SECRET = "the-new-secret-0123456789abcdef";
    relay.runtime.env.RELAY_SECRET_OLD = SECRET;
    g.creator.link.close(1000, "bye");
    await g.joiner.json("peer");
    const back = await resume(relay, g.room, g.tickets.creator);
    expect(await back.json("resumed")).toMatchObject({ state: "started" });
    await g.joiner.json("peer");
    back.send(resend(m.frame, m.receiptBytes));
    expect((await back.json("receipt")).stamp).toBe(m.stamp);
    expect(readStamped(await g.joiner.binary()).stamp).toBe(m.stamp);
  });

  test("without RELAY_SECRET_OLD, a ticket under the old secret is refused 4403", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    relay.runtime.env.RELAY_SECRET = "the-new-secret-0123456789abcdef";
    await (await resume(relay, g.room, g.tickets.creator)).refused("bad-ticket");
  });

  test("a receipt from another room's game is stamped again", async () => {
    const relay = setUp();
    const a = await startGame(relay, newRoom());
    const b = await startGame(relay, newRoom());
    const m = await move(a.creator, a.joiner, "creator", 1, 1);
    await relay.advance(5);
    b.creator.send(resend(m.frame, m.receiptBytes));
    const r = await b.creator.json("receipt");
    expect(r.stamp).not.toBe(m.stamp);
    expect(receiptBytes(r)).not.toEqual(m.receiptBytes);
  });
});

describe("stamps", () => {
  test("on a frozen clock stamps are now, now + 1, …; they never go back when the clock does", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const first = await move(g.creator, g.joiner, "creator", 1, 1);
    const second = await move(g.joiner, g.creator, "joiner", 1, 1);
    expect(second.stamp).toBe(first.stamp + 1);
    await relay.advance(-HOUR);
    const third = await move(g.creator, g.joiner, "creator", 1, 2);
    expect(third.stamp).toBe(second.stamp + 1);
    await relay.advance(2 * HOUR);
    expect((await move(g.creator, g.joiner, "creator", 1, 3)).stamp).toBe(T0 + HOUR);
  });
});

describe("health numbers: each counter moves on its event", () => {
  test("a game from create to a normal end", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom(), ["IN", "FR"]);
    await move(g.creator, g.joiner, "creator", 1, 1);
    await move(g.creator, g.joiner, "creator", 1, 0); // a sync
    await relay.advance(7 * MINUTE);
    await leave(relay, g.creator, g.joiner);
    const day = await relay.budget();
    expect(day.stats).toEqual({
      "codes.created": 1,
      "joins.accepted": 1,
      "joins.succeeded": 1,
      "games.started": 1,
      "rooms.peak": 1,
      "frames.handshake": 4,
      "frames.forwarded": 2,
      "frames.syncs": 1,
      "closes.1000": 2,
      "games.ended.left": 1,
      "games.minutes.5to15": 1,
      "games.reconnects.0": 1,
    });
    expect(day.countries).toEqual({ IN: 1, FR: 1 });
  });

  test("countries: each country once per game; unknown is XX; a resume adds nothing; a refused start adds nothing", async () => {
    const relay = setUp({ env: { DAILY_GAME_CAP: "2" } });
    const same = await startGame(relay, newRoom(), ["IN", "IN"]);
    await startGame(relay, newRoom(), [undefined, "zz"]);
    same.joiner.link.drop();
    await same.creator.json("peer");
    await (await resume(relay, same.room, same.tickets.joiner)).json("resumed");
    const room = newRoom();
    const c = await create(relay, room, undefined, "DE").catch(() => null);
    expect(c).toBeNull(); // the cap of 2 is reached: refused before any count
    expect((await relay.budget()).countries).toEqual({ IN: 1, XX: 1 });
  });

  test("frames: forwarded, peer away, resent, stamped again, rematches", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const m = await move(g.creator, g.joiner, "creator", 1, 1);
    g.creator.send(resend(m.frame, m.receiptBytes));
    await g.creator.json("receipt");
    await g.joiner.binary();
    const forged = m.receiptBytes.slice();
    forged[20] = (forged[20] ?? 0) ^ 1;
    g.creator.send(resend(m.frame, forged));
    await g.creator.json("receipt");
    await g.joiner.binary();
    await move(g.creator, g.joiner, "creator", 2, 1); // a rematch
    await move(g.joiner, g.creator, "joiner", 2, 1); // the same game: no new rematch
    await move(g.creator, g.joiner, "creator", 3, 1); // another
    g.joiner.link.drop();
    await g.creator.json("peer");
    await move(g.creator, null, "creator", 3, 2);
    expect(await counted(relay)).toMatchObject({
      "frames.forwarded": 6,
      "frames.peerAway": 1,
      "frames.resent": 1,
      "frames.restamped": 1,
      "games.rematches": 2,
      "closes.1006": 1,
    });
  });

  test("a game whose last seat is lost is suspended, not ended; a resume and a normal end count once", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    g.creator.link.drop();
    await g.joiner.json("peer");
    g.joiner.link.drop();
    await relay.settle();
    expect((await relay.budget()).stats).toMatchObject({ "games.suspended": 1, "closes.1006": 2 });
    expect((await relay.budget()).stats["games.ended.left"]).toBeUndefined();
    const c = await resume(relay, g.room, g.tickets.creator);
    await c.json("resumed");
    const j = await resume(relay, g.room, g.tickets.joiner);
    await j.json("resumed");
    await c.json("peer");
    await leave(relay, c, j);
    expect((await relay.budget()).stats).toMatchObject({
      "games.suspended": 1,
      "games.ended.left": 1,
      "games.reconnects.1to2": 1,
      "resumes.ok": 2,
    });
  });

  test("ended by the 12 hours, by an error, and reconnect buckets", async () => {
    const relay = setUp();
    const long = await startGame(relay, newRoom());
    await relay.setTime(long.started + 12 * HOUR);
    long.creator.send(sealed("creator", 1, 1));
    await long.creator.refused("expired");
    await long.joiner.refused("expired");

    const broken = await startGame(relay, newRoom());
    broken.joiner.link.close(1000, "bye");
    await broken.creator.json("peer");
    broken.creator.send(new Uint8Array([2, 2, 0, 0, 0, 0, 0, 0, 0, 0]));
    await broken.creator.refused("bad-frame");

    const flaky = await startGame(relay, newRoom());
    let joiner = flaky.joiner;
    for (let i = 0; i < 3; i++) {
      joiner.link.drop();
      await flaky.creator.json("peer");
      joiner = await resume(relay, flaky.room, flaky.tickets.joiner);
      await joiner.json("resumed");
      await flaky.creator.json("peer");
    }
    await leave(relay, flaky.creator, joiner);
    expect((await relay.budget()).stats).toMatchObject({
      "games.ended.expired": 1,
      "games.ended.error": 1,
      "games.ended.left": 1,
      "games.minutes.60plus": 1,
      "games.minutes.under5": 2,
      "games.reconnects.0": 2,
      "games.reconnects.3to5": 1,
      "closes.4410": 2,
      "closes.4400": 1,
      "frames.rejected.size": 1,
    });
  });

  test("codes and joins", async () => {
    const relay = setUp();
    // Cancelled.
    const a = await create(relay, newRoom());
    a.app.sendJson({ type: "cancel" });
    await a.app.closed();
    // Burned by a wrong secret.
    const roomB = newRoom();
    const b = await create(relay, roomB);
    const bj = await join(relay, roomB);
    await b.app.json("peer");
    b.app.sendJson({ type: "failed", attempt: 1 });
    await bj.app.refused("wrong-code");
    // Expired: noticed at its room's next event (here, a join).
    const roomC = newRoom();
    const c = await create(relay, roomC);
    await relay.advance(30 * MINUTE);
    await new App(await relay.open(`/v2/join/${newRoom()}`)).refused("not-found");
    await c.app.quiet();
    await new App(await relay.open(`/v2/join/${roomC}`)).refused("expired");
    await c.app.refused("expired");
    // Used up after three attempts; a third person while a join is in progress.
    const roomD = newRoom();
    const d = await create(relay, roomD);
    for (let i = 0; i < 3; i++) {
      const j = await join(relay, roomD);
      await d.app.json("peer");
      if (i === 2) await new App(await relay.open(`/v2/join/${roomD}`)).refused("busy");
      j.app.link.close(1000, "bye");
      await d.app.json("peer");
    }
    await d.app.refused("used-up");
    expect(await counted(relay)).toMatchObject({
      "codes.created": 4,
      "codes.cancelled": 1,
      "codes.burned": 1,
      "codes.expired": 1,
      "codes.usedUp": 1,
      "joins.accepted": 4,
      "joins.notFound": 1,
      "joins.thirdSeat": 1,
      "closes.1000": 5,
      "closes.4401": 1,
      "closes.4404": 1,
      "closes.4410": 3,
      "closes.4423": 1,
    });
  });

  test("a stranger's huge text on /resume (8 MiB) is refused 4400 without being encoded", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const stranger = new App(await relay.open(`/v2/resume/${g.room}`));
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    stranger.send(`{"type":"resume","ticket":"${"A".repeat(8 * 1024 * 1024)}"}`);
    await stranger.refused("bad-first");
    expect(encode.mock.calls.filter(([text]) => (text?.length ?? 0) > 4096)).toEqual([]);
    // The game goes on.
    await move(g.creator, g.joiner, "creator", 1, 1);
  });

  test("resumes: ok, expired, not valid, another session, replaced", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await (await resume(relay, g.room, "AAAA")).refused("bad-ticket");
    const first = new App(await relay.open(`/v2/resume/${g.room}`));
    first.sendJson({ type: "hello" });
    await first.refused("bad-first");
    const again = await resume(relay, g.room, g.tickets.joiner);
    await g.joiner.refused("replaced");
    await again.json("resumed");
    const other = await startGame(relay, newRoom());
    await leave(relay, other.creator, other.joiner);
    await create(relay, other.room);
    await (await resume(relay, other.room, other.tickets.creator)).refused("in-use");
    await relay.setTime(g.started + 12 * HOUR);
    await (await resume(relay, newRoom(), g.tickets.creator)).refused("bad-ticket");
    expect(await counted(relay)).toMatchObject({
      "resumes.ok": 1,
      "resumes.invalid": 3,
      "resumes.inUse": 1,
      "resumes.replaced": 1,
      "closes.4001": 1,
      "closes.4403": 2,
      "closes.4409": 1,
      "frames.rejected.first": 1,
    });
  });

  test("rejected frames by reason", async () => {
    const relay = setUp();
    const cases: [Uint8Array | string, string][] = [
      // Protocol 1's byte in a room of protocol 2, and an unknown one.
      [new Uint8Array([1, 2, 0, 0, ...new Array(292).fill(0)]), "frames.rejected.version"],
      [new Uint8Array([3, 2, 0, 0, ...new Array(292).fill(0)]), "frames.rejected.version"],
      [new Uint8Array([2, 1, 0, 0, 9]), "frames.rejected.kind"],
      [new Uint8Array([2, 2, 0, 1, ...new Array(292).fill(0)]), "frames.rejected.kind"],
      [sealed("joiner", 1, 1), "frames.rejected.sender"],
      [new Uint8Array(3), "frames.rejected.size"],
      [new Uint8Array([...sealed("creator", 1, 1), 0, 0, 0, 0]), "frames.rejected.size"],
      ['{"type":"cancel"}', "frames.rejected.notAllowed"],
      ["[]", "frames.rejected.json"],
    ];
    for (const [data] of cases) {
      const g = await startGame(relay, newRoom());
      g.creator.send(data);
      await g.creator.json("error");
    }
    const total = await counted(relay);
    const expected: Record<string, number> = {};
    for (const [, key] of cases) expected[key] = (expected[key] ?? 0) + 1;
    expect(total).toMatchObject(expected);
  });

  test("an unexpected error inside a room closes the socket 4500 and is counted, never logged", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    relay.runtime.env.RELAY_SECRET = undefined; // signing a receipt now throws
    g.creator.send(sealed("creator", 1, 1));
    await g.creator.refused("relay-error");
    expect((await g.joiner.json("peer")).state).toBe("away");
    relay.runtime.env.RELAY_SECRET = SECRET;
    expect(await counted(relay)).toMatchObject({ "errors.exception.message": 1, "closes.4500": 1 });
  });
});

describe("the last attempts and the start race", () => {
  test("a third attempt left idle: a new joiner closes it (4408), the code is used up, the new join refused", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    for (let i = 0; i < 2; i++) {
      const j = await join(relay, room);
      await c.app.json("peer");
      j.app.link.close(1000, "bye");
      await c.app.json("peer");
    }
    const third = await join(relay, room);
    await c.app.json("peer");
    await relay.setTime((third.joined.expires as number) - 30 * MINUTE + 60_000);
    await new App(await relay.open(`/v2/join/${room}`)).refused("used-up");
    await third.app.refused("timeout");
    expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: 3 });
    await c.app.refused("used-up");
    expect(await counted(relay)).toMatchObject({ "joins.overLimit": 1, "codes.usedUp": 1 });
  });

  test("the creator comes back while its third attempt is in progress: that attempt ends, the code is used up", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    for (let i = 0; i < 2; i++) {
      const j = await join(relay, room);
      await c.app.json("peer");
      j.app.link.close(1000, "bye");
      await c.app.json("peer");
    }
    const third = await join(relay, room);
    await c.app.json("peer");
    const back = await resume(relay, room, c.ticket);
    await c.app.refused("replaced");
    await third.app.refused("creator-away");
    await back.refused("used-up");
  });

  test("a joiner lost just before the start is processed: the creator's seat says away, the joiner takes its seat", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    const j = await join(relay, room);
    await c.app.json("peer");
    c.app.sendJson({ type: "start", attempt: 1 });
    j.app.link.drop(); // closed before the start is handled; its close is handled after
    const ticket = await c.app.json("ticket");
    expect((await c.app.json("peer")).state).toBe("away");
    await c.app.quiet(); // the joiner's late close changes nothing more
    const back = await resume(relay, room, j.ticket);
    expect(await back.json("ticket")).toMatchObject({ role: "joiner", started: ticket.started });
    await back.json("resumed");
    expect((await c.app.json("peer")).state).toBe("here");
  });

  test("a creator's code ticket of another room session, into a game: 4409", async () => {
    const relay = setUp();
    const room = newRoom();
    const old = await create(relay, room);
    await leave(relay, old.app);
    await relay.advance(1);
    await startGame(relay, room);
    await (await resume(relay, room, old.ticket)).refused("in-use");
  });
});

describe("the Room on its own (only the Worker calls it)", () => {
  const call = (relay: ModelRelay, path: string, headers: Record<string, string> = {}) =>
    relay.runtime.env.ROOM.get("ABCDE").fetch(
      new Request(`https://relay.8thrank.app${path}`, {
        headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.2", ...headers },
      }),
    );

  test("a path it does not know: 404; not an upgrade: 426", async () => {
    const relay = setUp();
    expect((await call(relay, "/v1/watch/ABCDE")).status).toBe(404);
    expect((await call(relay, "/v2/create/abcde")).status).toBe(404);
    expect((await call(relay, "/v2/create/ABCDE", { Upgrade: "h2c" })).status).toBe(426);
  });

  test("without RELAY_SECRET it refuses 4500, counted", async () => {
    const relay = setUp({ env: { RELAY_SECRET: "" } });
    const response = await call(relay, "/v2/create/ABCDE");
    expect(response.status).toBe(101);
    expect(JSON.parse(response.headers.get("x-relay-carry") ?? "{}")).toEqual({
      "errors.notConfigured": 1,
      "closes.4500": 1,
    });
  });

  test("a carried header that is not JSON, or holds unknown names, adds nothing", async () => {
    const relay = setUp();
    await call(relay, "/v2/join/ABCDE", { "x-relay-carry": "{not json" });
    const response = await call(relay, "/v2/join/ABCDE", {
      "x-relay-carry": JSON.stringify({ "joins.notFound": 2, room: "ABCDE", "codes.created": "1" }),
    });
    expect(JSON.parse(response.headers.get("x-relay-carry") ?? "{}")).toEqual({
      "joins.notFound": 3,
      "closes.4404": 1,
    });
  });
});

describe("the safety nets: an unexpected error never reaches the runtime", () => {
  const room = Room.prototype as unknown as Record<string, (...args: unknown[]) => unknown>;

  test("in a new connection: refused 4500 and counted", async () => {
    const relay = setUp();
    vi.spyOn(room, "create").mockRejectedValue(new Error("boom"));
    const response = await relay.http(`/v2/create/${newRoom()}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.2", "CF-Connecting-IP": IP },
    });
    expect(response.status).toBe(101);
    expect(relay.runtime.worker.waiting()).toEqual({ "errors.exception.connect": 1, "closes.4500": 1 });
  });

  test("in a close: nothing more happens, and the room goes on", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    const closed = vi.spyOn(room, "closed").mockRejectedValueOnce(new Error("boom"));
    g.joiner.link.close(1000, "bye");
    await relay.settle();
    expect(closed).toHaveBeenCalled();
    await move(g.creator, null, "creator", 1, 1);
    expect(await counted(relay)).toMatchObject({ "errors.exception.close": 1 });
  });

  test("on the side lane: a voice request that fails unexpectedly ends with a definite answer, counted", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    vi.spyOn(room, "voiceCheck").mockRejectedValueOnce(new Error("boom"));
    g.creator.sendJson({ type: "voice-check", call: "call0001xxxxxxxxxxxxxx" });
    expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "service" });
    await move(g.creator, g.joiner, "creator", 1, 1);
    expect(await counted(relay)).toMatchObject({ "errors.exception.voice": 1 });
    expect(relay.runtime.uncaught).toEqual([]);
  });

  test("on the side lane: a report that fails unexpectedly is counted, and the game goes on", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await relay.setTime(g.started + 30 * MINUTE);
    vi.spyOn(room, "report").mockRejectedValueOnce(new Error("boom"));
    await move(g.creator, g.joiner, "creator", 1, 1);
    await move(g.joiner, g.creator, "joiner", 1, 1);
    expect(await counted(relay)).toMatchObject({ "errors.exception.budget": 1 });
    expect(relay.runtime.uncaught).toEqual([]);
  });

  test("even when closing after the error fails too", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    vi.spyOn(room, "receive").mockRejectedValueOnce(new Error("boom"));
    vi.spyOn(room, "close").mockRejectedValueOnce(new Error("again"));
    g.creator.send(sealed("creator", 1, 1));
    await relay.settle();
    expect(relay.runtime.uncaught).toEqual([]);
  });
});

describe("a refused resume leaves the room exactly as it was", () => {
  /** What the room is: each open connection's place in it (counts aside). */
  function roomState(relay: ModelRelay, room: string) {
    const host = relay.runtime.rooms.get(room);
    return (host?.sockets ?? [])
      .filter((socket) => socket.readyState === 1)
      .map((socket) => {
        const f = socket.deserializeAttachment() as Facts;
        return {
          kind: f.kind,
          role: f.role,
          created: f.created,
          joined: f.joined,
          started: f.started,
          attempts: f.attempts,
          game: f.game,
          resumes: f.resumes,
          last: f.last,
          gone: f.gone,
        };
      });
  }

  test.each(["waiting", "joining", "started"] as const)("while %s", async (state) => {
    const relay = setUp();
    const room = newRoom();
    const other = await startGame(relay, newRoom());
    const c = await create(relay, room);
    let started: Awaited<ReturnType<typeof startGame>> | null = null;
    if (state === "joining") {
      await join(relay, room);
      await c.app.json("peer");
    }
    if (state === "started") {
      await leave(relay, c.app);
      started = await startGame(relay, room);
      await move(started.creator, started.joiner, "creator", 1, 1);
    }
    const before = roomState(relay, room);
    const attempts: [string, () => Promise<App>, string][] = [
      ["garbage", () => resume(relay, room, "AAAA"), "bad-ticket"],
      ["another room's ticket", () => resume(relay, room, other.tickets.creator), "bad-ticket"],
      [
        "no resume first",
        async () => {
          const app = new App(await relay.open(`/v2/resume/${room}`));
          app.sendJson({ type: "start", attempt: 1 });
          return app;
        },
        "bad-first",
      ],
    ];
    for (const [, open, code] of attempts) await (await open()).refused(code as "bad-ticket");
    if (state !== "started") {
      // A seat ticket of a game in another session of this room.
      const old = await startGame(relay, newRoom());
      await (await resume(relay, room, old.tickets.joiner)).refused("bad-ticket");
    } else {
      await (await resume(relay, room, c.ticket)).refused("in-use"); // the code before this game
    }
    expect(roomState(relay, room)).toEqual(before);
    // And the room still works.
    if (started) await move(started.joiner, started.creator, "joiner", 1, 1);
    else c.app.sendJson({ type: "cancel" });
  });

  test("into an empty room: nothing stays, and the creator's seat ticket rebuilds it afterwards", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    await relay.restart();
    await (await resume(relay, g.room, g.codeTickets.joiner)).refused("not-yet"); // the creator is not back
    await (await resume(relay, g.room, "AAAA")).refused("bad-ticket");
    expect(roomState(relay, g.room)).toEqual([]);
    const creator = await resume(relay, g.room, g.tickets.creator);
    expect(await creator.json("resumed")).toMatchObject({ state: "started" });
  });

  test("once the room is empty, a creator's code ticket starts the code again: the relay keeps nothing", async () => {
    const relay = setUp();
    const room = newRoom();
    const c = await create(relay, room);
    for (let i = 0; i < 2; i++) {
      const j = await join(relay, room);
      await c.app.json("peer");
      j.app.link.close(1000, "bye");
      await c.app.json("peer");
    }
    c.app.link.drop(); // the relay notices: the room is empty
    await relay.settle();
    const back = await resume(relay, room, c.ticket);
    expect(await back.json("resumed")).toMatchObject({ state: "waiting", expires: c.created.expires });
    const j = await join(relay, room);
    expect(j.joined.attempt).toBe(1);
  });
});

describe("protocols: a room keeps the one it was made with (2 now; 1 for 0.6.0 until PROTOCOL_1_UNTIL)", () => {
  test("a room of protocol 1 plays protocol 1 end to end, and refuses protocol 2's frames", async () => {
    const relay = setUp();
    speak(1);
    const g = await startGame(relay, newRoom());
    expect(g.creator.link.protocol).toBe("eighth-rank.1");
    await move(g.creator, g.joiner, "creator", 1, 1);
    await move(g.joiner, g.creator, "joiner", 1, 1);
    expect(attachments(relay).every((f) => f.p === 1)).toBe(true);
    // A frame of protocol 2 in it is a breach of the contract.
    speak(2);
    g.creator.send(sealed("creator", 1, 2));
    await g.creator.refused("bad-frame");
    expect(await counted(relay)).toMatchObject({ "frames.rejected.version": 1, "versions.old": 2 });
  });

  test("a room of protocol 2 refuses protocol 1's frames", async () => {
    const relay = setUp();
    const g = await startGame(relay, newRoom());
    expect(attachments(relay).every((f) => f.p === 2)).toBe(true);
    speak(1);
    g.joiner.send(sealed("joiner", 1, 1));
    await g.joiner.refused("bad-frame");
  });

  test("a join of the other protocol is refused: 0.6.0 is told to update, a 0.7 app that its friend must", async () => {
    const relay = setUp();
    // 0.6.0 made the code; 0.7 joins: the friend's app is the old one.
    speak(1);
    const old = newRoom();
    const c = await create(relay, old);
    speak(2);
    await new App(await relay.open(`/v2/join/${old}`)).refused("friend-version");
    // The code still works for an app of its own protocol.
    speak(1);
    const j = await join(relay, old);
    expect(j.joined.attempt).toBe(1);
    expect((await c.app.json("peer")).state).toBe("joining");
    // 0.7 made the code; 0.6.0 joins: it gets the version refusal it shows as "Update to play online".
    speak(2);
    const room = newRoom();
    await create(relay, room);
    const refused = new App(await relay.open(`/v1/join/${room}`, { protocols: ["eighth-rank.1"] }));
    expect(refused.link.protocol).toBe("eighth-rank.1");
    await refused.refused("version");
    expect(await counted(relay)).toMatchObject({ "versions.mixed": 2, "closes.4427": 1 });
  });

  test("a resume of the other protocol is refused and changes nothing; its own takes the seat", async () => {
    const relay = setUp();
    speak(1);
    const g = await startGame(relay, newRoom());
    g.joiner.link.drop();
    await relay.settle();
    speak(2);
    const other = await resume(relay, g.room, g.tickets.joiner);
    await other.refused("friend-version");
    speak(1);
    const back = await resume(relay, g.room, g.tickets.joiner);
    expect((await back.json("resumed")).state).toBeDefined();
    // And the other way: a 0.6.0 app back into a room of protocol 2.
    speak(2);
    const h = await startGame(relay, newRoom());
    h.creator.link.drop();
    await relay.settle();
    speak(1);
    await (await resume(relay, h.room, h.tickets.creator)).refused("version");
  });

  test("a socket written before protocol 2 (no protocol in its attachment) is one of protocol 1", async () => {
    const relay = setUp();
    speak(1);
    const g = await startGame(relay, newRoom());
    // As the relay wrote it before it knew protocol 2: no `p`.
    for (const host of relay.runtime.rooms.values()) {
      for (const socket of host.sockets) {
        const f = socket.deserializeAttachment() as Facts | null;
        if (f) {
          const { p: _, ...before } = f;
          socket.serializeAttachment(before);
        }
      }
    }
    await move(g.creator, g.joiner, "creator", 1, 1);
    speak(2);
    await new App(await relay.open(`/v2/join/${g.room}`)).refused("started");
  });
});
