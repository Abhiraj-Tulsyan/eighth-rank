/**
 * The Worker (src/index.ts) on the Node model of the runtime: what it checks
 * before a room gets a connection, the per-address limit, the health numbers it
 * keeps and hands on, and GET /v1/stats. Each test has a relay of its own.
 */

import { createHash } from "node:crypto";
import { afterEach, describe, expect, test } from "vitest";
import { App, create, HttpRefusal, join, newRoom, startGame } from "../test/client";
import { counted, IP, setUp, tearDown } from "../test/fakes";
import { SALT } from "../test/runtime";

afterEach(tearDown);

/** The key the relay gives the Rate Limiting binding for an address (a salted SHA-256, never the address). */
const keyFor = (scope: string, ip: string) =>
  createHash("sha256").update(`${SALT}\n${scope}\n${ip}`).digest("hex");

describe("the per-address limit: 30 new connections a minute (Rate Limiting binding)", () => {
  test("the 31st connection in a minute from one address is refused 4429; another address is not", async () => {
    const relay = setUp();
    for (let i = 0; i < 30; i++) await create(relay, newRoom());
    await new App(await relay.open(`/v1/create/${newRoom()}`)).refused("rate-limited");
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
    await new App(await relay.open(`/v2/create/${newRoom()}`, { protocols: ["eighth-rank.2"] })).refused(
      "rate-limited",
    );
  });
});

describe("versions and subprotocols", () => {
  test.each(["/v0/create/ABCDE", "/v2/join/ABCDE", "/v10/anything", "/v2/"])(
    "%s is refused 4426 and counted",
    async (path) => {
      const relay = setUp();
      const app = new App(await relay.open(path, { protocols: ["eighth-rank.2", "other"] }));
      expect(app.link.protocol).toBe("eighth-rank.2");
      await app.refused("version");
      expect(relay.runtime.worker.waiting()).toEqual({ "versions.refused": 1, "closes.4426": 1 });
    },
  );

  test("an old app that offers no subprotocol of ours still gets the close code, without a subprotocol", async () => {
    const relay = setUp();
    const app = new App(await relay.open("/v2/create/ABCDE", { protocols: [] }));
    expect(app.link.protocol).toBe("");
    await app.refused("version");
  });

  test("the relay answers with eighth-rank.1 among several offered", async () => {
    const relay = setUp();
    const app = new App(
      await relay.open(`/v1/create/${newRoom()}`, { protocols: ["x", "eighth-rank.1", "y"] }),
    );
    expect(app.link.protocol).toBe("eighth-rank.1");
    await app.json("created");
  });
});

describe("settings", () => {
  test("without RATE_SALT or RELAY_SECRET the relay refuses 4500 and counts it", async () => {
    for (const env of [{ RATE_SALT: "" }, { RELAY_SECRET: "" }]) {
      const relay = setUp({ env });
      await new App(await relay.open(`/v1/create/${newRoom()}`)).refused("not-configured");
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
    const response = await relay.http(`/v1/create/${newRoom()}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.1" },
    });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "the relay failed" });
    expect(relay.runtime.worker.waiting()).toMatchObject({ "errors.exception": 1 });
  });
});

describe("the counts the Worker keeps go on to a room, and from it to the budget", () => {
  test("refusals made by the Worker are handed to the next room and reported with its numbers", async () => {
    const relay = setUp();
    for (let i = 0; i < 3; i++) {
      await new App(await relay.open("/v2/create/ABCDE", { protocols: ["eighth-rank.2"] })).refused(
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
    await new App(await relay.open(`/v1/join/${newRoom()}`)).refused("not-found");
    expect(relay.runtime.worker.waiting()).toEqual({ "joins.notFound": 1, "closes.4404": 1 });
    expect(await counted(relay)).toMatchObject({ "joins.notFound": 1, "closes.4404": 1 });
  });

  test("the internal headers cannot be sent by an app: they are replaced", async () => {
    const relay = setUp();
    const room = newRoom();
    const forged = { "x-relay-carry": JSON.stringify({ "codes.created": 1000 }), "x-relay-country": "FR" };
    const c = new App(await relay.open(`/v1/create/${room}`, { headers: forged, country: "IN" }));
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
    const response = await relay.http(`/v1/join/${newRoom()}`, {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "eighth-rank.1", "CF-Connecting-IP": IP },
    });
    expect(response.status).toBe(101);
    expect(response.headers.get("x-relay-carry")).toBeNull();
    expect(response.headers.get("Sec-WebSocket-Protocol")).toBe("eighth-rank.1");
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
  });
});
