/**
 * The conformance scenarios: the contract (docs/online-relay-protocol.md) as
 * a list of runs that must give the same answers on the Node model of the
 * runtime (test/model.test.ts) and in workerd (test/workerd/workerd.test.ts).
 * Each one uses its own rooms; expected values come from the contract.
 */

import { expect } from "vitest";
import { STUDENTS } from "../src/classroom";
import { MINUTE } from "../src/protocol";
import {
  App,
  callTag,
  create,
  floor,
  HttpRefusal,
  handshake,
  join,
  move,
  newRoom,
  offerSdp,
  type Relay,
  readStamped,
  receiptAndFrame,
  resend,
  resume,
  SUBPROTOCOL,
  sealed,
  stampsAsTheyCome,
  startGame,
  upToStart,
  within,
} from "./client";
import { voiceScenarios } from "./voice-scenarios";

export interface Scenario {
  name: string;
  /** For a scenario that waits in real time (ms; the test's default otherwise). */
  timeout?: number;
  run(relay: Relay): Promise<void>;
}

const HOUR = 60 * MINUTE;

/**
 * The order the apps' finality relies on (docs/online-testing.md §4.4, #69):
 * each seat gets the relay's messages in stamp order, so a friend's frame
 * stamped before our own frame reaches us before our receipt. Both seats send
 * bursts at the same instant, so the relay takes six frames in some order.
 * test/order-model.test.ts runs it again with signatures finishing newest
 * first, which a relay that handled two events at once could not survive.
 */
export const stampOrder: Scenario = {
  name: "each seat gets the relay's messages in stamp order: a friend's frame stamped before ours comes before our receipt",
  async run(relay) {
    const g = await startGame(relay, newRoom());
    await relay.advance(1000);
    const last = { creator: g.started, joiner: g.started };
    let seq = 0;
    for (let round = 0; round < 8; round++) {
      for (let i = 1; i <= 3; i++) {
        g.creator.send(sealed("creator", 1, seq + i));
        g.joiner.send(sealed("joiner", 1, seq + i));
      }
      seq += 3;
      for (const role of ["creator", "joiner"] as const) {
        const came = await stampsAsTheyCome(g[role], 3, 3);
        const stamps = came.map((c) => c.stamp);
        // Every stamp above the one before it on this socket, this round and the rounds before.
        expect(stamps[0]).toBeGreaterThan(last[role]);
        for (let i = 1; i < stamps.length; i++)
          expect(stamps[i], JSON.stringify(came)).toBeGreaterThan(stamps[i - 1] as number);
        last[role] = stamps[stamps.length - 1] as number;
      }
      // The bucket refills (5 a second), so no burst is refused for its rate.
      await relay.advance(1000);
    }
  },
};

export const scenarios: Scenario[] = [
  {
    name: "four full classes can join at once on the same Wi-Fi, even after a minute without joins",
    async run(relay) {
      const rooms = ["11111", "22222", "33333", "44444"];
      for (const room of rooms) {
        await new App(await relay.open(`/v2/create/session/${room}?students=${STUDENTS}`)).json("created");
      }
      await relay.advance(MINUTE);
      await relay.freshLimitWindow(3000);
      const students = await Promise.all(
        rooms.flatMap((room) =>
          Array.from({ length: STUDENTS }, async () =>
            new App(await relay.open(`/v2/join/session/${room}`)).json("joined"),
          ),
        ),
      );
      expect(students).toHaveLength(4 * STUDENTS);
      await create(relay, "55555");
    },
  },
  {
    name: "a full game: both seats send, every frame is stamped, forwarded with its receipt, and receipted",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      expect(g.creator.link.protocol).toBe(SUBPROTOCOL);
      let last = g.started;
      for (let seq = 1; seq <= 6; seq++) {
        const white = await move(g.creator, g.joiner, "creator", 1, seq);
        const black = await move(g.joiner, g.creator, "joiner", 1, seq);
        // Strictly rising stamps, above the session's start (§3.3).
        expect(white.stamp).toBeGreaterThan(last);
        expect(black.stamp).toBeGreaterThan(white.stamp);
        last = black.stamp;
      }
    },
  },
  {
    name: "both seats leave at the same moment: the game ends once, and the room is free",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const before = (await relay.budget()).ended;
      g.creator.link.close(1000, "bye");
      g.joiner.link.close(1000, "bye");
      // Either may first hear that the other left (`peer away`), depending on which close the relay handled first.
      for (const app of [g.creator, g.joiner]) {
        let event = await app.event();
        while (event.kind !== "close") {
          expect(JSON.parse(event.kind === "text" ? event.text : "{}")).toMatchObject({
            type: "peer",
            state: "away",
          });
          event = await app.event();
        }
      }
      await expect.poll(async () => (await relay.budget()).ended).toBe(before + 1);
      await create(relay, g.room); // the room is free again
    },
  },
  {
    name: "the object restarts between start and the joiner's ticket: the joiner's code ticket takes its seat",
    async run(relay) {
      const { room, c, j } = await upToStart(relay);
      c.app.sendJson({ type: "start", attempt: 1 });
      const ticket = await c.app.json("ticket"); // the joiner's ticket is lost with the restart
      await relay.restart();
      const creator = await resume(relay, room, ticket.ticket as string);
      expect(await creator.json("resumed")).toMatchObject({ role: "creator", peer: "away" });
      const joiner = await resume(relay, room, j.ticket);
      expect(await joiner.json("ticket")).toMatchObject({ role: "joiner", started: ticket.started });
      expect(await joiner.json("resumed")).toMatchObject({ role: "joiner", state: "started", peer: "here" });
      expect((await creator.json("peer")).state).toBe("here");
      await move(joiner, creator, "joiner", 1, 1);
      await move(creator, joiner, "creator", 1, 1);
    },
  },
  {
    name: "after such a restart the joiner comes back first: 4408 not-yet, then its seat once the creator is back",
    async run(relay) {
      const { room, c, j } = await upToStart(relay);
      c.app.sendJson({ type: "start", attempt: 1 });
      const ticket = await c.app.json("ticket");
      await relay.restart();
      await (await resume(relay, room, j.ticket)).refused("not-yet");
      const creator = await resume(relay, room, ticket.ticket as string);
      expect(await creator.json("resumed")).toMatchObject({ peer: "away" });
      const joiner = await resume(relay, room, j.ticket);
      expect(await joiner.json("ticket")).toMatchObject({ role: "joiner", started: ticket.started });
      expect(await joiner.json("resumed")).toMatchObject({ peer: "here" });
      expect((await creator.json("peer")).state).toBe("here");
      // After 5 minutes in an empty room, a joiner's code ticket is no longer told to wait.
      await relay.restart();
      await relay.setTime((ticket.started as number) + 5 * MINUTE); // the session is the joiner's `issued`
      await (await resume(relay, room, j.ticket)).refused("expired");
    },
  },
  {
    name: "the creator's ticket is lost with a restart: its code ticket takes its seat, whoever comes back first",
    async run(relay) {
      for (const creatorFirst of [false, true]) {
        const { room, c, j } = await upToStart(relay);
        c.app.sendJson({ type: "start", attempt: 1 });
        const ticket = await j.app.json("ticket"); // the creator's ticket is lost with the restart
        await relay.restart();
        let creator: App;
        let joiner: App;
        if (creatorFirst) {
          creator = await resume(relay, room, c.ticket);
          expect(await creator.json("resumed")).toMatchObject({ role: "creator", state: "waiting" });
          joiner = await resume(relay, room, ticket.ticket as string);
          // The joiner's seat ticket brings the waiting creator into the game.
          expect(await creator.json("ticket")).toMatchObject({ role: "creator", started: ticket.started });
          expect(await joiner.json("resumed")).toMatchObject({ role: "joiner", peer: "here" });
          expect((await creator.json("peer")).state).toBe("here");
        } else {
          joiner = await resume(relay, room, ticket.ticket as string);
          expect(await joiner.json("resumed")).toMatchObject({ peer: "away" });
          creator = await resume(relay, room, c.ticket);
          expect(await creator.json("ticket")).toMatchObject({ role: "creator", started: ticket.started });
          expect(await creator.json("resumed")).toMatchObject({ role: "creator", peer: "here" });
          expect((await joiner.json("peer")).state).toBe("here");
        }
        await move(creator, joiner, "creator", 1, 1);
        await move(joiner, creator, "joiner", 1, 1);
      }
    },
  },
  {
    name: "a refused resume leaves nothing behind: after it, the right tickets still rebuild the room",
    async run(relay) {
      const { room, c, j } = await upToStart(relay);
      c.app.sendJson({ type: "start", attempt: 1 });
      const ticket = await c.app.json("ticket");
      const other = await startGame(relay, newRoom());
      await relay.restart();
      // Into the empty room: garbage, another room's ticket, the joiner's code ticket too early, a
      // creator's code ticket of another room session (expired: from before the room's 30 minutes).
      await (await resume(relay, room, "AAAA")).refused("bad-ticket");
      await (await resume(relay, room, other.tickets.creator)).refused("bad-ticket");
      await (await resume(relay, room, j.ticket)).refused("not-yet");
      const silent = new App(await relay.open(`/v2/resume/${room}`));
      silent.sendJson({ type: "hello" });
      await silent.refused("bad-first");
      // The room is still empty: the creator's seat ticket rebuilds it, then the joiner's code ticket.
      const creator = await resume(relay, room, ticket.ticket as string);
      expect(await creator.json("resumed")).toMatchObject({
        role: "creator",
        state: "started",
        peer: "away",
      });
      // Refused while the creator is there: changes nothing for it.
      await (await resume(relay, room, other.tickets.joiner)).refused("bad-ticket");
      const joiner = await resume(relay, room, j.ticket);
      expect(await joiner.json("ticket")).toMatchObject({ started: ticket.started });
      await joiner.json("resumed");
      expect((await creator.json("peer")).state).toBe("here");
      await creator.quiet();
      await move(creator, joiner, "creator", 1, 1);
    },
  },
  {
    name: "a creator that never saw its code's three join attempts (a half-open connection) is told used-up when it resumes",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      // The creator's connection is half-open: the relay still counts it, the app hears nothing.
      for (let attempt = 1; attempt <= 3; attempt++) {
        const j = await join(relay, room);
        expect(j.joined.attempt).toBe(attempt);
        if (attempt < 3) {
          j.app.link.close(1000, "bye");
          await j.app.closed();
        } else {
          const back = await resume(relay, room, c.ticket); // the creator comes back with its code ticket
          await j.app.refused("creator-away");
          await back.refused("used-up");
          // The code is over: the room is free, a join finds nobody.
          await new App(await relay.open(`/v2/join/${room}`)).refused("not-found");
        }
      }
    },
  },
  {
    name: "a create on a room in use is refused 4409 (the app draws another code)",
    async run(relay) {
      const room = newRoom();
      const first = await create(relay, room);
      const second = new App(await relay.open(`/v2/create/${room}`));
      await second.refused("in-use");
      await first.app.quiet();
    },
  },
  {
    name: "a join with no creator waiting is refused 4404",
    async run(relay) {
      await new App(await relay.open(`/v2/join/${newRoom()}`)).refused("not-found");
    },
  },
  {
    name: "a third person: refused 4423 while a join is in progress, 4424 after the start",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      await join(relay, room);
      await c.app.json("peer");
      await new App(await relay.open(`/v2/join/${room}`)).refused("busy");

      const g = await startGame(relay, newRoom());
      await new App(await relay.open(`/v2/join/${g.room}`)).refused("started");
      await g.creator.quiet();
      await g.joiner.quiet();
    },
  },
  {
    name: "a wrong code: the creator's `failed` closes the joiner 4401 and the creator 1000; the room is free again",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
      await c.app.json("peer");
      c.app.send(handshake("creator"));
      await j.app.binary();
      j.app.send(handshake("joiner"));
      await c.app.binary();
      j.app.send(handshake("joiner", 32));
      await c.app.binary();
      c.app.sendJson({ type: "failed", attempt: 1 });
      await j.app.refused("wrong-code");
      expect(await c.app.closed()).toEqual({ code: 1000, reason: "done" });
      // The code is burned: nobody waits in the room, so the creator can make a new one there.
      await new App(await relay.open(`/v2/join/${room}`)).refused("not-found");
      await create(relay, room);
    },
  },
  {
    name: "the joiner drops while the creator's frames are on their way: they are dropped quietly, never sent to the next joiner",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const first = await join(relay, room);
      // The creator has seen `peer joining` and answers; the joiner is gone before its answer arrives.
      expect(await c.app.json("peer")).toMatchObject({ state: "joining", attempt: 1 });
      first.app.link.close(1000, "bye");
      await first.app.closed(); // the relay has handled it: the room waits again
      c.app.send(handshake("creator", 33, 1));
      c.app.sendJson({ type: "start", attempt: 1 });
      await relay.settle();
      // A second joiner arrives before the creator's next late frame does.
      const second = await join(relay, room);
      expect(second.joined.attempt).toBe(2);
      c.app.send(handshake("creator", 32, 1));
      c.app.sendJson({ type: "failed", attempt: 1 });
      // Only now does the creator read what happened: no error, no close.
      expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: 1 });
      expect(await c.app.json("peer")).toMatchObject({ state: "joining", attempt: 2 });
      await c.app.quiet();
      await second.app.quiet(); // nothing of attempt 1 reached the second joiner
      // Attempt 2 then runs as usual.
      const spake = handshake("creator", 33, 2);
      c.app.send(spake);
      expect(await second.app.binary()).toEqual(spake);
      c.app.sendJson({ type: "start", attempt: 2 });
      expect((await c.app.json("ticket")).role).toBe("creator");
      expect((await second.app.json("ticket")).role).toBe("joiner");
    },
  },
  {
    name: "cancel: the joiner is closed 4410 cancelled, the creator 1000",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
      await c.app.json("peer");
      c.app.sendJson({ type: "cancel" });
      await j.app.refused("cancelled");
      expect(await c.app.closed()).toEqual({ code: 1000, reason: "done" });
    },
  },
  {
    name: "three join attempts that drop: peer left twice, then the code is used up (4410) for everyone",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      for (let attempt = 1; attempt <= 3; attempt++) {
        const j = await join(relay, room);
        expect((await c.app.json("peer")).state).toBe("joining");
        j.app.link.close(1000, "bye");
        if (attempt < 3) expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: attempt });
      }
      expect(await c.app.json("peer")).toMatchObject({ state: "left", attempts: 3 });
      await c.app.refused("used-up");
      await new App(await relay.open(`/v2/join/${room}`)).refused("not-found");
    },
  },
  {
    name: "a code works for 30 minutes: after that a join is refused 4410 and the creator is closed 4410",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      expect(c.created.expires).toBe((c.created.now as number) + 30 * MINUTE);
      await relay.advance(30 * MINUTE - 1);
      const early = await join(relay, room); // still inside its 30 minutes
      await c.app.json("peer");
      early.app.link.close(1000, "bye");
      await c.app.json("peer");
      await relay.advance(1);
      await new App(await relay.open(`/v2/join/${room}`)).refused("expired");
      await c.app.refused("expired");
    },
  },
  {
    name: "a seat comes back with its ticket: peer away, then here; the old socket is replaced 4001",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      g.joiner.link.drop();
      expect((await g.creator.json("peer")).state).toBe("away");
      await move(g.creator, null, "creator", 1, 1); // not delivered: away
      const back = await resume(relay, g.room, g.tickets.joiner);
      expect(await back.json("resumed")).toMatchObject({ role: "joiner", state: "started", peer: "here" });
      expect((await g.creator.json("peer")).state).toBe("here");
      await move(back, g.creator, "joiner", 1, 1);

      // A second connection with the same ticket takes the seat; the first is closed 4001.
      const again = await resume(relay, g.room, g.tickets.joiner);
      await back.refused("replaced");
      expect(await again.json("resumed")).toMatchObject({ role: "joiner", peer: "here" });
      await g.creator.quiet(); // the seat never looked empty
      await move(g.creator, again, "creator", 1, 2);
    },
  },
  {
    name: "a resend with its receipt keeps its stamp; a forged receipt gets a fresh stamp",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const first = await move(g.creator, g.joiner, "creator", 1, 1);
      await move(g.joiner, g.creator, "joiner", 1, 1);

      g.creator.send(resend(first.frame, first.receiptBytes));
      const again = await g.creator.json("receipt");
      expect(again.stamp).toBe(first.stamp);
      expect(readStamped(await g.joiner.binary()).stamp).toBe(first.stamp);

      const forged = first.receiptBytes.slice();
      forged[7] = (forged[7] ?? 0) ^ 1; // another stamp, same MAC
      g.creator.send(resend(first.frame, forged));
      const fresh = await g.creator.json("receipt");
      expect(fresh.stamp).toBeGreaterThan(first.stamp);
      expect(readStamped(await g.joiner.binary()).stamp).toBe(fresh.stamp);
    },
  },
  {
    name: "after a restart the room is rebuilt from the tickets, and a stamp floor keeps stamps rising",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      let last = await move(g.creator, g.joiner, "creator", 1, 1);
      for (let seq = 2; seq <= 4; seq++) last = await move(g.creator, g.joiner, "creator", 1, seq);
      await relay.restart();
      expect((await g.creator.closed()).code).toBeGreaterThanOrEqual(1000);
      expect((await g.joiner.closed()).code).toBeGreaterThanOrEqual(1000);
      // The new instance's clock is behind the stamps already given (another machine).
      await relay.advance(-HOUR);

      const creator = await resume(relay, g.room, g.tickets.creator, {
        floor: await floor(last.receiptBytes, last.frame),
      });
      const resumed = await creator.json("resumed");
      expect(resumed).toMatchObject({ role: "creator", state: "started", peer: "away" });
      const joiner = await resume(relay, g.room, g.tickets.joiner);
      const second = await joiner.json("resumed");
      expect(second).toMatchObject({ peer: "here" });
      const peer = await creator.json("peer");
      expect(peer.state).toBe("here");
      // The times it tells are never below a stamp it gave (#77).
      for (const { now } of [resumed, second, peer]) expect(now).toBeGreaterThanOrEqual(last.stamp);
      const next = await move(joiner, creator, "joiner", 1, 1);
      expect(next.stamp).toBeGreaterThan(last.stamp);
      // A frame stamped before the restart keeps its stamp when sent again.
      creator.send(resend(last.frame, last.receiptBytes));
      expect((await creator.json("receipt")).stamp).toBe(last.stamp);
      expect(readStamped(await joiner.binary()).stamp).toBe(last.stamp);
    },
  },
  {
    name: "after a restart a frame's stamp is its arrival, never later; only a stamp floor that is higher moves it up",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const known = await move(g.creator, g.joiner, "creator", 1, 1);
      await relay.advance(3_000);
      const last = await move(g.creator, g.joiner, "creator", 1, 2);
      await relay.restart();
      await g.creator.closed();
      await g.joiner.closed();
      await relay.advance(50);

      // The joiner moves at once. Any time added here would be charged to its clock.
      const joiner = await resume(relay, g.room, g.tickets.joiner, {
        floor: await floor(known.receiptBytes, known.frame),
      });
      const resumed = await joiner.json("resumed");
      expect(resumed).toMatchObject({ role: "joiner", state: "started", peer: "away", now: last.stamp + 50 });
      expect((await move(joiner, null, "joiner", 1, 1)).stamp).toBe(last.stamp + 50);

      // Again, with the clock behind: a floor above it is respected, one below it adds nothing.
      await relay.restart();
      await joiner.closed();
      await relay.advance(-1_000);
      const creator = await resume(relay, g.room, g.tickets.creator, {
        floor: await floor(last.receiptBytes, last.frame),
      });
      expect((await creator.json("resumed")).now).toBe(last.stamp);
      expect((await move(creator, null, "creator", 1, 3)).stamp).toBe(last.stamp + 1);
      await relay.advance(2_000);
      expect((await move(creator, null, "creator", 1, 4)).stamp).toBe(last.stamp + 1_050);
    },
  },
  {
    name: "a floor that does not verify is ignored; the resume goes on",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const last = await move(g.creator, g.joiner, "creator", 1, 1);
      g.creator.link.close(1000, "bye");
      await g.joiner.json("peer");
      const bad = new Uint8Array(56).fill(255); // a stamp far ahead, with no valid MAC
      const back = await resume(relay, g.room, g.tickets.creator, {
        floor: await floor(bad.slice(0, 24), last.frame),
      });
      expect(await back.json("resumed")).toMatchObject({ state: "started" });
      expect((await g.joiner.json("peer")).state).toBe("here");
      const next = await move(back, g.joiner, "creator", 1, 2);
      expect(next.stamp).toBeLessThan(Number.MAX_SAFE_INTEGER);
      expect(next.stamp).toBeGreaterThan(last.stamp);
    },
  },
  {
    name: "seq 0 is an unsequenced sync: stamped, forwarded and receipted",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const sync = await move(g.creator, g.joiner, "creator", 1, 0);
      expect(sync.receipt.seq).toBe(0);
      const sync2 = await move(g.creator, g.joiner, "creator", 1, 0);
      expect(sync2.stamp).toBeGreaterThan(sync.stamp);
    },
  },
  {
    name: "an unknown protocol version is refused 4426, answering with the subprotocol it offered",
    async run(relay) {
      const app = new App(await relay.open(`/v3/create/${newRoom()}`, { protocols: ["eighth-rank.3"] }));
      expect(app.link.protocol).toBe("eighth-rank.3");
      await app.refused("version");
    },
  },
  {
    name: "requests that are not the app get plain HTTP errors",
    async run(relay) {
      const expectHttp = async (path: string, status: number, protocols?: string[]) => {
        const error = await relay.open(path, { protocols }).then(
          () => null,
          (e: unknown) => e,
        );
        expect(error).toBeInstanceOf(HttpRefusal);
        expect((error as HttpRefusal).status).toBe(status);
      };
      await expectHttp("/", 404);
      await expectHttp("/v2/create/abcde", 404); // lowercase: the app normalises
      await expectHttp("/v2/create/ABCDI", 404); // I is not in the alphabet
      await expectHttp("/v2/create/ABCD", 404);
      await expectHttp("/v2/watch/ABCDE", 404);
      await expectHttp(`/v2/create/${newRoom()}`, 400, ["chat"]);
      expect((await relay.http(`/v2/create/${newRoom()}`)).status).toBe(426);
      const post = await relay.http(`/v2/create/${newRoom()}`, { method: "POST" });
      expect(post.status).toBe(405);
      expect(post.headers.get("Allow")).toBe("GET");
    },
  },
  {
    name: "over the rate, messages are dropped with error rate (game, seq); the socket stays open; it refills at 5 a second",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      // Both sockets have used a few tokens in the handshake; spend the rest.
      await relay.advance(10_000); // full buckets again
      const sent: number[] = [];
      for (let seq = 1; seq <= 25; seq++) {
        g.creator.send(sealed("creator", 1, seq));
        sent.push(seq);
      }
      const receipts: number[] = [];
      const dropped: number[] = [];
      for (let i = 0; i < 25; i++) {
        const m = await g.creator.json();
        if (m.type === "receipt") receipts.push(m.seq as number);
        else {
          expect(m).toMatchObject({ type: "error", code: "rate", game: 1 });
          dropped.push(m.seq as number);
        }
      }
      expect(receipts).toEqual(sent.slice(0, 20));
      expect(dropped).toEqual(sent.slice(20));
      for (let i = 0; i < 20; i++) await g.joiner.binary();
      await relay.advance(200); // one token
      await move(g.creator, g.joiner, "creator", 1, 21);
    },
  },
  {
    name: "frames of the wrong size, kind or sender close the socket 4400",
    async run(relay) {
      const cases: [string, (g: Awaited<ReturnType<typeof startGame>>) => void, string][] = [
        ["587 bytes", (g) => g.creator.send(sealed("creator", 1, 1).slice(0, -1)), "bad-frame"],
        ["589 bytes", (g) => g.creator.send(new Uint8Array([...sealed("creator", 1, 1), 0])), "bad-frame"],
        ["the other seat's sender byte", (g) => g.creator.send(sealed("joiner", 1, 1)), "bad-frame"],
        ["a handshake frame after the start", (g) => g.creator.send(handshake("creator")), "bad-frame"],
        ["an empty frame", (g) => g.creator.send(new Uint8Array(0)), "bad-frame"],
        ["text that is not JSON", (g) => g.creator.send("hello"), "bad-json"],
        ["a control message after the start", (g) => g.creator.sendJson({ type: "start" }), "not-allowed"],
        ["JSON over 256 bytes", (g) => g.creator.sendJson({ type: "x", pad: "y".repeat(250) }), "bad-json"],
      ];
      for (const [, send, code] of cases) {
        const g = await startGame(relay, newRoom());
        send(g);
        await g.creator.refused(code as "bad-frame");
        expect((await g.joiner.json("peer")).state).toBe("away");
      }
    },
  },
  {
    name: "the budget is full: create is refused 4503 with the next 00:00 UTC",
    async run(relay) {
      await relay.report({ connections: 85_000 });
      const app = new App(await relay.open(`/v2/create/${newRoom()}`));
      const error = await app.refused("full");
      expect(error.reason).toBe("requests");
      expect(error.opensAt).toBe(Date.UTC(2026, 11, 12));
    },
  },
  {
    name: "the room lives 12 hours after the start; then messages close both 4410 and tickets expire",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      await relay.setTime(g.started + 12 * HOUR - 1);
      await move(g.creator, g.joiner, "creator", 1, 1);
      await relay.setTime(g.started + 12 * HOUR);
      g.creator.send(sealed("creator", 1, 2));
      await g.creator.refused("expired");
      await g.joiner.refused("expired");
      await (await resume(relay, g.room, g.tickets.joiner)).refused("expired");
    },
  },
  {
    name: "a text ping is answered pong by the runtime",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      for (let i = 0; i < 30; i++) {
        g.creator.send("ping");
        expect(await g.creator.event()).toEqual({ kind: "text", text: "pong" });
      }
      // Pings take no tokens: a full burst of frames still goes through.
      await move(g.creator, g.joiner, "creator", 1, 1);
    },
  },
  {
    name: "a socket lost between start and its ticket takes its seat with its code ticket",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
      await c.app.json("peer");
      c.app.send(handshake("creator"));
      await j.app.binary();
      j.app.send(handshake("joiner"));
      await c.app.binary();
      c.app.sendJson({ type: "start", attempt: 1 });
      const ticket = await c.app.json("ticket");
      // The joiner's ticket was on its way when its connection was lost: it never reads it.
      j.app.link.drop();
      expect((await c.app.json("peer")).state).toBe("away");
      const back = await resume(relay, room, j.ticket);
      const seat = await back.json("ticket");
      expect(seat).toMatchObject({ role: "joiner", started: ticket.started });
      expect(await back.json("resumed")).toMatchObject({ role: "joiner", state: "started", peer: "here" });
      expect((await c.app.json("peer")).state).toBe("here");
      await move(back, c.app, "joiner", 1, 1);
      // The seat ticket it got works later as well.
      back.link.close(1000, "bye");
      await c.app.json("peer");
      expect(await (await resume(relay, room, seat.ticket as string)).json("resumed")).toMatchObject({
        role: "joiner",
      });
    },
  },
  {
    name: "the creator comes back to its waiting room with its code ticket; its attempts are kept",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
      await c.app.json("peer");
      j.app.link.close(1000, "bye");
      await c.app.json("peer");
      const back = await resume(relay, room, c.ticket);
      await c.app.refused("replaced");
      expect(await back.json("resumed")).toMatchObject({
        role: "creator",
        state: "waiting",
        peer: "none",
        expires: c.created.expires,
      });
      // Attempt 1 was used before the resume: two more, then the code is used up.
      for (const attempt of [2, 3]) {
        const j2 = await join(relay, room);
        expect((await back.json("peer")).state).toBe("joining");
        j2.app.link.close(1000, "bye");
        expect(await back.json("peer")).toMatchObject({ state: "left", attempts: attempt });
      }
      await back.refused("used-up");
    },
  },
  {
    name: "resume refusals: garbage 4403, another room 4403, no resume message 4400, another session 4409",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      await (await resume(relay, g.room, "not-a-ticket")).refused("bad-ticket");
      await (await resume(relay, g.room, "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA")).refused("bad-ticket");
      const other = await startGame(relay, newRoom());
      await (await resume(relay, other.room, g.tickets.creator)).refused("bad-ticket");
      const silent = new App(await relay.open(`/v2/resume/${g.room}`));
      silent.send(sealed("creator", 1, 1));
      await silent.refused("bad-first");
      // A waiting creator in the room: a seat ticket of an older game there is refused.
      const room = newRoom();
      const old = await startGame(relay, room);
      old.creator.link.close(1000, "bye");
      old.joiner.link.close(1000, "bye");
      await relay.advance(1000);
      await create(relay, room);
      await (await resume(relay, room, old.tickets.creator)).refused("in-use");
    },
  },
  {
    name: "both seats send in the same instant: distinct rising stamps, and both sides see the same order",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      await relay.advance(1000);
      let last = g.started;
      for (let seq = 1; seq <= 5; seq++) {
        // Neither waits for the other (nor for the relay): the same instant on a frozen clock.
        const a = sealed("creator", 1, seq);
        const b = sealed("joiner", 1, seq);
        g.creator.send(a);
        g.joiner.send(b);
        const creator = await receiptAndFrame(g.creator);
        const joiner = await receiptAndFrame(g.joiner);
        expect(creator.forwarded.frame).toEqual(b);
        expect(joiner.forwarded.frame).toEqual(a);
        // Each frame has one stamp: the sender's receipt and the copy forwarded carry the same.
        const stampA = creator.receipt.stamp as number;
        const stampB = joiner.receipt.stamp as number;
        expect(joiner.forwarded.stamp).toBe(stampA);
        expect(creator.forwarded.stamp).toBe(stampB);
        // Distinct, and above every stamp before (the clock stood still: the relay counts up by 1).
        expect(stampA).not.toBe(stampB);
        expect(Math.min(stampA, stampB)).toBeGreaterThan(last);
        expect(Math.abs(stampA - stampB)).toBe(1);
        last = Math.max(stampA, stampB);
        // The same order on both sides: by stamp (a tie would go to the creator; there is none).
        const order = (frames: { stamp: number; who: string }[]) =>
          frames.sort((x, y) => x.stamp - y.stamp).map((f) => f.who);
        const creatorSide = order([
          { stamp: stampA, who: "creator" },
          { stamp: creator.forwarded.stamp, who: "joiner" },
        ]);
        const joinerSide = order([
          { stamp: joiner.forwarded.stamp, who: "creator" },
          { stamp: stampB, who: "joiner" },
        ]);
        expect(creatorSide).toEqual(joinerSide);
      }
    },
  },
  stampOrder,
  {
    name: "a slow Cloudflare API never delays a move: the frame is stamped when it arrives and forwarded at once",
    timeout: 30_000,
    async run(relay) {
      const g = await startGame(relay, newRoom());
      // The creator starts a call; Cloudflare takes its time to make the session.
      const release = relay.realtime.hold(/sessions\/new/);
      g.creator.sendJson({ type: "voice-open", call: callTag(300), sdp: offerSdp("0") });
      await expect.poll(() => relay.realtime.holding, { timeout: 10_000 }).toBe(1);
      // Meanwhile the joiner moves (the relay's clock, frozen: a minute after the start):
      // stamped with the time it arrived, forwarded at once.
      const arrival = g.started + 60_000;
      await relay.setTime(arrival);
      const frame = sealed("joiner", 1, 1);
      g.joiner.send(frame);
      const receipt = await within(1_500, g.joiner.json("receipt"), "the receipt, while Cloudflare is slow");
      expect(receipt.stamp).toBe(arrival);
      const forwarded = readStamped(await within(1_500, g.creator.binary(), "the forwarded frame"));
      expect(forwarded).toMatchObject({ stamp: arrival, frame });
      expect(relay.realtime.holding).toBe(1); // Cloudflare still has not answered
      // Then Cloudflare answers, and the call goes on.
      await relay.advance(2_000);
      release();
      expect(await g.creator.json("voice-answer")).toMatchObject({ call: callTag(300) });
      // The next move is stamped at its own arrival, above the first.
      const next = await move(g.creator, g.joiner, "creator", 1, 1);
      expect(next.stamp).toBe(arrival + 2_000);
    },
  },
  ...voiceScenarios,
];
