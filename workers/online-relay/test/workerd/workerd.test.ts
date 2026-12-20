/**
 * The relay in workerd (Miniflare, the runtime wrangler 4.172.1 uses): the
 * conformance scenarios of test/scenarios.ts and the isolation between rooms
 * of test/isolation.ts, which also run on the Node model,
 * then what only the real runtime can show (hibernation, restarts, the real
 * Rate Limiting binding and SQLite). Each test starts its own workerd.
 */

import { afterEach, expect, test } from "vitest";
import {
  ANSWER_SDP,
  App,
  callTag,
  create,
  handshake,
  join,
  move,
  newRoom,
  offerSdp,
  readStamped,
  resend,
  startGame,
} from "../client";
import { isolationScenarios } from "../isolation";
import { scenarios } from "../scenarios";
import { leakScan, periodStartDay15 } from "../voice-scenarios";
import { startWorkerd, type WorkerdRelay } from "./harness";

let relay: WorkerdRelay | null = null;

async function start(options?: Parameters<typeof startWorkerd>[0]) {
  relay = await startWorkerd(options);
  return relay;
}

afterEach(async () => {
  const stopping = relay;
  relay = null;
  if (!stopping) return;
  try {
    // The relay never writes to the console (no logs: design §5.2).
    expect(stopping.logs).toEqual([]);
  } finally {
    await stopping.stop();
  }
});

for (const scenario of [...scenarios, ...isolationScenarios]) {
  test(
    scenario.name,
    async () => {
      await scenario.run(await start());
    },
    scenario.timeout,
  );
}

// ---------------------------------------------------------------- what only the real runtime shows

test("workerd hibernates an idle room (the constructor runs again) and the game and its numbers go on", async () => {
  const relay = await start({ cf: { country: "IN" } });
  const g = await startGame(relay, newRoom());
  const before = await move(g.creator, g.joiner, "creator", 1, 1);
  await move(g.joiner, g.creator, "joiner", 1, 1);
  // A second room in the middle of a join.
  const room = newRoom();
  const c = await create(relay, room);
  const j = await join(relay, room);
  await c.app.json("peer");
  const built = await relay.roomConstructions();

  await relay.hibernate();

  const after = await move(g.creator, g.joiner, "creator", 1, 2);
  expect(await relay.roomConstructions()).toBeGreaterThan(built);
  expect(after.stamp).toBeGreaterThan(before.stamp);
  // A frame from before keeps its stamp: the receipt is checked without memory.
  g.creator.send(resend(before.frame, before.receiptBytes));
  expect((await g.creator.json("receipt")).stamp).toBe(before.stamp);
  expect(readStamped(await g.joiner.binary()).stamp).toBe(before.stamp);
  // The join goes on from the attachments.
  c.app.send(handshake("creator"));
  expect(await j.app.binary()).toHaveLength(37);
  // Counts made before the hibernation are still reported at the end.
  g.creator.link.close(1000, "bye");
  g.joiner.link.close(1000, "bye");
  await expect.poll(async () => (await relay.budget()).stats["games.ended.left"]).toBe(1);
  expect((await relay.budget()).stats).toMatchObject({
    "frames.forwarded": 4,
    "frames.resent": 1,
    "games.ended.left": 1,
  });
  expect((await relay.budget()).countries).toEqual({ IN: 1 });
}, 60_000);

test("the real Rate Limiting binding refuses the 31st connection in a minute (4429)", async () => {
  const relay = await start();
  // Its windows follow the wall clock: the 31 connections must fall in one.
  await relay.freshLimitWindow(10_000);
  for (let i = 0; i < 30; i++) await create(relay, newRoom());
  await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("rate-limited");
});

test("the real SESSION_LIMITER binding lets one address use all 60 join attempts of a class of 25 in a minute (the 61st is the room's 4429)", async () => {
  const relay = await start();
  await relay.freshLimitWindow(20_000);
  const room = newRoom();
  const teacher = new App(await relay.open(`/v2/create/session/${room}?students=25`));
  await teacher.json("created");
  // One lookup, then 59 joins under the class's key: on RATE_LIMITER's 30 the 32nd would be refused.
  for (let i = 0; i < 25; i++) await new App(await relay.open(`/v2/join/session/${room}`)).json("joined");
  for (let i = 0; i < 35; i++) await new App(await relay.open(`/v2/join/session/${room}`)).refused("busy");
  await new App(await relay.open(`/v2/join/session/${room}`)).refused("rate-limited");
}, 60_000);

test("the day rolls over at 00:00 UTC in the real SQLite storage", async () => {
  // 15 requests a game (wrangler.toml): 85% of 30 (25.5) holds one game, not a second.
  const relay = await start({ bindings: { DAILY_REQUEST_ALLOWANCE: "30" } });
  await relay.setTime(Date.UTC(2026, 11, 11, 23, 59, 59, 900));
  await startGame(relay, newRoom());
  const refused = await new App(await relay.open(`/v2/create/${newRoom()}`)).refused("full");
  expect(refused).toMatchObject({ reason: "requests", opensAt: Date.UTC(2026, 11, 12) });
  await relay.setTime(Date.UTC(2026, 11, 12));
  await startGame(relay, newRoom());
  expect(await relay.budget()).toMatchObject({ day: "2026-12-12", games: 1 });
});

test("GET /v1/stats: 404 without the token, the day's numbers with it", async () => {
  const relay = await start({ bindings: { STATS_TOKEN: "workerd-stats-token" }, cf: { country: "FR" } });
  const g = await startGame(relay, newRoom());
  g.creator.link.close(1000, "bye");
  g.joiner.link.close(1000, "bye");
  await expect.poll(async () => (await relay.budget()).ended).toBe(1);
  const query = "/v1/stats?from=2026-12-11&to=2026-12-11";
  expect((await relay.http(query)).status).toBe(404);
  expect((await relay.http(query, { headers: { Authorization: "Bearer wrong" } })).status).toBe(404);
  const response = await relay.http(query, { headers: { Authorization: "Bearer workerd-stats-token" } });
  expect(response.status).toBe(200);
  const { days } = (await response.json()) as { days: Record<string, unknown>[] };
  expect(days[0]).toMatchObject({ day: "2026-12-11", games: 1, ended: 1, countries: { FR: 1 } });
});

test("voice off when a secret is empty: voice-check and voice-open say off, and nothing leaves the relay", async () => {
  const relay = await start({ bindings: { REALTIME_APP_SECRET: "" } });
  const g = await startGame(relay, newRoom());
  const call = callTag(1);
  g.creator.sendJson({ type: "voice-check", call });
  expect(await g.creator.json("voice-unavailable")).toMatchObject({ call, reason: "off" });
  g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
  expect(await g.creator.json("voice-unavailable")).toMatchObject({ call, reason: "off" });
  expect(relay.realtime.requests).toEqual([]);
});

test("workerd hibernates in the middle of a call: the call is in the attachments and ends right", async () => {
  const relay = await start();
  const g = await startGame(relay, newRoom());
  const call = callTag(2);
  g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
  await g.creator.json("voice-answer");
  const built = await relay.roomConstructions();

  await relay.hibernate();

  g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
  await g.joiner.json("voice-answer");
  await g.joiner.json("voice-offer");
  await g.creator.json("voice-offer");
  expect(await relay.roomConstructions()).toBeGreaterThan(built);
  g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
  expect(await g.creator.json("voice-peer")).toMatchObject({ call, state: "on" });
  g.creator.sendJson({ type: "voice-close", call });
  expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
  expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
  expect(relay.realtime.openTracks()).toEqual([]);
  expect((await relay.budget()).voice).toMatchObject({ leases: 0, calls: 1 });
  expect(relay.realtime.strays).toEqual([]);
}, 60_000);

test("VOICE_PERIOD_START_DAY 15 in workerd: the voice month rolls over at 00:00 UTC on the 15th", async () => {
  await periodStartDay15(await start({ bindings: { VOICE_PERIOD_START_DAY: "15" } }));
});

test("secrets and addresses never leak in workerd: a whole call and its failures, with distinctive settings", async () => {
  const s = {
    appId: "LeakScanAppId4f2c9e7d1b3a",
    secret: "LeakScanSecret8d6b4f2a0c9e7d5b3a1f0e9d8c7b6a5f4e3d2c1b",
    ip: "198.51.100.231",
    statsToken: "leak-scan-stats-token-3e8a",
  };
  const relay = await start({
    bindings: { REALTIME_APP_ID: s.appId, REALTIME_APP_SECRET: s.secret, STATS_TOKEN: s.statsToken },
  });
  const seen = await leakScan(relay, s);
  expect(seen.length).toBeGreaterThan(10);
  // And nothing written to the console (checked after every test): no logs at all.
}, 60_000);
