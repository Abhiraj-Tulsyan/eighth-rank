/**
 * A small model of the Workers runtime, in Node, for the relay's unit tests:
 * WebSocket pairs with hibernation attachments, a Durable Object state with
 * `acceptWebSocket`/`getWebSockets`/auto-response, object namespaces, the Rate
 * Limiting binding, SQLite storage for Budget (node:sqlite) and a clock.
 *
 * It follows what the runtime documents (and what test/workerd checks in the
 * real runtime): events reach an object in the order they arrive, without
 * waiting for the previous one to finish; an object can be dropped from memory
 * (hibernation) and built again from its sockets' attachments; a restart closes
 * every socket without telling the object. A Room's storage is a trap: any use
 * is recorded, and the tests fail on it.
 *
 * Each test makes its own `Runtime` (setUp in test/fakes.ts); nothing here is
 * shared between tests.
 */

import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { Budget } from "../src/budget";
import type { Env, ObjectNamespace, RateLimit, RelaySocket } from "../src/env";
import { createRelay } from "../src/index";
import { OPEN } from "../src/protocol";
import { Room } from "../src/room";
import { FakeGraphql, GRAPHQL_TEST_URL } from "./fake-graphql";
import { FakeRealtime, VOICE_ENV } from "./fake-realtime";
import { wranglerSettings } from "./wrangler";

const CONNECTING = 0;
const CLOSING = 2;
const CLOSED = 3;

/** What a client end receives. */
export type ClientEvent =
  | { kind: "text"; text: string }
  | { kind: "binary"; bytes: Uint8Array }
  | { kind: "close"; code: number; reason: string };

/** An attachment is a structured clone of at most 16,384 bytes (the runtime's limit). */
const ATTACHMENT_MAX = 16_384;

function copyBytes(data: ArrayBuffer | Uint8Array): ArrayBuffer {
  const view = data instanceof Uint8Array ? data : new Uint8Array(data);
  const copy = new ArrayBuffer(view.byteLength);
  new Uint8Array(copy).set(view);
  return copy;
}

/** The server end of a socket, as the relay's code sees it. */
export class ServerSocket implements RelaySocket {
  readyState = OPEN;
  client!: ClientSocket;
  /** The object that accepted it as hibernatable, if any. */
  owner: ObjectHost | null = null;
  /** Gone from getWebSockets(): closed, and the close handled (or never to be delivered). */
  removed = false;
  accepted = false;
  private attachment: unknown = null;

  accept(): void {
    if (this.accepted) throw new Error("WebSocket already accepted");
    this.accepted = true;
  }

  serializeAttachment(value: unknown): void {
    const copy = structuredClone(value);
    if (JSON.stringify(copy).length > ATTACHMENT_MAX) throw new Error("attachment over 16 KB");
    this.attachment = copy;
  }

  deserializeAttachment(): unknown {
    return this.attachment === null ? null : structuredClone(this.attachment);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    if (!this.accepted) throw new Error("send() before accept()");
    if (this.readyState !== OPEN) throw new Error("send() after close()");
    this.client.receive(
      typeof data === "string"
        ? { kind: "text", text: data }
        : { kind: "binary", bytes: new Uint8Array(copyBytes(data)) },
    );
  }

  close(code = 1000, reason = ""): void {
    if (!this.accepted) throw new Error("close() before accept()");
    if (code !== 1000 && (code < 3000 || code > 4999)) throw new Error(`invalid close code ${code}`);
    if (new TextEncoder().encode(reason).byteLength > 123) throw new Error("close reason over 123 bytes");
    if (this.readyState !== OPEN) throw new Error("close() after close()");
    this.readyState = CLOSING;
    this.client.closedByServer(code, reason);
  }
}

/** The app's end of a socket: what the test client reads and writes. */
export class ClientSocket {
  readyState = OPEN;
  protocol = "";
  readonly events: ClientEvent[] = [];
  private waiters: (() => void)[] = [];
  /**
   * False while the app does not read (a stalled or vanished app, its TCP
   * connection still up): a close from the relay waits unread, the app has
   * not answered it, so the object hears of it only once the app reads
   * again; what the app sends meanwhile still reaches the object, as workerd
   * delivers it (test/workerd checks the same scenarios).
   */
  private reading = true;
  private heldClose: { code: number; reason: string } | null = null;

  constructor(
    readonly server: ServerSocket,
    private readonly runtime: Runtime,
  ) {}

  receive(event: ClientEvent): void {
    if (this.readyState !== OPEN) return;
    this.events.push(event);
    for (const wake of this.waiters.splice(0)) wake();
  }

  /** Waits until an event is there (or the runtime is quiet and none came). */
  async next(): Promise<ClientEvent | undefined> {
    for (;;) {
      const event = this.events.shift();
      if (event) return event;
      if (!(await this.runtime.waitForWork(this))) return undefined;
    }
  }

  wake(): void {
    for (const wake of this.waiters.splice(0)) wake();
  }

  onEvent(): Promise<void> {
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** The server closed: the client answers with the same close (RFC 6455 §5.5.1). */
  closedByServer(code: number, reason: string): void {
    this.receive({ kind: "close", code, reason });
    this.server.readyState = CLOSED;
    if (!this.reading) {
      this.heldClose = { code, reason }; // answered when the app reads again
      return;
    }
    this.readyState = CLOSED;
    this.answerClose(code, reason);
  }

  private answerClose(code: number, reason: string): void {
    // The runtime tells the object of the client's answer as of any close.
    if (this.runtime.closeEventsForServerCloses) this.runtime.deliverClose(this.server, code, reason, true);
    else this.server.removed = true;
  }

  stopReading(): void {
    this.reading = false;
  }

  startReading(): void {
    this.reading = true;
    const held = this.heldClose;
    if (!held) return;
    this.heldClose = null;
    this.readyState = CLOSED;
    this.answerClose(held.code, held.reason);
  }

  send(data: string | Uint8Array | ArrayBuffer): void {
    if (this.readyState !== OPEN) throw new Error("client send() after close");
    const host = this.server.owner;
    // Nobody is listening any more; but a message the app sent before it read the relay's close
    // still reaches the object (workerd delivers it).
    if (!host || (this.server.readyState !== OPEN && !this.heldClose)) return;
    if (typeof data === "string" && host.autoResponse && data === host.autoResponse.request) {
      // Answered by the runtime itself: the object is not woken.
      this.receive({ kind: "text", text: host.autoResponse.response });
      return;
    }
    const payload = typeof data === "string" ? data : copyBytes(data);
    this.runtime.dispatch(host, (room) => room.webSocketMessage(this.server, payload));
  }

  /** The app closes the socket; once the object has handled it, the app gets the close echoed (RFC 6455 §5.5.1). */
  close(code = 1000, reason = ""): void {
    if (this.readyState !== OPEN) return;
    this.readyState = CLOSED;
    this.server.readyState = CLOSED;
    this.runtime.deliverClose(this.server, code, reason, true, () => {
      this.events.push({ kind: "close", code, reason });
      this.wake();
    });
  }

  /**
   * The runtime reports an error on the connection and no close (a peer that
   * broke the WebSocket protocol: workerd issue 8068); `close` also delivers a
   * close event for it afterwards, as a runtime may.
   */
  fail({ close = false } = {}): void {
    if (this.readyState !== OPEN) return;
    this.readyState = CLOSED;
    this.server.readyState = CLOSED;
    const host = this.server.owner;
    if (!host) return;
    this.runtime.dispatch(host, (room) => room.webSocketError(this.server, new Error("protocol error")));
    if (close) this.runtime.deliverClose(this.server, 1006, "", false);
  }

  /** The connection is lost without a close frame. */
  drop(): void {
    if (this.readyState !== OPEN) return;
    this.readyState = CLOSED;
    this.server.readyState = CLOSED;
    this.runtime.deliverClose(this.server, 1006, "", false);
  }
}

/** One Durable Object: its state (sockets, attachments) and, while awake, its instance. */
export class ObjectHost {
  readonly sockets: ServerSocket[] = [];
  autoResponse: { request: string; response: string } | null = null;
  instance: Room | null = null;
  constructions = 0;

  constructor(
    readonly name: string,
    private readonly runtime: Runtime,
  ) {}

  /** The state the Room gets: hibernatable sockets, and a storage that is a trap. */
  state() {
    const host = this;
    const runtime = this.runtime;
    return {
      acceptWebSocket(ws: RelaySocket) {
        const socket = ws as ServerSocket;
        socket.accept();
        socket.owner = host;
        host.sockets.push(socket);
      },
      // A closed socket stays in the list until the object has handled its close.
      getWebSockets() {
        return host.sockets.filter((s) => !s.removed);
      },
      setWebSocketAutoResponse(pair?: unknown) {
        const p = pair as { request: string; response: string } | undefined;
        host.autoResponse = p ? { request: p.request, response: p.response } : null;
      },
      get storage(): never {
        runtime.storageTouches.push(`${host.name}: storage`);
        throw new Error("a Room touched its storage");
      },
      setAlarm(): never {
        runtime.storageTouches.push(`${host.name}: setAlarm`);
        throw new Error("a Room set an alarm");
      },
    };
  }

  room(): Room {
    if (!this.instance) {
      this.constructions += 1;
      this.instance = new Room(this.state(), this.runtime.envOf(this.name));
    }
    return this.instance;
  }
}

/** The WebSocketPair global: [client end, server end]. */
function makePair(runtime: Runtime) {
  const server = new ServerSocket();
  const client = new ClientSocket(server, runtime);
  server.client = client;
  return { 0: client as unknown as RelaySocket, 1: server };
}

const RealResponse = globalThis.Response;

/** Response, also with the runtime's status 101 and `webSocket` (Node's Response refuses 101). */
class RuntimeResponse extends RealResponse {
  override readonly webSocket: RelaySocket | null;
  constructor(body?: BodyInit | null, init?: ResponseInit) {
    const upgrade = init?.status === 101;
    super(body, upgrade ? { ...init, status: 200 } : init);
    this.webSocket = init?.webSocket ?? null;
    if (upgrade) Object.defineProperty(this, "status", { value: 101 });
  }
}

class AutoResponsePair {
  constructor(
    readonly request: string,
    readonly response: string,
  ) {}
}

/** The Rate Limiting binding: `limit` calls per key per period; a refused call does not count (Cloudflare's docs). */
export class FakeRateLimiter implements RateLimit {
  readonly keys: string[] = [];
  private readonly counts = new Map<string, { since: number; n: number }>();
  constructor(
    private readonly perPeriod: number,
    private readonly periodMs = 60_000,
  ) {}

  async limit({ key }: { key: string }) {
    this.keys.push(key);
    const now = Date.now();
    const entry = this.counts.get(key);
    const current = entry && now - entry.since < this.periodMs ? entry : { since: now, n: 0 };
    if (current.n >= this.perPeriod) return { success: false };
    this.counts.set(key, { since: current.since, n: current.n + 1 });
    return { success: true };
  }
}

/** A SQLite-backed object's storage, in memory (node:sqlite). */
export class FakeSql {
  readonly db = new DatabaseSync(":memory:");
  readonly queries: string[] = [];
  exec(query: string, ...bindings: (string | number | null)[]) {
    this.queries.push(query);
    const rows = this.db.prepare(query).all(...bindings) as Record<string, unknown>[];
    return { toArray: () => rows.map((row) => ({ ...row })) };
  }
}

/**
 * The Budget's storage: its SQL and its one alarm. The runtime runs the alarm
 * only when a test asks (`Runtime.alarm`), so time stays the test's.
 */
export class FakeStorage {
  /** The alarm's time, or null when none is set. */
  alarm: number | null = null;
  /** Every change of the alarm, in order (null: deleted). */
  readonly alarms: (number | null)[] = [];
  constructor(readonly sql: FakeSql = new FakeSql()) {}
  setAlarm(time: number): void {
    this.alarm = time;
    this.alarms.push(time);
  }
  deleteAlarm(): void {
    this.alarm = null;
    this.alarms.push(null);
  }
}

export interface RuntimeOptions {
  env?: Partial<Env>;
  /** New connections per address per minute to /create and /join (wrangler.toml's RATE_LIMITER). */
  perAddress?: number;
  /** New connections per address per minute to /resume (wrangler.toml's RESUME_LIMITER). */
  perAddressResume?: number;
  /** Joins per address per minute to a class already found (wrangler.toml's SESSION_LIMITER). */
  perAddressSession?: number;
  /** Whether a close the object started also reaches its webSocketClose (see test/workerd). */
  closeEventsForServerCloses?: boolean;
}

export const SECRET = "test-relay-secret-0123456789abcdef";
export const SALT = "test-salt";

export class Runtime {
  readonly env: Env;
  /** This runtime's own Worker (its waiting counts are not shared with other tests). */
  readonly worker = createRelay();
  readonly rooms = new Map<string, ObjectHost>();
  readonly limiter: FakeRateLimiter;
  readonly resumeLimiter: FakeRateLimiter;
  readonly sessionLimiter: FakeRateLimiter;
  /** Rooms whose object fails at every event (`failRoom`). */
  readonly failing = new Set<string>();
  /** While the Budget is stalled: what releases the calls that wait. */
  private stall: { released: Promise<void>; release: () => void } | null = null;
  readonly budgetStorage = new FakeStorage();
  readonly budgetSql = this.budgetStorage.sql;
  /** Cloudflare Realtime's API, faked: with the GraphQL API below, the only addresses the relay may fetch. */
  readonly realtime = new FakeRealtime();
  /** Cloudflare's GraphQL Analytics API, faked (asked only when a test sets the analytics settings). */
  readonly graphql = new FakeGraphql();
  budgetInstance: Budget | null = null;
  budgetCalls: { path: string; body: unknown }[] = [];
  /** Makes the budget fail (as if unreachable), when it returns true. */
  budgetFails: (path: string) => boolean = () => false;
  /** Makes the budget slow: a call to this path answers only when the promise settles. */
  budgetWaits: (path: string) => Promise<void> | null = () => null;
  readonly storageTouches: string[] = [];
  readonly closeEventsForServerCloses: boolean;
  private inflight = new Set<Promise<unknown>>();
  /** Errors a handler threw to the runtime (the relay must never let one through). */
  readonly uncaught: unknown[] = [];

  constructor(options: RuntimeOptions = {}) {
    this.closeEventsForServerCloses = options.closeEventsForServerCloses ?? true;
    const settings = wranglerSettings();
    this.limiter = new FakeRateLimiter(options.perAddress ?? settings.rateLimit.limit);
    this.resumeLimiter = new FakeRateLimiter(options.perAddressResume ?? settings.resumeLimit.limit);
    this.sessionLimiter = new FakeRateLimiter(options.perAddressSession ?? settings.sessionLimit.limit);
    const rooms: ObjectNamespace = {
      idFromName: (name) => name,
      get: (id) => ({
        fetch: (input: Request | string, init?: RequestInit) => {
          const request = typeof input === "string" ? new Request(input, init) : input;
          const host = this.host(String(id));
          return this.track(Promise.resolve().then(() => host.room().fetch(request)));
        },
      }),
    };
    const budgets: ObjectNamespace = {
      idFromName: (name) => name,
      get: () => ({
        fetch: async (input: Request | string, init?: RequestInit) => {
          const request = typeof input === "string" ? new Request(input, init) : input;
          const path = new URL(request.url).pathname;
          const body =
            request.method === "POST"
              ? await request
                  .clone()
                  .json()
                  .catch(() => null)
              : null;
          this.budgetCalls.push({ path, body });
          const slow = this.budgetWaits(path);
          if (slow) await slow;
          if (this.budgetFails(path)) throw new Error("budget unreachable");
          return this.budget().fetch(request);
        },
      }),
    };
    this.env = {
      ROOM: rooms,
      BUDGET: budgets,
      RATE_LIMITER: this.limiter,
      RESUME_LIMITER: this.resumeLimiter,
      SESSION_LIMITER: this.sessionLimiter,
      RATE_SALT: SALT,
      RELAY_SECRET: SECRET,
      DAILY_REQUEST_ALLOWANCE: "100000",
      GAME_REQUEST_ESTIMATE: "135",
      MESSAGES_PER_REQUEST: "1",
      ...VOICE_ENV,
      ...options.env,
    };
  }

  /** Puts the runtime's globals in place (undone by vi.unstubAllGlobals). */
  install(): void {
    const runtime = this;
    vi.stubGlobal(
      "WebSocketPair",
      class {
        constructor() {
          // biome-ignore lint/correctness/noConstructorReturn: the runtime's pair is a plain object
          return makePair(runtime);
        }
      },
    );
    vi.stubGlobal("Response", RuntimeResponse);
    vi.stubGlobal("WebSocketRequestResponsePair", AutoResponsePair);
    // No network: the relay's only outbound requests go to the fake Realtime and GraphQL APIs.
    vi.stubGlobal("fetch", (input: Request | string, init?: RequestInit) => {
      const request = new Request(input, init);
      return request.url === GRAPHQL_TEST_URL
        ? runtime.graphql.handle(request)
        : runtime.realtime.handle(request);
    });
  }

  /**
   * Runs the Budget's alarm, as Cloudflare would at its time: only if one is
   * set and due, unless `force` (a second delivery: alarms run at least once).
   * Returns whether it ran.
   */
  async alarm({ force = false } = {}): Promise<boolean> {
    await this.settle();
    const at = this.budgetStorage.alarm;
    if (!force && (at === null || at > Date.now())) return false;
    this.budgetStorage.alarm = null; // the runtime clears it before the handler runs
    await this.track(this.budget().alarm());
    return true;
  }

  /**
   * The env a room's object gets: the relay's, except that in a failing room
   * reading RELAY_SECRET throws, so every event there fails as a bug would.
   */
  envOf(name: string): Env {
    const failing = this.failing;
    return new Proxy(this.env, {
      get(target, key, receiver) {
        if (key === "RELAY_SECRET" && failing.has(name)) throw new Error(`test: room ${name} fails`);
        return Reflect.get(target, key, receiver);
      },
    });
  }

  /** The Budget object stops answering (until `false`): calls to it wait. */
  stallBudget(stalled: boolean): void {
    if (stalled && !this.stall) {
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.stall = { released, release };
      this.budgetWaits = () => this.stall?.released ?? null;
    } else if (!stalled && this.stall) {
      this.stall.release();
      this.stall = null;
      this.budgetWaits = () => null;
    }
  }

  host(name: string): ObjectHost {
    let host = this.rooms.get(name);
    if (!host) {
      host = new ObjectHost(name, this);
      this.rooms.set(name, host);
    }
    return host;
  }

  budget(): Budget {
    if (!this.budgetInstance) this.budgetInstance = new Budget({ storage: this.budgetStorage }, this.env);
    return this.budgetInstance;
  }

  private track<T>(promise: Promise<T>): Promise<T> {
    this.inflight.add(promise);
    const done = () => {
      this.inflight.delete(promise);
      for (const host of this.rooms.values()) for (const s of host.sockets) s.client.wake();
    };
    promise.then(done, (error) => {
      this.uncaught.push(error);
      done();
    });
    return promise;
  }

  /** Delivers an event to the object (built again if it hibernated), in arrival order. */
  dispatch(host: ObjectHost, event: (room: Room) => Promise<unknown>): void {
    this.track(Promise.resolve().then(() => event(host.room())));
  }

  deliverClose(
    server: ServerSocket,
    code: number,
    reason: string,
    clean: boolean,
    handled?: () => void,
  ): void {
    const host = server.owner;
    if (!host) {
      server.removed = true;
      handled?.();
      return;
    }
    this.dispatch(host, async (room) => {
      try {
        await room.webSocketClose(server, code, reason, clean);
      } finally {
        server.removed = true;
        handled?.();
      }
    });
  }

  /** Resolves true when something happened that `client` may wait for, false when all is quiet. */
  async waitForWork(client: ClientSocket): Promise<boolean> {
    if (this.inflight.size === 0) {
      // Let promise chains started by the last events run out.
      await new Promise((resolve) => setImmediate(resolve));
      if (this.inflight.size === 0) return client.events.length > 0;
    }
    await Promise.race([client.onEvent(), Promise.allSettled([...this.inflight])]);
    return true;
  }

  /** Waits until no event is being handled. */
  async settle(): Promise<void> {
    for (let i = 0; i < 1000; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      if (this.inflight.size === 0) return;
      await Promise.allSettled([...this.inflight]);
    }
    throw new Error("the runtime did not settle");
  }

  /** Every room object leaves memory, as after 10 s without events; sockets stay open. */
  hibernate(): void {
    for (const host of this.rooms.values()) host.instance = null;
    this.budgetInstance = null;
  }

  /** Cloudflare restarts the objects: every socket is closed (1006) without telling them. */
  restart(): void {
    for (const name of [...this.rooms.keys()]) this.restartRoom(name);
    this.budgetInstance = null;
  }

  /** Cloudflare restarts (evicts) one room's object: its sockets close (1006), it starts empty; nothing else changes. */
  restartRoom(name: string): void {
    const host = this.rooms.get(name);
    if (!host) return;
    for (const socket of host.sockets) {
      if (socket.client.readyState === OPEN) {
        socket.client.receive({ kind: "close", code: 1006, reason: "" });
        socket.client.readyState = CLOSED;
      }
      socket.readyState = CLOSED;
    }
    this.rooms.delete(name);
  }

  /** A request to the Worker, as Cloudflare would pass it. */
  async request(
    path: string,
    init: { method?: string; headers?: Record<string, string>; country?: string } = {},
  ) {
    const request = new Request(`https://relay.8thrank.app${path}`, {
      method: init.method ?? "GET",
      headers: init.headers ?? {},
    });
    // Cloudflare's request.cf (only the country is read).
    if (init.country !== undefined)
      Object.defineProperty(request, "cf", { value: { country: init.country } });
    return this.track(Promise.resolve().then(() => this.worker.fetch(request, this.env)));
  }
}

export { CLOSED, CLOSING, CONNECTING };
