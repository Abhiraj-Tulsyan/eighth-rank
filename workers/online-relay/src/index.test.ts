/**
 * The Worker (src/index.ts) on the Node model of the runtime: what it checks
 * before a room gets a connection, the per-address limit, the health numbers it
 * keeps and hands on, and GET /v1/stats. Each test has a relay of its own.
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import { App, create, HttpRefusal, join, move, newRoom, startGame } from "../test/client";
import { counted, IP, setUp, tearDown } from "../test/fakes";
import { SALT } from "../test/runtime";
import type { Env } from "./env";
import * as entry from "./index";

afterEach(tearDown);

/** The key the relay gives the Rate Limiting binding for an address (a salted SHA-256, never the address). */
const keyFor = (scope: string, ip: string) =>
  createHash("sha256").update(`${SALT}\n${scope}\n${ip}`).digest("hex");

describe("the per-address limit of /create and /join: 30 new connections a minute (Rate Limiting binding)", () => {
  test("the 31st connection in a minute from one address is refused 4429; another address is not", async () => {
    const relay = setUp();
    for (let i = 0; i < 30; i++) await create(relay, newRoom());
    await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("rate-limited");
    await create(relay, newRoom(), "198.51.100.1");
    // The limit counts per minute.
    await relay.advance(60_000);
    await create(relay, newRoom());
  });

  test("the key is a salted hash of the address, never the address", async () => {
    const relay = setUp();
    await create(relay, newRoom());
    expect(relay.runtime.limiter.keys).toEqual([keyFor("connect", IP)]);
    expect(relay.runtime.limiter.keys.join()).not.toContain(IP);
  });

  test("it applies before the version check, so an old app cannot get around it", async () => {
    const relay = setUp({ perAddress: 1 });
    await create(relay, newRoom());
    await new App(await relay.open(`/v3/create/${newRoom()}`, { protocols: ["eighth-rank.3"] })).refused(
      "rate-limited",
    );
  });
});

describe("/resume: a per-address limit of its own (120 a minute: wrangler.toml, config.test.ts)", () => {
  test("a resume is counted under its own salted key, never the address, and not on the create and join limit", async () => {
    const relay = setUp();
    const app = new App(await relay.open(`/v2/resume/${newRoom()}`));
    app.sendJson({ type: "resume", ticket: "AAAA" });
    await app.refused("bad-ticket");
    expect(relay.runtime.resumeLimiter.keys).toEqual([keyFor("resume", IP)]);
    expect(relay.runtime.resumeLimiter.keys.join()).not.toContain(IP);
    expect(relay.runtime.limiter.keys).toEqual([]);
    await create(relay, newRoom());
    expect(relay.runtime.limiter.keys).toEqual([keyFor("connect", IP)]);
    expect(relay.runtime.resumeLimiter.keys).toHaveLength(1);
  });

  test.each([
    ["/create", "/v2/create/ABCDE", "closes.4429.create"],
    ["/join", "/v2/join/ABCDE", "closes.4429.join"],
    ["/resume", "/v2/resume/ABCDE", "closes.4429.resume"],
    ["another endpoint (create and join's limit)", "/v2/other/ABCDE", "closes.4429.other"],
    ["an old app's /resume (before the version check)", "/v1/resume/ABCDE", "closes.4429.resume"],
  ])("a refusal on %s is counted in all and by endpoint", async (_, path, key) => {
    const relay = setUp({ perAddress: 0, perAddressResume: 0 });
    const app = new App(await relay.open(path, { protocols: ["eighth-rank.2", "eighth-rank.1"] }));
    await app.refused("rate-limited");
    expect(relay.runtime.worker.waiting()).toEqual({ "closes.4429": 1, [key]: 1 });
  });

  test("each limit refuses only its own endpoints: a full /resume limit leaves create and join, and the other way round", async () => {
    const relay = setUp({ perAddress: 1, perAddressResume: 1 });
    const room = newRoom();
    const c = await create(relay, room);
    await new App(await relay.open(`/v2/join/${room}`)).refused("rate-limited");
    const first = new App(await relay.open(`/v2/resume/${room}`));
    first.sendJson({ type: "resume", ticket: c.ticket });
    expect(await first.json("resumed")).toMatchObject({ state: "waiting" });
    await new App(await relay.open(`/v2/resume/${room}`)).refused("rate-limited");
    // Wherever they wait (the Worker hands its counts on with the next connection).
    const counts = await counted(relay);
    expect(counts).toMatchObject({ "closes.4429": 2, "closes.4429.join": 1, "closes.4429.resume": 1 });
    expect(counts["closes.4429.create"]).toBeUndefined();
  });

  test("without the RESUME_LIMITER binding a resume is checked against RATE_LIMITER under its own key, and counted", async () => {
    const relay = setUp({ env: { RESUME_LIMITER: undefined }, perAddress: 1 });
    const room = newRoom();
    const c = await create(relay, room);
    // Back in: not refused for the missing setting (games in play still come back).
    const back = new App(await relay.open(`/v2/resume/${room}`));
    back.sendJson({ type: "resume", ticket: c.ticket });
    expect(await back.json("resumed")).toMatchObject({ state: "waiting" });
    // RATE_LIMITER's limit, on a counter of resumes' own (not create and join's).
    await new App(await relay.open(`/v2/resume/${room}`)).refused("rate-limited");
    expect(relay.runtime.limiter.keys).toEqual([
      keyFor("connect", IP),
      keyFor("resume", IP),
      keyFor("resume", IP),
    ]);
    const counts = await counted(relay);
    expect(counts).toMatchObject({ "errors.noResumeLimiter": 2, "closes.4429.resume": 1 });
    expect(counts["closes.4500"]).toBeUndefined();
  });
});

describe("versions and subprotocols", () => {
  test.each(["/v0/create/ABCDE", "/v3/join/ABCDE", "/v10/anything", "/v3/"])(
    "%s is refused 4426 and counted",
    async (path) => {
      const relay = setUp();
      const app = new App(await relay.open(path, { protocols: ["eighth-rank.3", "other"] }));
      expect(app.link.protocol).toBe("eighth-rank.3");
      await app.refused("version");
      expect(relay.runtime.worker.waiting()).toEqual({ "versions.refused": 1, "closes.4426": 1 });
    },
  );

  test("an old app that offers no subprotocol of ours still gets the close code, without a subprotocol", async () => {
    const relay = setUp();
    const app = new App(await relay.open("/v3/create/ABCDE", { protocols: [] }));
    expect(app.link.protocol).toBe("");
    await app.refused("version");
  });

  test("the relay answers with eighth-rank.2 among several offered", async () => {
    const relay = setUp();
    const app = new App(
      await relay.open(`/v2/create/${newRoom()}`, { protocols: ["x", "eighth-rank.2", "y"] }),
    );
    expect(app.link.protocol).toBe("eighth-rank.2");
    await app.json("created");
  });

  test("protocol 2's path with another version's subprotocol is a 400", async () => {
    const relay = setUp();
    for (const protocol of ["eighth-rank.1", "eighth-rank.3"]) {
      await expect(relay.open("/v2/create/ABCDE", { protocols: [protocol] })).rejects.toMatchObject({
        status: 400,
      });
    }
  });
});

describe("protocol 1 (0.6.0, no board check) is refused, always", () => {
  test.each(["create", "join", "resume"])(
    "/v1/%s gets the version refusal 0.6.0 shows as 'Update to play online', and is counted as 0.6.0",
    async (what) => {
      const relay = setUp();
      const app = new App(await relay.open(`/v1/${what}/${newRoom()}`, { protocols: ["eighth-rank.1"] }));
      // 0.6.0 offered eighth-rank.1: it reads the error and the close code 4426.
      expect(app.link.protocol).toBe("eighth-rank.1");
      await app.refused("version");
      expect(relay.runtime.worker.waiting()).toEqual({
        "versions.refused": 1,
        "versions.old": 1,
        "closes.4426": 1,
      });
      // No room was asked: the Worker refused it.
      expect(relay.runtime.rooms.size).toBe(0);
    },
  );

  test("whatever the time, and with a setting of the old relay left behind", async () => {
    const relay = setUp({ env: { PROTOCOL_1_UNTIL: "2099-01-01T00:00:00Z" } as Partial<Env> });
    for (const at of [Date.UTC(2026, 11, 11), Date.UTC(2030, 0, 1)]) {
      await relay.setTime(at);
      await new App(await relay.open(`/v1/create/${newRoom()}`, { protocols: ["eighth-rank.1"] })).refused(
        "version",
      );
      // Protocol 2 goes on as ever.
      await new App(await relay.open(`/v2/create/${newRoom()}`)).json("created");
    }
  });

  test("a protocol 1 path offered protocol 2's subprotocol is refused 4426 too, never served", async () => {
    const relay = setUp();
    const app = new App(await relay.open("/v1/create/ABCDE", { protocols: ["eighth-rank.2"] }));
    expect(app.link.protocol).toBe("eighth-rank.2");
    await app.refused("version");
  });

  test("what a Worker of the relay before (it served protocol 1) hands on, a room refuses as this Worker would", async () => {
    const relay = setUp();
    const room = newRoom();
    const g = await startGame(relay, room);
    // Old and new code run side by side during a deploy: the old Worker passes /v1 on to a new room.
    const response = await relay.runtime.env.ROOM.get(relay.runtime.env.ROOM.idFromName(room)).fetch(
      new Request(`https://relay.8thrank.app/v1/join/${room}`, {
        headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.1" },
      }),
    );
    expect(response.status).toBe(101);
    expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("eighth-rank.1");
    // The game in the room goes on, and the refusal is counted with the room's numbers.
    await move(g.creator, g.joiner, "creator", 1, 1);
    g.creator.link.close(1000, "bye");
    g.joiner.link.close(1000, "bye");
    expect((await relay.budget()).stats).toMatchObject({
      "versions.refused": 1,
      "versions.old": 1,
      "closes.4426": 1,
    });
  });
});

describe("settings", () => {
  test("without RATE_SALT or RELAY_SECRET the relay refuses 4500 and counts it", async () => {
    for (const env of [{ RATE_SALT: "" }, { RELAY_SECRET: "" }]) {
      const relay = setUp({ env });
      await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("not-configured");
      expect(relay.runtime.worker.waiting()).toEqual({ "errors.notConfigured": 1, "closes.4500": 1 });
      await tearDown();
    }
  });

  test("an unexpected failure is a 500 without details, and counted", async () => {
    const relay = setUp();
    relay.runtime.env.ROOM = {
      idFromName: () => "x",
      get: () => {
        throw new Error("the namespace is broken");
      },
    };
    const response = await relay.http(`/v2/create/${newRoom()}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.2" },
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "the relay failed" });
    // Counted by where it happened (the Worker), never with the error itself.
    expect(relay.runtime.worker.waiting()).toEqual({ "errors.exception.worker": 1 });
  });
});

describe("the counts the Worker keeps go on to a room, and from it to the budget", () => {
  test("refusals made by the Worker are handed to the next room and reported with its numbers", async () => {
    const relay = setUp();
    for (let i = 0; i < 3; i++) {
      await new App(await relay.open("/v3/create/ABCDE", { protocols: ["eighth-rank.3"] })).refused(
        "version",
      );
    }
    expect(relay.runtime.worker.waiting()).toEqual({ "versions.refused": 3, "closes.4426": 3 });
    const g = await startGame(relay, newRoom());
    expect(relay.runtime.worker.waiting()).toEqual({});
    g.creator.link.close(1000, "bye");
    g.joiner.link.close(1000, "bye");
    expect((await relay.budget()).stats).toMatchObject({ "versions.refused": 3, "closes.4426": 3 });
  });

  test("a room with nobody to keep a refusal's count hands it back to the Worker", async () => {
    const relay = setUp();
    await new App(await relay.open(`/v2/join/${newRoom()}`)).refused("not-found");
    expect(relay.runtime.worker.waiting()).toEqual({ "joins.notFound": 1, "closes.4404": 1 });
    expect(await counted(relay)).toMatchObject({ "joins.notFound": 1, "closes.4404": 1 });
  });

  test("the internal headers cannot be sent by an app: they are replaced", async () => {
    const relay = setUp();
    const room = newRoom();
    const forged = { "x-relay-carry": JSON.stringify({ "codes.created": 1000 }), "x-relay-country": "FR" };
    const c = new App(await relay.open(`/v2/create/${room}`, { headers: forged, country: "IN" }));
    await c.json("created");
    const j = await join(relay, room, undefined, "IN");
    await c.json("peer");
    c.sendJson({ type: "start", attempt: 1 });
    await c.json("ticket");
    await j.app.json("ticket");
    expect((await counted(relay))["codes.created"]).toBe(1);
    expect((await relay.budget()).countries).toEqual({ IN: 1 });
  });

  test("the app never sees the internal header on its answer", async () => {
    const relay = setUp();
    const response = await relay.http(`/v2/join/${newRoom()}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.2", "CF-Connecting-IP": IP },
    });
    expect(response.status).toBe(101);
    expect(response.headers.get("x-relay-carry")).toBeNull();
    expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("eighth-rank.2");
  });
});

describe("GET /v1/stats", () => {
  const TOKEN = "stats-token-0123456789abcdef";
  const read = (relay: ReturnType<typeof setUp>, query: string, headers: Record<string, string> = {}) =>
    relay.http(`/v1/stats${query}`, { headers: { "CF-Connecting-IP": IP, ...headers } });
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  test("with the token: the days' numbers as JSON, not cached", async () => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    const g = await startGame(relay, newRoom(), ["IN", "FR"]);
    g.creator.link.close(1000, "bye");
    g.joiner.link.close(1000, "bye");
    await relay.runtime.settle();
    const response = await read(relay, "?from=2026-12-11&to=2026-12-11", bearer(TOKEN));
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const { days } = (await response.json()) as { days: Record<string, unknown>[] };
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({ day: "2026-12-11", games: 1, ended: 1, countries: { IN: 1, FR: 1 } });
    expect(days[0]?.stats).toMatchObject({ "games.started": 1, "games.ended.left": 1, "codes.created": 1 });
  });

  test.each([
    ["no Authorization", {}],
    ["a wrong token", { Authorization: "Bearer stats-token-0123456789abcdeX" }],
    ["the token without Bearer", { Authorization: TOKEN }],
    ["a longer token", { Authorization: `Bearer ${TOKEN}0` }],
    ["an empty token", { Authorization: "Bearer " }],
  ])("%s: 404, like an unknown address", async (_, headers) => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    const response = await read(relay, "?from=2026-12-11&to=2026-12-11", headers);
    const unknown = await relay.http("/nothing-here");
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual(await unknown.json());
  });

  test("a token longer than 256 characters is refused (404) before it is hashed", async () => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    const long = "x".repeat(1024 * 1024);
    const response = await read(relay, "?from=2026-12-11&to=2026-12-11", bearer(long));
    expect(response.status).toBe(404);
    expect(encode.mock.calls.filter(([text]) => (text?.length ?? 0) > 256)).toEqual([]);
  });

  test("when STATS_TOKEN is not set, even a guess is 404", async () => {
    const relay = setUp();
    expect((await read(relay, "?from=2026-12-11&to=2026-12-11", bearer(""))).status).toBe(404);
    expect((await read(relay, "?from=2026-12-11&to=2026-12-11", bearer("undefined"))).status).toBe(404);
  });

  test("other methods: 404", async () => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    const response = await relay.http("/v1/stats?from=2026-12-11&to=2026-12-11", {
      method: "POST",
      headers: bearer(TOKEN),
    });
    expect(response.status).toBe(404);
  });

  test("more than 30 tries a minute from one address: 404, even with the right token", async () => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    for (let i = 0; i < 30; i++) await read(relay, "?from=2026-12-11&to=2026-12-11", bearer("guess"));
    expect((await read(relay, "?from=2026-12-11&to=2026-12-11", bearer(TOKEN))).status).toBe(404);
    expect(relay.runtime.limiter.keys).toContain(keyFor("stats", IP));
  });

  test.each([
    ["no range", ""],
    ["a bad date", "?from=2026-12-1&to=2026-12-11"],
    ["from after to", "?from=2026-12-12&to=2026-12-11"],
    ["more than 90 days", "?from=2026-01-01&to=2026-12-11"],
  ])("%s: 400", async (_, query) => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    expect((await read(relay, query, bearer(TOKEN))).status).toBe(400);
  });

  test("90 days is the longest range", async () => {
    const relay = setUp({ env: { STATS_TOKEN: TOKEN } });
    expect((await read(relay, "?from=2026-09-13&to=2026-12-11", bearer(TOKEN))).status).toBe(200);
    expect((await read(relay, "?from=2026-09-12&to=2026-12-11", bearer(TOKEN))).status).toBe(400);
  });
});

describe("requests that are not the app", () => {
  test("a WebSocket to a path the relay does not have is a 404 before any limit", async () => {
    const relay = setUp({ perAddress: 0 });
    const error = await relay.open("/socket").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(HttpRefusal);
    expect((error as HttpRefusal).status).toBe(404);
    expect(relay.runtime.limiter.keys).toEqual([]);
    expect(relay.runtime.resumeLimiter.keys).toEqual([]);
  });
});

describe("the Worker's entry module, as workerd loads it", () => {
  // workerd takes every named export of the entry module as a handler or a
  // class (a Durable Object, an entrypoint) and refuses to start the Worker
  // at all otherwise: a stray `export const` (a number, a string) stopped
  // `wrangler dev` with "Incorrect type for map entry …", while these Node
  // tests, which import the module, still passed.
  test("exports only Room, Budget and handlers: no other value, so the runtime starts it", () => {
    const refused = Object.entries(entry).filter(([name, value]) => {
      if (name === "default") return false;
      const handler =
        typeof value === "object" &&
        value !== null &&
        typeof (value as { fetch?: unknown }).fetch === "function";
      return typeof value !== "function" && !handler;
    });
    expect(refused.map(([name]) => name)).toEqual([]);
    expect(entry.Room).toBeTypeOf("function");
    expect(entry.Budget).toBeTypeOf("function");
    expect(entry.default.fetch).toBeTypeOf("function");
  });
});
