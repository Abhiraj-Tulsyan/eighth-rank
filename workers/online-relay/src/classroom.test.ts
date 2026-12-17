import { afterEach, expect, test } from "vitest";
import { type Link, within } from "../test/client";
import { setUp, tearDown } from "../test/fakes";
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

test("a reusable code, ten students, same address, one teacher, hibernation and a seat freed", async () => {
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

test("room-wide join limit, stale handshakes and expiry", async () => {
  const relay = setUp();
  const teacher = await relay.open(create);
  await control(teacher);
  let pending: Link | undefined;
  for (let i = 0; i < 30; i++) {
    const peer = await relay.open(join, { ip: `192.0.2.${i + 1}` });
    expect((await control(peer)).type).toBe("joined");
    if (i < 29) peer.close();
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

test("each session reserves ten links at admission and releases them together, even across UTC midnight", async () => {
  const relay = setUp({ env: { DAILY_REQUEST_ALLOWANCE: "190", GAME_REQUEST_ESTIMATE: "15" } });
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

test("a new teacher must fit all ten links even when a single game would fit", async () => {
  const relay = setUp({ env: { DAILY_REQUEST_ALLOWANCE: "175", GAME_REQUEST_ESTIMATE: "15" } });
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
