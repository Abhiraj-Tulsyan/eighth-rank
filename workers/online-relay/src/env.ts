/**
 * The relay's bindings and settings (wrangler.toml), and the few Cloudflare
 * Workers interfaces it uses, declared here so the relay needs no
 * @cloudflare/workers-types package (as the error relay does).
 *
 * The Room object gets a `RoomState` that has no `storage` at all, so the
 * compiler already refuses a Room that touches storage (design §5.2).
 */

/** The Rate Limiting binding (https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/). */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** A Durable Object's id; the relay only passes it back to `get`. */
export type ObjectId = unknown;

/** What the relay calls on another object: its `fetch`. */
export interface ObjectStub {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface ObjectNamespace {
  idFromName(name: string): ObjectId;
  get(id: ObjectId): ObjectStub;
}

/**
 * The server end of a WebSocket inside the Workers runtime, with the
 * hibernation API's attachment (at most 16 KB, gone when the socket closes).
 */
export interface RelaySocket {
  readonly readyState: number;
  send(data: string | ArrayBuffer | Uint8Array): void;
  close(code?: number, reason?: string): void;
  /** For a socket that is not hibernatable (a refusal): accept it, then send and close. */
  accept(): void;
  serializeAttachment(value: unknown): void;
  deserializeAttachment(): unknown;
}

/** The part of a Durable Object's state the Room may use: hibernatable sockets, nothing else. */
export interface RoomState {
  acceptWebSocket(ws: RelaySocket, tags?: string[]): void;
  getWebSockets(tag?: string): RelaySocket[];
  setWebSocketAutoResponse(pair?: unknown): void;
}

/** A SQLite-backed object's SQL API (https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). */
export interface SqlStorage {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
}

/**
 * The part of a Durable Object's state the Budget uses: its SQL, and its one
 * alarm (https://developers.cloudflare.com/durable-objects/api/alarms/), which
 * ends voice leases that nobody renewed.
 */
export interface BudgetState {
  storage: {
    sql: SqlStorage;
    setAlarm(scheduledTime: number): void | Promise<void>;
    deleteAlarm(): void | Promise<void>;
  };
}

export interface Env {
  /** One Room object per room (the first 5 characters of a game code). */
  ROOM: ObjectNamespace;
  /** One Budget object for the whole relay ("budget"). */
  BUDGET: ObjectNamespace;
  /** New connections per address per minute to /create and /join (anything but /resume and joins to a class already found). */
  RATE_LIMITER: RateLimit;
  /**
   * New connections per address per minute to /resume: a limit of its own, so
   * the games of one network that all reconnect at once (a Wi-Fi change, a
   * relay restart) are not refused (docs/online-multi-game-plan.md §5.6, §7).
   */
  RESUME_LIMITER?: RateLimit;
  /**
   * Joins per address per minute to one class the Worker found in the last
   * minute: a limit of its own, so a full class on one Wi-Fi can use all of its
   * room's join attempts (docs/online-relay-protocol.md §5.5). Without it, those
   * joins are checked against RATE_LIMITER under the same key.
   */
  SESSION_LIMITER?: RateLimit;
  /** Secret: mixed into the hash of the address, which is the rate limit's key. */
  RATE_SALT?: string;
  /** Secret: signs receipts and seat tickets. */
  RELAY_SECRET?: string;
  /** Secret, optional: the previous RELAY_SECRET, still accepted while the secret is changed. */
  RELAY_SECRET_OLD?: string;
  /** Secret: the bearer token for GET /v1/stats (without it, the endpoint answers 404). */
  STATS_TOKEN?: string;
  /** Durable Object requests a day on the plan (free plan: 100,000). */
  DAILY_REQUEST_ALLOWANCE?: string;
  /** Requests one game is expected to use (design §14: about 135 at 1:1). */
  GAME_REQUEST_ESTIMATE?: string;
  /** Incoming WebSocket messages that make one request: 1, or 20 if Cloudflare confirms 20:1 on the free plan. */
  MESSAGES_PER_REQUEST?: string;
  // Voice calls (src/voice.ts). All are Worker secrets, never `[vars]`: missing or invalid means voice is off.
  /** Secret: the Cloudflare Realtime SFU app's id. */
  REALTIME_APP_ID?: string;
  /** Secret: the Realtime SFU app's secret (the bearer token of its API). */
  REALTIME_APP_SECRET?: string;
  /** Secret: the most voice egress a month may use, in GB (10⁹ bytes), as the relay estimates it. */
  VOICE_MONTHLY_LIMIT_GB?: string;
  /** Secret, optional: the longest call in minutes (5–240; 120). */
  VOICE_MAX_CALL_MINUTES?: string;
  /** Secret, optional: the estimate per listener in kbit/s (48–200; 80). */
  VOICE_ESTIMATE_KBITS?: string;
  /** Secret, optional: the day of the month a voice period starts (1–28; 1). */
  VOICE_PERIOD_START_DAY?: string;
  /** Optional, tests and local fakes only: the Realtime API's base (https://rtc.live.cloudflare.com/v1). */
  REALTIME_API_BASE?: string;
  // Cloudflare's measured voice egress (src/usage.ts): Worker secrets, both optional; without them the meter alone decides.
  /** Secret, optional: the Cloudflare account's id (32 hex characters). */
  CF_ACCOUNT_ID?: string;
  /** Secret, optional: an API token with Account Analytics: Read only. */
  CF_ANALYTICS_TOKEN?: string;
  /** Optional, tests and local fakes only: the GraphQL API's address (https://api.cloudflare.com/client/v4/graphql). */
  CF_GRAPHQL_URL?: string;
}

/** The Workers runtime's globals the relay uses (not in TypeScript's WebWorker library). */
declare global {
  const WebSocketPair: { new (): { 0: RelaySocket; 1: RelaySocket } };
  class WebSocketRequestResponsePair {
    constructor(request: string, response: string);
  }
  interface ResponseInit {
    webSocket?: RelaySocket | null;
  }
  interface Response {
    /** The client end of an accepted WebSocket (a 101 answer), else null. */
    readonly webSocket: RelaySocket | null;
  }
}
