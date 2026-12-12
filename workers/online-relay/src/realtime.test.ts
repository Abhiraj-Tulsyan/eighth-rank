/**
 * The Realtime SFU API client (src/realtime.ts) against the fake API
 * (test/fake-realtime.ts): every request's method, path, bearer and body as
 * Cloudflare's schema has them, and errors that never repeat the app's id or
 * secret.
 */

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { APP_ID, APP_SECRET, FakeRealtime, TEST_BASE } from "../test/fake-realtime";
import {
  closeTracks,
  newSession,
  publish,
  RealtimeError,
  renegotiate,
  subscribe,
  TIMEOUT_MS,
} from "./realtime";
import type { Realtime } from "./voice";

const RT: Realtime = { base: TEST_BASE, appId: APP_ID, secret: APP_SECRET };
const OFFER = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:0\r\n";
let api: FakeRealtime;

beforeEach(() => {
  api = new FakeRealtime();
  vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) =>
    api.handle(new Request(input, init)),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Whatever went wrong, the error says neither the app id nor the secret. */
async function failure(promise: Promise<unknown>): Promise<RealtimeError> {
  const error = await promise.then(
    () => {
      throw new Error("expected an error");
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RealtimeError);
  const e = error as RealtimeError;
  for (const text of [e.message, e.call, String(e.code), JSON.stringify(e)]) {
    expect(text).not.toContain(APP_SECRET);
    expect(text).not.toContain(APP_ID);
  }
  return e;
}

describe("the calls", () => {
  test("publish, subscribe, renegotiate and a forced close, as the API's schema has them", async () => {
    const a = await newSession(RT);
    const b = await newSession(RT);
    const answer = await publish(RT, a, OFFER, "0", "s0");
    expect(answer).toMatch(/^v=0/);
    const sub = await subscribe(RT, b, a, "s0");
    expect(sub).toEqual({ offer: expect.stringMatching(/^v=0/), mid: "r1" });
    await renegotiate(RT, b, "v=0\r\nanswer");
    await closeTracks(RT, a, ["0"]);
    await closeTracks(RT, b, [sub.mid]);
    expect(api.requests).toEqual([
      { method: "POST", path: "sessions/new", auth: `Bearer ${APP_SECRET}`, contentType: null, body: null },
      { method: "POST", path: "sessions/new", auth: `Bearer ${APP_SECRET}`, contentType: null, body: null },
      {
        method: "POST",
        path: `sessions/${a}/tracks/new`,
        auth: `Bearer ${APP_SECRET}`,
        contentType: "application/json",
        body: {
          sessionDescription: { type: "offer", sdp: OFFER },
          tracks: [{ location: "local", mid: "0", trackName: "s0" }],
        },
      },
      {
        method: "POST",
        path: `sessions/${b}/tracks/new`,
        auth: `Bearer ${APP_SECRET}`,
        contentType: "application/json",
        body: { tracks: [{ location: "remote", sessionId: a, trackName: "s0" }] },
      },
      {
        method: "PUT",
        path: `sessions/${b}/renegotiate`,
        auth: `Bearer ${APP_SECRET}`,
        contentType: "application/json",
        body: { sessionDescription: { type: "answer", sdp: "v=0\r\nanswer" } },
      },
      {
        method: "PUT",
        path: `sessions/${a}/tracks/close`,
        auth: `Bearer ${APP_SECRET}`,
        contentType: "application/json",
        body: { tracks: [{ mid: "0" }], force: true },
      },
      {
        method: "PUT",
        path: `sessions/${b}/tracks/close`,
        auth: `Bearer ${APP_SECRET}`,
        contentType: "application/json",
        body: { tracks: [{ mid: "r1" }], force: true },
      },
    ]);
    expect(api.openTracks()).toEqual([]);
  });
});

describe("errors", () => {
  test("a refused bearer: 401 unauthorized", async () => {
    const e = await failure(newSession({ ...RT, secret: "wrong-secret-0123" }));
    expect(e).toMatchObject({ call: "POST sessions/new", status: 401, code: "unauthorized" });
    expect(e.message).toBe("POST sessions/new: HTTP 401 unauthorized");
  });

  test("another app: 404 not_found", async () => {
    expect(await failure(newSession({ ...RT, appId: "another-app-0123" }))).toMatchObject({ status: 404 });
  });

  test("a 5xx, an error code in a 200, an error on a track, an answer of the wrong shape", async () => {
    api.fail(/sessions\/new/, 503, { errorCode: "temporarily_unavailable_error" });
    expect(await failure(newSession(RT))).toMatchObject({
      status: 503,
      code: "temporarily_unavailable_error",
    });

    api.fail(/sessions\/new/, 200, { errorCode: "backend_error", errorDescription: APP_SECRET });
    expect(await failure(newSession(RT))).toMatchObject({ status: 200, code: "backend_error" });

    const a = await newSession(RT);
    // Subscribing to a track nobody published: the error is on the track.
    expect(await failure(subscribe(RT, a, a, "s1"))).toMatchObject({
      call: "POST sessions/{id}/tracks/new",
      code: "not_found_track_error",
    });

    api.fail(/sessions\/new/, 200, { notASession: true });
    expect(await failure(newSession(RT))).toMatchObject({ code: "unexpected_answer" });
    api.fail(/tracks\/new/, 200, { sessionDescription: { type: "offer", sdp: "v=0" } });
    expect(await failure(publish(RT, a, OFFER, "0", "s0"))).toMatchObject({ code: "unexpected_answer" });
    api.fail(/tracks\/new/, 200, { sessionDescription: { type: "offer", sdp: "v=0" }, tracks: [{}] });
    expect(await failure(subscribe(RT, a, a, "s0"))).toMatchObject({ code: "unexpected_answer" });
    api.fail(/tracks\/new/, 200, { sessionDescription: { type: "offer", sdp: "v=0" } });
    expect(await failure(subscribe(RT, a, a, "s0"))).toMatchObject({ code: "unexpected_answer" });
  });

  test("an error code that is not a plain word is not repeated; a body that is not JSON", async () => {
    api.fail(/renegotiate/, 500, { errorCode: `leak ${APP_SECRET}` });
    const a = await newSession(RT);
    expect(await failure(renegotiate(RT, a, "v=0"))).toMatchObject({ status: 500, code: null });
    api.fail(/tracks\/close/, 502, "<html>bad gateway</html>");
    expect(await failure(closeTracks(RT, a, ["0"]))).toMatchObject({ status: 502, code: null });
  });

  test("no answer at all (the network failed, or the time ran out)", async () => {
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError(`fetch failed for ${APP_SECRET}`)));
    const e = await failure(newSession(RT));
    expect(e).toMatchObject({ status: 0, code: null, timedOut: false });
    expect(e.message).toBe("POST sessions/new: no answer");
  });

  test("an answer that does not come within 3 s: given up, marked as a timeout (and no timer is left behind)", async () => {
    vi.useFakeTimers();
    try {
      let aborted = false;
      vi.stubGlobal(
        "fetch",
        (_: string, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      );
      const pending = failure(newSession(RT));
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
      expect(aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(aborted).toBe(true);
      const e = await pending;
      expect(TIMEOUT_MS).toBe(3_000);
      expect(e).toMatchObject({ status: 0, timedOut: true });
      expect(e.message).toBe("POST sessions/new: no answer in 3 s");
      // A call that answered clears its timer at once.
      vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) =>
        api.handle(new Request(input, init)),
      );
      await newSession(RT);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
