/**
 * The voice scenarios (docs/online-relay-protocol.md §11): part of the
 * conformance list (test/scenarios.ts), so each runs on the Node model and in
 * workerd, against the fake Realtime API (test/fake-realtime.ts: no network).
 * Expected values come from the contract and the settings the tests run with
 * (a made-up VOICE_MONTHLY_LIMIT_GB of 2, 80 kbit/s: a lease is 12 MB), not from the code.
 * Also the leak scan, which the model and workerd run with settings of their own.
 */

import { createHash } from "node:crypto";
import { expect } from "vitest";
import { MINUTE } from "../src/protocol";
import {
  ANSWER_SDP,
  type App,
  callTag,
  create,
  handshake,
  join,
  move,
  newRoom,
  offerSdp,
  type Relay,
  readStamped,
  resume,
  sealed,
  startCall,
  startGame,
  upToStart,
} from "./client";
import { APP_SECRET, type Failure, type FakeRealtime } from "./fake-realtime";
import type { Scenario } from "./scenarios";

const HOUR = 60 * MINUTE;
/** The tests' VOICE_MONTHLY_LIMIT_GB (2, test/fake-realtime.ts) in bytes (GB = 10⁹). */
const LIMIT = 2e9;
/** One lease: 10 minutes × 2 listeners × 10,000 bytes a second (80 kbit/s). */
const LEASE = 12_000_000;
/** A little more than the relay waits for Cloudflare (3 s). */
const PAST_TIMEOUT_MS = 3_500;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** The newest SFU session the fake made. */
const newest = (api: FakeRealtime) => [...api.sessions.keys()].at(-1) ?? "";
/** Requests as lines, with session ids written {id}. */
const generic = (lines: string[]) => lines.map((line) => line.replace(/5e55\w+/, "{id}"));

/** Every track of these sessions was closed by exactly one forced close that named all of them. */
async function expectClosedOnce(api: FakeRealtime, sessions: string[]) {
  const closesOf = (session: string) =>
    api.requests.filter((r) => r.method === "PUT" && r.path === `sessions/${session}/tracks/close`);
  // In workerd the room may still be closing them when the apps hear of it (or hear nothing).
  await expect.poll(() => sessions.every((session) => closesOf(session).length > 0)).toBe(true);
  for (const session of sessions) {
    const closes = closesOf(session);
    expect(closes, `closes of ${session}`).toHaveLength(1);
    expect(closes[0]?.body.force).toBe(true);
    const mids = ((closes[0]?.body.tracks ?? []) as { mid: string }[]).map((t) => t.mid).sort();
    expect(mids).toEqual((api.sessions.get(session) ?? []).map((t) => t.mid).sort());
  }
  expect(api.openTracks().filter((t) => sessions.some((s) => t.startsWith(`${s}:`)))).toEqual([]);
}

/** Every message an app gets until its socket closes: `type` (with the code or reason), and the close. */
async function drain(app: App) {
  const types: string[] = [];
  for (;;) {
    const event = await app.event();
    if (event.kind === "close") return { types, close: { code: event.code, reason: event.reason } };
    if (event.kind !== "text") continue;
    const m = JSON.parse(event.text) as Record<string, unknown>;
    const detail = m.code ?? m.reason;
    types.push(detail === undefined ? String(m.type) : `${m.type} ${detail}`);
  }
}

/** A started game whose seats both published `call`: their sessions, and the call fully set up. */
async function callUp(relay: Relay, call: string, room = newRoom()) {
  const g = await startGame(relay, room);
  g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
  await g.creator.json("voice-answer");
  const creator = newest(relay.realtime);
  g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
  await g.joiner.json("voice-answer");
  const joiner = newest(relay.realtime);
  await g.joiner.json("voice-offer");
  await g.creator.json("voice-offer");
  g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
  await g.creator.json("voice-peer");
  g.joiner.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
  await g.joiner.json("voice-peer");
  return { g, sessions: { creator, joiner } };
}

/** Cloudflare's answers that make a `voice-open` fail, where, and how many requests that attempt makes. */
const OPEN_FAILURES: [string, RegExp, Failure, number][] = [
  ["403", /sessions\/new/, { status: 403, body: { errorCode: "forbidden" } }, 1],
  ["404", /sessions\/new/, { status: 404, body: { errorCode: "not_found" } }, 1],
  ["406 (a conflicting change)", /tracks\/new/, { status: 406, body: { errorCode: "session_error" } }, 2],
  ["429", /sessions\/new/, { status: 429, body: { errorCode: "too_many_requests" } }, 1],
  ["500", /tracks\/new/, { status: 500, body: { errorCode: "internal_error" } }, 2],
  ["503", /sessions\/new/, { status: 503, body: { errorCode: "temporarily_unavailable_error" } }, 1],
  ["an errorCode on a 200", /tracks\/new/, { status: 200, body: { errorCode: "backend_error" } }, 2],
  ["a body that is not JSON (502)", /sessions\/new/, { status: 502, raw: "<html>Bad gateway</html>" }, 1],
  ["a 200 that is not JSON", /sessions\/new/, { status: 200, raw: "ok" }, 1],
  ["no sessionId", /sessions\/new/, { status: 201, body: {} }, 1],
  [
    "no sdp",
    /tracks\/new/,
    { status: 200, body: { sessionDescription: { type: "answer" }, tracks: [{}] } },
    2,
  ],
  ["the connection failing", /sessions\/new/, { throw: true }, 1],
];

/** Failures in the middle of a call (at a subscription or a renegotiation). */
const MID_CALL_FAILURES: [string, Failure][] = [
  ["500", { status: 500, body: { errorCode: "internal_error" } }],
  ["406", { status: 406, body: { errorCode: "session_error" } }],
  ["429", { status: 429, body: {} }],
  ["not JSON", { status: 502, raw: "<html>Bad gateway</html>" }],
  ["the connection failing", { throw: true }],
];

export const voiceScenarios: Scenario[] = [
  {
    name: "voice: the relay says it understands voice, in its tickets and when a seat resumes",
    async run(relay) {
      const room = newRoom();
      const c = await create(relay, room);
      const j = await join(relay, room);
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
      c.app.sendJson({ type: "start", attempt: 1 });
      const ticket = await c.app.json("ticket");
      expect(ticket.voice).toBe(true);
      expect((await j.app.json("ticket")).voice).toBe(true);
      c.app.link.drop();
      expect((await j.app.json("peer")).state).toBe("away");
      const back = await resume(relay, room, ticket.ticket as string);
      expect(await back.json("resumed")).toMatchObject({ state: "started", voice: true });
    },
  },
  {
    name: "voice: a call: nobody hears anybody before both opened, then each hears the other; hang-up closes every track",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const call = callTag(1);
      g.creator.sendJson({ type: "voice-check", call });
      expect(await g.creator.json("voice-ready")).toMatchObject({ call });
      g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
      const answer = await g.creator.json("voice-answer");
      expect(answer).toMatchObject({ call, sdp: expect.stringMatching(/^v=0/) });
      // Consent: the friend has not opened the call, so nobody is subscribed to anything.
      await g.joiner.quiet();
      await g.creator.quiet();
      const api = relay.realtime;
      const [s0] = [...api.sessions.keys()];
      expect(api.lines()).toEqual(["POST sessions/new", `POST sessions/${s0}/tracks/new`]);
      expect(api.requests[1]?.body).toEqual({
        sessionDescription: { type: "offer", sdp: offerSdp("0") },
        tracks: [{ location: "local", mid: "0", trackName: "s0" }],
      });
      expect(api.requests.every((r) => r.auth === `Bearer ${APP_SECRET}`)).toBe(true);

      // The friend accepts: its own track, then each is subscribed to the other's.
      g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
      expect(await g.joiner.json("voice-answer")).toMatchObject({ call });
      const joinerOffer = await g.joiner.json("voice-offer");
      const creatorOffer = await g.creator.json("voice-offer");
      const s1 = [...api.sessions.keys()][1];
      expect(api.lines().slice(2)).toEqual([
        "POST sessions/new",
        `POST sessions/${s1}/tracks/new`,
        `POST sessions/${s1}/tracks/new`,
        `POST sessions/${s0}/tracks/new`,
      ]);
      expect(api.requests[4]?.body).toEqual({
        tracks: [{ location: "remote", sessionId: s0, trackName: "s0" }],
      });
      expect(api.requests[5]?.body).toEqual({
        tracks: [{ location: "remote", sessionId: s1, trackName: "s1" }],
      });
      expect(joinerOffer.sdp).toContain(`fake offer ${s1}`);
      expect(creatorOffer.sdp).toContain(`fake offer ${s0}`);

      g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.creator.json("voice-peer")).toMatchObject({ call, state: "on" });
      g.joiner.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.joiner.json("voice-peer")).toMatchObject({ call, state: "on" });
      expect(api.lines().slice(6)).toEqual([
        `PUT sessions/${s0}/renegotiate`,
        `PUT sessions/${s1}/renegotiate`,
      ]);
      expect(api.requests[6]?.body).toEqual({ sessionDescription: { type: "answer", sdp: ANSWER_SDP } });
      expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 1 });
      // The game goes on during the call.
      await move(g.creator, g.joiner, "creator", 1, 1);

      // Hang up: every track of both sessions closed at once (no SDP), both told.
      g.joiner.sendJson({ type: "voice-close", call });
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      expect(api.lines().slice(8).sort()).toEqual(
        [`PUT sessions/${s0}/tracks/close`, `PUT sessions/${s1}/tracks/close`].sort(),
      );
      for (const r of api.requests.slice(8)) expect(r.body.force).toBe(true);
      expect(api.openTracks()).toEqual([]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0, calls: 1 });
      // A second hang-up (crossing the first) is answered to its sender only.
      g.creator.sendJson({ type: "voice-close", call });
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      await g.joiner.quiet();
      expect(api.requests).toHaveLength(10);
    },
  },
  {
    name: "voice: a seat leaving the room ends its call; the other seat is told and every track is closed",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const call = callTag(2);
      await startCall(g, call);
      g.creator.link.close(1000, "bye");
      expect((await g.joiner.json("peer")).state).toBe("away");
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "left" });
      expect(relay.realtime.openTracks()).toEqual([]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
    },
  },
  {
    name: "voice: a lease nobody renewed is ended by the Budget's alarm; the room learns it at the next message",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const call = callTag(3);
      g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
      await g.creator.json("voice-answer");
      expect(await relay.alarm()).toBe(false); // not due
      await relay.advance(10 * MINUTE);
      expect(await relay.alarm()).toBe(true);
      expect(relay.realtime.openTracks()).toEqual([]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0 });
      // Run twice (at least once): nothing more is closed.
      const requests = relay.realtime.requests.length;
      expect(await relay.alarm({ force: true })).toBe(true);
      expect(relay.realtime.requests).toHaveLength(requests);
      // The room still thinks the call is on, until a message: its renewal finds the lease gone.
      // The frame goes first (stamped and forwarded); the renewal comes after it.
      const frame = sealed("joiner", 1, 1);
      g.joiner.send(frame);
      expect(await g.joiner.json("receipt")).toMatchObject({ seq: 1, peer: "here" });
      expect(readStamped(await g.creator.binary()).frame).toEqual(frame);
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "expired" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "expired" });
    },
  },
  {
    name: "voice: messages up to 4,096 bytes (every other type still 256); from a socket not in a seat: 4400",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const call = callTag(4);
      const sized = (bytes: number) => {
        const base = JSON.stringify({ type: "voice-check", call, pad: "" });
        return JSON.stringify({ type: "voice-check", call, pad: "x".repeat(bytes - base.length) });
      };
      expect(sized(4096)).toHaveLength(4096);
      g.creator.send(sized(4096));
      expect(await g.creator.json("voice-ready")).toMatchObject({ call });
      // An offer that fills a whole message.
      const head = JSON.stringify({ type: "voice-open", call, sdp: offerSdp("0") });
      const full = JSON.stringify({ type: "voice-open", call, sdp: offerSdp("0", 4096 - head.length - 12) });
      expect(new TextEncoder().encode(full).byteLength).toBe(4096);
      g.creator.send(full);
      expect(await g.creator.json("voice-answer")).toMatchObject({ call });
      g.creator.send(sized(4097));
      await g.creator.refused("bad-json");
      expect((await g.joiner.json("peer")).state).toBe("away");
      // The seat left: its call ended (the joiner is told).
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "left" });

      const waiting = await create(relay, newRoom());
      waiting.app.sendJson({ type: "voice-check", call });
      await waiting.app.refused("not-allowed");
      const { c, j } = await upToStart(relay);
      j.app.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
      await j.app.refused("not-allowed");
      expect(await c.app.json("peer")).toMatchObject({ state: "left" });
    },
  },
  {
    name: "voice consent: no subscription before both seats opened the same call; the other seat's other call replaces it",
    async run(relay) {
      const api = relay.realtime;
      const g = await startGame(relay, newRoom());
      const first = callTag(20);
      const second = callTag(21);
      const remote = () => api.requests.filter((r) => r.body?.tracks?.[0]?.location === "remote");
      g.creator.sendJson({ type: "voice-open", call: first, sdp: offerSdp("0") });
      expect(await g.creator.json("voice-answer")).toMatchObject({ call: first });
      // The friend opens another call (it pressed Talk at the same moment, say): the first one ends.
      g.joiner.sendJson({ type: "voice-open", call: second, sdp: offerSdp("a1") });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call: first, why: "replaced" });
      expect(await g.creator.json("voice-closed")).toMatchObject({ call: first, why: "replaced" });
      expect(await g.joiner.json("voice-answer")).toMatchObject({ call: second });
      await g.creator.quiet();
      await g.joiner.quiet();
      expect(remote()).toEqual([]); // nobody hears anybody yet
      // The creator joins the second call: now, and only now, each is subscribed to the other.
      g.creator.sendJson({ type: "voice-open", call: second, sdp: offerSdp("0") });
      expect(await g.creator.json("voice-answer")).toMatchObject({ call: second });
      expect(await g.creator.json("voice-offer")).toMatchObject({ call: second });
      expect(await g.joiner.json("voice-offer")).toMatchObject({ call: second });
      expect(remote()).toHaveLength(2);
    },
  },
  {
    name: "voice: two rooms with calls at once: every subscription names the other seat of the same room; tracks never cross rooms",
    async run(relay) {
      const api = relay.realtime;
      const a = await startGame(relay, newRoom());
      const b = await startGame(relay, newRoom());
      const call = callTag(22); // the same tag in both rooms: still two calls
      const session: Record<string, string> = {};
      const open = async (app: App, name: string, mid: string) => {
        app.sendJson({ type: "voice-open", call, sdp: offerSdp(mid) });
        await app.json("voice-answer");
        session[name] = newest(api);
      };
      await open(a.creator, "a.creator", "0");
      await open(b.creator, "b.creator", "0");
      await open(b.joiner, "b.joiner", "a1");
      await b.joiner.json("voice-offer");
      await b.creator.json("voice-offer");
      await open(a.joiner, "a.joiner", "a1");
      await a.joiner.json("voice-offer");
      await a.creator.json("voice-offer");
      const other: Record<string, string> = {
        "a.creator": "a.joiner",
        "a.joiner": "a.creator",
        "b.creator": "b.joiner",
        "b.joiner": "b.creator",
      };
      const subscriptions = api.requests.filter((r) => r.body?.tracks?.[0]?.location === "remote");
      expect(subscriptions).toHaveLength(4);
      for (const r of subscriptions) {
        const [who] = Object.entries(session).find(([, s]) => r.path === `sessions/${s}/tracks/new`) ?? [];
        expect(who, r.path).toBeDefined();
        const theirs = other[who ?? ""] ?? "";
        expect(r.body.tracks[0].sessionId, `${who} hears ${theirs}`).toBe(session[theirs]);
        expect(r.body.tracks[0].trackName).toBe(theirs.endsWith("creator") ? "s0" : "s1");
      }
      // Hanging up in one room closes that room's tracks only.
      a.creator.sendJson({ type: "voice-close", call });
      await a.creator.json("voice-closed");
      await a.joiner.json("voice-closed");
      await b.creator.quiet();
      await b.joiner.quiet();
      await expectClosedOnce(api, [session["a.creator"] ?? "", session["a.joiner"] ?? ""]);
      expect(api.openTracks()).toHaveLength(4);
      expect(
        api
          .openTracks()
          .every(
            (t) => t.startsWith(session["b.creator"] ?? "?") || t.startsWith(session["b.joiner"] ?? "?"),
          ),
      ).toBe(true);
      expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 2 });
    },
  },
  {
    name: "voice: the monthly limit: a call fits just under and exactly at it (used + one lease), one byte over is refused (month)",
    async run(relay) {
      const api = relay.realtime;
      const g = await startGame(relay, newRoom());
      const check = async (call: string) => {
        g.creator.sendJson({ type: "voice-check", call });
        return g.creator.json();
      };
      await relay.voicePeriod({ period: "2026-12", ended: LIMIT - LEASE - 1 });
      expect(await check(callTag(30))).toMatchObject({ type: "voice-ready" });
      await relay.voicePeriod({ period: "2026-12", ended: LIMIT - LEASE });
      expect(await check(callTag(30))).toMatchObject({ type: "voice-ready" });
      g.creator.sendJson({ type: "voice-open", call: callTag(30), sdp: offerSdp("0") });
      expect(await g.creator.json("voice-answer")).toMatchObject({ call: callTag(30) });
      expect((await relay.budget()).voice).toMatchObject({ reserved: LEASE, ended: LIMIT - LEASE });
      // Now at the limit: another room's call does not fit.
      const other = await startGame(relay, newRoom());
      other.creator.sendJson({ type: "voice-check", call: callTag(31) });
      expect(await other.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
      // The call ends at once (the clock stands still: it used nothing): the lease comes back.
      g.creator.sendJson({ type: "voice-close", call: callTag(30) });
      await g.creator.json("voice-closed");
      await g.joiner.json("voice-closed");
      expect((await relay.budget()).voice).toMatchObject({ reserved: 0, ended: LIMIT - LEASE });
      // One byte over.
      await relay.voicePeriod({ period: "2026-12", ended: LIMIT - LEASE + 1 });
      expect(await check(callTag(32))).toMatchObject({ type: "voice-unavailable", reason: "month" });
      const before = api.requests.length;
      g.creator.sendJson({ type: "voice-open", call: callTag(32), sdp: offerSdp("0") });
      expect(await g.creator.json("voice-unavailable")).toMatchObject({ call: callTag(32), reason: "month" });
      expect(api.requests).toHaveLength(before); // nothing reached Cloudflare
      expect((await relay.budget()).voice).toMatchObject({ limitBytes: LIMIT, leases: 0 });
    },
  },
  {
    name: "voice: a call in progress keeps renewing past the limit (new calls are refused) and is cut only at the longest call (120 minutes)",
    async run(relay) {
      await relay.voicePeriod({ period: "2026-12", ended: LIMIT - LEASE });
      const call = callTag(33);
      const { g, sessions } = await callUp(relay, call);
      g.creator.sendJson({ type: "voice-check", call: callTag(34) });
      expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
      let seq = 0;
      for (let minutes = 5; minutes < 120; minutes += 5) {
        await relay.advance(5 * MINUTE);
        // A renewal at each message that finds the lease due; never a voice-closed before 120 minutes.
        if (minutes % 10 === 5) await move(g.creator, g.joiner, "creator", 1, ++seq);
        else await move(g.joiner, g.creator, "joiner", 1, seq);
      }
      const reserved = (await relay.budget()).voice.reserved;
      expect(reserved).toBeGreaterThan(LEASE * 11); // 2 hours of leases: far past the limit
      await relay.advance(5 * MINUTE);
      const frame = sealed("creator", 1, ++seq);
      g.creator.send(frame);
      // The frame first; then the renewal says max-length.
      expect(await g.creator.json("receipt")).toMatchObject({ seq });
      expect(readStamped(await g.joiner.binary()).frame).toEqual(frame);
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "max-length" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "max-length" });
      await expectClosedOnce(relay.realtime, [sessions.creator, sessions.joiner]);
      // The call used 2 hours × 2 listeners × 10,000 bytes a second.
      expect((await relay.budget()).voice).toMatchObject({
        reserved: 0,
        ended: LIMIT - LEASE + 2 * 3600 * 2 * 10_000,
      });
    },
  },
  {
    name: "voice: the Budget's alarm closes every track of both seats with force:true, exactly once, even when run twice",
    async run(relay) {
      const call = callTag(35);
      const { g, sessions } = await callUp(relay, call);
      await relay.advance(10 * MINUTE); // no message came: nobody renewed
      expect(await relay.alarm()).toBe(true);
      await expectClosedOnce(relay.realtime, [sessions.creator, sessions.joiner]);
      expect(await relay.alarm({ force: true })).toBe(true);
      await expectClosedOnce(relay.realtime, [sessions.creator, sessions.joiner]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0, ended: 600 * 2 * 10_000 });
      expect((await relay.budget()).stats).toMatchObject({ "voice.ended.expired": 1 });
      // The seats learn it at their next message, after its frame (the tracks are not closed again).
      g.creator.send(sealed("creator", 1, 1));
      expect(await g.creator.json("receipt")).toMatchObject({ seq: 1 });
      await g.joiner.binary();
      expect(await g.creator.json("voice-closed")).toMatchObject({ why: "expired" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "expired" });
      expect(relay.realtime.count(/tracks\/close/)).toBe(4);
    },
  },
  {
    name: "voice: the month rolls over at 00:00 UTC on the 1st: a full December, a fresh January",
    async run(relay) {
      await relay.setTime(Date.UTC(2026, 11, 31, 23, 30));
      const g = await startGame(relay, newRoom());
      await relay.voicePeriod({ period: "2026-12", ended: LIMIT });
      await relay.setTime(Date.UTC(2026, 11, 31, 23, 59, 59, 999));
      g.creator.sendJson({ type: "voice-check", call: callTag(36) });
      expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
      await relay.setTime(Date.UTC(2027, 0, 1));
      g.creator.sendJson({ type: "voice-check", call: callTag(36) });
      expect(await g.creator.json("voice-ready")).toMatchObject({ call: callTag(36) });
      g.creator.sendJson({ type: "voice-open", call: callTag(36), sdp: offerSdp("0") });
      expect(await g.creator.json("voice-answer")).toMatchObject({ call: callTag(36) });
      expect((await relay.budget()).voice).toMatchObject({
        period: "2027-01",
        reserved: LEASE,
        ended: 0,
        calls: 1,
      });
    },
  },
  {
    name: "voice: Cloudflare's errors (401, 403, 404, 406, 429, 500, 503, errorCode on 200, not JSON, no sessionId, no sdp, connection failing): service, the lease given back, no retry",
    async run(relay) {
      const api = relay.realtime;
      const g = await startGame(relay, newRoom());
      let n = 40;
      const attempt = async (name: string, made: number) => {
        const call = callTag(n++);
        const before = api.requests.length;
        g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
        expect(await g.creator.json(), name).toMatchObject({
          type: "voice-unavailable",
          call,
          reason: "service",
        });
        expect(api.requests.length - before, `${name}: requests of the failed attempt`).toBe(made);
        expect((await relay.budget()).voice, name).toMatchObject({ leases: 0, reserved: 0 });
        // The next voice-open makes exactly one attempt's calls, and works.
        const again = api.requests.length;
        g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
        expect(await g.creator.json("voice-answer"), name).toMatchObject({ call });
        expect(generic(api.lines().slice(again)), name).toEqual([
          "POST sessions/new",
          "POST sessions/{id}/tracks/new",
        ]);
        g.creator.sendJson({ type: "voice-close", call });
        await g.creator.json("voice-closed");
        await g.joiner.json("voice-closed");
        expect(api.requests.length - again, name).toBe(3);
        await relay.advance(1000); // the rate bucket refills (3 messages each time)
      };
      // 401: the relay's secret is not the app's (a secret put wrongly).
      api.secret = "another-secret-0123456789abcdef";
      g.creator.sendJson({ type: "voice-open", call: callTag(39), sdp: offerSdp("0") });
      expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "service" });
      expect(api.lines()).toEqual(["POST sessions/new"]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
      api.secret = APP_SECRET;
      for (const [name, match, failure, made] of OPEN_FAILURES) {
        api.failWith(match, failure);
        await attempt(name, made);
      }
      await g.joiner.quiet();
    },
  },
  {
    name: "voice: Cloudflare failing in the middle of a call (subscription, renegotiation): voice-closed error to both, every track closed, no retry",
    async run(relay) {
      const api = relay.realtime;
      const g = await startGame(relay, newRoom());
      let n = 60;
      for (const [name, failure] of MID_CALL_FAILURES) {
        // At the creator's subscription (the second one made, after the joiner's).
        let call = callTag(n++);
        g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
        await g.creator.json("voice-answer");
        const creator = newest(api);
        api.failWith(new RegExp(`sessions/${creator}/tracks/new`), failure);
        const before = api.requests.length;
        g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
        await g.joiner.json("voice-answer");
        const joiner = newest(api);
        await g.joiner.json("voice-offer");
        expect(await g.joiner.json("voice-closed"), name).toMatchObject({ call, why: "error" });
        expect(await g.creator.json("voice-closed"), name).toMatchObject({ call, why: "error" });
        expect(generic(api.lines().slice(before)), name).toEqual([
          "POST sessions/new",
          "POST sessions/{id}/tracks/new",
          "POST sessions/{id}/tracks/new",
          "POST sessions/{id}/tracks/new",
          "PUT sessions/{id}/tracks/close",
          "PUT sessions/{id}/tracks/close",
        ]);
        await expectClosedOnce(api, [creator, joiner]);
        await relay.advance(1000);

        // At a renegotiation.
        call = callTag(n++);
        g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
        await g.creator.json("voice-answer");
        g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
        await g.joiner.json("voice-answer");
        await g.joiner.json("voice-offer");
        await g.creator.json("voice-offer");
        api.failWith(/renegotiate/, failure);
        const at = api.requests.length;
        g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
        expect(await g.creator.json("voice-closed"), name).toMatchObject({ call, why: "error" });
        expect(await g.joiner.json("voice-closed"), name).toMatchObject({ call, why: "error" });
        expect(generic(api.lines().slice(at)), name).toEqual([
          "PUT sessions/{id}/renegotiate",
          "PUT sessions/{id}/tracks/close",
          "PUT sessions/{id}/tracks/close",
        ]);
        expect((await relay.budget()).voice, name).toMatchObject({ leases: 0, reserved: 0 });
        await relay.advance(1000);
      }
      // The game went on all along.
      await move(g.creator, g.joiner, "creator", 1, 1);
    },
  },
  {
    name: "voice: no answer from Cloudflare within 3 s: the relay gives up once (service, or voice-closed error mid-call)",
    timeout: 30_000,
    async run(relay) {
      const api = relay.realtime;
      const g = await startGame(relay, newRoom());
      api.failWith(/sessions\/new/, { hang: true });
      g.creator.sendJson({ type: "voice-open", call: callTag(70), sdp: offerSdp("0") });
      await wait(PAST_TIMEOUT_MS);
      expect(await g.creator.json("voice-unavailable")).toMatchObject({
        call: callTag(70),
        reason: "service",
      });
      expect(api.lines()).toEqual(["POST sessions/new"]);
      expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0 });
      // Mid-call: a renegotiation that never answers.
      const call = callTag(71);
      g.creator.sendJson({ type: "voice-open", call, sdp: offerSdp("0") });
      await g.creator.json("voice-answer");
      g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
      await g.joiner.json("voice-answer");
      await g.joiner.json("voice-offer");
      await g.creator.json("voice-offer");
      api.failWith(/renegotiate/, { hang: true });
      g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      await wait(PAST_TIMEOUT_MS);
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "error" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "error" });
      expect(api.count(/renegotiate/)).toBe(1);
      expect(api.openTracks()).toEqual([]);
    },
  },
  {
    name: "voice: every way a call ends (hang-up, close 1000, lost 1006 then a hang-up, replaced 4001 then a hang-up, closed 4400, the room's 12 hours) closes both sessions' tracks with force:true, once",
    async run(relay) {
      const ways: [string, (g: Awaited<ReturnType<typeof startGame>>) => Promise<void>][] = [
        [
          "hang-up",
          async (g) => {
            g.joiner.sendJson({ type: "voice-close", call: callTag(80) });
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
            expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
          },
        ],
        [
          "close 1000",
          async (g) => {
            g.creator.link.close(1000, "bye");
            expect((await g.joiner.json("peer")).state).toBe("away");
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "left" });
          },
        ],
        [
          // A lost connection keeps the call; the seat comes back (its part
          // from the Budget's ledger) and hangs up.
          "lost 1006, back, hang-up",
          async (g) => {
            g.creator.link.drop();
            expect((await g.joiner.json("peer")).state).toBe("away");
            const back = await resume(relay, g.room, g.tickets.creator);
            expect(await back.json("resumed")).toMatchObject({ voice: true });
            expect((await g.joiner.json("peer")).state).toBe("here");
            back.sendJson({ type: "voice-close", call: callTag(80) });
            expect(await back.json("voice-closed")).toMatchObject({ why: "hangup" });
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
          },
        ],
        [
          // A seat taken by a new connection: the call goes on with it.
          "replaced 4001, hang-up",
          async (g) => {
            const back = await resume(relay, g.room, g.tickets.creator);
            await g.creator.refused("replaced");
            expect(await back.json("resumed")).toMatchObject({ voice: true });
            back.sendJson({ type: "voice-close", call: callTag(80) });
            expect(await back.json("voice-closed")).toMatchObject({ why: "hangup" });
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
          },
        ],
        [
          // The seat away never comes back; the friend hangs up: the Budget
          // closes the away seat's tracks (its part is only in the ledger).
          "lost 1006, the friend hangs up",
          async (g) => {
            g.creator.link.drop();
            expect((await g.joiner.json("peer")).state).toBe("away");
            g.joiner.sendJson({ type: "voice-close", call: callTag(80) });
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
          },
        ],
        [
          "closed 4400",
          async (g) => {
            g.creator.send("not json");
            await g.creator.refused("bad-json");
            expect((await g.joiner.json("peer")).state).toBe("away");
            expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "left" });
          },
        ],
        [
          "the room's 12 hours",
          async (g) => {
            await relay.setTime(g.started + 12 * HOUR);
            g.creator.send(sealed("creator", 1, 1));
            await g.creator.refused("expired");
            await g.joiner.refused("expired");
          },
        ],
      ];
      for (const [name, end] of ways) {
        const { g, sessions } = await callUp(relay, callTag(80));
        await end(g);
        await expectClosedOnce(relay.realtime, [sessions.creator, sessions.joiner]);
        await expect.poll(async () => (await relay.budget()).voice.leases, { message: name }).toBe(0);
        expect((await relay.budget()).voice, name).toMatchObject({ leases: 0, reserved: 0 });
      }
    },
  },
  {
    name: "voice: voice-replace (a seat's voice connection lost): its old tracks and the friend's subscription close, a new session publishes, both hear each other again; the lease goes on, counted once",
    async run(relay) {
      const api = relay.realtime;
      const call = callTag(82);
      const { g, sessions } = await callUp(relay, call);
      const before = (await relay.budget()).voice;
      expect(before).toMatchObject({ leases: 1, calls: 1, reserved: LEASE });
      const requests = api.requests.length;
      g.creator.sendJson({ type: "voice-replace", call, sdp: offerSdp("n1") });
      const answer = await g.creator.json("voice-answer");
      const fresh = newest(api);
      expect(fresh).not.toBe(sessions.creator);
      expect(answer).toMatchObject({ call });
      expect(String(answer.sdp)).toContain(fresh);
      // Each is offered the other's (new) track, and answers.
      const creatorOffer = await g.creator.json("voice-offer");
      const joinerOffer = await g.joiner.json("voice-offer");
      expect(String(creatorOffer.sdp)).toContain(fresh);
      expect(String(joinerOffer.sdp)).toContain(sessions.joiner);
      g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.creator.json("voice-peer")).toMatchObject({ call, state: "on" });
      g.joiner.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.joiner.json("voice-peer")).toMatchObject({ call, state: "on" });
      expect(generic(api.lines().slice(requests))).toEqual([
        "PUT sessions/{id}/tracks/close",
        "PUT sessions/{id}/tracks/close",
        "POST sessions/new",
        "POST sessions/{id}/tracks/new",
        "POST sessions/{id}/tracks/new",
        "POST sessions/{id}/tracks/new",
        "PUT sessions/{id}/renegotiate",
        "PUT sessions/{id}/renegotiate",
      ]);
      // The old session sends nothing more; the friend's old subscription is closed.
      expect(api.openTracks().filter((t) => t.startsWith(sessions.creator))).toEqual([]);
      expect(api.openTracks().filter((t) => t.startsWith(sessions.joiner))).toHaveLength(2);
      expect(api.openTracks().filter((t) => t.startsWith(fresh))).toHaveLength(2);
      // No new lease and no second count: the call's goes on.
      expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 1, reserved: LEASE });
      // The call ends as ever: both sessions of now closed once, and the lease ends.
      g.joiner.sendJson({ type: "voice-close", call });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
      expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
      await expect.poll(() => api.openTracks()).toEqual([]);
      await expect.poll(async () => (await relay.budget()).voice.leases).toBe(0);
      expect((await relay.budget()).voice).toMatchObject({ reserved: 0, calls: 1 });
    },
  },
  {
    name: "voice: both seats replace at once: a subscription whose offer waits is made again only after its answer (one renegotiation at a time); both hear each other in the end",
    async run(relay) {
      const api = relay.realtime;
      const call = callTag(83);
      const { g } = await callUp(relay, call);
      g.creator.sendJson({ type: "voice-replace", call, sdp: offerSdp("c2") });
      await g.creator.json("voice-answer");
      const creatorOffer1 = await g.creator.json("voice-offer");
      const joinerOffer1 = await g.joiner.json("voice-offer");
      // The joiner replaces too, before answering its offer of the creator's new track.
      g.joiner.sendJson({ type: "voice-replace", call, sdp: offerSdp("j2") });
      await g.joiner.json("voice-answer");
      const joinerOffer2 = await g.joiner.json("voice-offer");
      // The creator's first offer still waits for its answer: nothing new for it yet.
      g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.creator.json("voice-peer")).toMatchObject({ state: "on" });
      // Now its subscription to the joiner's new track.
      const creatorOffer2 = await g.creator.json("voice-offer");
      expect(creatorOffer2.sdp).not.toEqual(creatorOffer1.sdp);
      g.creator.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.creator.json("voice-peer")).toMatchObject({ state: "on" });
      g.joiner.sendJson({ type: "voice-answer", call, sdp: ANSWER_SDP });
      expect(await g.joiner.json("voice-peer")).toMatchObject({ state: "on" });
      expect(joinerOffer2.sdp).not.toEqual(joinerOffer1.sdp);
      // No 406, no error: the call is on.
      expect(api.requests.every((r) => r.path !== "error")).toBe(true);
      g.creator.sendJson({ type: "voice-close", call });
      expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
      await expect.poll(() => api.openTracks()).toEqual([]);
    },
  },
  {
    name: "voice: voice-replace for a call the room no longer has: voice-closed hangup to that seat only; a seat with no part while the friend is in the call publishes as voice-open would",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      const call = callTag(84);
      g.creator.sendJson({ type: "voice-replace", call, sdp: offerSdp("0") });
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      expect(relay.realtime.requests).toEqual([]);
      // The joiner is in the call; the creator's own part was never made.
      g.joiner.sendJson({ type: "voice-open", call, sdp: offerSdp("a1") });
      await g.joiner.json("voice-answer");
      g.creator.sendJson({ type: "voice-replace", call, sdp: offerSdp("0") });
      await g.creator.json("voice-answer");
      await g.creator.json("voice-offer");
      await g.joiner.json("voice-offer");
      expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 1 });
    },
  },
  {
    name: "voice: a lost connection keeps the call: the friend is told `peer away` only; back on a new connection, the seat's part comes from the Budget's ledger and renewals go on",
    async run(relay) {
      const api = relay.realtime;
      const call = callTag(85);
      const { g, sessions } = await callUp(relay, call);
      g.joiner.link.drop();
      expect((await g.creator.json("peer")).state).toBe("away");
      // Nothing closed meanwhile; the media goes on at Cloudflare.
      expect(api.openTracks()).toHaveLength(4);
      const back = await resume(relay, g.room, g.tickets.joiner);
      expect(await back.json("resumed")).toMatchObject({ voice: true, peer: "here" });
      expect((await g.creator.json("peer")).state).toBe("here");
      // The rebuilt part works: a replacement from the new connection.
      back.sendJson({ type: "voice-replace", call, sdp: offerSdp("a9") });
      expect(await back.json("voice-answer")).toMatchObject({ call });
      expect(api.openTracks().filter((t) => t.startsWith(sessions.joiner))).toEqual([]);
      await back.json("voice-offer");
      await g.creator.json("voice-offer");
      expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 1 });
      back.sendJson({ type: "voice-close", call });
      expect(await back.json("voice-closed")).toMatchObject({ why: "hangup" });
      await expect.poll(() => api.openTracks()).toEqual([]);
      await expect.poll(async () => (await relay.budget()).voice.leases).toBe(0);
    },
  },
  {
    name: "voice: a close that fails at Cloudflare changes nothing for the apps (both closes are still asked for)",
    async run(relay) {
      const api = relay.realtime;
      const call = callTag(81);
      const { g, sessions } = await callUp(relay, call);
      api.failWith(/tracks\/close/, { status: 500, body: { errorCode: "internal_error" } });
      api.failWith(/tracks\/close/, { throw: true });
      g.creator.sendJson({ type: "voice-close", call });
      expect(await g.creator.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      expect(await g.joiner.json("voice-closed")).toMatchObject({ call, why: "hangup" });
      expect(
        api
          .lines()
          .filter((l) => l.endsWith("tracks/close"))
          .sort(),
      ).toEqual(
        [
          `PUT sessions/${sessions.creator}/tracks/close`,
          `PUT sessions/${sessions.joiner}/tracks/close`,
        ].sort(),
      );
      expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
      await move(g.creator, g.joiner, "creator", 1, 1);
      await move(g.joiner, g.creator, "joiner", 1, 1);
    },
  },
  {
    name: "voice: 200 voice-checks in a burst: 20 answered, the rest dropped (error rate) until 50 in a row close too-fast; nothing reaches Cloudflare",
    async run(relay) {
      const g = await startGame(relay, newRoom());
      await relay.advance(4000); // the bucket full again after the handshake's messages
      const before = (await relay.budget()).calls;
      for (let i = 0; i < 200; i++) g.creator.sendJson({ type: "voice-check", call: callTag(90) });
      const { types, close } = await drain(g.creator);
      expect(close).toEqual({ code: 4400, reason: "too-fast" });
      // The checks wait on the Budget on the room's side lane: the answers that
      // come after the close are not read. All 20 the rate let in are asked.
      const ready = types.filter((t) => t === "voice-ready").length;
      expect(ready).toBeLessThanOrEqual(20);
      expect(types.filter((t) => t === "error rate")).toHaveLength(49);
      expect(types.at(-1)).toBe("error too-fast");
      expect(types).toHaveLength(50 + ready);
      await expect.poll(async () => (await relay.budget()).calls, { timeout: 20_000 }).toBe(before + 20);
      expect(relay.realtime.requests).toEqual([]);
    },
  },
  {
    name: "voice: 200 voice-opens in a burst make at most one Cloudflare session per accepted open (one call: one session; new calls: one each)",
    async run(relay) {
      const api = relay.realtime;
      // The same call again and again: one session, the rest busy.
      const g = await startGame(relay, newRoom());
      await relay.advance(4000); // the bucket full again after the handshake's messages
      for (let i = 0; i < 200; i++)
        g.creator.sendJson({ type: "voice-open", call: callTag(91), sdp: offerSdp("0") });
      const same = await drain(g.creator);
      expect(same.close).toEqual({ code: 4400, reason: "too-fast" });
      // The voice requests are carried out on the room's side lane, so some of
      // the answers come after the close (the app no longer reads them); the
      // 20 the rate let in are carried out all the same, in order.
      expect(same.types.filter((t) => t === "voice-answer").length).toBeLessThanOrEqual(1);
      expect(same.types.filter((t) => t === "voice-unavailable busy").length).toBeLessThanOrEqual(19);
      expect(same.types.filter((t) => t === "error rate")).toHaveLength(49);
      // The leaving ends the call after the 20 opens were carried out (one session).
      expect((await g.joiner.json("peer")).state).toBe("away");
      expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "left" });
      expect(api.count(/sessions\/new/)).toBe(1);
      expect(api.count(/tracks\/new/)).toBe(1);
      expect(api.count(/tracks\/close/)).toBe(1);
      expect(api.openTracks()).toEqual([]);

      // A new call each time: each accepted open replaces the last (one session each), at most 20.
      const before = api.requests.length;
      const h = await startGame(relay, newRoom());
      await relay.advance(4000);
      for (let i = 0; i < 200; i++)
        h.creator.sendJson({ type: "voice-open", call: callTag(100 + i), sdp: offerSdp("0") });
      const many = await drain(h.creator);
      expect(many.close).toEqual({ code: 4400, reason: "too-fast" });
      // The 20 opens the rate let in, each carried out (some answers after the close, unread).
      const accepted = 20;
      expect(many.types.filter((t) => t === "voice-answer").length).toBeLessThanOrEqual(accepted);
      const lines = () => api.lines().slice(before);
      // 19 replaced + 1 left: every track closed once the side lane has worked through them.
      await expect
        .poll(() => lines().filter((l) => l.endsWith("tracks/close")).length, { timeout: 20_000 })
        .toBe(accepted);
      expect(lines().filter((l) => l === "POST sessions/new")).toHaveLength(accepted);
      expect(lines().filter((l) => l.endsWith("tracks/new"))).toHaveLength(accepted);
      expect(api.openTracks()).toEqual([]);
      // The last call's lease is given back right after its tracks close.
      await expect
        .poll(async () => (await relay.budget()).voice, { timeout: 20_000 })
        .toMatchObject({
          leases: 0,
          reserved: 0,
        });
    },
  },
];

/** The settings with VOICE_PERIOD_START_DAY = 15: a voice month runs from the 15th to the 14th. */
export async function periodStartDay15(relay: Relay): Promise<void> {
  await relay.setTime(Date.UTC(2027, 0, 14, 23, 30));
  const g = await startGame(relay, newRoom());
  // 14 January is still in the December period, which is full.
  await relay.voicePeriod({ period: "2026-12", ended: LIMIT });
  g.creator.sendJson({ type: "voice-check", call: callTag(200) });
  expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
  await relay.setTime(Date.UTC(2027, 0, 14, 23, 59, 59, 999));
  g.creator.sendJson({ type: "voice-check", call: callTag(200) });
  expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
  await relay.setTime(Date.UTC(2027, 0, 15));
  g.creator.sendJson({ type: "voice-check", call: callTag(200) });
  expect(await g.creator.json("voice-ready")).toMatchObject({ call: callTag(200) });
  g.creator.sendJson({ type: "voice-open", call: callTag(200), sdp: offerSdp("0") });
  await g.creator.json("voice-answer");
  expect((await relay.budget()).voice).toMatchObject({ period: "2027-01", reserved: LEASE });
}

export interface LeakSettings {
  appId: string;
  secret: string;
  /** The apps' address (CF-Connecting-IP). */
  ip: string;
  statsToken: string;
}

/** What must never appear outside the request to Cloudflare: the secret, the app id, the address and its hashes. */
export function secretsOf(s: LeakSettings): string[] {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  return [s.secret, s.appId, s.ip, sha(s.ip), sha(`\nconnect\n${s.ip}`), sha(`\nstats\n${s.ip}`)];
}

export function expectNoLeak(text: string, s: LeakSettings, where: string): void {
  for (const secret of secretsOf(s))
    expect(text.includes(secret), `${where} holds ${secret.slice(0, 6)}…`).toBe(false);
}

/**
 * A whole call and its failure paths (401, no answer, the connection failing),
 * with distinctive settings and address: none of them in any message to either
 * app, any close reason, any row of the Budget's storage, GET /v1/stats, the
 * Budget's state, or a request's body to Cloudflare. The secret is only in the
 * Authorization header and the app id only in the URL. Returns what the apps saw.
 */
export async function leakScan(relay: Relay, s: LeakSettings): Promise<string[]> {
  const api = relay.realtime;
  api.appId = s.appId;
  api.secret = s.secret;
  const seen: string[] = [];
  const record = (app: App) => {
    const next = app.link.next.bind(app.link);
    app.link.next = async () => {
      const event = await next();
      if (event?.kind === "text") seen.push(event.text);
      if (event?.kind === "close") seen.push(`close ${event.code} ${event.reason}`);
      return event;
    };
  };
  const g = await startGame(relay, newRoom(), [], s.ip);
  record(g.creator);
  record(g.joiner);
  const call = callTag(210);
  g.creator.sendJson({ type: "voice-check", call });
  await g.creator.json("voice-ready");
  await startCall(g, call);
  g.creator.sendJson({ type: "voice-close", call });
  await g.creator.json("voice-closed");
  await g.joiner.json("voice-closed");
  // A wrong secret (401), Cloudflare not answering, the connection failing.
  api.secret = `${s.secret}-not`;
  g.creator.sendJson({ type: "voice-open", call: callTag(211), sdp: offerSdp("0") });
  await g.creator.json("voice-unavailable");
  api.secret = s.secret;
  api.failWith(/sessions\/new/, { hang: true });
  g.creator.sendJson({ type: "voice-open", call: callTag(212), sdp: offerSdp("0") });
  await wait(PAST_TIMEOUT_MS);
  await g.creator.json("voice-unavailable");
  api.failWith(/tracks\/new/, { throw: true });
  g.creator.sendJson({ type: "voice-open", call: callTag(213), sdp: offerSdp("0") });
  await g.creator.json("voice-unavailable");
  // A refused connection and an ended game add close reasons and numbers.
  await (await resume(relay, g.room, "not-a-ticket")).refused("bad-ticket");
  g.creator.link.close(1000, "bye");
  await g.joiner.json("peer");
  g.joiner.link.close(1000, "bye");
  await relay.settle();

  expectNoLeak(seen.join("\n"), s, "the messages to the apps");
  expect(seen.some((m) => m.includes("voice-closed"))).toBe(true);
  expectNoLeak(JSON.stringify(await relay.budgetRows()), s, "the Budget's storage");
  expectNoLeak(JSON.stringify(await relay.budget()), s, "the Budget's state");
  const stats = await relay.http("/v1/stats?from=2026-12-01&to=2026-12-31", {
    headers: { Authorization: `Bearer ${s.statsToken}` },
  });
  expect(stats.status).toBe(200);
  const statsText = await stats.text();
  expect(statsText).toContain("voice.calls");
  expectNoLeak(statsText, s, "GET /v1/stats");
  // Cloudflare got the secret in the header and the app id in the address, nowhere else.
  expect(api.requests.length).toBeGreaterThan(5);
  for (const r of api.requests)
    expect([s.secret, `${s.secret}-not`]).toContain(r.auth?.replace(/^Bearer /, ""));
  for (const url of api.urls) expect(url).toContain(`/apps/${s.appId}/`);
  expectNoLeak(
    JSON.stringify(api.requests.map((r) => [r.path, r.body, r.contentType])),
    s,
    "the requests' bodies",
  );
  return seen;
}
