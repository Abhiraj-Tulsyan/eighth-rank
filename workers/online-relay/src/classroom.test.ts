import { afterEach, expect, test } from "vitest";
import { type Link, newRoom, within } from "../test/client";
import { type ModelRelay, setUp, tearDown } from "../test/fakes";
import { STUDENTS } from "./classroom";
import { MINUTE, REPORT_EVERY_MS, ROOM_LIFE_MS } from "./protocol";

afterEach(tearDown);
const create = "/v2/create/session/7KQ2M";
const join = "/v2/join/session/7KQ2M";
async function control(client: Link) {
  const event = await client.next();
  if (event?.kind !== "text") throw new Error("expected a control message");
  return JSON.parse(event.text);
}
function frame(id: number, role: number) {
  const bytes = new Uint8Array(4 + 588);
  new DataView(bytes.buffer).setUint32(0, id);
  bytes.set([2, 2, role, 0], 4);
  new DataView(bytes.buffer).setUint32(8, id);
  return bytes;
}
/** A teacher and `size` students on one address: the first `size` joins get in, the next is busy. */
async function fill(relay: ModelRelay, createPath: string, joinPath: string, size: number) {
  const teacher = await relay.open(createPath);
  expect(await control(teacher)).toEqual({ type: "created" });
  const students: Link[] = [];
  for (let id = 1; id <= size; id++) {
    const student = await relay.open(joinPath);
    students.push(student);
    expect(await control(student)).toEqual({ type: "joined", id });
    expect(await control(teacher)).toEqual({ type: "join", id });
  }
  expect(await control(await relay.open(joinPath))).toMatchObject({ code: "busy" });
  return { teacher, students };
}
/**
 * The teacher sends student 1 `frames` updates at one instant and `perSecond`
 * more a second later: all arrive, and one more closes the teacher.
 */
async function burst(relay: ModelRelay, teacher: Link, student: Link, frames: number, perSecond: number) {
  for (const n of [frames, perSecond]) {
    for (let i = 0; i < n; i++) teacher.send(frame(1, 0));
    await relay.settle();
    for (let i = 0; i < n; i++) expect(await student.next()).toEqual({ kind: "binary", bytes: frame(1, 0) });
    if (n === frames) await relay.advance(1000);
  }
  teacher.send(frame(1, 0));
  await relay.settle();
  expect(await control(teacher)).toMatchObject({ type: "error", code: "too-fast" });
  expect(await control(student)).toMatchObject({ type: "error", code: "cancelled" });
}

test("a reusable code, ten students when the create asks for no size (0.9.5), same address, one teacher, hibernation and a seat freed", async () => {
  const relay = setUp();
  expect(await control(await relay.open(join))).toMatchObject({ code: "not-found" });
  const teacher = await relay.open(create);
  expect(await control(teacher)).toEqual({ type: "created" });
  expect(await control(await relay.open(create))).toMatchObject({ code: "in-use" });
  const students: Link[] = [];
  for (let id = 1; id <= 10; id++) {
    const student = await relay.open(join);
    students.push(student);
    expect(await control(student)).toEqual({ type: "joined", id });
    expect(await control(teacher)).toEqual({ type: "join", id });
  }
  expect(await control(await relay.open(join))).toMatchObject({ code: "busy" });
  await relay.hibernate();
  const first = students[0] as Link,
    second = students[1] as Link;
  first.send(frame(1, 1));
  await relay.settle();
  expect(await teacher.next()).toEqual({ kind: "binary", bytes: frame(1, 1) });
  expect(await second.quiet()).toBe(true);
  teacher.send(frame(2, 0));
  await relay.settle();
  expect(await second.next()).toEqual({ kind: "binary", bytes: frame(2, 0) });
  expect(await first.quiet()).toBe(true);
  first.close();
  await relay.settle();
  expect(await control(teacher)).toEqual({ type: "left", id: 1 });
  expect(await control(await relay.open(join))).toEqual({ type: "joined", id: 11 });
  teacher.close();
  await relay.settle();
  expect(await control(second)).toMatchObject({ type: "error", code: "cancelled" });
  expect(await control(await relay.open(join))).toMatchObject({ code: "not-found" });
});

test.each([25, 1])(
  "a teacher's app that asks for a class of %i gets that many students; the next join is busy",
  async (size) => {
    const relay = setUp();
    await fill(relay, `${create}?students=${size}`, join, size);
  },
);

test("a class size that is not a whole number from 1 to 25 gets ten, as a create without one", async () => {
  const relay = setUp();
  for (const [i, asked] of ["0", "26", "-1", "abc", "2.5", ""].entries()) {
    await fill(relay, `/v2/create/session/7KQ2${i}?students=${asked}`, `/v2/join/session/7KQ2${i}`, 10);
  }
});

test.each([
  ["ten (no size asked)", "", 200, 50],
  ["25", "?students=25", 500, 125],
])(
  "the teacher of a class of %s may send 20 updates per student at once and 5 a second after",
  async (_, query, frames, perSecond) => {
    const relay = setUp();
    const { teacher, students } = await fill(relay, create + query, join, query ? 25 : 10);
    await burst(relay, teacher, students[0] as Link, frames, perSecond);
  },
);

test("a class an earlier relay created (no size kept) still holds ten, with the teacher's allowance for ten", async () => {
  const relay = setUp();
  const teacher = await relay.open(create);
  await control(teacher);
  // The relay before 25 kept the same attachment without a size; a deploy leaves its classes running.
  const host = relay.runtime.rooms
    .get("session:7KQ2M")
    ?.sockets.find((s) => (s.deserializeAttachment() as { id?: number } | null)?.id === 0);
  const kept = host?.deserializeAttachment() as Record<string, unknown>;
  expect(kept).toHaveProperty("cap", 10);
  delete kept.cap;
  host?.serializeAttachment(kept);
  await relay.hibernate();
  const students: Link[] = [];
  for (let id = 1; id <= 10; id++) {
    students.push(await relay.open(join));
    expect(await control(students[id - 1] as Link)).toEqual({ type: "joined", id });
    expect(await control(teacher)).toEqual({ type: "join", id });
  }
  expect(await control(await relay.open(join))).toMatchObject({ code: "busy" });
  await burst(relay, teacher, students[0] as Link, 200, 50);
});

test("a student cannot address another seat, impersonate a teacher or send controls", async () => {
  const relay = setUp();
  const teacher = await relay.open(create);
  await control(teacher);
  for (const makeData of [
    (id: number) => frame(id, 1).slice(0, -1),
    (id: number) => new Uint8Array([...frame(id, 1), 0]),
    (id: number) => frame(id + 1, 1),
    (id: number) => frame(id, 0),
    () => '{"type":"reject","id":1}',
    () => new Uint8Array(2),
  ]) {
    const peer = await relay.open(join);
    await control(peer);
    const { id } = await control(teacher);
    peer.send(makeData(id));
    await relay.settle();
    expect(await control(peer)).toMatchObject({ type: "error", code: "bad-frame" });
    expect(await control(teacher)).toEqual({ type: "left", id });
  }
  const student = await relay.open(join);
  await control(student);
  const { id } = await control(teacher);
  teacher.send(JSON.stringify({ type: "reject", id }));
  await relay.settle();
  expect(await control(student)).toMatchObject({ code: "wrong-code" });
});

test.each([
  ["ten (no size asked)", "", 30],
  ["25", "?students=25", 60],
])("room-wide join limit for a class of %s, stale handshakes and expiry", async (_, query, attempts) => {
  const relay = setUp();
  const teacher = await relay.open(create + query);
  await control(teacher);
  let pending: Link | undefined;
  for (let i = 0; i < attempts; i++) {
    const peer = await relay.open(join, { ip: `192.0.2.${i + 1}` });
    expect((await control(peer)).type).toBe("joined");
    if (i < attempts - 1) peer.close();
    else pending = peer;
    await relay.settle();
  }
  expect(await control(await relay.open(join))).toMatchObject({ code: "rate-limited" });
  await relay.advance(MINUTE);
  expect(await control(await relay.open(join))).toMatchObject({ type: "joined" });
  if (!pending) throw new Error("The pending student never connected");
  expect(await control(pending)).toMatchObject({ code: "timeout" });
  await relay.advance(ROOM_LIFE_MS);
  expect(await control(await relay.open(join))).toMatchObject({ code: "not-found" });
  expect((await relay.budget()).games).toBe(0);
});

test("a class of 25 on one school Wi-Fi uses all of its room's 60 join attempts in a minute: 25 join, five come back, 29 more retry; the 61st is refused by the room, not the address", async () => {
  const relay = setUp();
  // 26 attempts: 25 joined, the next busy.
  const { teacher, students } = await fill(relay, `${create}?students=25`, join, 25);
  for (const [i, student] of students.slice(0, 5).entries()) {
    student.close();
    await relay.settle();
    expect(await control(teacher)).toEqual({ type: "left", id: i + 1 });
    expect(await control(await relay.open(join))).toEqual({ type: "joined", id: 26 + i });
    expect(await control(teacher)).toEqual({ type: "join", id: 26 + i });
  }
  for (let i = 0; i < 29; i++) expect(await control(await relay.open(join))).toMatchObject({ code: "busy" });
  // 2 × 25 + 10 = 60 attempts reached the room; the next is over the room's limit.
  expect(await control(await relay.open(join))).toMatchObject({ code: "rate-limited" });
  // The Worker refused nothing: the address's limit was never reached.
  expect(relay.runtime.worker.waiting()).toEqual({});
});

test("a full class's 60 join attempts from one address leave that address's games their 30 connections a minute", async () => {
  const relay = setUp();
  await fill(relay, `${create}?students=25`, join, 25);
  for (let i = 0; i < 34; i++) expect(await control(await relay.open(join))).toMatchObject({ code: "busy" });
  // After the first join's lookup, all 59 joins were counted by SESSION_LIMITER, under one salted key (the class's).
  expect(relay.runtime.sessionLimiter.keys).toHaveLength(59);
  expect(new Set(relay.runtime.sessionLimiter.keys).size).toBe(1);
  expect(relay.runtime.limiter.keys).not.toContain(relay.runtime.sessionLimiter.keys[0]);
  // Games' /create and /join: 30 a minute, the teacher's create one of them.
  for (let i = 0; i < 14; i++)
    expect(await control(await relay.open(`/v2/create/${newRoom()}`))).toMatchObject({ type: "created" });
  for (let i = 0; i < 15; i++)
    expect(await control(await relay.open(`/v2/join/${newRoom()}`))).toMatchObject({ code: "not-found" });
  expect(await control(await relay.open(`/v2/create/${newRoom()}`))).toMatchObject({ code: "rate-limited" });
  expect(await control(await relay.open(`/v2/join/${newRoom()}`))).toMatchObject({ code: "rate-limited" });
  expect(relay.runtime.worker.waiting()).toMatchObject({
    "closes.4429": 2,
    "closes.4429.create": 1,
    "closes.4429.join": 1,
  });
});

test("without the SESSION_LIMITER binding a found class's joins are checked against RATE_LIMITER under the same key (30 a minute), and counted", async () => {
  const relay = setUp({ env: { SESSION_LIMITER: undefined } });
  // 26 attempts: the first join's lookup, then 25 under the class's key.
  await fill(relay, `${create}?students=25`, join, 25);
  for (let i = 0; i < 5; i++) expect(await control(await relay.open(join))).toMatchObject({ code: "busy" });
  // The 31st under the class's key: refused by the Worker, before the room.
  expect(await control(await relay.open(join))).toMatchObject({ code: "rate-limited" });
  expect(relay.runtime.worker.waiting()).toEqual({
    "errors.noSessionLimiter": 31,
    "closes.4429": 1,
    "closes.4429.join": 1,
  });
  expect(relay.runtime.sessionLimiter.keys).toEqual([]);
  // The teacher's create, the lookup and the class: three counters of their own.
  expect(new Set(relay.runtime.limiter.keys).size).toBe(3);
});

test("each session reserves a link per possible student at admission and releases them together, even across UTC midnight", async () => {
  // A teacher's create projects 2 used + 15 × STUDENTS links; its class keeps 15 × (STUDENTS + 1) after.
  const allowance = String(Math.ceil((15 * STUDENTS + 10) / 0.85));
  const relay = setUp({ env: { DAILY_REQUEST_ALLOWANCE: allowance, GAME_REQUEST_ESTIMATE: "15" } });
  await relay.setTime(Date.UTC(2026, 11, 15, 23, 57));
  const teacher = await relay.open(create);
  expect(await control(teacher)).toEqual({ type: "created" });
  expect(await relay.budget()).toMatchObject({ games: 0, ended: 0, verdict: { ok: false } });
  await relay.advance(5 * MINUTE);
  expect(await relay.budget()).toMatchObject({ games: 0, ended: 0, verdict: { ok: false } });
  expect(await control(await relay.open("/v2/create/session/12345"))).toMatchObject({ code: "full" });
  teacher.close();
  await relay.settle();
  expect(await relay.budget()).toMatchObject({ games: 0, ended: 0, verdict: { ok: true } });
  expect(await control(await relay.open("/v2/create/session/12345"))).toEqual({ type: "created" });
  await relay.advance(ROOM_LIFE_MS);
  expect((await relay.budget()).verdict.ok).toBe(true);
});

test("a new teacher must fit a link per possible student even when a single game would fit", async () => {
  // 85% of it is just under the 2 + 15 × STUDENTS a teacher's create projects.
  const allowance = String(Math.floor((15 * STUDENTS + 2) / 0.85));
  const relay = setUp({ env: { DAILY_REQUEST_ALLOWANCE: allowance, GAME_REQUEST_ESTIMATE: "15" } });
  expect(await control(await relay.open(create))).toMatchObject({ code: "full" });
  expect((await relay.budget()).verdict.ok).toBe(true);
});

test("a message for another seat inside the frame is refused, and existing students keep receiving changes", async () => {
  const relay = setUp();
  const host = await relay.open(create);
  await control(host);
  const first = await relay.open(join);
  await control(first);
  await control(host);
  const second = await relay.open(join);
  await control(second);
  await control(host);
  const bad = frame(1, 1);
  new DataView(bad.buffer).setUint32(8, 2);
  first.send(bad);
  await relay.settle();
  expect(await control(host)).toEqual({ type: "left", id: 1 });
  host.send(frame(2, 0));
  await relay.settle();
  expect(await second.next()).toEqual({ kind: "binary", bytes: frame(2, 0) });
  await relay.advance(REPORT_EVERY_MS);
  host.send(frame(2, 0));
  await relay.settle();
  expect(await second.next()).toEqual({ kind: "binary", bytes: frame(2, 0) });
  expect(await relay.budget()).toMatchObject({ messages: 3, connections: 3 });
});

test("the teacher's board still reaches the student if the relay clock goes backwards", async () => {
  const relay = setUp();
  const teacher = await relay.open(create);
  await control(teacher);
  const student = await relay.open(join);
  await control(student);
  await control(teacher);
  await relay.setTime(Date.now() - 5000);
  teacher.send(frame(1, 0));
  await relay.settle();
  expect(await student.next()).toEqual({ kind: "binary", bytes: frame(1, 0) });
  student.send(frame(1, 1));
  await relay.settle();
  expect(await teacher.next()).toEqual({ kind: "binary", bytes: frame(1, 1) });
});

test("concurrent attempts with an unknown code still count against the address lookup limit", async () => {
  const relay = setUp({ perAddress: 2 });
  const students = await Promise.all(Array.from({ length: 3 }, async () => control(await relay.open(join))));
  expect(students.map((s) => s.code).sort()).toEqual(["not-found", "not-found", "rate-limited"]);
  expect(await control(await relay.open("/v2/join/session/11111"))).toMatchObject({ code: "rate-limited" });
});

test("many different unknown session codes share a lookup limit, independent of Online", async () => {
  const relay = setUp({ perAddress: 2 });
  for (const room of ["11111", "22222"])
    expect(await control(await relay.open(`/v2/join/session/${room}`))).toMatchObject({ code: "not-found" });
  expect(await control(await relay.open(join))).toMatchObject({ code: "rate-limited" });
  expect((await control(await relay.open("/v2/create/55555"))).type).toBe("created");
  await relay.advance(MINUTE);
  expect(await control(await relay.open(join))).toMatchObject({ code: "not-found" });
});

test("a slow budget report never holds up this board update or the next", async () => {
  const relay = setUp();
  const host = await relay.open(create);
  await control(host);
  const peer = await relay.open(join);
  await control(peer);
  await control(host);
  host.send(frame(1, 0));
  await relay.settle();
  await peer.next();
  await relay.advance(REPORT_EVERY_MS);
  await relay.stallBudget(true);
  try {
    host.send(frame(1, 0));
    host.send(frame(1, 0));

    expect(await within(1000, peer.next(), "board while the budget is blocked")).toEqual({
      kind: "binary",
      bytes: frame(1, 0),
    });
    expect(await within(1000, peer.next(), "board while the budget is blocked")).toEqual({
      kind: "binary",
      bytes: frame(1, 0),
    });
  } finally {
    await relay.stallBudget(false);
  }
  host.close();
  await relay.settle();
  expect(await relay.budget()).toMatchObject({ messages: 3, connections: 2 });
});
