/**
 * A teacher and up to STUDENTS students, in a separate Room namespace. Per-student
 * encryption stays in the apps. The first four bytes route a sealed frame or
 * handshake between this student and the teacher. Seat numbers are never reused
 * within a class, including after a student leaves and rejoins.
 */
import type { RelaySocket, RoomState } from "./env";
import {
  BUCKET_SIZE,
  type ErrorCode,
  handshakeAttempt,
  MINUTE,
  message,
  REPORT_EVERY_MS,
  ROOM_LIFE_MS,
  readControl,
  readSealed,
  refillBucket,
  refusal,
  SEALED_SIZE,
  SUBPROTOCOL,
  sayError,
  trySend,
} from "./protocol";

/** The most students a class may hold (owner, 2026-12-20; ten before). */
export const STUDENTS = 25;
/** A create that asks for no class size, or not 1..STUDENTS, holds ten: what 0.9.5 apps expect. */
const DEFAULT_STUDENTS = 10;
/** Join attempts a class takes a minute from all addresses: room for the whole class to retry. */
const joinAttempts = (cap: number) => 2 * cap + 10;
/** The class size a create asks for (`?students=`): a whole number 1..STUDENTS, else DEFAULT_STUDENTS. */
function classSize(asked: string | null): number {
  const n = Number(asked);
  return /^[1-9][0-9]*$/.test(asked ?? "") && n <= STUDENTS ? n : DEFAULT_STUDENTS;
}
export const SESSION_PATH = /^\/v2\/(create|join)\/session\/([A-Z0-9]{5})$/;
interface Seat {
  kind: "session";
  id: number;
  since: number;
  gone: boolean;
  ready: boolean;
  tokens: number;
  filled: number;
}
interface Host extends Seat {
  /** The class size, fixed at create. Absent in a class an earlier relay created (ten), which a deploy leaves running. */
  cap?: number;
  lease: string;
  next: number;
  window: number;
  attempts: number;
  reported: number;
  connections: number;
  messages: number;
}
function seat(ws: RelaySocket) {
  const value = ws.deserializeAttachment() as Seat | null;
  return value?.kind === "session" ? value : null;
}
const capOf = (host: Host) => host.cap ?? DEFAULT_STUDENTS;
interface Usage {
  session: string;
  connections: number;
  messages: number;
  end: boolean;
}
export class Classroom {
  constructor(
    private ctx: RoomState,
    private reserve: (body: Pick<Usage, "connections" | "session">) => Promise<{ ok: boolean }>,
    private reportLater: (body: Usage) => void,
  ) {}
  owns(ws: RelaySocket) {
    return !!seat(ws);
  }
  private members() {
    return this.ctx.getWebSockets().flatMap((ws) => {
      const s = seat(ws);
      return s && !s.gone ? [{ ws, s }] : [];
    });
  }
  private host() {
    const host = this.members().find((m) => m.s.id === 0);
    return host && { ws: host.ws, s: host.s as Host };
  }
  private report(host: Host, end: boolean) {
    // Snapshot before scheduling. New messages accrue against the next report.
    this.reportLater({ session: host.lease, connections: host.connections, messages: host.messages, end });
    host.connections = 0;
    host.messages = 0;
    host.reported = Date.now();
  }
  private async expire() {
    const now = Date.now();
    const host = this.host();
    if (host && now - host.s.since >= ROOM_LIFE_MS) {
      await this.close(host.ws, "expired");
      return;
    }
    for (const { ws, s } of this.members()) {
      if (!s.ready && now - s.since >= MINUTE) await this.close(ws, "timeout");
    }
  }
  async connect(create: boolean, students: string | null): Promise<Response> {
    await this.expire();
    const host = this.host();
    const now = Date.now();
    const deny = (code: ErrorCode) => refusal(code, {}, SUBPROTOCOL);
    const s: Seat = {
      kind: "session",
      id: 0,
      since: now,
      gone: false,
      ready: create,
      tokens: BUCKET_SIZE,
      filled: now,
    };
    if (host) {
      const h = host.s;
      h.connections++;
      if (now - h.window >= MINUTE) {
        h.window = now;
        h.attempts = 0;
      }
      if (!create) h.attempts++;
      host.ws.serializeAttachment(h);
      if (create) return deny("in-use");
      if (h.attempts > joinAttempts(capOf(h))) return deny("rate-limited");
      if (this.members().length > capOf(h)) return deny("busy");
      s.id = ++h.next;
      host.ws.serializeAttachment(h);
    } else {
      // The Worker translates a miss to the usual WebSocket refusal.
      if (!create) return new Response(null, { status: 404 });
      const lease = crypto.randomUUID();
      if (!(await this.reserve({ session: lease, connections: 1 })).ok) return deny("full");
      const cap = classSize(students);
      Object.assign(s, {
        cap,
        lease,
        next: 0,
        window: now,
        attempts: 0,
        reported: now,
        connections: 0,
        messages: 0,
        tokens: BUCKET_SIZE * cap,
      });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment(s);
    if (host) {
      trySend(pair[1], message("joined", { id: s.id }));
      if (!trySend(host.ws, message("join", { id: s.id }))) await this.close(pair[1], "creator-away");
    } else trySend(pair[1], message("created"));
    return new Response(null, {
      status: 101,
      webSocket: pair[0],
      headers: { "Sec-WebSocket-Protocol": SUBPROTOCOL },
    });
  }
  async receive(ws: RelaySocket, data: string | ArrayBuffer) {
    await this.expire();
    const host = this.host();
    const s = ws === host?.ws ? host.s : seat(ws);
    if (!s || s.gone) return;
    if (!host) return this.close(ws, "creator-away");
    const now = Date.now();
    host.s.messages++;
    if (now - host.s.reported >= REPORT_EVERY_MS) this.report(host.s, false);
    host.ws.serializeAttachment(host.s);
    refillBucket(s, now, s.id === 0 ? capOf(host.s) : 1);
    s.tokens--;
    if (s.tokens < 0) return this.close(ws, "too-fast");
    ws.serializeAttachment(s);
    const peers = this.members();
    if (typeof data === "string") {
      const action = readControl(data);
      if (s.id !== 0 || action?.type !== "reject" || !action.id) return this.close(ws, "bad-frame");
      const student = peers.find((p) => p.s.id === action.id);
      if (student) await this.close(student.ws, "wrong-code");
      return;
    }
    const bytes = new Uint8Array(data);
    const payload = bytes.subarray(4);
    const role = s.id === 0 ? "creator" : "joiner";
    const sealed = payload.length === SEALED_SIZE ? readSealed(payload, role) : null;
    if (!sealed && handshakeAttempt(payload, role) !== 1) return this.close(ws, "bad-frame");
    const id = new DataView(data).getUint32(0);
    if (!id || (s.id !== 0 && id !== s.id) || (sealed && sealed.game !== id))
      return this.close(ws, "bad-frame");
    const dest = s.id === 0 ? peers.find((p) => p.s.id === id) : host;
    if (!dest) return; // an in-flight update crossed a leave
    if (sealed && s.id === 0 && !dest.s.ready) {
      dest.s.ready = true;
      dest.ws.serializeAttachment(dest.s);
    }
    if (!trySend(dest.ws, bytes)) await this.close(dest.ws, "relay-error");
  }
  async close(ws: RelaySocket, reason?: ErrorCode) {
    const s = seat(ws);
    if (!s || s.gone) return;
    s.gone = true;
    ws.serializeAttachment(s);
    if (reason) sayError(ws, reason);
    if (s.id === 0) {
      for (const student of this.members()) await this.close(student.ws, "cancelled");
      this.report(s as Host, true);
    } else {
      const host = this.host();
      if (host) trySend(host.ws, message("left", { id: s.id }));
    }
  }
}
