/**
 * Isolation between rooms: one person on several boards is several ordinary
 * rooms (the multi-game design, docs/online-multi-game-plan.md §6, §7, §9.1,
 * §10.3), and nothing that happens to one room's connections may reach, delay
 * or end another. Each scenario injects one problem into ONE room (a dead or
 * slow socket, a restart, an unexpected error, a race, a close) or into what
 * the rooms share (the Budget object, the per-address limits, the Worker), and
 * checks that every other room carries on exactly as before. The problems come
 * from what others have hit in the field (docs/online-testing.md §8).
 *
 * The same list runs on the Node model (test/model.test.ts) and in workerd
 * (test/workerd/workerd.test.ts). Expected values come from the contract
 * (docs/online-relay-protocol.md) and the design.
 */

import { expect } from "vitest";
import { HOUR, MINUTE, ROOM_LIFE_MS, type Role } from "../src/protocol";
import {
  App,
  callTag,
  create,
  floor,
  handshake,
  join,
  newRoom,
  type Relay,
  readStamped,
  receiptBytes,
  resend,
  sealed,
  startCall,
  startGame,
} from "./client";
import type { Scenario } from "./scenarios";
import { wranglerSettings } from "./wrangler";

/** Documentation addresses (RFC 5737): two players' networks, and somebody else's. */
const X = "203.0.113.10";
const Y = "198.51.100.20";
const Z = "192.0.2.30";
/** An address that only carries the Worker's own counts to a room at the end (see `reportAll`). */
const CARRIER = "192.0.2.99";

const ROLES = ["creator", "joiner"] as const;
const other = (role: Role): Role => (role === "creator" ? "joiner" : "creator");

/** One board: a game in its own room, as both apps hold it. */
interface Board {
  room: string;
  /** The frames' game number: different on every board, so a frame of another room is noticed. */
  game: number;
  creator: App;
  joiner: App;
  tickets: { creator: string; joiner: string };
  codeTickets: { creator: string; joiner: string };
  started: number;
  seq: { creator: number; joiner: number };
  /** The highest stamp this room gave, with its frame and receipt (a stamp floor). */
  top: { stamp: number; receipt: Uint8Array; frame: Uint8Array } | null;
}

let boardCount = 0;

/** `n` games, one per room, the creators from `ips.creator` and the joiners from `ips.joiner`. */
async function openBoards(relay: Relay, n: number, ips: { creator: string; joiner: string }) {
  const boards: Board[] = [];
  for (let i = 0; i < n; i++) {
    const g = await startGame(relay, newRoom(), [], ips);
    boards.push({
      room: g.room,
      game: 1 + (boardCount++ % 1000),
      creator: g.creator,
      joiner: g.joiner,
      tickets: g.tickets,
      codeTickets: g.codeTickets,
      started: g.started,
      seq: { creator: 0, joiner: 0 },
      top: null,
    });
  }
  return boards;
}

/**
 * One frame from `role` on every board, all sent before any is read: each
 * sender gets its own receipt, each friend exactly its own room's frame
 * (unchanged, with that receipt), and stamps keep rising in every room. A
 * frame of another room would arrive instead and fail the check. `sync`: seq
 * 0 (chat and every other app message travel the same way: sealed frames the
 * relay cannot read).
 */
async function round(relay: Relay, boards: Board[], role: Role, { sync = false } = {}) {
  await relay.advance(1_000); // a round a second: every seat's bucket keeps its tokens (5 a second)
  const sent = boards.map((b) => {
    const seq = sync ? 0 : ++b.seq[role];
    const frame = sealed(role, b.game, seq);
    b[role].send(frame);
    return { b, seq, frame };
  });
  for (const { b, seq, frame } of sent) {
    const receipt = await b[role].json("receipt");
    expect(receipt).toMatchObject({ game: b.game, seq, peer: "here" });
    const forwarded = readStamped(await b[other(role)].binary());
    expect(forwarded.frame).toEqual(frame);
    expect(forwarded.stamp).toBe(receipt.stamp);
    expect(forwarded.receipt).toEqual(receiptBytes(receipt));
    expect(receipt.stamp).toBeGreaterThan(b.top?.stamp ?? b.started);
    b.top = { stamp: receipt.stamp as number, receipt: receiptBytes(receipt), frame };
  }
}

/** Both directions, `n` times. */
async function play(relay: Relay, boards: Board[], n = 1) {
  for (let i = 0; i < n; i++) {
    await round(relay, boards, "creator");
    await round(relay, boards, "joiner");
  }
}

const seats = (boards: Board[]) => boards.flatMap((b) => [b.creator, b.joiner]);

/** Nothing more arrives on any of these sockets. */
async function allQuiet(apps: App[]) {
  await Promise.all(apps.map((app) => app.quiet()));
}

/** A seat comes back on a new connection from `ip`, with its seat ticket and its highest floor. */
async function comeBack(relay: Relay, b: Board, role: Role, ip: string) {
  const app = new App(await relay.open(`/v2/resume/${b.room}`, { ip }));
  const extra = b.top ? { floor: await floor(b.top.receipt, b.top.frame) } : {};
  app.sendJson({ type: "resume", ticket: b.tickets[role], ...extra });
  return app;
}

/** The rest of a join of attempt `attempt`: the four handshake frames, `start`, both tickets. */
async function finishJoin(c: App, j: App, attempt: number) {
  for (const [from, to, frame] of [
    [c, j, handshake("creator", 33, attempt)],
    [j, c, handshake("joiner", 33, attempt)],
    [j, c, handshake("joiner", 32, attempt)],
    [c, j, handshake("creator", 32, attempt)],
  ] as const) {
    from.send(frame);
    expect(await to.binary()).toEqual(frame);
  }
  c.sendJson({ type: "start", attempt });
  const tickets = { creator: await c.json("ticket"), joiner: await j.json("ticket") };
  expect(tickets.creator.started).toBe(tickets.joiner.started);
  return tickets;
}

/** The peer states a seat hears before its next receipt (the receipt itself is checked by the caller). */
async function peersBeforeReceipt(app: App) {
  const states: string[] = [];
  for (;;) {
    const message = await app.json();
    if (message.type === "receipt") return { states, receipt: message };
    expect(message.type).toBe("peer");
    states.push(message.state as string);
  }
}

/** The socket's close, after any `peer away` that came first. */
async function closedAfterPeers(app: App) {
  for (;;) {
    const event = await app.event();
    if (event.kind === "close") return { code: event.code, reason: event.reason };
    expect(event.kind === "text" && JSON.parse(event.text)).toMatchObject({ type: "peer", state: "away" });
  }
}

/**
 * Every count the relay holds, once reported: these sockets close (1000);
 * then a game from an address of its own takes the Worker's waiting counts
 * (the next room the Worker hands a connection to gets them) and reports them
 * at its end. `closes` is how many sockets close with 1000 in all, the two of
 * that last game included.
 */
async function reportAll(relay: Relay, open: App[], closes: number) {
  for (const app of open) app.link.close(1000, "bye");
  const g = await startGame(relay, newRoom(), [], CARRIER);
  g.creator.link.close(1000, "bye");
  g.joiner.link.close(1000, "bye");
  await expect
    .poll(async () => (await relay.budget()).stats["closes.1000"] ?? 0, { timeout: 10_000 })
    .toBe(closes);
  return (await relay.budget()).stats;
}

export const isolationScenarios: Scenario[] = [
  {
    name: "isolation: ten rooms from one address: frames, syncs and receipts sent in all rooms at once reach only their own room",
    async run(relay) {
      const boards = await openBoards(relay, 10, { creator: X, joiner: Y });
      await play(relay, boards, 3);
      await round(relay, boards, "creator", { sync: true });
      await round(relay, boards, "joiner", { sync: true });
      await allQuiet(seats(boards));
    },
  },
  {
    name: "isolation: two players on one address, ten rooms: twenty seats; three reconnect storms in a minute (60 resumes) are never refused",
    async run(relay) {
      // 10 creates and 10 joins from one address: within the 30 a minute of /create and /join.
      const boards = await openBoards(relay, 10, { creator: X, joiner: X });
      await play(relay, boards);
      for (let storm = 0; storm < 3; storm++) {
        // Every connection drops at once (a Wi-Fi change), and every seat comes back at once.
        await relay.dropped(seats(boards).map((app) => app.link));
        const back = boards.flatMap((b) => ROLES.map((role) => ({ b, role })));
        const apps = await Promise.all(back.map(({ b, role }) => comeBack(relay, b, role, X)));
        const answers = await Promise.all(apps.map((app) => app.json("resumed")));
        for (const [i, { b, role }] of back.entries()) {
          expect(answers[i]).toMatchObject({ role, state: "started" });
          b[role] = apps[i] as App;
        }
        for (const [i, b] of boards.entries()) {
          // Both seats were gone: the first back hears its friend come back, the second finds it here.
          const [creator, joiner] = [answers[2 * i], answers[2 * i + 1]];
          expect([creator?.peer, joiner?.peer].sort()).toEqual(["away", "here"]);
          const first = creator?.peer === "away" ? b.creator : b.joiner;
          expect(await first.json("peer")).toMatchObject({ state: "here" });
        }
        // Each room goes on with stamps above its floor.
        await play(relay, boards);
      }
      await allQuiet(seats(boards));
      const stats = await reportAll(relay, seats(boards), 22);
      expect(stats).toMatchObject({ "resumes.ok": 60, "closes.1006": 60, "games.suspended": 30 });
      expect(stats["closes.4429"]).toBeUndefined();
    },
  },
  {
    name: "isolation: /resume has its own limit: its last allowed resume reaches the room, the next is refused 4429; create and join keep theirs; counted by endpoint",
    timeout: 90_000,
    async run(relay) {
      const resumes = wranglerSettings().resumeLimit.limit; // 120 (config.test.ts)
      const connects = wranglerSettings().rateLimit.limit; // 30
      await relay.freshLimitWindow(20_000);
      const room = newRoom();
      const madeUp = async (ip: string) => {
        const app = new App(await relay.open(`/v2/resume/${room}`, { ip }));
        app.sendJson({ type: "resume", ticket: "AAAA" });
        // Answered by the room (not the Worker): the ticket is not valid.
        await app.refused("bad-ticket");
      };
      for (let i = 0; i < resumes; i += 20) {
        await Promise.all(Array.from({ length: Math.min(20, resumes - i) }, () => madeUp(X)));
      }
      await new App(await relay.open(`/v2/resume/${room}`, { ip: X })).refused("rate-limited");
      // Create and join from the same address: their own limit, untouched by the resumes.
      const boards = await openBoards(relay, connects / 2, { creator: X, joiner: X });
      await new App(await relay.open(`/v2/create/${newRoom()}`, { ip: X })).refused("rate-limited");
      await new App(await relay.open(`/v2/join/${boards[0]?.room}`, { ip: X })).refused("rate-limited");
      // The games of that address carry on: a refused connection never touches an open one.
      await play(relay, boards);
      // Another address is not limited by these counts.
      await madeUp(Z);
      await allQuiet(seats(boards));
      const stats = await reportAll(relay, seats(boards), connects + 2);
      expect(stats).toMatchObject({
        "closes.4429": 3,
        "closes.4429.create": 1,
        "closes.4429.join": 1,
        "closes.4429.resume": 1,
        "closes.4403": resumes + 1,
        "resumes.invalid": resumes + 1,
      });
      expect(stats["closes.4429.other"]).toBeUndefined();
    },
  },
  {
    name: "isolation: one room's object restarts (its sockets close 1006): the other rooms see nothing, and it comes back with its tickets and floors",
    async run(relay) {
      const boards = await openBoards(relay, 4, { creator: X, joiner: Y });
      await play(relay, boards);
      const [hit, ...others] = boards as [Board, ...Board[]];
      await relay.restartRoom(hit.room);
      expect(await hit.creator.closed()).toEqual({ code: 1006, reason: "" });
      expect(await hit.joiner.closed()).toEqual({ code: 1006, reason: "" });
      await allQuiet(seats(others));
      await play(relay, others, 2);
      // The empty object is rebuilt from the tickets; stamps stay above the floor.
      hit.creator = await comeBack(relay, hit, "creator", X);
      expect(await hit.creator.json("resumed")).toMatchObject({ role: "creator", peer: "away" });
      hit.joiner = await comeBack(relay, hit, "joiner", Y);
      expect(await hit.joiner.json("resumed")).toMatchObject({ role: "joiner", peer: "here" });
      expect(await hit.creator.json("peer")).toMatchObject({ state: "here" });
      await play(relay, boards);
      await allQuiet(seats(boards));
    },
  },
  {
    name: "isolation: one room's object fails (an unexpected error, 4500): only its seats are closed; the other rooms and new games carry on",
    async run(relay) {
      const boards = await openBoards(relay, 4, { creator: X, joiner: Y });
      await play(relay, boards);
      const [hit, ...others] = boards as [Board, ...Board[]];
      await relay.failRoom(hit.room, true);
      hit.creator.send(sealed("creator", hit.game, ++hit.seq.creator));
      await hit.creator.refused("relay-error");
      expect(await hit.joiner.json("peer")).toMatchObject({ state: "away" });
      // Coming back to the broken room: refused 4500 too (the app retries later).
      await new App(await relay.open(`/v2/resume/${hit.room}`, { ip: X })).refused("relay-error");
      // Meanwhile every other room, and a new game, as if nothing happened.
      await allQuiet(seats(others));
      await play(relay, others, 2);
      const [fresh] = await openBoards(relay, 1, { creator: X, joiner: Y });
      await play(relay, [fresh as Board]);
      // Once the room works again, the creator resumes and the game goes on.
      await relay.failRoom(hit.room, false);
      hit.creator = await comeBack(relay, hit, "creator", X);
      expect(await hit.creator.json("resumed")).toMatchObject({ peer: "here" });
      expect(await hit.joiner.json("peer")).toMatchObject({ state: "here" });
      await play(relay, [...boards, fresh as Board]);
      await allQuiet(seats([...boards, fresh as Board]));
      const stats = await reportAll(relay, seats([...boards, fresh as Board]), 12);
      expect(stats).toMatchObject({
        "errors.exception.message": 1,
        "errors.exception.connect": 1,
        "closes.4500": 2,
      });
    },
  },
  {
    name: "isolation: a dead socket in one room (the relay never hears it close): its seat comes back on a new connection, resends keep their stamps, its late frame is never delivered",
    timeout: 90_000,
    async run(relay) {
      const boards = await openBoards(relay, 3, { creator: X, joiner: Y });
      await play(relay, boards);
      const [hit, ...others] = boards as [Board, ...Board[]];
      const dead = hit.joiner;
      dead.link.stopReading(); // the app is gone; its connection stays open as far as the relay knows
      // The relay cannot tell: the creator's frames are receipted "here", and go to the dead socket.
      const lost: { frame: Uint8Array; receipt: Uint8Array; stamp: number }[] = [];
      for (let i = 0; i < 3; i++) {
        const frame = sealed("creator", hit.game, ++hit.seq.creator);
        hit.creator.send(frame);
        const receipt = await hit.creator.json("receipt");
        expect(receipt).toMatchObject({ peer: "here" });
        lost.push({ frame, receipt: receiptBytes(receipt), stamp: receipt.stamp as number });
        hit.top = { stamp: receipt.stamp as number, receipt: receiptBytes(receipt), frame };
      }
      await play(relay, others);
      // The joiner's app gives up on it (no pong in 10 s) and resumes on a new connection.
      hit.joiner = await comeBack(relay, hit, "joiner", Y);
      expect(await hit.joiner.json("resumed")).toMatchObject({ role: "joiner", peer: "here" });
      // From the creator's side the friend never left: nothing to hear.
      await hit.creator.quiet();
      // The creator sends again what the friend may have missed: forwarded with the stamps they had.
      for (const { frame, receipt, stamp } of lost) {
        hit.creator.send(resend(frame, receipt));
        expect(await hit.creator.json("receipt")).toMatchObject({ stamp, peer: "here" });
        const forwarded = readStamped(await hit.joiner.binary());
        expect(forwarded).toMatchObject({ stamp, frame, receipt });
      }
      // The dead socket's last frame, sent before it read the relay's close: never delivered.
      dead.send(sealed("joiner", hit.game, 999));
      // The rooms forget everything but their sockets' attachments: the dead socket stays gone.
      await relay.hibernate();
      await allQuiet([hit.creator, hit.joiner, ...seats(others)]);
      await play(relay, boards);
      // What reached the dead socket: the three frames while it was "here", then its replacement (4001).
      dead.link.startReading();
      for (const { stamp } of lost) expect(readStamped(await dead.binary()).stamp).toBe(stamp);
      await dead.refused("replaced");
      await allQuiet([dead, ...seats(boards)]);
    },
  },
  {
    name: "isolation: a slow reader in one room: its friend's whole burst is receipted at once, the other rooms go on, and it gets every frame in order later",
    async run(relay) {
      const boards = await openBoards(relay, 3, { creator: X, joiner: Y });
      await play(relay, boards);
      const [hit, ...others] = boards as [Board, ...Board[]];
      hit.joiner.link.stopReading();
      await relay.advance(10_000); // the creator's bucket is full again: 20
      const sent = Array.from({ length: 20 }, () => sealed("creator", hit.game, ++hit.seq.creator));
      for (const frame of sent) hit.creator.send(frame);
      const stamps: number[] = [];
      const receipts: Uint8Array[] = [];
      for (const [i] of sent.entries()) {
        const receipt = await hit.creator.json("receipt");
        expect(receipt).toMatchObject({ game: hit.game, seq: hit.seq.creator - 19 + i, peer: "here" });
        stamps.push(receipt.stamp as number);
        receipts.push(receiptBytes(receipt));
      }
      expect([...stamps].sort((a, b) => a - b)).toEqual(stamps);
      expect(new Set(stamps).size).toBe(20);
      await play(relay, others, 5);
      hit.joiner.link.startReading();
      for (const [i, frame] of sent.entries()) {
        expect(readStamped(await hit.joiner.binary())).toMatchObject({
          frame,
          stamp: stamps[i],
          receipt: receipts[i],
        });
      }
      hit.top = {
        stamp: stamps[19] as number,
        receipt: receipts[19] as Uint8Array,
        frame: sent[19] as Uint8Array,
      };
      await play(relay, boards);
      await allQuiet(seats(boards));
    },
  },
  {
    name: "isolation: a creator's resume racing a fresh join, in both orders and with its old connection dropping: one clear outcome, the join attempts kept, other rooms untouched",
    async run(relay) {
      const [untouched] = (await openBoards(relay, 1, { creator: X, joiner: Y })) as [Board];
      await play(relay, [untouched]);

      // The join first: it cannot go on without the creator's handshake (4402); the code waits again.
      const a = newRoom();
      const c = await create(relay, a, X);
      c.app.link.stopReading(); // its connection is dead, the relay has not noticed
      const j = await join(relay, a, Y);
      expect(j.joined.attempt).toBe(1);
      const back = new App(await relay.open(`/v2/resume/${a}`, { ip: X }));
      back.sendJson({ type: "resume", ticket: c.ticket });
      await j.app.refused("creator-away");
      expect(await back.json("resumed")).toMatchObject({ role: "creator", state: "waiting", peer: "none" });
      const j2 = await join(relay, a, Y);
      expect(j2.joined.attempt).toBe(2);
      expect(await back.json("peer")).toMatchObject({ state: "joining", attempt: 2 });
      await finishJoin(back, j2.app, 2);
      c.app.link.startReading();
      expect(await c.app.json("peer")).toMatchObject({ state: "joining", attempt: 1 });
      await c.app.refused("replaced");

      // The resume first: the new connection waits, and the join goes to it.
      const b = newRoom();
      const c2 = await create(relay, b, X);
      c2.app.link.stopReading();
      const back2 = new App(await relay.open(`/v2/resume/${b}`, { ip: X }));
      back2.sendJson({ type: "resume", ticket: c2.ticket });
      expect(await back2.json("resumed")).toMatchObject({ state: "waiting" });
      const j3 = await join(relay, b, Y);
      expect(j3.joined.attempt).toBe(1);
      expect(await back2.json("peer")).toMatchObject({ state: "joining", attempt: 1 });
      await finishJoin(back2, j3.app, 1);
      c2.app.link.startReading();
      await c2.app.refused("replaced");

      // Its old connection drops in the same instant as its resume, during a join: the joiner is
      // closed 4402 and the code waits; it keeps its attempts while the relay held the old
      // connection (the model's order), or starts again from its ticket if the drop came first.
      const d = newRoom();
      const c3 = await create(relay, d, X);
      const j4 = await join(relay, d, Y);
      await c3.app.json("peer");
      const back3 = new App(await relay.open(`/v2/resume/${d}`, { ip: X }));
      back3.sendJson({ type: "resume", ticket: c3.ticket });
      await relay.dropped([c3.app.link]);
      await j4.app.refused("creator-away");
      expect(await back3.json("resumed")).toMatchObject({ state: "waiting" });
      const j5 = await join(relay, d, Y);
      if (relay.name === "model") expect(j5.joined.attempt).toBe(2);
      else expect([1, 2]).toContain(j5.joined.attempt);
      expect(await back3.json("peer")).toMatchObject({ state: "joining", attempt: j5.joined.attempt });
      await finishJoin(back3, j5.app, j5.joined.attempt as number);

      // A seat's resume and a third person's join at once, in a started game: 4424, and the seat is back.
      const dead = untouched.joiner;
      dead.link.stopReading();
      const [seat, third] = await Promise.all([
        comeBack(relay, untouched, "joiner", Y),
        relay.open(`/v2/join/${untouched.room}`, { ip: Z }).then((link) => new App(link)),
      ]);
      await third.refused("started");
      expect(await seat.json("resumed")).toMatchObject({ role: "joiner", peer: "here" });
      untouched.joiner = seat;
      await untouched.creator.quiet();
      await play(relay, [untouched]);
      dead.link.startReading();
      await dead.refused("replaced");
      await allQuiet([...seats([untouched]), back, j2.app, back2, j3.app, back3, j5.app]);
    },
  },
  {
    name: "isolation: a seat's old connection drops in the same instant as its resume: its friend never ends up thinking it is away, other rooms see nothing",
    async run(relay) {
      const boards = await openBoards(relay, 3, { creator: X, joiner: Y });
      await play(relay, boards);
      const [hit, ...others] = boards as [Board, ...Board[]];
      const old = hit.joiner;
      const fresh = await comeBack(relay, hit, "joiner", Y);
      await relay.dropped([old.link]);
      expect(await fresh.json("resumed")).toMatchObject({ role: "joiner", state: "started", peer: "here" });
      hit.joiner = fresh;
      await allQuiet(seats(others));
      // What the creator heard, if anything: away then here (the drop handled first), never "away" last.
      const frame = sealed("creator", hit.game, ++hit.seq.creator);
      hit.creator.send(frame);
      const { states, receipt } = await peersBeforeReceipt(hit.creator);
      expect([[], ["away", "here"]]).toContainEqual(states);
      if (relay.name === "model") expect(states).toEqual([]); // the resume came first: a replacement
      expect(receipt).toMatchObject({ peer: "here" });
      expect(readStamped(await hit.joiner.binary()).frame).toEqual(frame);
      hit.top = { stamp: receipt.stamp as number, receipt: receiptBytes(receipt), frame };
      await play(relay, boards);
      await allQuiet(seats(boards));
    },
  },
  {
    name: "isolation: close codes in one room each (1006 lost, 4400 breach, 1000 left) are heard only in that room; the others carry on",
    async run(relay) {
      const boards = await openBoards(relay, 4, { creator: X, joiner: Y });
      await play(relay, boards);
      const [lost, breach, left, calm] = boards as [Board, Board, Board, Board];
      await relay.dropped([lost.joiner.link]);
      expect(await lost.creator.json("peer")).toMatchObject({ state: "away" });
      breach.creator.send(new Uint8Array([2, 2, 0, 0, 9]));
      await breach.creator.refused("bad-frame");
      expect(await breach.joiner.json("peer")).toMatchObject({ state: "away" });
      left.creator.link.close(1000, "bye");
      left.joiner.link.close(1000, "bye");
      // Each hears its own close answered; whichever close the room handled second may hear
      // "away" first (the friend's close came first).
      expect(await closedAfterPeers(left.creator)).toMatchObject({ code: 1000 });
      expect(await closedAfterPeers(left.joiner)).toMatchObject({ code: 1000 });
      await allQuiet(seats([calm]));
      await play(relay, [calm], 2);
      // The lost seat and the one closed for its breach come back (an app may resume once after 4400).
      lost.joiner = await comeBack(relay, lost, "joiner", Y);
      expect(await lost.joiner.json("resumed")).toMatchObject({ peer: "here" });
      expect(await lost.creator.json("peer")).toMatchObject({ state: "here" });
      breach.creator = await comeBack(relay, breach, "creator", X);
      expect(await breach.creator.json("resumed")).toMatchObject({ peer: "here" });
      expect(await breach.joiner.json("peer")).toMatchObject({ state: "here" });
      await play(relay, [lost, breach, calm]);
      // The room that was left is free again.
      await expect.poll(async () => (await relay.budget()).stats["games.ended.left"] ?? 0).toBe(1);
      const again = await create(relay, left.room, X);
      expect(again.created.type).toBe("created");
      await allQuiet([...seats([lost, breach, calm]), again.app]);
    },
  },
  {
    name: "isolation: another room's tickets, receipts and floors are worthless here: refused 4403, stamped as new, ignored; this room's seats hear nothing",
    async run(relay) {
      const [a, b] = (await openBoards(relay, 2, { creator: X, joiner: Y })) as [Board, Board];
      await play(relay, [a]);
      await relay.advance(MINUTE);
      await play(relay, [b]);
      // A's tickets, of both kinds and both roles, in B (a game) and in an empty room: 4403.
      const empty = newRoom();
      for (const ticket of [
        a.tickets.creator,
        a.tickets.joiner,
        a.codeTickets.creator,
        a.codeTickets.joiner,
      ]) {
        for (const room of [b.room, empty]) {
          const app = new App(await relay.open(`/v2/resume/${room}`, { ip: X }));
          app.sendJson({ type: "resume", ticket });
          await app.refused("bad-ticket");
        }
      }
      await allQuiet(seats([a, b]));
      // A's frame with its receipt, sent again in B: not honoured, but stamped there as a new frame.
      const aTop = a.top as NonNullable<Board["top"]>;
      const bTop = (b.top as NonNullable<Board["top"]>).stamp;
      expect(aTop.stamp).toBeLessThan(bTop);
      b.joiner.send(resend(aTop.frame, aTop.receipt));
      const receipt = await b.joiner.json("receipt");
      expect(receipt.stamp).toBeGreaterThan(bTop);
      expect(receiptBytes(receipt)).not.toEqual(aTop.receipt);
      expect(readStamped(await b.creator.binary()).stamp).toBe(receipt.stamp);
      b.top = { stamp: receipt.stamp as number, receipt: receiptBytes(receipt), frame: aTop.frame };
      // A's floor (an hour ahead) in B's resume: ignored, B's stamps do not jump to it.
      await relay.advance(HOUR);
      await play(relay, [a]);
      const aHigh = a.top as NonNullable<Board["top"]>;
      await relay.advance(-HOUR + MINUTE);
      await relay.dropped([b.joiner.link]);
      expect(await b.creator.json("peer")).toMatchObject({ state: "away" });
      b.joiner = new App(await relay.open(`/v2/resume/${b.room}`, { ip: Y }));
      b.joiner.sendJson({
        type: "resume",
        ticket: b.tickets.joiner,
        floor: await floor(aHigh.receipt, aHigh.frame),
      });
      expect(await b.joiner.json("resumed")).toMatchObject({ peer: "here" });
      expect(await b.creator.json("peer")).toMatchObject({ state: "here" });
      await play(relay, [b]);
      expect((b.top as NonNullable<Board["top"]>).stamp).toBeLessThan(aHigh.stamp);
      await allQuiet(seats([a, b]));
    },
  },
  {
    name: "isolation: late messages of an expired or ended room go nowhere: its 12 hours end only it, and a later game in the same room refuses its old tickets",
    async run(relay) {
      const [a] = (await openBoards(relay, 1, { creator: X, joiner: Y })) as [Board];
      await play(relay, [a]);
      await relay.advance(6 * HOUR);
      const [b, ended] = (await openBoards(relay, 2, { creator: X, joiner: Y })) as [Board, Board];
      await play(relay, [a, b, ended]);
      // A's 12 hours run out (B, started 6 hours later, has 6 left).
      await relay.setTime(a.started + ROOM_LIFE_MS);
      a.creator.send(sealed("creator", a.game, ++a.seq.creator));
      await a.creator.refused("expired");
      await a.joiner.refused("expired");
      await allQuiet(seats([b, ended]));
      await play(relay, [b, ended]);
      const late = new App(await relay.open(`/v2/resume/${a.room}`, { ip: Y }));
      late.sendJson({ type: "resume", ticket: a.tickets.joiner });
      await late.refused("expired");
      // A game that ended (both left) and a new game in the same room later: the old seat
      // ticket is another session's (4409), the old receipt is not honoured (stamped as new).
      ended.creator.link.close(1000, "bye");
      ended.joiner.link.close(1000, "bye");
      await expect.poll(async () => (await relay.budget()).stats["games.ended.left"] ?? 0).toBe(1);
      const g = await startGame(relay, ended.room, [], { creator: X, joiner: Y });
      const stale = new App(await relay.open(`/v2/resume/${ended.room}`, { ip: X }));
      stale.sendJson({ type: "resume", ticket: ended.tickets.creator });
      await stale.refused("in-use");
      const old = ended.top as NonNullable<Board["top"]>;
      await relay.advance(1_000);
      // (The last frame of that game was the joiner's: the joiner of the new game sends it.)
      g.joiner.send(resend(old.frame, old.receipt));
      const receipt = await g.joiner.json("receipt");
      expect(receipt.stamp).toBeGreaterThan(g.started);
      expect(receiptBytes(receipt)).not.toEqual(old.receipt);
      expect(readStamped(await g.creator.binary()).stamp).toBe(receipt.stamp);
      await allQuiet([g.creator, g.joiner, ...seats([b])]);
    },
  },
  {
    name: "isolation: the Budget object under twenty rooms at once: starts, ends and calls updated together, nothing lost",
    async run(relay) {
      const n = 20;
      const k = 3;
      // Twenty joins up to `start` (20 creates from X, 20 joins from Y)...
      const joins: { c: App; j: App }[] = [];
      for (let i = 0; i < n; i++) {
        const room = newRoom();
        const c = await create(relay, room, X);
        const j = await join(relay, room, Y);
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
        joins.push({ c: c.app, j: j.app });
      }
      // ...then every room asks the Budget to count its game at the same moment.
      for (const { c } of joins) c.sendJson({ type: "start", attempt: 1 });
      const boards: Board[] = [];
      for (const [i, { c, j }] of joins.entries()) {
        const [ct, jt] = [await c.json("ticket"), await j.json("ticket")];
        boards.push({
          room: "",
          game: 1 + i,
          creator: c,
          joiner: j,
          tickets: { creator: ct.ticket as string, joiner: jt.ticket as string },
          codeTickets: { creator: "", joiner: "" },
          started: ct.started as number,
          seq: { creator: 0, joiner: 0 },
          top: null,
        });
      }
      await play(relay, boards, k);
      // Ten calls start at once (each a lease in the Budget's ledger), then end at once a minute later.
      const calls = boards.slice(0, 10).map((b, i) => ({ b, call: callTag(100 + i) }));
      await Promise.all(calls.map(({ b, call }) => startCall(b, call)));
      expect((await relay.budget()).voice).toMatchObject({
        leases: 10,
        calls: 10,
        reserved: 10 * 12_000_000,
      });
      await relay.advance(MINUTE);
      for (const { b, call } of calls) b.creator.sendJson({ type: "voice-close", call });
      for (const { b, call } of calls) {
        for (const role of ROLES)
          expect(await b[role].json("voice-closed")).toMatchObject({ call, why: "hangup" });
      }
      // Every seat leaves at once: twenty end reports.
      for (const b of boards) {
        b.creator.link.close(1000, "bye");
        b.joiner.link.close(1000, "bye");
      }
      await expect.poll(async () => (await relay.budget()).ended, { timeout: 10_000 }).toBe(n);
      const budget = await relay.budget();
      // Per game: 2 connections; 5 + 2k messages (4 handshake frames, start, k frames each way),
      // and a call's 5 (2 voice-open, 2 voice-answer, 1 voice-close); 3 Budget calls (the check at
      // create, the start, the end report), and a call's 7 (protocol §11.3: 2 voice/start, 4
      // voice/sessions for 2 publications and 2 subscriptions, 1 voice/end).
      expect(budget).toMatchObject({ games: n, ended: n, connections: 2 * n, calls: 3 * n + 7 * 10 });
      expect(budget.messages).toBe(n * (5 + 2 * k) + 10 * 5);
      expect(budget.stats).toMatchObject({
        "games.started": n,
        "joins.succeeded": n,
        "codes.created": n,
        "joins.accepted": n,
        "games.ended.left": n,
        "frames.handshake": 4 * n,
        "frames.forwarded": 2 * k * n,
        "closes.1000": 2 * n,
        "rooms.peak": n,
        "voice.calls": 10,
        "voice.ended.hangup": 10,
        "voice.listenerMinutes": 20,
      });
      // 80 kbit/s per listener (10,000 bytes a second), 2 listeners, 60 s: 1.2 MB a call.
      expect(budget.voice).toMatchObject({ leases: 0, calls: 10, reserved: 0, ended: 10 * 1_200_000 });
    },
  },
  {
    name: "isolation: calls in five rooms that nobody renews: one run of the Budget's alarm ends each lease once, a second run nothing; each room hears only of its own call",
    async run(relay) {
      const boards = await openBoards(relay, 5, { creator: X, joiner: Y });
      const calls = boards.map((b, i) => ({ b, call: callTag(200 + i) }));
      for (const { b, call } of calls) await startCall(b, call);
      expect((await relay.budget()).voice).toMatchObject({ leases: 5, calls: 5 });
      // Nothing is sent for 11 minutes: the leases (10 minutes) run out, nobody renewed them.
      await relay.advance(11 * MINUTE);
      expect(await relay.alarm()).toBe(true);
      const after = await relay.budget();
      expect(after.voice).toMatchObject({ leases: 0, calls: 5, reserved: 0 });
      expect(after.stats["voice.ended.expired"]).toBe(5);
      // Alarms run at least once (Cloudflare's docs): a second delivery ends nothing more.
      expect(await relay.alarm({ force: true })).toBe(true);
      expect((await relay.budget()).stats["voice.ended.expired"]).toBe(5);
      await allQuiet(seats(boards));
      // Each room learns of its own call's end at its next message (after the frame), and only it.
      for (const [i, { b, call }] of calls.entries()) {
        await round(relay, [b], "creator");
        for (const role of ROLES) {
          expect(await b[role].json("voice-closed")).toMatchObject({ call, why: "expired" });
        }
        await allQuiet(seats(boards.slice(i)));
      }
      await play(relay, boards);
      await allQuiet(seats(boards));
    },
  },
  {
    name: "isolation: the Budget object stops answering: the frames of every room still go at once; only a new game waits (4500 after 3 s)",
    timeout: 60_000,
    async run(relay) {
      const boards = await openBoards(relay, 5, { creator: X, joiner: Y });
      await play(relay, boards);
      await relay.stallBudget(true);
      // The 30-minute reports fall due in every room: they wait on the rooms' side lanes.
      await relay.advance(30 * MINUTE);
      let refusedAt = 0;
      const creating = relay
        .open(`/v2/create/${newRoom()}`, { ip: Z })
        .then((link) => new App(link).refused("relay-error"))
        .then(() => {
          refusedAt = performance.now();
        });
      await play(relay, boards, 3);
      const playedAt = performance.now();
      await creating;
      // Every frame went before the stalled create gave up on the Budget.
      expect(playedAt).toBeLessThan(refusedAt);
      await relay.stallBudget(false);
      await play(relay, boards);
      const [late] = await openBoards(relay, 1, { creator: Z, joiner: Z });
      await play(relay, [late as Board]);
      await allQuiet(seats([...boards, late as Board]));
    },
  },
];
