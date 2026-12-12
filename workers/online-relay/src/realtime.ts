/**
 * The Cloudflare Realtime SFU API, the few calls the relay makes for voice
 * (https://developers.cloudflare.com/realtime/sfu/api/; schema 2024-05-21):
 *
 *   POST {base}/apps/{appId}/sessions/new
 *   POST {base}/apps/{appId}/sessions/{session}/tracks/new   (publish: local; subscribe: remote)
 *   PUT  {base}/apps/{appId}/sessions/{session}/renegotiate
 *   PUT  {base}/apps/{appId}/sessions/{session}/tracks/close (force: true, no SDP)
 *
 * A seat whose voice connection was lost gets a new session (`voice-replace`,
 * room.ts), never the old one again: Cloudflare keeps a session and its
 * tracks for a 30-second reuse window after it loses WebRTC connectivity and
 * advises "Replace failed or closed connections immediately, or reconnect
 * with a new session after the window"; a track that receives no media for
 * 30 seconds is garbage-collected (docs/voice-channel-plan.md §2.3, S7). The
 * old session's tracks are closed with force at once, so nothing is sent to
 * an address that is gone (that egress would count), and a muted app keeps
 * its track alive with Opus DTX updates (about every 400 ms).
 *
 * Signed in with `Authorization: Bearer <app secret>`. A non-2xx answer, or a
 * body with an `errorCode` (at the top or on a track), is an error. The app id
 * and secret never appear in an error's text: an error says which call failed,
 * the HTTP status and Cloudflare's error code, nothing else. Every call gives
 * up after `TIMEOUT_MS` (the room makes these calls on its side lane, so a slow
 * answer delays only other voice requests, never a game's frames).
 */

import type { Realtime } from "./voice";

export const TIMEOUT_MS = 3_000;

export class RealtimeError extends Error {
  constructor(
    /** Which call, with ids replaced: "POST sessions/{id}/tracks/new". */
    readonly call: string,
    /** The HTTP status, or 0 if no answer came. */
    readonly status: number,
    /** Cloudflare's error code, if it gave one (letters and `_` only). */
    readonly code: string | null,
    /** No answer came within `TIMEOUT_MS`. */
    readonly timedOut = false,
  ) {
    const said = timedOut
      ? `no answer in ${TIMEOUT_MS / 1000} s`
      : status === 0
        ? "no answer"
        : `HTTP ${status}`;
    super(`${call}: ${said}${code ? ` ${code}` : ""}`);
  }
}

type Body = Record<string, unknown>;

/** An `errorCode` that looks like one of Cloudflare's (a word), or null; anything else is not repeated. */
function errorCode(value: unknown): string | null {
  return typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value : null;
}

async function call(rt: Realtime, method: "POST" | "PUT", path: string, label: string, body?: Body) {
  const name = `${method} ${label}`;
  // A timer of our own, cleared as soon as the answer is read: a pending one would keep the room awake.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  let response: Response;
  let json: unknown = null;
  try {
    try {
      response = await fetch(`${rt.base}/apps/${rt.appId}/${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${rt.secret}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: abort.signal,
      });
    } catch {
      throw new RealtimeError(name, 0, null, abort.signal.aborted);
    }
    try {
      json = await response.json();
    } catch {
      // Not JSON: an error below if the status says so, else an empty answer.
    }
  } finally {
    clearTimeout(timer);
  }
  const answer = (typeof json === "object" && json !== null && !Array.isArray(json) ? json : {}) as Body;
  const tracks = Array.isArray(answer.tracks) ? (answer.tracks as unknown[]) : [];
  const trackError = tracks
    .map((t) => (typeof t === "object" && t !== null ? (t as Body).errorCode : undefined))
    .find((code) => code !== undefined);
  if (!response.ok || answer.errorCode !== undefined || trackError !== undefined) {
    throw new RealtimeError(name, response.status, errorCode(answer.errorCode ?? trackError));
  }
  return answer;
}

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** A session description of this type in an answer, or an error. */
function description(answer: Body, type: "answer" | "offer", name: string): string {
  const d = (answer.sessionDescription ?? {}) as Body;
  const sdp = text(d.sdp);
  if (d.type !== type || !sdp) throw new RealtimeError(name, 200, "unexpected_answer");
  return sdp;
}

/** A new session (its id). */
export async function newSession(rt: Realtime): Promise<string> {
  const answer = await call(rt, "POST", "sessions/new", "sessions/new");
  const id = text(answer.sessionId);
  if (!id) throw new RealtimeError("POST sessions/new", 200, "unexpected_answer");
  return id;
}

/** Publishes the app's track `mid` (from its offer) as `trackName`: the SFU's answer. */
export async function publish(
  rt: Realtime,
  session: string,
  offer: string,
  mid: string,
  trackName: string,
): Promise<string> {
  const answer = await call(rt, "POST", `sessions/${session}/tracks/new`, "sessions/{id}/tracks/new", {
    sessionDescription: { type: "offer", sdp: offer },
    tracks: [{ location: "local", mid, trackName }],
  });
  return description(answer, "answer", "POST sessions/{id}/tracks/new");
}

/** Subscribes `session` to `trackName` of `remote`: the SFU's offer, and the mid it gave the track. */
export async function subscribe(
  rt: Realtime,
  session: string,
  remote: string,
  trackName: string,
): Promise<{ offer: string; mid: string }> {
  const name = "POST sessions/{id}/tracks/new";
  const answer = await call(rt, "POST", `sessions/${session}/tracks/new`, "sessions/{id}/tracks/new", {
    tracks: [{ location: "remote", sessionId: remote, trackName }],
  });
  const offer = description(answer, "offer", name);
  const track = (Array.isArray(answer.tracks) ? answer.tracks[0] : null) as Body | null;
  const mid = text(track?.mid);
  if (!mid) throw new RealtimeError(name, 200, "unexpected_answer");
  return { offer, mid };
}

/** The app's answer to the SFU's offer. */
export async function renegotiate(rt: Realtime, session: string, answer: string): Promise<void> {
  await call(rt, "PUT", `sessions/${session}/renegotiate`, "sessions/{id}/renegotiate", {
    sessionDescription: { type: "answer", sdp: answer },
  });
}

/** Closes these tracks of `session` at once, with no SDP exchange (`force: true`). */
export async function closeTracks(rt: Realtime, session: string, mids: string[]): Promise<void> {
  await call(rt, "PUT", `sessions/${session}/tracks/close`, "sessions/{id}/tracks/close", {
    tracks: mids.map((mid) => ({ mid })),
    force: true,
  });
}
