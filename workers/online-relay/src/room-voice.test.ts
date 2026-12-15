/**
 * Voice calls in the Room (docs/online-relay-protocol.md §11), beyond the
 * shared scenarios: every refusal (off for each setting, the month's limit,
 * Cloudflare failing, the budget unreachable), replaced calls and seats,
 * renewals and the longest call, late and malformed messages, hibernation in
 * the middle of a call, and the health numbers. On the Node model of the
 * runtime with the fake Realtime API (no network); each test has its own relay.
 */

import { afterEach, describe, expect, test, vi } from "vitest";
import {
  ANSWER_SDP,
  type App,
  callTag,
  move,
  newRoom,
  offerSdp,
  resume,
  sealed,
  startCall,
  startGame,
} from "../test/client";
import { ANALYTICS_ENV } from "../test/fake-graphql";
import { APP_ID, APP_SECRET, TEST_BASE } from "../test/fake-realtime";
import { counted, type ModelRelay, setUp, T0, tearDown } from "../test/fakes";
import { ServerSocket } from "../test/runtime";
import { expectNoLeak, type LeakSettings, leakScan, periodStartDay15 } from "../test/voice-scenarios";
import type { Env, ObjectNamespace } from "./env";
import { MINUTE } from "./protocol";
import { closeTracks, newSession, publish, RealtimeError } from "./realtime";
import type { Facts } from "./room";
import { CARRY_HEADER } from "./stats";

afterEach(tearDown);

const CALL = callTag(10);
const OTHER = callTag(11);

async function game(env: Partial<Env> = {}) {
  const relay = setUp({ env });
  const g = await startGame(relay, newRoom());
  return { relay, g };
}

/** The creator opens CALL and reads the answer (or what came instead). */
async function open(app: App, call = CALL, mid = "0") {
  app.sendJson({ type: "voice-open", call, sdp: offerSdp(mid) });
  return app.json();
}

function attachments(relay: ModelRelay): Facts[] {
  return [...relay.runtime.rooms.values()].flatMap((host) =>
    host.sockets.map((s) => s.deserializeAttachment() as Facts).filter(Boolean),
  );
}

describe("voice off: a setting missing or not valid", () => {
  const cases: [string, Partial<Env>][] = [
    ["no app id", { REALTIME_APP_ID: undefined }],
    ["no app secret", { REALTIME_APP_SECRET: undefined }],
    ["no limit", { VOICE_MONTHLY_LIMIT_GB: undefined }],
    ...["", "abc", "-1", "0", "1e3", "1001", " 5", "5GB", "5.1234"].map((v): [string, Partial<Env>] => [
      `limit ${JSON.stringify(v)}`,
      { VOICE_MONTHLY_LIMIT_GB: v },
    ]),
    ["max minutes 4", { VOICE_MAX_CALL_MINUTES: "4" }],
    ["estimate 300", { VOICE_ESTIMATE_KBITS: "300" }],
    ["start day 31", { VOICE_PERIOD_START_DAY: "31" }],
    ["an API base that is not https", { REALTIME_API_BASE: "http://example.com/v1" }],
  ];
  test.each(cases)(
    "%s: voice-check and voice-open say off, and nothing reaches Cloudflare",
    async (_, env) => {
      const { relay, g } = await game(env);
      g.creator.sendJson({ type: "voice-check", call: CALL });
      expect(await g.creator.json("voice-unavailable")).toMatchObject({ call: CALL, reason: "off" });
      expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", call: CALL, reason: "off" });
      expect(relay.realtime.requests).toEqual([]);
      // The game goes on.
      await move(g.creator, g.joiner, "creator", 1, 1);
      expect(await counted(relay)).toMatchObject({ "voice.checks": 1, "voice.refused.off": 2 });
    },
  );
});

describe("refusals", () => {
  test("the month's limit reached (a ledger near it): month, and nothing reaches Cloudflare", async () => {
    const { relay, g } = await game({ VOICE_MONTHLY_LIMIT_GB: "1" });
    // 1 GB with 988 MB already used: one more 12 MB lease does not fit.
    relay.runtime.budget();
    relay.runtime.budgetSql.exec(
      "INSERT INTO voice_period (period, reserved, ended, calls) VALUES (?, ?, ?, ?)",
      "2026-12",
      0,
      988_000_001,
      80,
    );
    g.creator.sendJson({ type: "voice-check", call: CALL });
    expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "month" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "month" });
    expect(relay.realtime.requests).toEqual([]);
    expect(await counted(relay)).toMatchObject({ "voice.refused.month": 2 });
    // One byte less used, and it fits.
    relay.runtime.budgetSql.exec("UPDATE voice_period SET ended = 988000000");
    g.creator.sendJson({ type: "voice-check", call: CALL });
    expect(await g.creator.json("voice-ready")).toMatchObject({ call: CALL });
  });

  test("Cloudflare's own measure (its settings set) refuses a call the meter would let in; its token stays out of everything", async () => {
    const { relay, g } = await game({ ...ANALYTICS_ENV });
    relay.runtime.graphql.month = 2e9; // the month used up, by Cloudflare's count
    // The first check: nothing measured yet, the meter decides. The game's start set the Budget's
    // alarm, which asks both questions: the voice egress and the day's requests.
    g.creator.sendJson({ type: "voice-check", call: CALL });
    expect(await g.creator.json("voice-ready")).toMatchObject({ call: CALL });
    expect(await relay.alarm()).toBe(true);
    expect(relay.runtime.graphql.questions).toHaveLength(2);
    g.creator.sendJson({ type: "voice-check", call: CALL });
    expect(await g.creator.json("voice-unavailable")).toMatchObject({ call: CALL, reason: "month" });
    expect(await open(g.joiner)).toMatchObject({ type: "voice-unavailable", reason: "month" });
    expect(relay.realtime.requests).toEqual([]);
    const everything = JSON.stringify([await counted(relay), await relay.budgetRows(), attachments(relay)]);
    expect(everything).not.toContain(ANALYTICS_ENV.CF_ANALYTICS_TOKEN);
    expect(everything).not.toContain(ANALYTICS_ENV.CF_ACCOUNT_ID);
  });

  test("the budget unreachable: service, and nothing reaches Cloudflare", async () => {
    const { relay, g } = await game();
    relay.runtime.budgetFails = (path) => path.startsWith("/voice/");
    g.creator.sendJson({ type: "voice-check", call: CALL });
    expect(await g.creator.json("voice-unavailable")).toMatchObject({ reason: "service" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "service" });
    expect(relay.realtime.requests).toEqual([]);
    expect(await counted(relay)).toMatchObject({ "voice.refused.service": 2, "errors.budget": 2 });
  });

  test("Cloudflare fails to make the session or the track: service; the lease is given back", async () => {
    const { relay, g } = await game();
    relay.realtime.fail(/sessions\/new/, 503, { errorCode: "temporarily_unavailable_error" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "service" });
    expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0 });
    relay.realtime.fail(/tracks\/new/, 400, { errorCode: "invalid_session_description" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "service" });
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
    expect(await counted(relay)).toMatchObject({ "voice.refused.service": 2 });
    // It works the next time.
    expect(await open(g.creator)).toMatchObject({ type: "voice-answer", call: CALL });
  });

  test("Cloudflare failing, or not answering within 3 s, is counted by kind (never with its text)", async () => {
    const { relay, g } = await game();
    relay.realtime.fail(/sessions\/new/, 503, { errorCode: "temporarily_unavailable_error" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "service" });
    relay.realtime.failWith(/sessions\/new/, { hang: true });
    expect(await open(g.creator, OTHER)).toMatchObject({ type: "voice-unavailable", reason: "service" });
    expect(await counted(relay)).toMatchObject({ "errors.realtime": 1, "errors.realtimeTimeout": 1 });
    // The game went on all along.
    await move(g.creator, g.joiner, "creator", 1, 1);
  });

  test("Cloudflare fails for the second seat after the first published: the call ends for both (error)", async () => {
    const { relay, g } = await game();
    await open(g.creator);
    relay.realtime.fail(/tracks\/new/, 500);
    expect(await open(g.joiner, CALL, "a1")).toMatchObject({ type: "voice-unavailable", reason: "service" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ call: CALL, why: "error" });
    expect(await g.creator.json("voice-closed")).toMatchObject({ call: CALL, why: "error" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
  });

  test("a subscription that fails ends the call for both (error)", async () => {
    const { relay, g } = await game();
    await open(g.creator);
    const [first] = [...relay.realtime.sessions.keys()];
    // The creator's subscription to the joiner's track (the second one made) fails.
    relay.realtime.fail(new RegExp(`sessions/${first}/tracks/new`), 200, {
      tracks: [{ errorCode: "not_found_track_error" }],
    });
    expect(await open(g.joiner, CALL, "a1")).toMatchObject({ type: "voice-answer" });
    expect(await g.joiner.json("voice-offer")).toMatchObject({ call: CALL });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "error" });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "error" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
  });

  test("a renegotiation that fails ends the call for both (error)", async () => {
    const { relay, g } = await game();
    await open(g.creator, OTHER);
    await open(g.joiner, OTHER, "a1");
    await g.joiner.json("voice-offer");
    await g.creator.json("voice-offer");
    relay.realtime.fail(/renegotiate/, 500);
    g.creator.sendJson({ type: "voice-answer", call: OTHER, sdp: ANSWER_SDP });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "error" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "error" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect(await counted(relay)).toMatchObject({ "voice.ended.error": 1 });
  });
});

describe("one call per room, one part per seat", () => {
  test("opening the same call twice from a seat: busy (the first stays)", async () => {
    const { relay, g } = await game();
    await open(g.creator);
    expect(await open(g.creator)).toMatchObject({ type: "voice-unavailable", reason: "busy" });
    expect(relay.realtime.lines()).toHaveLength(2);
  });

  test("a new call replaces the one still on: both told, its tracks closed, the new one goes on", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    const before = relay.realtime.openTracks();
    expect(before).toHaveLength(4);
    expect(await open(g.joiner, OTHER, "a2")).toMatchObject({
      type: "voice-closed",
      call: CALL,
      why: "replaced",
    });
    expect(await g.creator.json("voice-closed")).toMatchObject({ call: CALL, why: "replaced" });
    expect(await g.joiner.json("voice-answer")).toMatchObject({ call: OTHER });
    expect(relay.realtime.openTracks()).toHaveLength(1);
    expect((await relay.budget()).voice).toMatchObject({ leases: 1, calls: 2 });
    expect(await counted(relay)).toMatchObject({ "voice.ended.replaced": 1 });
  });

  test("a seat taken by a new connection (4001) during a call: the call goes on with the new connection", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    const back = await resume(relay, g.room, g.tickets.creator);
    await g.creator.refused("replaced");
    expect(await back.json("resumed")).toMatchObject({ voice: true });
    expect(relay.realtime.openTracks()).toHaveLength(4);
    // The part moved: a renewal, a hang-up and the tracks are the new connection's.
    const parts = attachments(relay).filter((f) => !f.gone && f.voice);
    expect(parts).toHaveLength(2);
    back.sendJson({ type: "voice-close", call: CALL });
    expect(await back.json("voice-closed")).toMatchObject({ call: CALL, why: "hangup" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ call: CALL, why: "hangup" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
    expect(await counted(relay)).not.toHaveProperty("voice.ended.replaced");
  });

  test("a connection lost (1006) during a call keeps it: the friend hears `peer away` only, the tracks stay; the seat back on a new connection finds its part in the ledger", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    g.joiner.link.drop();
    expect((await g.creator.json("peer")).state).toBe("away");
    expect(relay.realtime.openTracks()).toHaveLength(4);
    const back = await resume(relay, g.room, g.tickets.joiner);
    expect(await back.json("resumed")).toMatchObject({ voice: true, peer: "here" });
    await relay.settle(); // the part comes from the ledger on the room's side lane
    const rebuilt = attachments(relay).find((f) => !f.gone && f.role === "joiner")?.voice;
    expect(rebuilt).toMatchObject({ call: CALL, mid: "a1", track: "s1", listening: true });
    expect(await counted(relay)).toMatchObject({ "voice.rebuilt": 1 });
    expect(await counted(relay)).not.toHaveProperty("voice.ended.left");
  });

  test("an app that closes its connection with 4000 (it reconnects) keeps the call too", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    g.joiner.link.close(4000, "away");
    expect((await g.creator.json("peer")).state).toBe("away");
    expect(relay.realtime.openTracks()).toHaveLength(4);
    expect((await relay.budget()).voice).toMatchObject({ leases: 1 });
  });

  test("the ledger unreachable when a seat comes back: it resumes with no part (its friend's app asks it to replace later)", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    g.joiner.link.drop();
    expect((await g.creator.json("peer")).state).toBe("away");
    relay.runtime.budgetFails = (path) => path === "/voice/seat";
    const back = await resume(relay, g.room, g.tickets.joiner);
    expect(await back.json("resumed")).toMatchObject({ voice: true });
    expect(attachments(relay).find((f) => !f.gone && f.role === "joiner")?.voice ?? null).toBeNull();
    expect(await counted(relay)).toMatchObject({ "errors.budget": 1 });
  });

  test("the room's 12 hours run out during a call: both seats closed, the call ended", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    await relay.setTime(g.started + 12 * 60 * MINUTE);
    g.creator.send(sealed("creator", 1, 1));
    await g.creator.refused("expired");
    await g.joiner.refused("expired");
    expect(relay.realtime.openTracks()).toEqual([]);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
  });

  test("a seat that published alone and leaves: its track closed, its lease given back", async () => {
    const { relay, g } = await game();
    await open(g.creator);
    g.creator.link.close(1000, "bye");
    expect((await g.joiner.json("peer")).state).toBe("away");
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "left" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0 });
  });
});

describe("the lease: renewed at messages, up to the longest call", () => {
  test("renewed when 5 minutes are left, at a message of either seat; once a lease, not at every message", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    // Renewals go out on the room's side lane, after the frame: counted once it is quiet.
    const renewals = async () => {
      await relay.settle();
      return relay.runtime.budgetCalls.filter((c) => c.path === "/voice/renew").length;
    };
    await relay.advance(4 * MINUTE);
    await move(g.creator, g.joiner, "creator", 1, 1);
    expect(await renewals()).toBe(0);
    await relay.advance(MINUTE);
    await move(g.joiner, g.creator, "joiner", 1, 1);
    expect(await renewals()).toBe(1);
    await move(g.creator, g.joiner, "creator", 1, 2);
    expect(await renewals()).toBe(1);
    expect((await relay.budget()).voice).toMatchObject({ leases: 1 });
    // The alarm, due at the old lease's end, finds the renewed lease alive.
    await relay.advance(5 * MINUTE);
    expect(await relay.alarm({ force: true })).toBe(true);
    expect((await relay.budget()).voice).toMatchObject({ leases: 1 });
  });

  test("the longest call (VOICE_MAX_CALL_MINUTES): the renewal says max-length and the call ends", async () => {
    const { relay, g } = await game({ VOICE_MAX_CALL_MINUTES: "5" });
    await startCall(g, CALL);
    await relay.advance(5 * MINUTE);
    const frame = sealed("creator", 1, 1);
    g.creator.send(frame);
    // The frame first (receipt, forwarded); then the renewal ends the call.
    expect(await g.creator.json("receipt")).toMatchObject({ seq: 1 });
    await g.joiner.binary();
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "max-length" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "max-length" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect(await counted(relay)).toMatchObject({ "voice.ended.maxLength": 1 });
  });

  test("the budget unreachable at a renewal: the call goes on, and it is tried again 30 s later", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    await relay.advance(5 * MINUTE);
    relay.runtime.budgetFails = (path) => path === "/voice/renew";
    await move(g.creator, g.joiner, "creator", 1, 1);
    await move(g.creator, g.joiner, "creator", 1, 2);
    const renewals = async () => {
      await relay.settle();
      return relay.runtime.budgetCalls.filter((c) => c.path === "/voice/renew").length;
    };
    expect(await renewals()).toBe(1);
    relay.runtime.budgetFails = () => false;
    await relay.advance(30_000);
    await move(g.joiner, g.creator, "joiner", 1, 1);
    expect(await renewals()).toBe(2);
    expect(relay.realtime.openTracks()).toHaveLength(4);
  });
});

describe("late, repeated and malformed messages", () => {
  test("a voice-answer after the call ended, or twice: dropped quietly", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    const requests = relay.realtime.requests.length;
    g.creator.sendJson({ type: "voice-answer", call: CALL, sdp: ANSWER_SDP }); // said twice
    await g.creator.quiet();
    g.joiner.sendJson({ type: "voice-close", call: CALL });
    await g.creator.json("voice-closed");
    await g.joiner.json("voice-closed");
    g.creator.sendJson({ type: "voice-answer", call: CALL, sdp: ANSWER_SDP }); // late
    g.creator.sendJson({ type: "voice-answer", call: OTHER, sdp: ANSWER_SDP }); // another call
    await g.creator.quiet();
    expect(relay.realtime.requests).toHaveLength(requests + 2); // only the two closes
  });

  test("a voice-answer before any offer: dropped quietly", async () => {
    const { g } = await game();
    await open(g.creator);
    g.creator.sendJson({ type: "voice-answer", call: CALL, sdp: ANSWER_SDP });
    await g.creator.quiet();
  });

  test.each([
    ["no call", { type: "voice-check" }],
    ["a call of 21 characters", { type: "voice-check", call: "x".repeat(21) }],
    ["a call with a slash", { type: "voice-close", call: `${"x".repeat(21)}/` }],
    ["an open without sdp", { type: "voice-open", call: CALL }],
    ["an open whose sdp is not an SDP", { type: "voice-open", call: CALL, sdp: "hello" }],
    [
      "an open with no audio mid",
      { type: "voice-open", call: CALL, sdp: "v=0\r\nm=video 9 X 96\r\na=mid:0\r\n" },
    ],
    ["an answer whose sdp is a number", { type: "voice-answer", call: CALL, sdp: 7 }],
  ])("%s: 4400 bad-json", async (_, message) => {
    const { g } = await game();
    g.creator.sendJson(message);
    await g.creator.refused("bad-json");
  });

  test("voice settings removed in the middle of a call: the hang-up still ends it (Cloudflare's 30 s rule closes the tracks)", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    const requests = relay.realtime.requests.length;
    relay.runtime.env.REALTIME_APP_SECRET = undefined;
    g.creator.sendJson({ type: "voice-close", call: CALL });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
    expect(relay.realtime.requests).toHaveLength(requests);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0 });
  });

  test("the budget unreachable when the call ends: it ends all the same (the lease's alarm tidies up)", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    relay.runtime.budgetFails = (path) => path === "/voice/end";
    g.creator.sendJson({ type: "voice-close", call: CALL });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "hangup" });
    expect(relay.realtime.openTracks()).toEqual([]);
    expect(await counted(relay)).toMatchObject({ "errors.budget": 1 });
    relay.runtime.budgetFails = () => false;
    expect((await relay.budget()).voice).toMatchObject({ leases: 1 });
    await relay.advance(10 * MINUTE);
    expect(await relay.alarm()).toBe(true);
    expect((await relay.budget()).voice).toMatchObject({ leases: 0, reserved: 0 });
  });

  test("voice settings removed between the offer and the answer: the answer ends the call (error)", async () => {
    const { relay, g } = await game();
    await open(g.creator);
    await open(g.joiner, CALL, "a1");
    await g.joiner.json("voice-offer");
    await g.creator.json("voice-offer");
    relay.runtime.env.VOICE_MONTHLY_LIMIT_GB = "0";
    g.creator.sendJson({ type: "voice-answer", call: CALL, sdp: ANSWER_SDP });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "error" });
    expect(await g.joiner.json("voice-closed")).toMatchObject({ why: "error" });
  });
});

describe("the call lives in the attachments", () => {
  test("with the room leaving memory after every event, a call goes exactly the same way", async () => {
    const run = async (hibernate: boolean) => {
      const { relay, g } = await game();
      const pause = async () => {
        if (hibernate) await relay.hibernate();
      };
      const seen: string[] = [];
      const note = async (app: App, type: string) => {
        const m = await app.json(type);
        delete m.now;
        seen.push(JSON.stringify(m));
      };
      g.creator.sendJson({ type: "voice-open", call: CALL, sdp: offerSdp("0") });
      await note(g.creator, "voice-answer");
      await pause();
      g.joiner.sendJson({ type: "voice-open", call: CALL, sdp: offerSdp("a1") });
      await note(g.joiner, "voice-answer");
      await note(g.joiner, "voice-offer");
      await note(g.creator, "voice-offer");
      await pause();
      g.creator.sendJson({ type: "voice-answer", call: CALL, sdp: ANSWER_SDP });
      await note(g.creator, "voice-peer");
      await pause();
      g.joiner.sendJson({ type: "voice-close", call: CALL });
      await note(g.creator, "voice-closed");
      await note(g.joiner, "voice-closed");
      const lines = relay.realtime.lines();
      await tearDown();
      return { seen, lines };
    };
    const awake = await run(false);
    const sleepy = await run(true);
    expect(sleepy).toEqual(awake);
  });

  test("attachments hold the call's SFU ids, never a secret or an SDP, and stay small", async () => {
    const { relay, g } = await game();
    await startCall(g, CALL);
    const facts = attachments(relay).filter((f) => f.voice);
    expect(facts).toHaveLength(2);
    for (const f of facts) {
      const text = JSON.stringify(f);
      expect(text.length).toBeLessThan(2048);
      expect(text).not.toContain(APP_SECRET);
      expect(text).not.toContain(APP_ID);
      expect(text).not.toContain("v=0");
      expect(f.voice).toMatchObject({ call: CALL, sub: expect.any(String), listening: true });
    }
    expect(facts.map((f) => f.voice?.track).sort()).toEqual(["s0", "s1"]);
    expect(facts[0]?.voice?.renewAt).toBe(T0 + 5 * MINUTE);
  });

  test("an attachment written before voice (no `voice` field) is a seat with no call", async () => {
    const { relay, g } = await game();
    for (const host of relay.runtime.rooms.values()) {
      for (const socket of host.sockets) {
        const f = socket.deserializeAttachment() as Facts;
        delete f.voice;
        socket.serializeAttachment(f);
      }
    }
    await relay.hibernate();
    await move(g.creator, g.joiner, "creator", 1, 1);
    g.creator.sendJson({ type: "voice-close", call: CALL });
    expect(await g.creator.json("voice-closed")).toMatchObject({ why: "hangup" });
    expect(await open(g.creator)).toMatchObject({ type: "voice-answer" });
  });
});

test("the health numbers of a call", async () => {
  const { relay, g } = await game();
  g.creator.sendJson({ type: "voice-check", call: CALL });
  await g.creator.json("voice-ready");
  await startCall(g, CALL);
  await relay.advance(3 * MINUTE);
  g.creator.sendJson({ type: "voice-close", call: CALL });
  await g.creator.json("voice-closed");
  await g.joiner.json("voice-closed");
  expect(await counted(relay)).toMatchObject({
    "voice.checks": 1,
    "voice.calls": 1,
    "voice.ended.hangup": 1,
    "voice.listenerMinutes": 6,
  });
});

test("VOICE_PERIOD_START_DAY 15: a voice month runs from the 15th, rolling over at 00:00 UTC that day", async () => {
  await periodStartDay15(setUp({ env: { VOICE_PERIOD_START_DAY: "15" } }));
});

describe("secrets and addresses never leak", () => {
  const s: LeakSettings = {
    appId: "LeakScanAppId4f2c9e7d1b3a",
    secret: "LeakScanSecret8d6b4f2a0c9e7d5b3a1f0e9d8c7b6a5f4e3d2c1b",
    ip: "198.51.100.231",
    statsToken: "leak-scan-stats-token-3e8a",
  };

  test("a whole call and its failures (401, no answer, the connection failing): nowhere in messages, closes, storage, stats, state, attachments, the carry header, thrown errors or API errors", async () => {
    const relay = setUp({
      env: { REALTIME_APP_ID: s.appId, REALTIME_APP_SECRET: s.secret, STATS_TOKEN: s.statsToken },
    });
    // Every attachment written, and the carry header both ways between the Worker and the rooms.
    const written: string[] = [];
    const write = ServerSocket.prototype.serializeAttachment;
    vi.spyOn(ServerSocket.prototype, "serializeAttachment").mockImplementation(function (
      this: ServerSocket,
      value: unknown,
    ) {
      written.push(JSON.stringify(value));
      write.call(this, value);
    });
    const carried: string[] = [];
    const rooms: ObjectNamespace = relay.runtime.env.ROOM;
    relay.runtime.env.ROOM = {
      idFromName: (name) => rooms.idFromName(name),
      get: (id) => ({
        async fetch(input: Request | string, init?: RequestInit) {
          const request = typeof input === "string" ? new Request(input, init) : input;
          carried.push(request.headers.get(CARRY_HEADER) ?? "");
          const response = await rooms.get(id).fetch(request);
          carried.push(response.headers.get(CARRY_HEADER) ?? "");
          return response;
        },
      }),
    };

    const seen = await leakScan(relay, s);
    expect(seen.length).toBeGreaterThan(10);
    expect(written.length).toBeGreaterThan(10);
    expectNoLeak(written.join("\n"), s, "the attachments");
    expect(carried.length).toBeGreaterThan(4);
    expectNoLeak(carried.join("\n"), s, "the carry header");
    expectNoLeak(JSON.stringify(relay.runtime.worker.waiting()), s, "the Worker's waiting counts");
    expect(relay.runtime.uncaught).toEqual([]);

    // The API client's own errors, whatever went wrong (here called directly).
    const rt = { base: TEST_BASE, appId: s.appId, secret: s.secret };
    const errors: unknown[] = [];
    const api = relay.realtime;
    api.secret = "not-the-secret-0123";
    errors.push(await newSession(rt).catch((e: unknown) => e)); // 401
    api.secret = s.secret;
    api.failWith(/sessions\/new/, { throw: true });
    errors.push(await newSession(rt).catch((e: unknown) => e));
    api.fail(/sessions\/new/, 500, {
      errorCode: s.secret,
      errorDescription: `${s.secret} ${s.appId} ${s.ip}`,
    });
    errors.push(await newSession(rt).catch((e: unknown) => e));
    api.failWith(/tracks\/new/, { status: 502, raw: `<html>${s.secret}</html>` });
    errors.push(await publish(rt, "5e55", "v=0", "0", "s0").catch((e: unknown) => e));
    api.failWith(/tracks\/close/, { status: 200, body: { tracks: [{ errorCode: s.appId }] } });
    errors.push(await closeTracks(rt, "5e55", ["0"]).catch((e: unknown) => e));
    expect(errors).toHaveLength(5);
    for (const e of errors) {
      expect(e).toBeInstanceOf(RealtimeError);
      const err = e as RealtimeError;
      expectNoLeak(`${err.message}\n${String(err)}\n${JSON.stringify(err)}\n${err.stack}`, s, "an API error");
    }
  }, 30_000);
});
