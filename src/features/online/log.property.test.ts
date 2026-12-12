// Properties of the online game log (docs/online-play.md §6, §8, §15 "Frontend units"):
// - any order of arrival, with any frames repeated or stamped twice, gives the same game,
//   clocks and result once the log is ordered;
// - two apps that each hear the frames in their own order agree;
// - an honest player is charged exactly their think time (round trip under 0.5 s);
// - a modified app gains at most 0.5 s per move and cannot touch the other player's clock;
// - chat said anywhere, by either player, changes nothing in the game.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  currentPosition,
  type Game,
  legalDests,
  needsPromotion,
  newGame,
  outcomeOf,
  playMove,
} from "@/features/game/game";
import { type EventBody, type GameSetup, type LogEvent, replay, type Seat, seatOf } from "./log";
import { LAG_MS } from "./onlineClock";

/** Thousands of replays: slow under coverage instrumentation and on slower CI machines (CPU, no waiting). */
const SLOW = { timeout: 120_000 };

const SETUP: GameSetup = { timeControl: { minutes: 3, increment: 2 }, creatorColor: "black" };

interface Turn {
  choice: number;
  think: number;
  rtt: number;
}

interface Extra {
  seat: Seat;
  /** Where in the game (0–1 of its length) the frame is sent. */
  at: number;
  kind:
    | "flagClaim"
    | "drawOffer"
    | "drawAccept"
    | "drawDecline"
    | "resign"
    | "abort"
    | "rematchOffer"
    | "rematchAccept"
    | "chat";
  /** Which of the other seat's offers an answer names. */
  pick: number;
}

const turnArb = fc.record({
  choice: fc.nat(),
  // Now and then a think long enough for a flag to fall (3+2 has 180 s).
  think: fc.oneof(
    { arbitrary: fc.integer({ min: 0, max: 4_000 }), weight: 120 },
    { arbitrary: fc.integer({ min: 150_000, max: 250_000 }), weight: 1 },
  ),
  rtt: fc.integer({ min: 0, max: 1_500 }),
});
const extraArb = fc.record({
  seat: fc.constantFrom<Seat>("creator", "joiner"),
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  kind: fc.oneof(
    { arbitrary: fc.constantFrom<Extra["kind"]>("flagClaim", "drawOffer", "drawDecline"), weight: 12 },
    { arbitrary: fc.constantFrom<Extra["kind"]>("drawAccept", "rematchOffer", "rematchAccept"), weight: 3 },
    { arbitrary: fc.constantFrom<Extra["kind"]>("resign", "abort"), weight: 1 },
  ),
  pick: fc.nat(),
});

/** A chat message from either seat at any moment (it takes a sequence number like any frame). */
const chatArb = fc.record({
  seat: fc.constantFrom<Seat>("creator", "joiner"),
  at: fc.double({ min: 0, max: 1, noNaN: true }),
  kind: fc.constant<Extra["kind"]>("chat"),
  pick: fc.nat(),
});

/** A legal move chosen by `choice` (the dests in a fixed order), or null when the game is over. */
function pickMove(game: Game, choice: number): Game | null {
  if (outcomeOf(game)) return null;
  const pos = currentPosition(game);
  const all = [...legalDests(pos)].flatMap(([from, tos]) => tos.map((to) => [from, to] as const)).sort();
  const move = all[choice % all.length];
  if (!move) return null;
  return playMove(game, move[0], move[1], needsPromotion(pos, move[0], move[1]) ? "queen" : undefined);
}

/**
 * A game as the relay would stamp it: honest moves (each stamped think + round trip after the
 * last), plus other frames at random moments. Sequence numbers follow each seat's stamps.
 */
function buildLog(turns: readonly Turn[], extras: readonly Extra[]): LogEvent[] {
  const frames: { sender: Seat; stamp: number; body: EventBody | { pending: Extra } }[] = [];
  let game = newGame();
  let stamp = 10_000;
  for (const turn of turns) {
    const next = pickMove(game, turn.choice);
    if (!next) break;
    const mover = seatOf(SETUP, currentPosition(game).turn);
    stamp += turn.think + turn.rtt;
    const played = next.moves.at(-1);
    if (!played) break;
    frames.push({
      sender: mover,
      stamp,
      body: { type: "move", ply: game.moves.length, uci: played.uci, thinkMs: turn.think },
    });
    game = next;
  }
  const end = stamp + 5_000;
  for (const extra of extras) {
    // Whole milliseconds: a frame can share its stamp with a frame of the other sender (after a
    // relay restart, frames of the two senders can; the order is then by sender, then seq).
    frames.push({
      sender: extra.seat,
      stamp: 10_000 + Math.floor(extra.at * (end - 10_000)),
      body: { pending: extra },
    });
  }
  // Sequence numbers in each seat's stamp order; then answers name an offer of the other seat.
  const seqs: Record<Seat, number> = { creator: 0, joiner: 0 };
  const offers: Record<Seat, number[]> = { creator: [], joiner: [] };
  const sorted = [...frames].sort((a, b) => a.stamp - b.stamp);
  const numbered = sorted.map((f) => {
    seqs[f.sender] += 1;
    const seq = seqs[f.sender];
    if ("pending" in f.body && f.body.pending.kind === "drawOffer") offers[f.sender].push(seq);
    return { ...f, seq };
  });
  return numbered.map(({ sender, seq, stamp: at, body }): LogEvent => {
    if (!("pending" in body)) return { sender, seq, stamp: at, body };
    const { kind, pick } = body.pending;
    const theirs = offers[sender === "creator" ? "joiner" : "creator"];
    const offer = theirs.length > 0 ? (theirs[pick % theirs.length] ?? 0) : pick;
    const resolved: EventBody =
      kind === "drawAccept" || kind === "drawDecline"
        ? { type: kind, offerSeq: offer }
        : kind === "drawOffer"
          ? { type: kind, ply: pick % 40 }
          : kind === "chat"
            ? { type: "chat", text: ["gg", "e2e4", "<b>draw?</b>", "नमस्ते"][pick % 4] ?? "" }
            : { type: kind };
    return { sender, seq, stamp: at, body: resolved };
  });
}

/** `events` in the order given by `keys`, with some repeated (some of those stamped again, later). */
function scramble(
  events: readonly LogEvent[],
  keys: readonly number[],
  repeats: readonly number[],
): LogEvent[] {
  const extra = repeats.flatMap((r, i) => {
    const e = events[r % Math.max(1, events.length)];
    if (!e) return [];
    return [i % 2 === 0 ? e : { ...e, stamp: e.stamp + 1 + (r % 50_000) }];
  });
  const all = [...events, ...extra];
  return all
    .map((e, i) => ({ e, k: keys[i % Math.max(1, keys.length)] ?? 0, i }))
    .sort((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.e);
}

const logArb = fc
  .tuple(
    fc.array(turnArb, { minLength: 10, maxLength: 120, size: "large" }),
    fc.array(extraArb, { maxLength: 12 }),
  )
  .map(([turns, extras]) => buildLog(turns, extras));

describe("the order of arrival does not matter", () => {
  it("gives the same game, clocks, offers and result for any order, repeats and second stamps", SLOW, () => {
    const ends = new Map<string, number>();
    let plies = 0;
    fc.assert(
      fc.property(
        logArb,
        fc.array(fc.nat()),
        fc.array(fc.nat(), { maxLength: 10 }),
        (events, keys, repeats) => {
          const state = replay(SETUP, events);
          expect(replay(SETUP, scramble(events, keys, repeats))).toEqual(state);
          const kind = state.end?.kind === "over" ? state.end.outcome.kind : (state.end?.kind ?? "going");
          ends.set(kind, (ends.get(kind) ?? 0) + 1);
          plies += state.game.moves.length;
        },
      ),
      { numRuns: 300 },
    );
    // The generated games are varied: long games, and many ways of ending (or not yet).
    expect(plies / 300).toBeGreaterThan(10);
    expect(ends.size).toBeGreaterThanOrEqual(4);
  });

  it("lets two apps that hear the frames in their own orders agree", SLOW, () => {
    fc.assert(
      fc.property(
        logArb,
        fc.array(fc.nat()),
        fc.array(fc.nat()),
        fc.array(fc.nat(), { maxLength: 6 }),
        fc.array(fc.nat(), { maxLength: 6 }),
        (events, keysA, keysB, repeatsA, repeatsB) => {
          // Each app gets its own frames back as receipts and the friend's forwarded, in its own
          // order; frames sent again arrive twice. Syncs (§8) then give each side the other's
          // stamps, so in the end both hold the same frames.
          const a = scramble(events, keysA, repeatsA);
          const b = scramble(events, keysB, repeatsB);
          const both = [...a, ...b];
          const stateA = replay(SETUP, [...a, ...b.filter((e) => !a.includes(e))]);
          const stateB = replay(SETUP, [...b, ...a.filter((e) => !b.includes(e))]);
          expect(stateA).toEqual(stateB);
          expect(stateA).toEqual(replay(SETUP, both));
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("flaky connections: resends, corrected stamps, any arrival", () => {
  // Each app holds the friend's messages with the stamps the relay forwarded (the receiver's
  // copies) and its own with the stamps of their receipts. A message resent without its receipt
  // gets a second, later stamp: until the friend's sync reports the stamp it holds, the sender's
  // app knows only the later one.
  const viewOf = (events: readonly LogEvent[], me: Seat, resent: readonly number[]): LogEvent[] =>
    events.map((e, i) => {
      if (e.sender !== me) return { ...e, copy: "receiver" };
      const later = resent[i % Math.max(1, resent.length)] ?? 0;
      return { ...e, stamp: e.stamp + (later % 3 === 0 ? later : 0), copy: "sender" };
    });

  it("never calls a legal game illegal, at any moment, whatever was resent", SLOW, () => {
    fc.assert(
      fc.property(
        logArb,
        fc.constantFrom<Seat>("creator", "joiner"),
        fc.array(fc.integer({ min: 0, max: 400_000 })),
        fc.array(fc.nat()),
        fc.nat(),
        (events, me, resent, keys, cut) => {
          const held = scramble(viewOf(events, me, resent), keys, []);
          // Any part of it, as it stands at some moment.
          const part = held.slice(0, cut % (held.length + 1));
          expect(replay(SETUP, part).end?.kind).not.toBe("illegal");
          expect(replay(SETUP, held).end?.kind).not.toBe("illegal");
        },
      ),
      { numRuns: 300 },
    );
  });

  it("brings both apps to the same game once the syncs have reported each side's stamps", SLOW, () => {
    fc.assert(
      fc.property(
        logArb,
        fc.array(fc.integer({ min: 0, max: 400_000 })),
        fc.array(fc.integer({ min: 0, max: 400_000 })),
        fc.array(fc.nat()),
        fc.array(fc.nat()),
        (events, resentA, resentB, keysA, keysB) => {
          const received = (e: LogEvent): LogEvent => ({ ...e, copy: "receiver" });
          // After the syncs each app also holds the receiver's copies of its own messages.
          const a = scramble(
            [
              ...viewOf(events, "creator", resentA),
              ...events.filter((e) => e.sender === "creator").map(received),
            ],
            keysA,
            [],
          );
          const b = scramble(
            [
              ...viewOf(events, "joiner", resentB),
              ...events.filter((e) => e.sender === "joiner").map(received),
            ],
            keysB,
            [],
          );
          const truth = replay(SETUP, events);
          expect(replay(SETUP, a)).toEqual(truth);
          expect(replay(SETUP, b)).toEqual(truth);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("honest and modified players", () => {
  const honestArb = fc.array(
    fc.record({
      choice: fc.nat(),
      think: fc.integer({ min: 0, max: 3_000 }),
      rtt: fc.integer({ min: 0, max: LAG_MS }),
    }),
    { minLength: 2, maxLength: 60 },
  );

  it("charges honest players exactly their think time while the round trip is under 0.5 s", SLOW, () => {
    fc.assert(
      fc.property(honestArb, (turns) => {
        const events = buildLog(turns, []);
        const state = replay(SETUP, events);
        // 3+2 is 180 s; 60 moves of at most 3 s each never run out.
        expect(state.end?.kind === "illegal").toBe(false);
        const moves = events.filter((e) => e.body.type === "move");
        const spent: Record<Seat, number> = { creator: 0, joiner: 0 };
        const made: Record<Seat, number> = { creator: 0, joiner: 0 };
        moves.forEach((e, ply) => {
          if (e.body.type !== "move") return;
          made[e.sender] += 1;
          if (ply > 0) spent[e.sender] += e.body.thinkMs; // White's first move is not on the clock
        });
        for (const seat of ["creator", "joiner"] as const) {
          const color =
            seat === "creator" ? SETUP.creatorColor : SETUP.creatorColor === "white" ? "black" : "white";
          expect(state.clock.left[color]).toBe(180_000 + 2_000 * made[seat] - spent[seat]);
        }
      }),
      { numRuns: 300 },
    );
  });

  it(
    "gives a modified app that reports no think time at most 0.5 s a move, and never changes the other clock",
    SLOW,
    () => {
      fc.assert(
        fc.property(honestArb, fc.constantFrom<Seat>("creator", "joiner"), (turns, liar) => {
          const honest = buildLog(turns, []);
          const lying = honest.map((e) =>
            e.sender === liar && e.body.type === "move" ? { ...e, body: { ...e.body, thinkMs: 0 } } : e,
          );
          const h = replay(SETUP, honest);
          const l = replay(SETUP, lying);
          const liarColor =
            liar === "creator" ? SETUP.creatorColor : SETUP.creatorColor === "white" ? "black" : "white";
          const otherColor = liarColor === "white" ? "black" : "white";
          const liarMoves = honest.filter((e) => e.sender === liar && e.body.type === "move").length;
          const gain = l.clock.left[liarColor] - h.clock.left[liarColor];
          expect(gain).toBeGreaterThanOrEqual(0);
          expect(gain).toBeLessThanOrEqual(liarMoves * LAG_MS);
          expect(l.clock.left[otherColor]).toBe(h.clock.left[otherColor]);
          expect(l.game).toEqual(h.game);
        }),
        { numRuns: 300 },
      );
    },
  );
});

describe("chat", () => {
  /** The state with offers named by who made them (chat takes sequence numbers in between). */
  const bySeat = (state: ReturnType<typeof replay>) => ({
    ...state,
    drawOffer: state.drawOffer && { by: state.drawOffer.by },
    rematch: { ...state.rematch, offer: state.rematch.offer && { by: state.rematch.offer.by } },
  });

  it("changes nothing in the game, wherever and by whomever it is said", SLOW, () => {
    let chats = 0;
    fc.assert(
      fc.property(
        fc.array(turnArb, { minLength: 10, maxLength: 80, size: "large" }),
        fc.array(extraArb, { maxLength: 12 }),
        fc.array(chatArb, { minLength: 1, maxLength: 20 }),
        (turns, extras, said) => {
          const plain = replay(SETUP, buildLog(turns, extras));
          const talked = buildLog(turns, [...extras, ...said]);
          chats += talked.filter((e) => e.body.type === "chat").length;
          expect(bySeat(replay(SETUP, talked))).toEqual(bySeat(plain));
        },
      ),
      { numRuns: 200 },
    );
    expect(chats).toBeGreaterThan(200);
  });
});
