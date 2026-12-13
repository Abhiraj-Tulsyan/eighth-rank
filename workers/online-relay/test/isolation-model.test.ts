/**
 * Isolation between rooms, for the problems that only the Node model of the
 * runtime can inject (test/isolation.ts has the rest, on the model and in
 * workerd): an error event with no close, and a room's object that cannot be
 * reached at all. Each test injects the problem into ONE room and checks that
 * the other rooms carry on (docs/online-testing.md §8).
 */

import { afterEach, describe, expect, test } from "vitest";
import type { Facts } from "../src/room";
import { App, create, move, newRoom, startGame } from "./client";
import { counted, type ModelRelay, setUp, tearDown } from "./fakes";

afterEach(tearDown);

/** The app's end of a seat's socket in the model (to make its runtime misbehave). */
function clientOf(relay: ModelRelay, room: string, role: "creator" | "joiner") {
  const socket = relay.runtime.rooms
    .get(room)
    ?.sockets.find((s) => (s.deserializeAttachment() as Facts | null)?.role === role && s.readyState === 1);
  if (!socket) throw new Error(`no open ${role} socket in ${room}`);
  return socket.client;
}

describe("an error event instead of a close (workerd issue 8068)", () => {
  test.each([
    ["with no close event after it", false],
    ["with a close event after it", true],
  ])(
    "%s: only that room's friend hears away, once; the seat resumes; other rooms see nothing",
    async (_, close) => {
      const relay = setUp();
      const a = await startGame(relay, newRoom());
      const b = await startGame(relay, newRoom());
      await move(a.creator, a.joiner, "creator", 1, 1);
      await move(b.creator, b.joiner, "creator", 1, 1);
      clientOf(relay, a.room, "joiner").fail({ close });
      expect(await a.creator.json("peer")).toMatchObject({ state: "away" });
      await a.creator.quiet(); // the close event (if any) adds nothing
      await b.creator.quiet();
      await b.joiner.quiet();
      await move(b.joiner, b.creator, "joiner", 1, 1);
      const back = new App(await relay.open(`/v2/resume/${a.room}`));
      back.sendJson({ type: "resume", ticket: a.tickets.joiner });
      expect(await back.json("resumed")).toMatchObject({ peer: "here" });
      expect(await a.creator.json("peer")).toMatchObject({ state: "here" });
      await move(a.creator, back, "creator", 1, 2);
      expect((await counted(relay))["closes.1006"]).toBe(1);
    },
  );
});

describe("a room's object that cannot be reached (Durable Object errors, an overloaded object)", () => {
  test("only connections to that room fail (500); the Worker keeps the counts it was carrying; other rooms go on", async () => {
    const relay = setUp();
    const ok = await startGame(relay, newRoom());
    const broken = newRoom();
    const rooms = relay.runtime.env.ROOM;
    relay.runtime.env.ROOM = {
      idFromName: (name) => rooms.idFromName(name),
      get: (id) =>
        id === broken
          ? {
              fetch: () => Promise.reject(new Error("Durable Object is overloaded")),
            }
          : rooms.get(id),
    };
    // A refusal the Worker counted itself waits to be handed to the next room...
    await new App(await relay.open("/v3/create/ABCDE", { protocols: ["eighth-rank.3"] })).refused("version");
    // ...which is the broken one: its connection fails, the counts stay with the Worker.
    const response = await relay.http(`/v2/create/${broken}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.2" },
    });
    expect(response.status).toBe(500);
    expect(relay.runtime.worker.waiting()).toEqual({
      "versions.refused": 1,
      "closes.4426": 1,
      "errors.exception.worker": 1,
    });
    // The game in another room, and a new game, as if nothing happened.
    await move(ok.creator, ok.joiner, "creator", 1, 1);
    await move(ok.joiner, ok.creator, "joiner", 1, 1);
    const fresh = await create(relay, newRoom());
    expect(fresh.created.type).toBe("created");
    expect(await counted(relay)).toMatchObject({
      "versions.refused": 1,
      "closes.4426": 1,
      "errors.exception.worker": 1,
    });
  });
});
