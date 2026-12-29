/**
 * The Room object (design §5; docs/online-relay-protocol.md §5): one per room,
 * at most two seats, creator and joiner.
 *
 * It keeps nothing in storage and sets no alarms, so it can hibernate between
 * events. Everything it knows about a connection lives in that WebSocket's
 * attachment (`Facts`), and the room's state is read back from the attachments
 * at every event: a Room built again after hibernation, or a second instance,
 * sees the same room. What the apps carry (tickets, receipts) rebuilds the rest
 * after Cloudflare restarts the object. Every rule with a time limit is checked
 * when an event arrives.
 *
 * Events are handled one at a time, in the order they arrive (`queue`).
 * Nothing an event does there waits on the network once a game runs: a frame
 * is stamped with the time it arrived and forwarded at once. What waits on the
 * Budget object or on Cloudflare's Realtime API (the 30-minute report, a call's
 * lease, every voice request, a call that ends when a seat leaves, a seat's
 * part of a call after a resume) runs on a second lane (`side`), also one at a
 * time and in order, so a slow answer never delays a move (a delay would be
 * charged to the mover's clock). Every such call gives up after 3 seconds.
 * While the room is awake, `known` holds the same facts as the attachments
 * (every change is written through at once), so that both lanes work on one
 * copy.
 *
 * Voice calls (docs/online-relay-protocol.md §11): a seat's part of a call (its
 * SFU session and tracks) is in its attachment too; the room asks Cloudflare's
 * Realtime API to publish, subscribe and close, and the Budget object for the
 * call's lease of the monthly voice budget. A call ends when either seat hangs
 * up or leaves the room; a seat whose connection is only lost keeps its part
 * (the media does not go through the relay), and gets it back when it
 * resumes: from the old connection if that is still here, else from the
 * Budget's ledger. A seat whose voice connection was lost replaces its
 * session (`voice-replace`).
 *
 * Health numbers (src/stats.ts): an event's counts (`tallies`) go, at its end,
 * into the attachment of a socket that stays, and from there into the next
 * report to the budget (at the start, every 30 minutes, when the last socket
 * leaves). With no socket to keep them, a refused connection's counts go back
 * to the Worker in a response header. A restart of the object loses only what
 * was not reported yet.
 */

import { Classroom, SESSION_PATH } from "./classroom";
import type { Env, RelaySocket, RoomState } from "./env";
import {
  attemptOf,
  BUCKET_SIZE,
  type Bytes,
  CLOSE_CODES,
  CLOSE_DONE,
  CODE_LIFE_MS,
  concat,
  type ErrorCode,
  fromBase64url,
  HEADER_SIZE,
  handshakeAttempt,
  isVoiceType,
  JOIN_ATTEMPTS,
  JOIN_STALE_MS,
  KIND_HANDSHAKE,
  KIND_SEALED,
  MAX_DROPPED,
  message,
  OLD_VERSION,
  OPEN,
  otherRole,
  REPORT_EVERY_MS,
  RESTART_LEAD_MS,
  RESUME_WITHIN_MS,
  ROOM_LIFE_MS,
  ROOM_PATTERN,
  type Role,
  readControl,
  readSealed,
  refillBucket,
  refusal,
  roleIndex,
  SEAT_WAIT_MS,
  SUBPROTOCOL,
  sayError,
  subprotocolOf,
  toBase64url,
  tryClose,
  trySend,
  VERSION,
} from "./protocol";
import { closeTracks, newSession, publish, RealtimeError, renegotiate, subscribe } from "./realtime";
import { readFloor, readReceipt, readTicket, signReceipt, signTicket, type Ticket } from "./signing";
import {
  add,
  CARRY_HEADER,
  COUNTRY_HEADER,
  type Countries,
  closeKey,
  countryOf,
  durationKey,
  merge,
  readStats,
  reconnectKey,
  type StatKey,
  type Stats,
} from "./stats";
import {
  audioMid,
  CALL_PATTERN,
  RENEW_BEFORE_MS,
  RENEW_RETRY_MS,
  readVoiceSettings,
  sdpOf,
  trackOf,
  type VoiceSettings,
} from "./voice";

/**
 * pending: a /resume socket that has not sent its ticket yet;
 * waiting: the creator, no join in progress; joining: creator or joiner during a join;
 * seat: a player of the started game.
 */
type Kind = "pending" | "waiting" | "joining" | "seat";

/** What the room knows about one connection: its WebSocket attachment (well under 16 KB). */
export interface Facts {
  v: 1;
  room: string;
  kind: Kind;
  role: Role | null;
  /** When the socket was accepted. */
  opened: number;
  /** The waiting session: the creator's code ticket's `issued` (0 if unknown). */
  created: number;
  /** The join attempt that is (or became) the game: the joiner's code ticket's `issued` (0 if unknown). */
  joined: number;
  /**
   * The seat session (0 before the start): the seat tickets' `issued`, which is
   * the join attempt that became the game (its `joined`), so the joiner's code
   * ticket names the game exactly, even in a room rebuilt after a restart.
   */
  started: number;
  /** The creator: join attempts used on this code (the last is the current one). The joiner: its attempt. */
  attempts: number;
  /** Messages dropped in a row for going over the rate. */
  dropped: number;
  /** Rate bucket: tokens left, and when it was last filled. */
  tokens: number;
  filled: number;
  /** The last stamp this room gave, so stamps keep rising after the room wakes up. */
  last: number;
  /** The highest game number seen in the room (rematches). */
  game: number;
  /** How many times the game's seats came back after a lost connection. */
  resumes: number;
  /** The connection's country (Cloudflare's 2-letter code, XX if unknown): counted at the start only. */
  country: string;
  /** Requests this socket caused that the budget has not been told of. */
  connections: number;
  messages: number;
  /** Health numbers not reported yet. */
  stats: Stats;
  /** A seat: when the room last reported to the budget. */
  reported: number;
  /** The relay has closed or dropped it: it no longer counts. */
  gone: boolean;
  /** A seat in a voice call: its part of it (absent in attachments written before voice). */
  voice?: VoiceSeat | null;
}

/** A seat's part of a voice call (§11): its SFU session, its published track, its subscription. */
export interface VoiceSeat {
  /** The call's tag (22 base64url characters the apps derive; the relay never sees the call itself). */
  call: string;
  session: string;
  /** The mid of the track this seat publishes, and its name (`s0` creator, `s1` joiner). */
  mid: string;
  track: string;
  /** The mid of this seat's subscription to the friend's track (null until both published). */
  sub: string | null;
  /** The seat answered the SFU's offer: it hears the friend. */
  listening: boolean;
  /**
   * The friend replaced its track while this seat's offer was still waiting
   * for its answer: once that answer came, the subscription is made again
   * (one renegotiation at a time per session).
   */
  resub?: boolean;
  /** When the call's lease must be renewed (at the next message from either seat). */
  renewAt: number;
}

/** Why a call ended (`voice-closed`'s `why`). */
type EndWhy = "hangup" | "left" | "max-length" | "expired" | "replaced" | "error";
const END_KEYS: Record<EndWhy, StatKey | null> = {
  hangup: "voice.ended.hangup",
  left: "voice.ended.left",
  "max-length": "voice.ended.maxLength",
  // The Budget's alarm counts the leases it ends; a room that learns of it later adds nothing.
  expired: null,
  replaced: "voice.ended.replaced",
  error: "voice.ended.error",
};

interface Socket {
  ws: RelaySocket;
  f: Facts;
}

/** The room as the attachments describe it. */
interface View {
  creator?: Socket;
  joiner?: Socket;
  pending: Socket[];
}

/** How a socket left: the close code, and whether the relay closed it. */
interface How {
  code: number;
  byRelay: boolean;
}

type Control = ({ type: string } & Record<string, unknown>) | null;

/** How long the room waits for the Budget object before it goes on without its answer. */
export const BUDGET_TIMEOUT_MS = 3_000;

/** The Budget object did not answer in time. */
class BudgetTimeout extends Error {}

/** What the Budget object answers (src/budget.ts). */
interface BudgetAnswer {
  ok: boolean;
  reason?: string;
  opensAt?: number;
  leaseEnd?: number;
  /** `voice/seat`: the seat's part of the room's call. */
  call?: string;
  session?: string;
  mids?: string[];
}

function readFacts(ws: RelaySocket): Facts | null {
  const value = ws.deserializeAttachment() as Partial<Facts> | null;
  return value && value.v === 1 && typeof value.room === "string" ? (value as Facts) : null;
}

const seatOf = (view: View, role: Role) => (role === "creator" ? view.creator : view.joiner);

/** The addresses the Worker hands on: /v<version>/create|join|resume/<room>. */
const CONNECT_PATH = /^\/v(\d{1,6})\/(create|join|resume)\/([^/]+)$/;

/** What is wrong with a binary frame the room did not accept. */
function frameProblem(bytes: Bytes, role: Role | null, kind: number): StatKey {
  if (bytes.byteLength < HEADER_SIZE) return "frames.rejected.size";
  if (bytes[0] !== VERSION) return "frames.rejected.version";
  const attemptByte = bytes[3] ?? 0;
  const byte3 = kind === KIND_SEALED ? attemptByte === 0 : attemptByte >= 1 && attemptByte <= JOIN_ATTEMPTS;
  if (bytes[1] !== kind || !byte3) return "frames.rejected.kind";
  if (role === null || bytes[2] !== roleIndex(role)) return "frames.rejected.sender";
  return "frames.rejected.size";
}

export class Room {
  private readonly classroom: Classroom;
  /** The last stamp (or session time) given, in memory; also in every attachment saved. */
  private last = 0;
  private queue: Promise<unknown> = Promise.resolve();
  /** The attachments as read or written during this life of the object. */
  private readonly known = new WeakMap<RelaySocket, Facts>();
  /** This event's counts, until they find a socket to stay in (or a report). */
  private tallies: Stats = {};
  /** The side lane: work that waits on the Budget object or Cloudflare's API, one at a time, in order. */
  private side: Promise<void> = Promise.resolve();
  /** The side work the event being handled started (its handler ends after it). */
  private started: Promise<void>[] = [];
  /** A call's lease renewal is on its way (one at a time). */
  private renewing = false;

  constructor(
    private readonly ctx: RoomState,
    private readonly env: Env,
  ) {
    // A text "ping" is answered by the runtime itself, without waking the room (§8).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.classroom = new Classroom(
      ctx,
      (body) => this.budget("start", body),
      (body) => this.later("budget", () => this.report(body)),
    );
    for (const ws of ctx.getWebSockets()) this.last = Math.max(this.last, readFacts(ws)?.last ?? 0);
  }

  // ------------------------------------------------------------ the runtime's entry points

  fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const session = SESSION_PATH.exec(url.pathname);
    if (session)
      return this.run(
        () => this.classroom.connect(session[1] === "create", url.searchParams.get("students")),
        () => refusal("relay-error", {}, SUBPROTOCOL),
      );
    return this.run(
      async () => this.carryOut(await this.connect(request)),
      () => {
        this.count("errors.exception.connect");
        this.count(closeKey(CLOSE_CODES["relay-error"]));
        return this.carryOut(refusal("relay-error", {}, SUBPROTOCOL));
      },
    );
  }

  webSocketMessage(ws: RelaySocket, data: string | ArrayBuffer): Promise<void> {
    if (this.classroom.owns(ws))
      return this.run(
        () => this.classroom.receive(ws, data),
        () => this.classroom.close(ws, "relay-error"),
      );
    // The runtime's clock is the time of the last I/O: here, the message's arrival.
    const arrived = Date.now();
    return this.run(
      async () => {
        await this.receive(ws, data, arrived);
        this.flush();
      },
      async () => {
        this.count("errors.exception.message");
        const s = this.socket(ws);
        if (s) await this.close([{ s, code: "relay-error" }]);
        else sayError(ws, "relay-error");
        this.flush();
      },
    );
  }

  webSocketClose(ws: RelaySocket, code: number, _reason: string, _wasClean: boolean): Promise<void> {
    if (this.classroom.owns(ws))
      return this.run(
        () => this.classroom.close(ws),
        () => this.failedClose(),
      );
    return this.run(
      async () => {
        await this.closed(ws, code);
        this.flush();
      },
      () => this.failedClose(),
    );
  }

  webSocketError(ws: RelaySocket, _error: unknown): Promise<void> {
    if (this.classroom.owns(ws))
      return this.run(
        () => this.classroom.close(ws, "relay-error"),
        () => this.failedClose(),
      );
    return this.run(
      async () => {
        await this.closed(ws, 1006);
        this.flush();
      },
      () => this.failedClose(),
    );
  }

  /** A close the room failed to handle: nothing more can be done for it but count it. */
  private failedClose(): void {
    this.count("errors.exception.close");
    this.flush();
  }

  /**
   * Runs `task` after the events before it; on an unexpected error, `failed`
   * instead. The next event waits only for `task`; the handler itself ends
   * when the side work `task` started has ended too.
   */
  private run<T>(task: () => Promise<T>, failed: () => T | Promise<T>): Promise<T> {
    const side: Promise<void>[] = [];
    const result = this.queue
      .then(() => {
        this.started = side;
        return task();
      })
      .catch(async () => {
        try {
          return await failed();
        } catch {
          return undefined as T; // nothing more can be done for this event
        }
      });
    this.queue = result.catch(() => undefined);
    return result.then(async (value) => {
      await Promise.all(side);
      return value;
    });
  }

  /**
   * Runs `task` on the side lane, after the side work before it, without
   * holding up the room's events. Never throws: an unexpected error is counted
   * by what the task was (`voice`: a voice request or a call's end; `budget`: a
   * report or a renewal). At its end, the seats' parts of a call and the counts
   * go into attachments (the object may hibernate next).
   */
  private later(kind: "voice" | "budget", task: () => Promise<void>): void {
    const done = this.side.then(async () => {
      try {
        await task();
      } catch {
        this.count(kind === "voice" ? "errors.exception.voice" : "errors.exception.budget");
      }
      try {
        for (const m of this.members()) if (m.f.voice) this.save(m);
        this.flush();
      } catch {
        // Nothing more can be done for this task.
      }
    });
    this.side = done;
    this.started.push(done);
  }

  // ------------------------------------------------------------ reading and writing the room

  private save(s: Socket): void {
    s.f.last = this.last;
    this.known.set(s.ws, s.f);
    s.ws.serializeAttachment(s.f);
  }

  private socket(ws: RelaySocket): Socket | null {
    const f = this.known.get(ws) ?? readFacts(ws);
    if (f) this.known.set(ws, f);
    return f ? { ws, f } : null;
  }

  private view(): View {
    const view: View = { pending: [] };
    for (const ws of this.ctx.getWebSockets()) {
      const s = this.socket(ws);
      if (!s || s.f.gone || ws.readyState !== OPEN) continue;
      if (s.f.kind === "pending" || s.f.role === null) view.pending.push(s);
      else if (s.f.role === "creator") view.creator = s;
      else view.joiner = s;
    }
    return view;
  }

  /** A time for a stamp or a session: `at` (now), but always above the last one this room gave. */
  private tick(at = Date.now()): number {
    this.last = Math.max(at, this.last + 1);
    return this.last;
  }

  private secrets(): string[] {
    return [this.env.RELAY_SECRET, this.env.RELAY_SECRET_OLD].filter((s): s is string => !!s);
  }

  private secret(): string {
    const secret = this.env.RELAY_SECRET;
    if (!secret) throw new Error("RELAY_SECRET is not set");
    return secret;
  }

  private facts(room: string, kind: Kind, role: Role | null, now: number, country: string): Facts {
    return {
      v: 1,
      room,
      kind,
      role,
      opened: now,
      created: 0,
      joined: 0,
      started: 0,
      attempts: 0,
      dropped: 0,
      tokens: BUCKET_SIZE,
      filled: now,
      last: this.last,
      game: 0,
      resumes: 0,
      country,
      connections: 1,
      messages: 0,
      stats: {},
      reported: now,
      gone: false,
      voice: null,
    };
  }

  private accept(f: Facts): { response: Response; s: Socket } {
    const pair = new WebSocketPair();
    const s = { ws: pair[1], f };
    this.ctx.acceptWebSocket(s.ws);
    this.save(s);
    return {
      s,
      response: new Response(null, {
        status: 101,
        webSocket: pair[0],
        headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL },
      }),
    };
  }

  /** A refusal of a new connection; its request is counted on a socket that stays, if any. */
  private refuse(code: ErrorCode, extra: Record<string, unknown> = {}, protocol = SUBPROTOCOL): Response {
    this.count(closeKey(CLOSE_CODES[code]));
    const keeper = this.keeper();
    if (keeper) {
      keeper.f.connections += 1;
      this.save(keeper);
    }
    return refusal(code, extra, protocol);
  }

  /**
   * The room's sockets that have not left yet, open or not: a socket the app
   * closed a moment ago is still here until the room handles its close event.
   */
  private members(): Socket[] {
    return this.ctx
      .getWebSockets()
      .map((ws) => this.socket(ws))
      .filter((s): s is Socket => !!s && !s.f.gone);
  }

  /**
   * A socket of `role` whose connection has closed while its close event has
   * not reached the room yet: the runtime marks a socket closed as the
   * connection drops, and tells the room after the events already on their
   * way. A resume handled in that moment takes its place as it would take an
   * open one's (4001): the room still holds it. Otherwise its close, handled
   * next, would tell the friend "away" although the seat is back, or start a
   * code's join attempts again (field research, docs/online-testing.md §8).
   */
  private closing(role: Role, also: (m: Socket) => boolean): Socket | undefined {
    return this.members().find((m) => m.ws.readyState !== OPEN && m.f.role === role && also(m));
  }

  /** A socket of the room that has not left (to carry counts), if any; its own leaving reports them. */
  private keeper(except: Socket[] = []): Socket | undefined {
    return this.members().find((s) => !except.some((e) => e.ws === s.ws));
  }

  private send(s: Socket | undefined, type: string, fields: Record<string, unknown> = {}): void {
    // Never a time below a stamp given: this machine's clock can be behind the last one's (#77).
    if (s) trySend(s.ws, message(type, { ...fields, now: Math.max(Date.now(), this.last) }));
  }

  // ------------------------------------------------------------ health numbers

  private count(key: StatKey, n = 1): void {
    add(this.tallies, key, n);
  }

  /** Moves `from`'s unreported counts onto `into`. */
  private absorb(into: Socket, from: Facts): void {
    into.f.connections += from.connections;
    into.f.messages += from.messages;
    merge(into.f.stats, from.stats);
    from.connections = 0;
    from.messages = 0;
    from.stats = {};
  }

  /** At the end of an event: its counts go into a socket that stays. */
  private flush(): void {
    if (Object.keys(this.tallies).length === 0) return;
    const keeper = this.keeper();
    if (!keeper) return; // kept in memory: the next report, or the carry header, takes them
    merge(keeper.f.stats, this.tallies);
    this.tallies = {};
    this.save(keeper);
  }

  /** A new connection's answer: counts with no socket to stay in go back to the Worker. */
  private carryOut(response: Response): Response {
    this.flush();
    if (Object.keys(this.tallies).length > 0) {
      response.headers.set(CARRY_HEADER, JSON.stringify(this.tallies));
      this.tallies = {};
    }
    return response;
  }

  // ------------------------------------------------------------ closing

  /**
   * Closes these sockets (with an `error` first, or 1000 `done`), then does
   * what their leaving means for the room, once for all of them.
   */
  private async close(list: { s: Socket | null | undefined; code: ErrorCode | "done"; extra?: object }[]) {
    const leaving: [Socket, How][] = [];
    for (const { s, code, extra } of list) {
      if (!s || s.f.gone) continue;
      s.f.gone = true;
      this.save(s);
      const number = code === "done" ? CLOSE_DONE : CLOSE_CODES[code];
      leaving.push([s, { code: number, byRelay: true }]);
      this.count(closeKey(number));
      if (code === "done") tryClose(s.ws, CLOSE_DONE, "done");
      else sayError(s.ws, code, { ...extra });
    }
    await this.left(leaving);
  }

  /** A socket closed by the app or the network. */
  private async closed(ws: RelaySocket, code: number): Promise<void> {
    const s = this.socket(ws);
    tryClose(ws, CLOSE_DONE, "done"); // completes the closing handshake if the runtime has not
    if (!s || s.f.gone) return;
    s.f.gone = true;
    this.save(s);
    this.count(closeKey(code));
    await this.left([[s, { code, byRelay: false }]]);
  }

  /** What the room does when these sockets have left (they are already marked gone). */
  private async left(leaving: [Socket, How][]): Promise<void> {
    if (leaving.length === 0) return;
    let view = this.view();
    let ended: [Socket, How] | null = null;
    for (const [s, how] of leaving) {
      const creatorJoining = view.creator?.f.kind === "joining" ? view.creator : undefined;
      const joinerJoining = view.joiner?.f.kind === "joining" ? view.joiner : undefined;
      if (s.f.kind === "joining" && s.f.role === "joiner" && creatorJoining?.f.joined === s.f.joined) {
        // The join attempt is over; the code waits again, or is used up.
        const creator = creatorJoining;
        creator.f.kind = "waiting";
        this.save(creator);
        this.send(creator, "peer", { state: "left", attempts: creator.f.attempts });
        if (creator.f.attempts >= JOIN_ATTEMPTS) {
          this.count("codes.usedUp");
          await this.close([{ s: creator, code: "used-up" }]);
          view = this.view();
        }
      } else if (
        s.f.kind === "joining" &&
        s.f.role === "creator" &&
        joinerJoining?.f.created === s.f.created
      ) {
        await this.close([{ s: joinerJoining, code: "creator-away" }]);
        view = this.view();
      } else if (s.f.kind === "seat" && s.f.role) {
        const role = otherRole(s.f.role);
        // The other seat, even if its own close is still to be handled (that close ends the game then).
        const other = this.members().find(
          (m) => m.f.role === role && m.f.kind === "seat" && m.f.started === s.f.started,
        );
        if (!other)
          ended = [s, how]; // no seat left
        else if (other.ws.readyState === OPEN) this.send(other, "peer", { state: "away" });
      }
    }
    if (ended) this.gameOver(...ended);
    // A seat in a call that left the room (its app closed with 1000, or the
    // relay closed it) ends the call. A connection that was only lost (1006,
    // or the app's 4000 while it reconnects) keeps it: the media does not go
    // through the relay, and the seat's part waits in the Budget's ledger for
    // its resume (or the lease's alarm, if it never comes back).
    // (On the side lane: a voice request of the seat still on its way there
    // finishes first, so the call it set up is ended too.)
    const all = leaving.map(([x]) => x);
    for (const [s, how] of leaving) {
      if (!how.byRelay && how.code !== CLOSE_DONE) continue;
      this.later("voice", async () => {
        const call = s.f.voice?.call;
        if (call) await this.endCall(call, "left", all);
      });
    }
    // Their requests and counts go to a socket that stays, or to the budget (after the call's end).
    const keeper = this.keeper(all);
    if (keeper && !ended) {
      for (const [s] of leaving) this.absorb(keeper, s.f);
      this.save(keeper);
      return;
    }
    const used = { connections: 0, messages: 0, stats: this.takeTallies() };
    for (const [s] of leaving) {
      used.connections += s.f.connections;
      used.messages += s.f.messages;
      merge(used.stats, s.f.stats);
    }
    const end = !!ended;
    this.later("budget", async () => {
      merge(used.stats, this.takeTallies()); // what the side work before counted (a call ended above)
      const counts = used.connections + used.messages > 0 || Object.keys(used.stats).length > 0;
      if (counts || end) await this.report({ ...used, end });
    });
  }

  /**
   * The last seat left. A close by the app (1000) or by the relay ends the
   * game; a lost connection only suspends it (a seat may still come back).
   */
  private gameOver(s: Socket, how: How): void {
    let key: StatKey;
    if (!how.byRelay) key = how.code === CLOSE_DONE ? "games.ended.left" : "games.suspended";
    else key = how.code === CLOSE_CODES.expired ? "games.ended.expired" : "games.ended.error";
    this.count(key);
    if (key === "games.suspended") return;
    this.count(durationKey(Date.now() - s.f.started));
    this.count(reconnectKey(s.f.resumes));
  }

  // ------------------------------------------------------------ the budget

  /**
   * A call to the Budget object; it gives up after `BUDGET_TIMEOUT_MS`. A
   * failure is counted (`errors.budget`, or `errors.budgetTimeout`) and thrown
   * on: every caller has its own way to go on without the answer.
   */
  private async budget(path: string, body: object) {
    const stub = this.env.BUDGET.get(this.env.BUDGET.idFromName("budget"));
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        abort.abort();
        reject(new BudgetTimeout());
      }, BUDGET_TIMEOUT_MS);
    });
    const answer = (async () => {
      const response = await stub.fetch(`https://budget/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
        signal: abort.signal,
      });
      if (!response.ok) throw new Error(`the budget answered ${response.status}`);
      return (await response.json()) as BudgetAnswer;
    })();
    answer.catch(() => undefined); // an answer that comes after the time is up is dropped
    try {
      return await Promise.race([answer, late]);
    } catch (error) {
      this.count(error instanceof BudgetTimeout ? "errors.budgetTimeout" : "errors.budget");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  /** A Realtime API call; a failure is counted by kind (`errors.realtime`, `errors.realtimeTimeout`) and thrown on. */
  private async rt<T>(call: Promise<T>): Promise<T> {
    try {
      return await call;
    } catch (error) {
      this.count(
        error instanceof RealtimeError && error.timedOut ? "errors.realtimeTimeout" : "errors.realtime",
      );
      throw error;
    }
  }

  /** Best effort: a lost report only makes the day's numbers a little low. */
  private async report(used: {
    connections: number;
    messages: number;
    stats?: Stats;
    end: boolean;
    session?: string;
  }) {
    try {
      await this.budget("report", used);
    } catch {
      // The budget is unreachable (counted); the game itself goes on.
    }
  }

  private takeTallies(): Stats {
    const tallies = this.tallies;
    this.tallies = {};
    return tallies;
  }

  /** Takes every open socket's unreported counts, and this event's (they are about to be reported). */
  private takeCounts(): { connections: number; messages: number; stats: Stats } {
    const used = { connections: 0, messages: 0, stats: this.takeTallies() };
    const view = this.view();
    for (const s of [...view.pending, view.creator, view.joiner]) {
      if (!s) continue;
      used.connections += s.f.connections;
      used.messages += s.f.messages;
      merge(used.stats, s.f.stats);
      s.f.connections = 0;
      s.f.messages = 0;
      s.f.stats = {};
      this.save(s);
    }
    return used;
  }

  // ------------------------------------------------------------ time limits, checked at every event

  /** Closes what is past its time; true if a waiting code just expired. */
  private async sweep(now: number): Promise<boolean> {
    const view = this.view();
    const stale = view.pending.filter((s) => now - s.f.opened >= RESUME_WITHIN_MS);
    await this.close(stale.map((s) => ({ s, code: "timeout" as const })));
    const { creator, joiner } = this.view();
    let codeExpired = false;
    if (creator && creator.f.kind !== "seat" && now >= creator.f.created + CODE_LIFE_MS) {
      codeExpired = true;
      this.count("codes.expired");
      await this.close([
        { s: joiner, code: "expired" },
        { s: creator, code: "expired" },
      ]);
    }
    const seats = [creator, joiner].filter((s): s is Socket => s?.f.kind === "seat");
    if (seats.some((s) => now >= s.f.started + ROOM_LIFE_MS)) {
      await this.close(seats.map((s) => ({ s, code: "expired" as const })));
    }
    return codeExpired;
  }

  // ------------------------------------------------------------ new connections

  private async connect(request: Request): Promise<Response> {
    // Counts the Worker hands on (its own refusals), to report with the room's.
    try {
      merge(this.tallies, readStats(JSON.parse(request.headers.get(CARRY_HEADER) ?? "{}")));
    } catch {
      // Not JSON: nothing to add.
    }
    const match = CONNECT_PATH.exec(new URL(request.url).pathname);
    const room = match?.[3] ?? "";
    if (!match || !ROOM_PATTERN.test(room)) return new Response("not found", { status: 404 });
    // This Worker refuses every other version, but during a deploy the Worker of the one
    // before (0.6.0's relay served protocol 1) runs side by side with this code for a while:
    // what it hands on is refused here as this Worker would.
    if (match[1] !== String(VERSION)) {
      this.count("versions.refused");
      if (match[1] === String(OLD_VERSION)) this.count("versions.old");
      return this.refuse("version", {}, subprotocolOf(Number(match[1])));
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("expected a WebSocket", { status: 426 });
    }
    if (!this.env.RELAY_SECRET) {
      this.count("errors.notConfigured");
      return this.refuse("not-configured");
    }
    const now = Date.now();
    const country = countryOf(request.headers.get(COUNTRY_HEADER));
    if ((await this.sweep(now)) && match[2] === "join") return this.refuse("expired");
    if (match[2] === "create") return this.create(room, country);
    if (match[2] === "join") return this.join(room, now, country);
    return this.accept(this.facts(room, "pending", null, now, country)).response;
  }

  private async create(room: string, country: string): Promise<Response> {
    const view = this.view();
    if (view.creator || view.joiner) return this.refuse("in-use");
    let verdict: BudgetAnswer;
    try {
      verdict = await this.budget("check", {});
    } catch {
      return this.refuse("relay-error");
    }
    if (!verdict.ok) return this.refuse("full", { reason: verdict.reason, opensAt: verdict.opensAt });
    const created = this.tick();
    const f = { ...this.facts(room, "waiting", "creator", Date.now(), country), created };
    const { response, s } = this.accept(f);
    this.count("codes.created");
    const ticket = await signTicket(this.secret(), room, { kind: 1, role: "creator", issued: created });
    this.send(s, "created", { ticket: toBase64url(ticket), expires: created + CODE_LIFE_MS });
    return response;
  }

  private async join(room: string, now: number, country: string): Promise<Response> {
    const view = this.view();
    const creator = view.creator;
    if (creator?.f.kind === "seat" || view.joiner?.f.kind === "seat") {
      this.count("joins.thirdSeat");
      return this.refuse("started");
    }
    if (!creator) {
      this.count("joins.notFound");
      return this.refuse("not-found");
    }
    if (creator.f.kind === "joining") {
      const current = view.joiner;
      if (current && now - current.f.joined < JOIN_STALE_MS) {
        this.count("joins.thirdSeat");
        return this.refuse("busy");
      }
      // An attempt nobody finished gives way (it still counts as an attempt).
      if (current) await this.close([{ s: current, code: "timeout" }]);
      creator.f.kind = "waiting";
      this.save(creator);
      if (creator.f.gone) {
        this.count("joins.overLimit");
        return this.refuse("used-up");
      }
    }
    if (creator.f.attempts >= JOIN_ATTEMPTS) {
      this.count("joins.overLimit");
      this.count("codes.usedUp");
      await this.close([{ s: creator, code: "used-up" }]);
      return this.refuse("used-up");
    }
    const joined = this.tick();
    creator.f.kind = "joining";
    creator.f.attempts += 1;
    creator.f.joined = joined;
    this.save(creator);
    const attempt = creator.f.attempts;
    const f = {
      ...this.facts(room, "joining", "joiner", now, country),
      created: creator.f.created,
      joined,
      attempts: attempt,
    };
    const { response, s } = this.accept(f);
    this.count("joins.accepted");
    const ticket = await signTicket(this.secret(), room, { kind: 1, role: "joiner", issued: joined });
    this.send(s, "joined", { ticket: toBase64url(ticket), expires: joined + CODE_LIFE_MS, attempt });
    this.send(creator, "peer", { state: "joining", attempt });
    return response;
  }

  // ------------------------------------------------------------ messages

  private async receive(ws: RelaySocket, data: string | ArrayBuffer, arrived: number): Promise<void> {
    const s = this.socket(ws);
    if (!s || s.f.gone) return;
    const now = Date.now();

    // Every message is a request for the budget, even one that is dropped.
    s.f.messages += 1;
    refillBucket(s.f, now);
    const bytes = typeof data === "string" ? null : new Uint8Array(data);
    if (s.f.tokens < 1) {
      // Over the rate: dropped, and the app is told which frame to send again later.
      s.f.dropped += 1;
      this.save(s);
      if (s.f.dropped >= MAX_DROPPED) {
        this.count("frames.tooFast");
        return this.close([{ s, code: "too-fast" }]);
      }
      this.count("frames.rateDropped");
      const frame = bytes && s.f.role ? readSealed(bytes, s.f.role) : null;
      this.send(s, "error", { code: "rate", ...(frame ? { game: frame.game, seq: frame.seq } : {}) });
      return;
    }
    s.f.tokens -= 1;
    s.f.dropped = 0;
    this.save(s);

    await this.sweep(now);
    const me = this.socket(ws);
    if (!me || me.f.gone) return;

    const control = typeof data === "string" ? readControl(data) : null;
    switch (me.f.kind) {
      case "pending":
        return this.resume(me, control, now);
      case "waiting":
        return this.whileWaiting(me, bytes, control);
      case "joining":
        return me.f.role === "creator"
          ? this.creatorJoining(me, bytes, control)
          : this.joinerJoining(me, bytes, control);
      case "seat":
        // The frame first (stamped with its arrival, forwarded); then the bookkeeping, on the side.
        await this.sealed(me, bytes, control, arrived);
        this.bookkeeping(me, now);
    }
  }

  /**
   * After a seat's message: the room's report to the Budget every 30 minutes,
   * and the call's lease renewal when it is due, both on the side lane.
   */
  private bookkeeping(me: Socket, now: number): void {
    if (now - me.f.reported >= REPORT_EVERY_MS) {
      const view = this.view();
      for (const seat of [view.creator, view.joiner]) {
        if (seat) {
          seat.f.reported = now;
          this.save(seat);
        }
      }
      const used = this.takeCounts();
      this.later("budget", () => this.report({ ...used, end: false }));
    }
    const due = this.members().some((m) => m.f.kind === "seat" && m.f.voice && m.f.voice.renewAt <= now);
    if (due && !this.renewing) {
      this.renewing = true;
      this.later("budget", async () => {
        try {
          await this.renewCall(Date.now());
        } finally {
          this.renewing = false;
        }
      });
    }
  }

  private protocolError(s: Socket, bytes: Bytes | null, control: Control) {
    let code: ErrorCode;
    if (bytes) {
      code = "bad-frame";
      this.count(frameProblem(bytes, s.f.role, s.f.kind === "seat" ? KIND_SEALED : KIND_HANDSHAKE));
    } else if (control) {
      code = "not-allowed";
      this.count("frames.rejected.notAllowed");
    } else {
      code = "bad-json";
      this.count("frames.rejected.json");
    }
    return this.close([{ s, code }]);
  }

  private async whileWaiting(s: Socket, bytes: Bytes | null, control: Control) {
    if (control?.type === "cancel") {
      this.count("codes.cancelled");
      return this.close([{ s, code: "done" }]);
    }
    // A join that has just ended: the creator's messages for it were on their way.
    if (this.attemptOfCreator(bytes, control) === "late") return;
    return this.protocolError(s, bytes, control);
  }

  /**
   * Which join attempt a creator's handshake frame, `start` or `failed` is for:
   * the current one, a "late" one (an attempt that has ended: its messages were
   * sent before the creator heard so, and are dropped quietly), or "bad" (a
   * breach of the contract).
   */
  private attemptOfCreator(bytes: Bytes | null, control: Control): "current" | "late" | "bad" {
    const s = this.view().creator;
    const used = s?.f.attempts ?? 0;
    const current = s?.f.kind === "joining" ? used : 0;
    let attempt: number | null = null;
    if (bytes) attempt = handshakeAttempt(bytes, "creator");
    else if (control?.type === "start" || control?.type === "failed") attempt = attemptOf(control);
    if (attempt === null || attempt < 1 || attempt > used) return "bad";
    if (attempt === current) return "current";
    this.count("frames.late");
    return "late";
  }

  private async creatorJoining(s: Socket, bytes: Bytes | null, control: Control) {
    const joiner = this.view().joiner;
    if (control?.type === "cancel") {
      this.count("codes.cancelled");
      return this.close([
        { s: joiner, code: "cancelled" },
        { s, code: "done" },
      ]);
    }
    const which = this.attemptOfCreator(bytes, control);
    if (which === "late") return;
    if (which === "bad") return this.protocolError(s, bytes, control);
    if (bytes) {
      if (joiner && trySend(joiner.ws, bytes)) this.count("frames.handshake");
      return;
    }
    switch (control?.type) {
      case "failed":
        this.count("codes.burned");
        return this.close([
          { s: joiner, code: "wrong-code" },
          { s, code: "done" },
        ]);
      case "start":
        return this.start(s);
    }
    return this.protocolError(s, bytes, control);
  }

  private async joinerJoining(s: Socket, bytes: Bytes | null, control: Control) {
    if (bytes && handshakeAttempt(bytes, "joiner") === s.f.attempts) {
      const creator = this.view().creator;
      if (creator && trySend(creator.ws, bytes)) this.count("frames.handshake");
      return;
    }
    return this.protocolError(s, bytes, control);
  }

  /** The creator confirmed the handshake: count the game, give both their seat tickets. */
  private async start(creator: Socket): Promise<void> {
    const joiner = this.view().joiner;
    // Games per country: each country of the two seats once ("games with a player from XX").
    const countries: Countries = {};
    for (const s of [creator, joiner]) if (s) countries[s.f.country] = 1;
    let verdict: BudgetAnswer;
    const used = this.takeCounts();
    try {
      verdict = await this.budget("start", { ...used, countries });
    } catch {
      // Not counted there: the counts stay here, to go with the room's last report.
      merge(this.tallies, used.stats);
      creator.f.connections += used.connections;
      creator.f.messages += used.messages;
      this.save(creator);
      return this.close([
        { s: joiner, code: "relay-error" },
        { s: creator, code: "relay-error" },
      ]);
    }
    if (!verdict.ok) {
      const extra = { reason: verdict.reason, opensAt: verdict.opensAt };
      return this.close([
        { s: joiner, code: "full", extra },
        { s: creator, code: "full", extra },
      ]);
    }
    // The game's session is the join attempt that became it (see Facts.started).
    const started = creator.f.joined || this.tick();
    const seats = [this.socket(creator.ws), joiner ? this.socket(joiner.ws) : null].filter(
      (s): s is Socket => !!s && !s.f.gone,
    );
    for (const s of seats) {
      s.f.kind = "seat";
      s.f.started = started;
      s.f.joined = creator.f.joined;
      s.f.reported = started;
      this.save(s);
      await this.giveSeat(s);
    }
    // A seat whose socket was lost before the start takes it later with its code ticket.
    if (seats.length === 1) this.send(seats[0], "peer", { state: "away" });
  }

  /** Sends a seat its seat ticket. */
  private async giveSeat(s: Socket): Promise<void> {
    if (!s.f.role) return;
    const ticket = await signTicket(this.secret(), s.f.room, {
      kind: 2,
      role: s.f.role,
      issued: s.f.started,
    });
    this.send(s, "ticket", {
      role: s.f.role,
      ticket: toBase64url(ticket),
      started: s.f.started,
      expires: s.f.started + ROOM_LIFE_MS,
      voice: true,
    });
  }

  private async sealed(s: Socket, bytes: Bytes | null, control: Control, arrived: number): Promise<void> {
    if (control && isVoiceType(control.type)) return this.voice(s, control);
    const role = s.f.role;
    const frame = bytes && role ? readSealed(bytes, role) : null;
    if (!frame || !role) return this.protocolError(s, bytes, control);
    // A resend keeps the stamp of its receipt, if the receipt is the relay's for this frame.
    const kept = frame.receipt
      ? await readReceipt(this.secrets(), s.f.room, s.f.started, frame.frame, frame.receipt)
      : null;
    if (frame.receipt) this.count(kept === null ? "frames.restamped" : "frames.resent");
    if (frame.seq === 0) this.count("frames.syncs");
    // A new frame's stamp is the time it reached the relay, whatever it waited for in the room.
    const stamp = kept ?? this.tick(arrived);
    const view = this.view();
    const other = seatOf(view, otherRole(role));
    const sameGame = other?.f.kind === "seat" && other.f.started === s.f.started ? other : undefined;
    // A higher game number than the room has seen: a rematch.
    const top = Math.max(s.f.game, sameGame?.f.game ?? 0);
    if (frame.game > top) {
      if (top >= 1) this.count("games.rematches");
      s.f.game = frame.game;
      if (sameGame) {
        sameGame.f.game = frame.game;
        this.save(sameGame);
      }
    }
    this.save(s);
    const receipt = await signReceipt(this.secret(), s.f.room, s.f.started, stamp, frame.frame);
    // The other seat gets the receipt too, so it holds stamps the relay can check (a floor on resume).
    const delivered = !!sameGame && trySend(sameGame.ws, concat(receipt, frame.frame));
    this.count(delivered ? "frames.forwarded" : "frames.peerAway");
    this.send(s, "receipt", {
      game: frame.game,
      seq: frame.seq,
      stamp,
      peer: delivered ? "here" : "away",
      receipt: toBase64url(receipt),
    });
  }

  // ------------------------------------------------------------ resume

  private async resume(s: Socket, control: Control, now: number) {
    if (control?.type !== "resume" || typeof control.ticket !== "string") {
      this.count("resumes.invalid");
      this.count("frames.rejected.first");
      return this.close([{ s, code: "bad-first" }]);
    }
    const bytes = fromBase64url(control.ticket);
    const ticket = bytes && (await readTicket(this.secrets(), s.f.room, bytes));
    if (!ticket) {
      this.count("resumes.invalid");
      return this.close([{ s, code: "bad-ticket" }]);
    }
    if (now >= ticket.issued + (ticket.kind === 1 ? CODE_LIFE_MS : ROOM_LIFE_MS)) {
      this.count("resumes.expired");
      return this.close([{ s, code: "expired" }]);
    }
    // A room that remembers no time has restarted, and those who come back may not know its last
    // stamps (the friend who was away does not). This machine's clock can be a little behind the
    // last one's: the stamps begin ahead of it, so none is below one given before (#146).
    if (this.last === 0) this.last = now + RESTART_LEAD_MS;
    // A refused resume changes nothing else in the room: only the new socket is closed.
    const view = this.view();
    const seats = [view.creator, view.joiner].filter((x): x is Socket => x?.f.kind === "seat");
    const waiting = [view.creator, view.joiner].find((x) => x && x.f.kind !== "seat");
    const inUse = () => {
      this.count("resumes.inUse");
      return this.close([{ s, code: "in-use" }]);
    };
    const expired = () => {
      this.count("resumes.expired");
      return this.close([{ s, code: "expired" }]);
    };
    /** Whether a game that started at `started` is one of the code created at `created` (it began within its 30 minutes). */
    const ofCode = (created: number, started: number) =>
      created < started && started <= created + CODE_LIFE_MS;

    const floor = typeof control.floor === "string" ? fromBase64url(control.floor) : null;
    if (ticket.kind === 2) {
      if (seats.some((x) => x.f.started !== ticket.issued)) return inUse();
      if (waiting) {
        // After a restart the creator came back first, with its code ticket, and waits; the joiner
        // brings the seat ticket of the game that code started: the creator takes its seat too.
        const creator = view.creator;
        const ours =
          ticket.role === "joiner" &&
          !view.joiner &&
          creator?.f.kind === "waiting" &&
          ofCode(creator.f.created, ticket.issued);
        if (!ours || !creator) return inUse();
        await this.promote(creator, ticket.issued);
        return this.takeSeat(s, ticket, ticket.issued, creator, false, floor);
      }
      return this.takeSeat(s, ticket, ticket.issued, seats[0], false, floor);
    }
    // A code ticket: into the game it became, if it did.
    const game = seats[0];
    if (game) {
      const started = game.f.started;
      // The joiner's attempt is the game's session; the creator's code started it within its 30
      // minutes (in a room rebuilt from the joiner's seat ticket, `created` is not known).
      const mine =
        ticket.role === "joiner"
          ? ticket.issued === started
          : game.f.created
            ? ticket.issued === game.f.created
            : ofCode(ticket.issued, started);
      if (mine) return this.takeSeat(s, ticket, started, game, true, floor);
      return ticket.role === "creator" ? inUse() : expired();
    }
    if (ticket.role === "joiner") {
      // A join attempt cannot be resumed before the start. With nobody in the room, though, the
      // object may have restarted after the start: the creator is not back yet.
      if (view.creator || now >= ticket.issued + SEAT_WAIT_MS) return expired();
      this.count("resumes.notYet");
      return this.close([{ s, code: "not-yet" }]);
    }
    return this.backToWaiting(s, ticket, view, inUse);
  }

  /** The waiting creator takes its seat in the game its code started (it gets its seat ticket). */
  private async promote(creator: Socket, started: number): Promise<void> {
    creator.f.kind = "seat";
    creator.f.started = started;
    creator.f.joined = started;
    creator.f.reported = Date.now();
    this.last = Math.max(this.last, started);
    this.save(creator);
    await this.giveSeat(creator);
  }

  /** Closes `old` (4001): the new socket has taken its place, and its counts. */
  private replace(s: Socket, old: Socket): void {
    this.absorb(s, old.f);
    old.f.gone = true;
    this.save(old);
    this.count("resumes.replaced");
    // One whose connection had already closed is not closed again (its own close is then ignored).
    if (old.ws.readyState === OPEN) this.count(closeKey(CLOSE_CODES.replaced));
    sayError(old.ws, "replaced");
  }

  /**
   * The socket takes the ticket's seat in the game that started at `started`.
   * A valid stamp floor (a stamp this room gave, with its frame's hash) keeps
   * new stamps above every stamp of this game, even in a new instance of the
   * object on a machine whose clock is behind.
   */
  private async takeSeat(
    s: Socket,
    ticket: Ticket,
    started: number,
    game: Socket | undefined,
    giveTicket: boolean,
    floor: Bytes | null,
  ) {
    const role = ticket.role;
    const floorStamp = floor ? await readFloor(this.secrets(), s.f.room, started, floor) : null;
    this.last = Math.max(this.last, started, floorStamp ?? 0);
    const old =
      seatOf(this.view(), role) ?? this.closing(role, (m) => m.f.kind === "seat" && m.f.started === started);
    s.f.kind = "seat";
    s.f.role = role;
    s.f.started = started;
    // What the room knows of the session; a creator's code ticket also tells which code it was.
    s.f.created = game?.f.created || (ticket.kind === 1 && role === "creator" ? ticket.issued : 0);
    s.f.joined = started;
    s.f.game = game?.f.game ?? 0;
    s.f.resumes = (game?.f.resumes ?? 0) + 1;
    s.f.reported = Date.now();
    if (old) this.replace(s, old);
    this.save(s);
    // The seat's part of a call goes on with this connection (§11.3, 6), or
    // comes from the Budget's ledger. On the side lane, after the voice
    // requests of the old connection still on their way there.
    this.later("voice", async () => {
      if (s.f.voice) return;
      if (old?.f.voice) {
        s.f.voice = old.f.voice;
        old.f.voice = null;
        this.save(old);
        this.save(s);
        return;
      }
      if (!s.f.gone) await this.rebuildVoice(s);
    });
    this.count("resumes.ok");
    const other = seatOf(this.view(), otherRole(role));
    const here = other?.f.kind === "seat" && other.f.started === started ? other : undefined;
    if (here) {
      here.f.resumes = s.f.resumes;
      this.save(here);
    }
    if (giveTicket) await this.giveSeat(s);
    this.send(s, "resumed", {
      role,
      state: "started",
      peer: here ? "here" : "away",
      expires: started + ROOM_LIFE_MS,
      voice: true,
    });
    if (here && !old) this.send(here, "peer", { state: "here" });
  }

  /**
   * A seat came back on a new connection with nothing of a call in hand
   * (its old connection's attachment went with it): its part, if the
   * Budget's ledger has one for this room and seat. Best effort: without
   * it, the friend's app asks for a new session when it hears nothing.
   */
  private async rebuildVoice(s: Socket): Promise<void> {
    if (!readVoiceSettings(this.env) || !s.f.role) return;
    const seat = s.f.role === "creator" ? 0 : 1;
    let part: BudgetAnswer;
    try {
      part = await this.budget("voice/seat", { room: s.f.room, seat });
    } catch {
      return;
    }
    const mids = part.mids ?? [];
    if (!part.ok || !part.call || !part.session || !mids[0] || typeof part.leaseEnd !== "number") return;
    s.f.voice = {
      call: part.call,
      session: part.session,
      mid: mids[0],
      track: trackOf(seat),
      sub: mids[1] ?? null,
      listening: mids.length > 1,
      renewAt: part.leaseEnd - RENEW_BEFORE_MS,
    };
    this.save(s);
    this.count("voice.rebuilt");
  }

  /** The creator comes back to its waiting room (or the room starts again from its code ticket). */
  private async backToWaiting(s: Socket, ticket: Ticket, view: View, inUse: () => Promise<void>) {
    const old =
      view.creator ??
      this.closing(
        "creator",
        (m) => m.f.kind !== "seat" && m.f.kind !== "pending" && m.f.created === ticket.issued,
      );
    if (old && old.f.created !== ticket.issued) return inUse();
    this.last = Math.max(this.last, ticket.issued);
    s.f.kind = "waiting";
    s.f.role = "creator";
    s.f.created = ticket.issued;
    s.f.attempts = old?.f.attempts ?? 0;
    if (old) {
      this.replace(s, old);
      // A join in progress cannot go on without the creator's handshake state.
      if (view.joiner) {
        this.absorb(s, view.joiner.f);
        view.joiner.f.gone = true;
        this.save(view.joiner);
        this.count(closeKey(CLOSE_CODES["creator-away"]));
        sayError(view.joiner.ws, "creator-away");
      }
    }
    this.save(s);
    this.count("resumes.ok");
    if (s.f.attempts >= JOIN_ATTEMPTS) {
      this.count("codes.usedUp");
      return this.close([{ s, code: "used-up" }]);
    }
    this.send(s, "resumed", {
      role: "creator",
      state: "waiting",
      peer: "none",
      expires: s.f.created + CODE_LIFE_MS,
      voice: true,
    });
  }

  // ------------------------------------------------------------ voice calls (§11)

  /**
   * The seats of `s`'s game (open or about to leave), `s` among them even if it
   * has left since: a voice request is carried out as of when it arrived (the
   * room's side lane may reach it after the seat's leaving was handled; the
   * leaving's own end of the call comes after it).
   */
  private gameSeats(s: Socket): Socket[] {
    const seats = this.members().filter((m) => m.f.kind === "seat" && m.f.started === s.f.started);
    return seats.some((m) => m.ws === s.ws) ? seats : [...seats, s];
  }

  /**
   * A voice message from a seat (the only sockets allowed to send one): read
   * here, carried out on the side lane (it waits on the Budget and on
   * Cloudflare), in the order the seats sent them.
   */
  private async voice(s: Socket, control: { type: string } & Record<string, unknown>): Promise<void> {
    const call = typeof control.call === "string" && CALL_PATTERN.test(control.call) ? control.call : null;
    const sdp = sdpOf(control.sdp);
    let request: (() => Promise<void>) | null = null;
    switch (control.type) {
      case "voice-check":
        if (call) request = () => this.voiceCheck(s, call);
        break;
      case "voice-open": {
        const mid = sdp ? audioMid(sdp) : null;
        if (call && sdp && mid) request = () => this.voiceOpen(s, call, sdp, mid);
        break;
      }
      case "voice-answer":
        if (call && sdp) request = () => this.voiceAnswer(s, call, sdp);
        break;
      case "voice-replace": {
        const mid = sdp ? audioMid(sdp) : null;
        if (call && sdp && mid) request = () => this.voiceReplace(s, call, sdp, mid);
        break;
      }
      default:
        // voice-close
        if (call) request = () => this.voiceClose(s, call);
    }
    if (!call || !request) return this.protocolError(s, null, null);
    const carryOut = request;
    // A request sent before the seat left is carried out all the same, as if
    // the events were handled one after the other: a call it sets up is then
    // ended by the leaving (queued after it).
    this.later("voice", async () => {
      try {
        await carryOut();
      } catch (error) {
        // Unexpected: the call ends (or is refused) for a definite answer, then it is counted.
        if (this.gameSeats(s).some((m) => m.f.voice?.call === call)) await this.endCall(call, "error", [s]);
        else this.unavailable(s, call, "service");
        throw error;
      }
    });
  }

  private unavailable(s: Socket, call: string, reason: "month" | "off" | "service" | "busy"): void {
    if (reason !== "busy") this.count(`voice.refused.${reason}`);
    this.send(s, "voice-unavailable", { call, reason });
  }

  private async voiceCheck(s: Socket, call: string): Promise<void> {
    this.count("voice.checks");
    if (!readVoiceSettings(this.env)) return this.unavailable(s, call, "off");
    let verdict: BudgetAnswer;
    try {
      verdict = await this.budget("voice/check", {});
    } catch {
      return this.unavailable(s, call, "service");
    }
    if (!verdict.ok) return this.unavailable(s, call, verdict.reason === "month" ? "month" : "off");
    this.send(s, "voice-ready", { call });
  }

  /**
   * A seat publishes its microphone for `call`: the call's lease, a session
   * and its track at Cloudflare; when the other seat has published too, each
   * is subscribed to the other's track. Nobody hears anybody before both opened.
   */
  private async voiceOpen(s: Socket, call: string, sdp: string, mid: string): Promise<void> {
    const settings = readVoiceSettings(this.env);
    if (!settings) return this.unavailable(s, call, "off");
    if (s.f.voice?.call === call) return this.unavailable(s, call, "busy");
    // One call per room: a new call replaces one still on.
    const other = this.gameSeats(s).find((m) => m.f.voice && m.f.voice.call !== call)?.f.voice?.call;
    if (other) await this.endCall(other, "replaced", [s]);
    const room = s.f.room;
    let verdict: BudgetAnswer;
    try {
      verdict = await this.budget("voice/start", { room, call });
    } catch {
      return this.unavailable(s, call, "service");
    }
    if (!verdict.ok || typeof verdict.leaseEnd !== "number") {
      return this.unavailable(s, call, verdict.reason === "month" ? "month" : "off");
    }
    const seat = s.f.role === "creator" ? 0 : 1;
    const track = trackOf(seat);
    let session: string;
    let answer: string;
    try {
      session = await this.rt(newSession(settings.realtime));
      answer = await this.rt(publish(settings.realtime, session, sdp, mid, track));
    } catch {
      this.unavailable(s, call, "service");
      if (this.gameSeats(s).some((m) => m.f.voice?.call === call)) return this.endCall(call, "error", [s]);
      return this.budgetQuietly("voice/end", { room, call });
    }
    s.f.voice = {
      call,
      session,
      mid,
      track,
      sub: null,
      listening: false,
      renewAt: verdict.leaseEnd - RENEW_BEFORE_MS,
    };
    this.save(s);
    await this.budgetQuietly("voice/sessions", { room, call, seat, session, mids: [mid] });
    this.send(s, "voice-answer", { call, sdp: answer });
    const friend = this.gameSeats(s).find((m) => m.ws !== s.ws && m.f.voice?.call === call);
    if (friend) await this.subscribeBoth(settings, s, friend, call);
  }

  /** Both seats published `call`: each gets an offer of the other's track (this seat first). */
  private async subscribeBoth(
    settings: VoiceSettings,
    s: Socket,
    friend: Socket,
    call: string,
  ): Promise<void> {
    for (const [a, b] of [
      [s, friend],
      [friend, s],
    ] as const) {
      if (!(await this.subscribeTo(settings, a, b, call))) return;
    }
  }

  /**
   * Seat `a` hears `b`'s current track: a new subscription and its offer to
   * `a`. A subscription `a` already has to an older track of `b` is closed
   * first; one whose offer is still waiting for `a`'s answer is made again
   * once that answer came (Cloudflare: one renegotiation at a time per
   * session). False when Cloudflare failed (the call has ended then).
   */
  private async subscribeTo(settings: VoiceSettings, a: Socket, b: Socket, call: string): Promise<boolean> {
    const mine = a.f.voice;
    const theirs = b.f.voice;
    if (!mine || !theirs) return true;
    if (mine.sub !== null && !mine.listening) {
      mine.resub = true;
      this.save(a);
      return true;
    }
    if (mine.sub !== null) {
      await this.rt(closeTracks(settings.realtime, mine.session, [mine.sub])).catch(() => undefined);
      mine.sub = null;
      mine.listening = false;
    }
    let offer: string;
    let mid: string;
    try {
      ({ offer, mid } = await this.rt(
        subscribe(settings.realtime, mine.session, theirs.session, theirs.track),
      ));
    } catch {
      await this.endCall(call, "error", [a, b]);
      return false;
    }
    mine.sub = mid;
    mine.listening = false;
    mine.resub = false;
    this.save(a);
    await this.budgetQuietly("voice/sessions", {
      room: a.f.room,
      call,
      seat: a.f.role === "creator" ? 0 : 1,
      session: mine.session,
      mids: [mine.mid, mid],
    });
    this.send(a, "voice-offer", { call, sdp: offer });
    return true;
  }

  /**
   * The seat lost its voice connection (Wi-Fi to a hotspot, sleep): its old
   * session's tracks and the friend's subscription to them close, a new
   * session publishes its new offer, and each is subscribed to the other
   * again. No new lease: the call's goes on (the ledger counts listeners,
   * not sessions). A seat with no part of the call: as `voice-open` if the
   * friend is in it; a call the room no longer has: `voice-closed hangup`.
   */
  private async voiceReplace(s: Socket, call: string, sdp: string, mid: string): Promise<void> {
    const settings = readVoiceSettings(this.env);
    if (!settings) return this.unavailable(s, call, "off");
    const mine = s.f.voice;
    const friend = this.gameSeats(s).find((m) => m.ws !== s.ws && m.f.voice?.call === call);
    if (!mine || mine.call !== call) {
      if (friend) return this.voiceOpen(s, call, sdp, mid);
      this.send(s, "voice-closed", { call, why: "hangup" });
      return;
    }
    this.count("voice.replaced");
    // What Cloudflare sends to the old session (the friend's voice) stops now.
    await this.rt(
      closeTracks(settings.realtime, mine.session, mine.sub ? [mine.mid, mine.sub] : [mine.mid]),
    ).catch(() => undefined);
    const fpart = friend?.f.voice;
    if (friend && fpart?.sub && fpart.listening) {
      await this.rt(closeTracks(settings.realtime, fpart.session, [fpart.sub])).catch(() => undefined);
      fpart.sub = null;
      fpart.listening = false;
      this.save(friend);
    } else if (friend && fpart?.sub) {
      fpart.resub = true;
      this.save(friend);
    }
    const seat = s.f.role === "creator" ? 0 : 1;
    let session: string;
    let answer: string;
    try {
      session = await this.rt(newSession(settings.realtime));
      answer = await this.rt(publish(settings.realtime, session, sdp, mid, mine.track));
    } catch {
      this.unavailable(s, call, "service");
      return this.endCall(call, "error", [s]);
    }
    s.f.voice = { ...mine, session, mid, sub: null, listening: false, resub: false };
    this.save(s);
    await this.budgetQuietly("voice/sessions", { room: s.f.room, call, seat, session, mids: [mid] });
    this.send(s, "voice-answer", { call, sdp: answer });
    if (friend) await this.subscribeBoth(settings, s, friend, call);
  }

  /** The seat's answer to the SFU's offer: it hears the friend once Cloudflare has it. */
  private async voiceAnswer(s: Socket, call: string, sdp: string): Promise<void> {
    const mine = s.f.voice;
    // Late (the call ended meanwhile) or said twice: dropped quietly.
    if (!mine || mine.call !== call || mine.sub === null || mine.listening) return;
    const settings = readVoiceSettings(this.env);
    if (!settings) return this.endCall(call, "error", [s]);
    try {
      await this.rt(renegotiate(settings.realtime, mine.session, sdp));
    } catch {
      return this.endCall(call, "error", [s]);
    }
    mine.listening = true;
    this.save(s);
    this.send(s, "voice-peer", { call, state: "on" });
    // The friend replaced its track meanwhile: hear the new one.
    if (mine.resub) {
      const friend = this.gameSeats(s).find((m) => m.ws !== s.ws && m.f.voice?.call === call);
      if (friend) await this.subscribeTo(settings, s, friend, call);
      else {
        mine.resub = false;
        this.save(s);
      }
    }
  }

  private async voiceClose(s: Socket, call: string): Promise<void> {
    if (this.gameSeats(s).some((m) => m.f.voice?.call === call)) return this.endCall(call, "hangup", [s]);
    // Nothing of that call here (it ended already): the sender's app settles all the same.
    this.send(s, "voice-closed", { call, why: "hangup" });
  }

  /**
   * Ends `call`: every track of it closed at Cloudflare at once (force: true,
   * best effort), both seats' parts forgotten, the lease given back to the
   * Budget (which keeps what the call used), and both seats told. `leaving`:
   * sockets that have just left the room but were in the call.
   */
  private async endCall(call: string, why: EndWhy, leaving: Socket[] = []): Promise<void> {
    const holders = [...this.members(), ...leaving.filter((l) => l.f.gone)].filter(
      (m, i, all) => m.f.voice?.call === call && all.findIndex((o) => o.ws === m.ws) === i,
    );
    if (holders.length === 0) return;
    const settings = readVoiceSettings(this.env);
    const closed: string[] = [];
    for (const h of holders) {
      const part = h.f.voice;
      if (!part) continue;
      h.f.voice = null;
      this.save(h);
      if (!settings) continue; // the secret is gone: Cloudflare's own rule ends idle tracks in 30 s
      const mids = part.sub ? [part.mid, part.sub] : [part.mid];
      await this.rt(closeTracks(settings.realtime, part.session, mids)).catch(() => undefined);
      closed.push(part.session);
    }
    // The Budget closes what a seat away still has (its part is only in the ledger).
    await this.budgetQuietly("voice/end", { room: holders[0]?.f.room, call, closed });
    const key = END_KEYS[why];
    if (key) this.count(key);
    for (const m of this.members()) {
      if (m.f.kind === "seat" && m.ws.readyState === OPEN) this.send(m, "voice-closed", { call, why });
    }
  }

  /** At a message from a seat: the call's lease is renewed when it is due (calls in progress finish). */
  private async renewCall(now: number): Promise<void> {
    const parts = this.members()
      .filter((m) => m.f.kind === "seat" && m.f.voice)
      .map((m) => ({ m, part: m.f.voice as VoiceSeat }));
    const first = parts[0];
    if (!first || Math.min(...parts.map((p) => p.part.renewAt)) > now) return;
    const call = first.part.call;
    let verdict: BudgetAnswer;
    try {
      verdict = await this.budget("voice/renew", { room: first.m.f.room, call });
    } catch {
      for (const { m, part } of parts) {
        part.renewAt = now + RENEW_RETRY_MS;
        this.save(m);
      }
      return;
    }
    if (!verdict.ok || typeof verdict.leaseEnd !== "number") {
      return this.endCall(call, verdict.reason === "max-length" ? "max-length" : "expired");
    }
    for (const { m, part } of parts) {
      part.renewAt = verdict.leaseEnd - RENEW_BEFORE_MS;
      this.save(m);
    }
  }

  /** A Budget call whose answer the room can do without (it only keeps the ledger right). */
  private async budgetQuietly(path: string, body: object): Promise<void> {
    try {
      await this.budget(path, body);
    } catch {
      // Counted by `budget`.
    }
  }
}
