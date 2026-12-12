/**
 * The relay in workerd (Miniflare, the runtime wrangler 4.172.1 uses): the
 * conformance scenarios of test/scenarios.ts, which also run on the Node model,
 * then what only the real runtime can show (hibernation, restarts, the real
 * Rate Limiting binding and SQLite). Each test starts its own workerd.
 */

import { afterEach, expect, test } from "vitest";
import { App, create, handshake, join, move, newRoom, readStamped, resend, startGame } from "../client";
import { scenarios } from "../scenarios";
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

for (const scenario of scenarios) {
  test(scenario.name, async () => {
    await scenario.run(await start());
  });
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
  for (let i = 0; i < 30; i++) await create(relay, newRoom());
  await new App(await relay.open(`/v1/create/${newRoom()}`)).refused("rate-limited");
});

test("the day rolls over at 00:00 UTC in the real SQLite storage", async () => {
  const relay = await start({ bindings: { DAILY_GAME_CAP: "1" } });
  await relay.setTime(Date.UTC(2026, 11, 11, 23, 59, 59, 900));
  await startGame(relay, newRoom());
  const refused = await new App(await relay.open(`/v1/create/${newRoom()}`)).refused("full");
  expect(refused).toMatchObject({ reason: "cap", opensAt: Date.UTC(2026, 11, 12) });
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
