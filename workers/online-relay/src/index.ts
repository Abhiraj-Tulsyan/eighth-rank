/**
 * The online-play relay (docs/online-play.md §5; the contract:
 * docs/online-relay-protocol.md). The Worker checks each new connection (path,
 * method, upgrade, per-address limit: /resume and joins to a class already found
 * have their own, protocol version, subprotocol), then hands it to its room's
 * object. All the rest happens in the Room object. Successful session lookups
 * briefly share a rate-limit key by public room number. Only the Room decides
 * who may enter.
 *
 * The address is used only in memory, salted and hashed, as the rate limit's
 * key; it is never stored, logged or forwarded. The connection's country
 * (Cloudflare's 2-letter code) goes to the room, which counts it once per game
 * and forgets it with the socket (docs/online-relay-stats.md).
 *
 * GET /v1/stats answers the daily health numbers to whoever has STATS_TOKEN;
 * to anyone else it is the same 404 as any unknown address.
 */

import { Budget } from "./budget";
import { SESSION_PATH } from "./classroom";
import type { Env } from "./env";
import {
  CLOSE_CODES,
  type ErrorCode,
  MINUTE,
  OLD_VERSION,
  ROOM_PATTERN,
  refusal,
  subprotocolOf,
  VERSION,
} from "./protocol";
import { Room } from "./room";
import { sameSecret } from "./signing";
import {
  add,
  CARRY_HEADER,
  COUNTRY_HEADER,
  closeKey,
  merge,
  readStats,
  type StatKey,
  type Stats,
} from "./stats";

export { Budget, Room };

/** The longest range /v1/stats answers in one request (the rows kept). */
const STATS_MAX_DAYS = 90;
/** The longest bearer token /v1/stats reads (ours: 64 hex characters). */
const STATS_TOKEN_MAX = 256;

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
const notFound = () => answer(404, { error: "not found" });

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The subprotocols the app offered (Sec-WebSocket-Protocol is a comma-separated list). */
function offered(request: Request): string[] {
  return (request.headers.get("Sec-WebSocket-Protocol") ?? "")
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
}

/** The address's key for the Rate Limiting binding: a salted hash, never the address. */
function limitKey(env: Env, request: Request, scope: string): Promise<string> {
  return sha256Hex(`${env.RATE_SALT}\n${scope}\n${request.headers.get("CF-Connecting-IP") ?? ""}`);
}

type Endpoint = "create" | "join" | "resume" | "other";

/** The endpoint a /v<n>/… path names (whatever the version, so an old app is limited the same way). */
function endpointOf(rest: string): Endpoint {
  const name = rest.split("/", 1)[0];
  return name === "create" || name === "join" || name === "resume" ? name : "other";
}

/** A refusal by the per-address limit is counted in all (`closes.4429`) and by endpoint. */
const LIMITED: Record<Endpoint, StatKey> = {
  create: "closes.4429.create",
  join: "closes.4429.join",
  resume: "closes.4429.resume",
  other: "closes.4429.other",
};

/**
 * The per-address limit of new connections: /resume has its own (a reconnect
 * of every game on a network at once must not be refused, multi-game design
 * §5.6, §7); /create, /join and anything else share the other. Without the
 * RESUME_LIMITER binding (a setting forgotten), a resume is checked against
 * RATE_LIMITER under a key of its own, so games in play can still come back,
 * and `missing` is told so it is counted.
 */
async function withinLimit(
  env: Env,
  request: Request,
  endpoint: Endpoint,
  missing: () => void,
): Promise<boolean> {
  let limiter = endpoint === "resume" ? env.RESUME_LIMITER : env.RATE_LIMITER;
  if (!limiter) {
    missing();
    limiter = env.RATE_LIMITER;
  }
  const scope = endpoint === "resume" ? "resume" : "connect";
  return (await limiter.limit({ key: await limitKey(env, request, scope) })).success;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** GET /v1/stats?from=YYYY-MM-DD&to=YYYY-MM-DD with `Authorization: Bearer <STATS_TOKEN>`. */
async function stats(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" || !env.STATS_TOKEN || !env.RATE_SALT) return notFound();
  if (!(await env.RATE_LIMITER.limit({ key: await limitKey(env, request, "stats") })).success)
    return notFound();
  const token = /^Bearer (.+)$/.exec(request.headers.get("Authorization") ?? "")?.[1] ?? "";
  // A token longer than any we make is refused before it is hashed.
  if (token.length > STATS_TOKEN_MAX || !(await sameSecret(token, env.STATS_TOKEN))) return notFound();
  const from = url.searchParams.get("from") ?? "";
  const to = url.searchParams.get("to") ?? "";
  const span = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (!DAY.test(from) || !DAY.test(to) || !(span >= 0 && span < STATS_MAX_DAYS)) {
    return answer(400, { error: `from and to: YYYY-MM-DD, from <= to, at most ${STATS_MAX_DAYS} days` });
  }
  const budget = env.BUDGET.get(env.BUDGET.idFromName("budget"));
  const days = await budget.fetch(`https://budget/days?from=${from}&to=${to}`);
  return answer(days.status, await days.json(), { "Cache-Control": "no-store" });
}

/**
 * The Worker. Counts of what it refuses itself (an old version, too many
 * connections) wait in memory and go to the next room it hands a connection to,
 * which reports them with its own; they are lost if Cloudflare recycles the
 * Worker first, so they are approximate.
 */
export function createRelay() {
  let waiting: Stats = {};
  // A cold Worker charges the first lookup to a separate per-address allowance.
  // Once a session is found, joins use that room's allowance (SESSION_LIMITER). Never cache misses,
  // addresses or secrets. The Room enforces its own total across all Workers.
  const recentSessions = new Map<string, number>();

  /** A refusal of the Worker's own: counted by its close code and by what it was. */
  const refuse = (code: ErrorCode, protocol: string | undefined, also: StatKey) => {
    add(waiting, closeKey(CLOSE_CODES[code]));
    add(waiting, also);
    return refusal(code, {}, protocol);
  };

  // Students often arrive together. Share only the signal that a first lookup
  // finished, never its socket, response or authorization. Each student still
  // pays for a lookup on a miss and the Room still checks every join.
  const checking = new Map<string, Promise<void>>();
  async function joinSession(request: Request, env: Env, room: string, protocol: string) {
    const first = checking.get(room);
    if (first) {
      // Another request can disappear on disconnect. Fall back to a limited
      // lookup if it never signals, even if its Worker context was cancelled.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        first,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1000);
        }),
      ]);
      clearTimeout(timer);
      if (checking.get(room) === first) checking.delete(room);
    }
    const known = (recentSessions.get(room) ?? 0) > Date.now();
    let done: (() => void) | undefined;
    let signal: Promise<void> | undefined;
    if (!known && !first && checking.size < 1024) {
      signal = new Promise<void>((resolve) => {
        done = resolve;
      });
      checking.set(room, signal);
    }
    try {
      // A found class's joins have a limit of their own, so a full class on one
      // Wi-Fi can use all of its room's join attempts; a lookup keeps the shared
      // one. Without the SESSION_LIMITER binding: the shared one, same key, counted.
      let limiter = env.RATE_LIMITER;
      if (known && env.SESSION_LIMITER) limiter = env.SESSION_LIMITER;
      else if (known) add(waiting, "errors.noSessionLimiter");
      const key = await limitKey(env, request, known ? `session:${room}` : "session-lookup");
      if (!(await limiter.limit({ key })).success) return refuse("rate-limited", protocol, LIMITED.join);
      const response = await env.ROOM.get(env.ROOM.idFromName(`session:${room}`)).fetch(request);
      if (response.status === 404) {
        recentSessions.delete(room);
        return refusal("not-found", {}, protocol);
      }
      if (response.status === 101) {
        recentSessions.delete(room);
        if (recentSessions.size >= 1024) {
          const oldest = recentSessions.keys().next().value;
          if (oldest) recentSessions.delete(oldest);
        }
        recentSessions.set(room, Date.now() + MINUTE);
      }
      return response;
    } finally {
      if (done) {
        if (checking.get(room) === signal) checking.delete(room);
        done();
      }
    }
  }

  async function connect(request: Request, env: Env, url: URL): Promise<Response> {
    const path = /^\/v(\d{1,6})\/(.*)$/.exec(url.pathname);
    if (!path) return notFound();
    const rest = path[2] ?? "";
    if (request.method !== "GET") return answer(405, { error: "method not allowed" }, { Allow: "GET" });
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return answer(426, { error: "expected a WebSocket" }, { Upgrade: "websocket" });
    }
    const protocols = offered(request);
    const version = Number(path[1]);
    const wanted = subprotocolOf(version);
    // An app of another version reads the close code if we answer with a subprotocol it offered.
    const ours = protocols.includes(wanted) ? wanted : protocols.find((p) => /^eighth-rank\.\d+$/.test(p));

    if (!env.RATE_SALT) return refuse("not-configured", ours, "errors.notConfigured");
    const endpoint = endpointOf(rest);
    const session = SESSION_PATH.exec(url.pathname);
    // SESSION_PATH matches protocol 2 only. Other requests, including a
    // malformed session join, take the ordinary connection path.
    if (
      session?.[1] === "join" &&
      session[2] &&
      ROOM_PATTERN.test(session[2]) &&
      protocols.includes(wanted) &&
      env.RELAY_SECRET
    )
      return joinSession(request, env, session[2], wanted);
    const allowed = await withinLimit(env, request, endpoint, () => add(waiting, "errors.noResumeLimiter"));
    if (!allowed) return refuse("rate-limited", ours, LIMITED[endpoint]);
    // Protocol 2 only: any other version, protocol 1 (0.6.0) too, gets the version
    // refusal, which 0.6.0 shows as "Update to play online".
    if (String(version) !== path[1] || version !== VERSION) {
      if (path[1] === String(OLD_VERSION)) add(waiting, "versions.old");
      return refuse("version", ours, "versions.refused");
    }
    if (!protocols.includes(wanted)) {
      return answer(400, { error: `expected the subprotocol ${wanted}` });
    }
    const target = session ?? /^(create|join|resume)\/([^/]+)$/.exec(rest);
    if (!target?.[2] || !ROOM_PATTERN.test(target[2])) return notFound();
    if (!env.RELAY_SECRET) return refuse("not-configured", wanted, "errors.notConfigured");
    if (session) return env.ROOM.get(env.ROOM.idFromName(`session:${target[2]}`)).fetch(request);

    // The room gets the connection, its country, and the counts waiting here.
    const headers = new Headers(request.headers);
    const country = (request as Request & { cf?: { country?: unknown } }).cf?.country;
    headers.set(COUNTRY_HEADER, typeof country === "string" ? country : "");
    headers.set(CARRY_HEADER, JSON.stringify(waiting));
    const handedOn = waiting;
    waiting = {};
    let response: Response;
    try {
      response = await env.ROOM.get(env.ROOM.idFromName(target[2])).fetch(new Request(request, { headers }));
    } catch (error) {
      merge(waiting, handedOn); // the room never got them
      throw error;
    }
    // Counts the room had no socket to keep come back here, and do not go on to the app.
    const back = response.headers.get(CARRY_HEADER);
    if (back === null) return response;
    try {
      merge(waiting, readStats(JSON.parse(back)));
    } catch {
      // Not JSON: dropped.
    }
    const clean = new Headers(response.headers);
    clean.delete(CARRY_HEADER);
    return new Response(response.body, {
      status: response.status,
      headers: clean,
      webSocket: response.webSocket,
    });
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        const url = new URL(request.url);
        if (url.pathname === "/v1/stats") return await stats(request, env, url);
        return await connect(request, env, url);
      } catch {
        add(waiting, "errors.exception.worker");
        return answer(500, { error: "the relay failed" });
      }
    },
    /** The counts waiting in this Worker to be handed on (for the tests). */
    waiting: (): Stats => ({ ...waiting }),
  };
}

export default createRelay();
