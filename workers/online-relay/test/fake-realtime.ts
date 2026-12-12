/**
 * A fake of Cloudflare Realtime's SFU API (the calls src/realtime.ts makes),
 * for the relay's tests: no network. The Node model routes the relay's
 * `fetch` here (test/runtime.ts); workerd's outbound requests come here
 * through Miniflare's `outboundService` (test/workerd/harness.ts). It checks
 * the bearer and the app id, keeps sessions and their tracks as the SFU would
 * (publish, subscribe to a published track, renegotiate, close), records every
 * request, and can be told to fail a call. Like Cloudflare ("Serialize
 * mutations that target the same SFU session … 406"), a session takes one
 * offer at a time: a subscription made while the session's last offer still
 * waits for its renegotiation is refused 406.
 */

import { REALTIME_API } from "../src/voice";

/** The API base the tests give the relay (REALTIME_API_BASE). */
export const TEST_BASE = "https://realtime.test/v1";
export const APP_ID = "test-app-id-0123456789abcdef0123";
export const APP_SECRET = "test-app-secret-0123456789abcdef0123456789abcdef0123456789abcdef";

/** Voice on, against this fake (each test's relay gets these unless it says otherwise). */
export const VOICE_ENV = {
  REALTIME_APP_ID: APP_ID,
  REALTIME_APP_SECRET: APP_SECRET,
  // A made-up limit for the tests (2 GB: 166 leases of 12 MB); the real one is only set on Cloudflare.
  VOICE_MONTHLY_LIMIT_GB: "2",
  REALTIME_API_BASE: TEST_BASE,
};

export interface ApiRequest {
  method: string;
  /** After `/apps/{appId}/`, e.g. `sessions/new`, `sessions/<id>/tracks/new`. */
  path: string;
  auth: string | null;
  contentType: string | null;
  // biome-ignore lint/suspicious/noExplicitAny: the bodies are read as they came
  body: any;
}

interface Track {
  mid: string;
  location: "local" | "remote";
  trackName: string;
  closed: boolean;
}

/** An SDP answer or offer as the fake SFU writes it (text only: the relay never reads SDP but the mid). */
const sdp = (kind: string, session: string, mid: string) =>
  `v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=fake ${kind} ${session} ${mid}\r\nt=0 0\r\na=ice-lite\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=mid:${mid}\r\n`;

/**
 * How a request fails: an answer (`status`, a JSON `body`, or `raw` text that
 * is not JSON), no answer until the relay gives up (`hang`), or the connection
 * failing (`throw`). `wait`: a slow answer, given as usual once the test lets
 * it go (or not at all if the relay gave up first).
 */
export type Failure =
  | { status: number; body?: unknown; raw?: string }
  | { hang: true }
  | { throw: true }
  | { wait: Promise<void> };

/** How long a hung request waits at most if the relay never gives up (longer than its 3 s). */
const HANG_MS = 6_000;
/** The longest a held request waits for the test to let it go. */
const HOLD_MAX_MS = 20_000;

export class FakeRealtime {
  readonly requests: ApiRequest[] = [];
  /** Every request's whole address (the app id is in it, as at Cloudflare). */
  readonly urls: string[] = [];
  readonly sessions = new Map<string, Track[]>();
  /** The app this fake is (a test may make it another, with the relay's settings to match). */
  appId = APP_ID;
  secret = APP_SECRET;
  private nextSession = 1;
  private nextMid = 1;
  private failures: { match: RegExp; failure: Failure }[] = [];
  /** Requests to an address that is not the API (each one fails the test). */
  readonly strays: string[] = [];

  /** The next request whose "METHOD path" matches answers `status` with `body` instead. */
  fail(match: RegExp, status = 500, body: unknown = { errorCode: "internal_error" }): void {
    this.failures.push({ match, failure: { status, body } });
  }

  /** The next request whose "METHOD path" matches fails this way instead. */
  failWith(match: RegExp, failure: Failure): void {
    this.failures.push({ match, failure });
  }

  /** Requests held now (see `hold`). */
  holding = 0;

  /**
   * The next request whose "METHOD path" matches is slow: it is answered as
   * usual only when the test calls the returned function (unless the relay
   * gave up on it first).
   */
  hold(match: RegExp): () => void {
    let release: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.failures.push({ match, failure: { wait } });
    return release;
  }

  /** The requests whose "METHOD path" matches. */
  count(match: RegExp): number {
    return this.lines().filter((line) => match.test(line)).length;
  }

  /** The requests as "METHOD path" lines, ids as they are. */
  lines(): string[] {
    return this.requests.map((r) => `${r.method} ${r.path}`);
  }

  /** The open (not closed) tracks of every session. */
  openTracks(): string[] {
    return [...this.sessions.entries()].flatMap(([id, tracks]) =>
      tracks.filter((t) => !t.closed).map((t) => `${id}:${t.mid}`),
    );
  }

  /** Answers one request, as Cloudflare's API would. */
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const base = [TEST_BASE, REALTIME_API].find((b) => request.url.startsWith(`${b}/`));
    if (!base) {
      this.strays.push(`${request.method} ${url.origin}${url.pathname}`);
      return json(502, { error: "not the Realtime API" });
    }
    const rest = request.url.slice(base.length + 1);
    const match = /^apps\/([^/]+)\/(.*)$/.exec(rest);
    const text = await request.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    const path = match?.[2] ?? rest;
    this.urls.push(request.url);
    this.requests.push({
      method: request.method,
      path,
      auth: request.headers.get("Authorization"),
      contentType: request.headers.get("Content-Type"),
      body,
    });
    if (request.headers.get("Authorization") !== `Bearer ${this.secret}`) {
      return json(401, { errorCode: "unauthorized", errorDescription: "bad token" });
    }
    if (match?.[1] !== this.appId) return json(404, { errorCode: "not_found", errorDescription: "no app" });
    const at = this.failures.findIndex((f) => f.match.test(`${request.method} ${path}`));
    const failure = at >= 0 ? this.failures.splice(at, 1)[0]?.failure : undefined;
    if (failure && "hang" in failure) {
      // No answer: until the relay gives up (its abort, which fails the fetch
      // as a real one would), or for longer than it waits.
      const aborted = await new Promise<boolean>((done) => {
        const timer = setTimeout(() => done(false), HANG_MS);
        request.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          done(true);
        });
      });
      if (aborted) throw new DOMException("The operation was aborted.", "AbortError");
      return json(504, { errorCode: "retryable_transient_error" });
    }
    if (failure && "throw" in failure) throw new TypeError("fetch failed: the connection was reset");
    if (failure && "wait" in failure) {
      this.holding += 1;
      const gaveUp = await new Promise<boolean>((done) => {
        const timer = setTimeout(() => done(true), HOLD_MAX_MS);
        failure.wait.then(() => {
          clearTimeout(timer);
          done(false);
        });
        request.signal.addEventListener("abort", () => {
          clearTimeout(timer);
          done(true);
        });
      });
      this.holding -= 1;
      if (gaveUp && request.signal.aborted)
        throw new DOMException("The operation was aborted.", "AbortError");
      if (gaveUp) return json(504, { errorCode: "retryable_transient_error" });
      return this.answer(request.method, path, body as Record<string, unknown> | null);
    }
    if (failure) {
      return failure.raw !== undefined
        ? new Response(failure.raw, { status: failure.status, headers: { "Content-Type": "text/html" } })
        : json(failure.status, failure.body);
    }
    return this.answer(request.method, path, body as Record<string, unknown> | null);
  }

  /** Sessions whose last offer waits for its renegotiation. */
  private readonly waiting = new Set<string>();

  private answer(method: string, path: string, body: Record<string, unknown> | null): Response {
    if (method === "POST" && path === "sessions/new") {
      const id = `5e55${String(this.nextSession++).padStart(28, "0")}`;
      this.sessions.set(id, []);
      return json(201, { sessionId: id });
    }
    const m = /^sessions\/([^/]+)\/(tracks\/new|renegotiate|tracks\/close)$/.exec(path);
    const tracks = m?.[1] ? this.sessions.get(m[1]) : undefined;
    if (!m?.[1] || !tracks) return json(404, { errorCode: "not_found_session_error" });
    const session = m[1];
    const asked = (Array.isArray(body?.tracks) ? body.tracks : []) as Record<string, unknown>[];
    if (method === "POST" && m[2] === "tracks/new") {
      const first = asked[0];
      if (first?.location === "local") {
        const d = body?.sessionDescription as Record<string, unknown> | undefined;
        if (d?.type !== "offer" || typeof d.sdp !== "string")
          return json(400, { errorCode: "invalid_params" });
        const mid = String(first.mid);
        tracks.push({ mid, location: "local", trackName: String(first.trackName), closed: false });
        return json(200, {
          requiresImmediateRenegotiation: false,
          sessionDescription: { type: "answer", sdp: sdp("answer", session, mid) },
          tracks: [{ mid, trackName: first.trackName }],
        });
      }
      if (first?.location === "remote") {
        if (this.waiting.has(session)) return json(406, { errorCode: "session_error" });
        const remote = this.sessions.get(String(first.sessionId));
        const published = remote?.find(
          (t) => t.location === "local" && t.trackName === first.trackName && !t.closed,
        );
        if (!published) {
          return json(200, {
            tracks: [
              { trackName: first.trackName, errorCode: "not_found_track_error", errorDescription: "no" },
            ],
          });
        }
        const mid = `r${this.nextMid++}`;
        tracks.push({ mid, location: "remote", trackName: String(first.trackName), closed: false });
        this.waiting.add(session);
        return json(200, {
          requiresImmediateRenegotiation: true,
          sessionDescription: { type: "offer", sdp: sdp("offer", session, mid) },
          tracks: [{ mid, sessionId: first.sessionId, trackName: first.trackName }],
        });
      }
      return json(400, { errorCode: "invalid_params" });
    }
    if (method === "PUT" && m[2] === "renegotiate") {
      const d = body?.sessionDescription as Record<string, unknown> | undefined;
      if (d?.type !== "answer" || typeof d.sdp !== "string")
        return json(400, { errorCode: "invalid_params" });
      this.waiting.delete(session);
      return json(200, {});
    }
    if (method === "PUT" && m[2] === "tracks/close") {
      if (body?.force !== true) return json(400, { errorCode: "invalid_session_description" });
      for (const t of asked) {
        const track = tracks.find((x) => x.mid === t.mid);
        if (track) track.closed = true;
      }
      return json(200, { tracks: asked.map((t) => ({ mid: t.mid })) });
    }
    return json(404, { errorCode: "not_found" });
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
