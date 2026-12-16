/**
 * Property tests (fast-check): whatever arrives, in whatever order, with the
 * room hibernating or the clock moving, the relay never throws to the runtime,
 * never touches a Room's storage or the console, never lets a frame cross into
 * another room, answers only messages of the contract, and its fresh stamps
 * keep rising within a life of the room's object and stay above every stamp
 * floor shown. Decoders never throw on any input; the Budget stores only the
 * date and numbers whatever it is sent. Each run has a relay of its own.
 */

import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { Budget, MID, SESSION_ID } from "../src/budget";
import type { Env } from "../src/env";
import {
  fromBase64url,
  handshakeAttempt,
  ROOM_PATTERN,
  readControl,
  readSealed,
  SEALED_SIZE,
  STAMPED_SIZE,
  VERSION,
} from "../src/protocol";
import { readFloor, readReceipt, readTicket } from "../src/signing";
import { countryOf, readCountries, readStats } from "../src/stats";
import { CALL_PATTERN } from "../src/voice";
import {
  type App,
  type ClientEvent,
  floor,
  newRoom,
  readStamped,
  receiptBytes,
  resend,
  resume,
  sealed,
  startGame,
} from "./client";
import { VOICE_ENV } from "./fake-realtime";
import { setUp, tearDown } from "./fakes";
import { FakeStorage } from "./runtime";

afterEach(tearDown);

const RELAY_TYPES = new Set([
  "created",
  "joined",
  "peer",
  "ticket",
  "receipt",
  "resumed",
  "error",
  "voice-ready",
  "voice-answer",
  "voice-offer",
  "voice-peer",
  "voice-unavailable",
  "voice-closed",
]);
type Seat = "creator" | "joiner";

const op = fc.oneof(
  fc.record({
    kind: fc.constant("sealed" as const),
    game: fc.integer({ min: 0, max: 3 }),
    seq: fc.nat(2000),
  }),
  fc.record({
    kind: fc.constant("bytes" as const),
    bytes: fc.uint8Array({ maxLength: STAMPED_SIZE + 32 }),
    header: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant("text" as const),
    text: fc.oneof(
      fc.string({ maxLength: 300 }),
      fc.constantFrom(
        '{"type":"start"}',
        '{"type":"cancel"}',
        '{"type":"failed"}',
        '{"type":"resume"}',
        '{"type":"voice-check","call":"call0001xxxxxxxxxxxxxx"}',
        '{"type":"voice-open","call":"call0001xxxxxxxxxxxxxx","sdp":"v=0\\r\\nm=audio 9 X 111\\r\\na=mid:0\\r\\n"}',
        '{"type":"voice-answer","call":"call0001xxxxxxxxxxxxxx","sdp":"v=0\\r\\n"}',
        '{"type":"voice-close","call":"call0001xxxxxxxxxxxxxx"}',
        "ping",
      ),
      fc.jsonValue().map((v) => JSON.stringify(v)),
    ),
  }),
  fc.record({ kind: fc.constant("resend" as const) }),
  fc.record({ kind: fc.constant("drop" as const), clean: fc.boolean() }),
  fc.record({ kind: fc.constant("hibernate" as const) }),
  fc.record({ kind: fc.constant("time" as const), ms: fc.integer({ min: -2000, max: 20_000 }) }),
);
const step = fc.record({
  room: fc.integer({ min: 0, max: 1 }),
  seat: fc.constantFrom<Seat>("creator", "joiner"),
  op,
});

interface RoomRun {
  g: Awaited<ReturnType<typeof startGame>>;
  apps: Record<Seat, App>;
  closed: Record<Seat, boolean>;
  lastSent: Partial<Record<Seat, { frame: Uint8Array; receipt?: Uint8Array }>>;
  /**
   * Fresh stamps, in the order their receipts came, per life of the room's object
   * (a new life begins when the object leaves memory with no socket left: a restart).
   */
  lives: number[][];
  /** The floors shown since the last restart: new stamps must be above them. */
  floors: number[];
  /** New sealed frames sent and not receipted yet. */
  pending: { seat: Seat; seq: number }[];
  /** Each seat's last sealed frame sent (for its receipt), and its highest stamp with proof (the floor it shows on resume). */
  lastFrame: Partial<Record<Seat, Uint8Array>>;
  best: Partial<Record<Seat, { stamp: number; receipt: Uint8Array; frame: Uint8Array }>>;
}

test("random traffic in two rooms: no throw, no storage, no leak between rooms, only contract messages, rising stamps", async () => {
  await fc.assert(
    fc.asyncProperty(fc.array(step, { minLength: 1, maxLength: 40 }), async (steps) => {
      const relay = setUp();
      try {
        const runs: RoomRun[] = [];
        for (let i = 0; i < 2; i++) {
          const g = await startGame(relay, newRoom());
          runs.push({
            g,
            apps: { creator: g.creator, joiner: g.joiner },
            closed: { creator: false, joiner: false },
            lastSent: {},
            lives: [[]],
            floors: [],
            pending: [],
            lastFrame: {},
            best: {},
          });
        }
        const run = (room: number) => {
          const r = runs[room];
          if (!r) throw new Error(`no room ${room}`);
          return r;
        };

        const drain = async (room: number, seat: Seat) => {
          const r = run(room);
          for (;;) {
            const event: ClientEvent | undefined = await r.apps[seat].link.next();
            if (!event) return;
            if (r.closed[seat] && event.kind !== "close") throw new Error("a message after the close");
            if (event.kind === "close") {
              r.closed[seat] = true;
              r.pending = r.pending.filter((p) => p.seat !== seat);
              continue;
            }
            if (event.kind === "binary") {
              // Only stamped frames of this room (every frame sent carries its room's mark).
              expect(event.bytes.byteLength).toBe(STAMPED_SIZE);
              expect(event.bytes[24 + 40]).toBe(0xa0 + room);
              const { stamp, receipt, frame } = readStamped(event.bytes);
              if (stamp > (r.best[seat]?.stamp ?? 0)) r.best[seat] = { stamp, receipt, frame };
              continue;
            }
            if (event.text === "pong") continue;
            const message = JSON.parse(event.text);
            expect(RELAY_TYPES.has(message.type), event.text).toBe(true);
            const at = r.pending.findIndex((p) => p.seat === seat && p.seq === message.seq);
            if (message.type === "receipt") {
              if (at >= 0) {
                r.pending.splice(at, 1);
                const life = r.lives[r.lives.length - 1];
                life?.push(message.stamp);
                for (const shown of r.floors) expect(message.stamp).toBeGreaterThan(shown);
              }
              const sent = r.lastSent[seat];
              if (sent) sent.receipt = receiptBytes(message);
              const frame = r.lastFrame[seat];
              if (frame && message.stamp > (r.best[seat]?.stamp ?? 0)) {
                r.best[seat] = { stamp: message.stamp, receipt: receiptBytes(message), frame };
              }
            } else if (message.type === "error" && message.code === "rate" && at >= 0) {
              r.pending.splice(at, 1); // dropped: no stamp
            }
          }
        };
        const mark = (bytes: Uint8Array, room: number) => {
          if (bytes.byteLength > 40) bytes[40] = 0xa0 + room;
          return bytes;
        };

        for (const { room, seat, op } of steps) {
          const r = run(room);
          if (r.closed[seat]) {
            // As the contract's app does: its highest stamp, with its proof, as a floor.
            const best = r.best[seat];
            const extra = best ? { floor: await floor(best.receipt, best.frame) } : {};
            if (best) r.floors.push(best.stamp);
            r.apps[seat] = await resume(relay, r.g.room, r.g.tickets[seat], extra);
            r.closed[seat] = false;
          }
          const app = r.apps[seat];
          switch (op.kind) {
            case "sealed": {
              const frame = mark(sealed(seat, op.game, op.seq), room);
              r.lastSent[seat] = { frame };
              r.lastFrame[seat] = frame;
              r.pending.push({ seat, seq: op.seq });
              app.send(frame);
              break;
            }
            case "bytes": {
              const bytes = op.bytes.slice();
              if (op.header && bytes.byteLength >= 4) bytes.set([VERSION, 2, seat === "creator" ? 0 : 1, 0]);
              mark(bytes, room);
              if (bytes.byteLength === SEALED_SIZE || bytes.byteLength === STAMPED_SIZE)
                r.lastFrame[seat] = bytes.slice(0, SEALED_SIZE);
              app.send(bytes);
              break;
            }
            case "text":
              app.send(op.text);
              break;
            case "resend": {
              const sent = r.lastSent[seat];
              if (sent?.receipt) {
                r.lastFrame[seat] = sent.frame;
                app.send(resend(sent.frame, sent.receipt));
              }
              break;
            }
            case "drop":
              if (op.clean) app.link.close(1000, "bye");
              else app.link.drop();
              r.closed[seat] = true;
              r.pending = r.pending.filter((p) => p.seat !== seat);
              break;
            case "hibernate":
              await relay.settle();
              for (const other of runs) {
                // No socket left: the object's memory goes with nothing to rebuild it from. A new
                // life holds only the floors shown in it: a new stamp may equal one given before,
                // to a frame the resuming app never saw (docs/online-relay-protocol.md §3.3).
                if (other.closed.creator && other.closed.joiner) {
                  other.lives.push([]);
                  other.floors = [];
                }
              }
              await relay.hibernate();
              break;
            case "time":
              await relay.advance(op.ms);
              break;
          }
          await relay.settle();
          for (const other of [0, 1]) for (const s of ["creator", "joiner"] as const) await drain(other, s);
        }
        for (const { lives } of runs) {
          for (const fresh of lives) {
            for (let i = 1; i < fresh.length; i++) expect(fresh[i]).toBeGreaterThan(fresh[i - 1] ?? 0);
          }
        }
      } finally {
        await tearDown();
      }
    }),
    { numRuns: 120 },
  );
});

test("decoders never throw, whatever bytes or text they get", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.uint8Array({ maxLength: STAMPED_SIZE + 32 }),
      fc.string({ maxLength: 400 }),
      fc.anything(),
      async (bytes, text, value) => {
        const b = new Uint8Array(bytes);
        readSealed(b, "creator");
        readSealed(b, "joiner");
        handshakeAttempt(b, "creator");
        readControl(text);
        fromBase64url(text);
        await readTicket(["s"], "ABCDE", b);
        await readFloor(["s"], "ABCDE", 1, b);
        await readReceipt(["s"], "ABCDE", 1, b.slice(0, SEALED_SIZE), b.slice(SEALED_SIZE));
        readStats(value);
        readCountries(value);
        countryOf(value);
      },
    ),
    { numRuns: 500 },
  );
});

test("whatever a report sends, the Budget stores only the date and whole numbers under known names", async () => {
  const env = {
    DAILY_REQUEST_ALLOWANCE: "100000",
    GAME_REQUEST_ESTIMATE: "135",
    MESSAGES_PER_REQUEST: "1",
    ...VOICE_ENV,
  } as Env;
  // The planted room, call, session and tracks are the only good ones: a random one of the right
  // shape (a random "00000" is a well-formed room code) is left out.
  const [room, call] = ["7KQ2M", "call0001xxxxxxxxxxxxxx"];
  const goodMids = (m: unknown) =>
    Array.isArray(m) &&
    m.length >= 1 &&
    m.length <= 4 &&
    m.every((x) => typeof x === "string" && MID.test(x));
  const voiceBody = fc.record({
    room: fc.oneof(
      fc.constant(room),
      fc.string({ maxLength: 6 }).filter((r) => !ROOM_PATTERN.test(r)),
    ),
    call: fc.oneof(
      fc.constant(call),
      fc.string({ maxLength: 24 }).filter((c) => !CALL_PATTERN.test(c)),
    ),
    seat: fc.oneof(fc.constantFrom(0, 1), fc.anything()),
    session: fc.oneof(
      fc.constant("5e55"),
      fc.anything().filter((v) => !(typeof v === "string" && SESSION_ID.test(v))),
    ),
    mids: fc.oneof(
      fc.constant(["0", "r1"]),
      fc.anything().filter((m) => !goodMids(m)),
    ),
  });
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          fc.tuple(fc.constantFrom("/check", "/start", "/report"), fc.anything()),
          fc.tuple(
            fc.constantFrom("/voice/check", "/voice/start", "/voice/sessions", "/voice/renew", "/voice/end"),
            fc.oneof(voiceBody, fc.anything()),
          ),
        ),
        { maxLength: 8 },
      ),
      async (calls) => {
        const storage = new FakeStorage();
        const sql = storage.sql;
        const budget = new Budget({ storage }, env);
        for (const [path, body] of calls) {
          let text: string;
          try {
            text = JSON.stringify(body) ?? "";
          } catch {
            text = "";
          }
          await budget.fetch(new Request(`https://budget${path}`, { method: "POST", body: text }));
        }
        for (const row of sql.db.prepare("SELECT * FROM days").all() as Record<string, unknown>[]) {
          expect(row.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
          for (const column of ["games", "ended", "connections", "messages", "calls", "cap", "allowance"]) {
            expect(Number.isInteger(row[column]), column).toBe(true);
          }
          const stats = JSON.parse(String(row.stats));
          expect(readStats(stats)).toEqual(stats);
          const countries = JSON.parse(String(row.countries));
          expect(readCountries(countries)).toEqual(countries);
        }
        for (const row of sql.db.prepare("SELECT * FROM voice_period").all() as Record<string, unknown>[]) {
          expect(row.period).toMatch(/^\d{4}-\d{2}$/);
          for (const column of ["reserved", "ended", "calls"])
            expect(Number.isInteger(row[column]), column).toBe(true);
        }
        for (const row of sql.db.prepare("SELECT * FROM voice_lease").all() as Record<string, unknown>[]) {
          expect(row.room).toBe(room);
          expect(row.call).toBe(call);
          const sessions = JSON.parse(String(row.sessions)) as Record<
            string,
            { session: string; mids: string[] }
          >;
          for (const [seat, tracks] of Object.entries(sessions)) {
            expect(["0", "1"]).toContain(seat);
            expect(tracks).toEqual({ session: "5e55", mids: ["0", "r1"] });
          }
        }
      },
    ),
    { numRuns: 200 },
  );
});
