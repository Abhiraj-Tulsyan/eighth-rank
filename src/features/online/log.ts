/**
 * An online game as a pure function of its event log (docs/online-play.md §8,
 * §9; docs/online-bindings.md; docs/online-testing.md). Rust delivers every
 * message of the game, the player's own and the friend's, each with the
 * relay's time stamp, and resolves a message stamped twice; both apps replay
 * the same log here with the same rules, so they show the same game, clocks,
 * offers and result without ever comparing notes.
 *
 * - **Each message once.** Should one still come twice, the receiver's copy
 *   of its stamp wins over the sender's own, then the earlier stamp; so the
 *   order of arrival never matters, and a stamp corrected later (in the next
 *   log) gives the game both apps agree on.
 * - **Moves in ply order, never stamp order.** Each move names its ply; the
 *   game takes White's move for ply 0, Black's for ply 1, and so on, and waits
 *   while one is missing. A second move for a ply already taken is dropped (the
 *   one sent first counts). So a move is never called illegal because of where
 *   its stamp sorts: only a move that is not legal in its position, or one for
 *   the other side's ply, stops the game ("Your friend's app sent a move that
 *   is not legal"; only a modified or broken app sends one). It is kept
 *   unfinished.
 * - **Stamps time the clocks** (`onlineClock.ts`) and place the other
 *   messages (offers, resignations, aborts, flag claims) between the moves, in
 *   the order `(stamp, sender, seq)`, the creator first on equal stamps. Any
 *   message stamped at or after the side to move's deadline settles its flag
 *   first: it loses on time, or it is a draw when the opponent cannot
 *   checkmate by any series of legal moves (FIDE 6.9, `outcomeOf`).
 * - **No end is final before the log is settled** (`endIsFinal`): a stamp
 *   not yet confirmed could still move a frame to the other side of a
 *   deadline. **Decisions from absence wait for proof too.** A flag (no move
 *   came in time) or an abort (one side had not moved yet) is final only once
 *   the horizon is past that moment as well; until then it is shown as
 *   waiting for confirmation, and a move stamped before the deadline that
 *   arrives late cancels it.
 * - **Draw offers** (FIDE 9.1.2): at any time; one open at a time; it stands
 *   until the friend accepts, declines or makes a move. After a declined offer,
 *   the player can offer again after their own next move. Two offers that cross
 *   (each sent before the other arrived) agree to the draw.
 * - **Resign:** at any time (final once the log is settled). **Abort:** while either side has yet to
 *   make its first move; aborted games are not kept.
 * - **After the game:** a rematch (colours swap, the same time control, the
 *   next game number) when one offers and the other accepts (crossing offers
 *   agree too), or leave.
 * - **Chat is not part of the game.** A chat message travels in the same log
 *   (sequenced, acknowledged, in order), but the game never reads it: it
 *   moves no clock, settles no flag, answers no offer and counts as no frame
 *   here (`chat.ts`; the chat panel shows it).
 *
 * The rules of the game are those of "Play a friend here" (`clock.ts`,
 * `game.ts`): repetition and the 50-move rule end the game at once ("play").
 */
import { opposite } from "chessops/util";
import type { TimeControl } from "@/features/game/clock";
import {
  agreeDraw,
  type Color,
  currentPosition,
  flag,
  type Game,
  type GameOutcome,
  INITIAL_FEN,
  newGame,
  outcomeOf,
  playUci,
  positionFromFen,
  resign,
} from "@/features/game/game";
import {
  deadline,
  flagClock,
  newOnlineClock,
  type OnlineClock,
  stopOnlineClock,
  timeMove,
} from "./onlineClock";

/** The two seats of a room: who made the code and who joined with it (the bindings' `Role`). */
export type Seat = "creator" | "joiner";

export const otherSeat = (seat: Seat): Seat => (seat === "creator" ? "joiner" : "creator");

/**
 * What one message of the game says: the bindings' `OnlineMessage`
 * (docs/online-bindings.md). Rust's own frames (`hello`, `ready`, `sync`) are
 * not in the log.
 */
export type EventBody =
  /** A move: the ply it is for (0 = White's first), UCI, and the mover's own think time (ms). */
  /**
   * `board`: the fingerprint of the position after the move (protocol 2,
   * `board.ts`). Rust always gives it; tests of other things may leave it out.
   */
  | { type: "move"; ply: number; uci: string; thinkMs: number; board?: string }
  /** The sender's window found the two boards differ: the game stops (`board.ts`). */
  | { type: "boardMismatch"; ply: number; on: "move" | "sync" }
  /** A draw offer, made when `ply` half-moves had been played. */
  | { type: "drawOffer"; ply: number }
  /** An answer names the offer: the sequence number of the friend's `drawOffer`. */
  | { type: "drawAccept"; offerSeq: number }
  | { type: "drawDecline"; offerSeq: number }
  | { type: "resign" }
  | { type: "abort" }
  /** "Your flag has fallen": sent when the sender's estimate of relay time passes the deadline. */
  | { type: "flagClaim" }
  | { type: "rematchOffer" }
  /** Answers the friend's standing rematch offer. */
  | { type: "rematchAccept" }
  | { type: "rematchDecline" }
  /** After the game: this player leaves the room (no rematch). */
  | { type: "leave" }
  /** A chat message: not part of the game, left out of everything here. */
  | { type: "chat"; text: string };

export type EventType = EventBody["type"];

/** One frame of the game, as the relay stamped it. */
export interface LogEvent {
  sender: Seat;
  /** Per sender and game, from 1. */
  seq: number;
  /** The relay's time (ms) when the frame arrived there. */
  stamp: number;
  body: EventBody;
  /**
   * Whose copy of the stamp: the receiver's (as the relay forwarded the frame
   * to the other app; the default) or the sender's (from the relay's receipt).
   * The receiver's copy wins.
   */
  copy?: "receiver" | "sender";
}

/**
 * One game's setup: the time control and the creator's colour in this game
 * (the bindings' `GameSetup` gives the creator's colour in the room's first
 * game; colours swap in each rematch).
 */
export interface GameSetup {
  timeControl: TimeControl;
  creatorColor: Color;
}

export const colorOf = (setup: GameSetup, seat: Seat): Color =>
  seat === "creator" ? setup.creatorColor : opposite(setup.creatorColor);
export const seatOf = (setup: GameSetup, color: Color): Seat =>
  color === setup.creatorColor ? "creator" : "joiner";

/** The rematch's setup: colours swap, the time control stays. */
export const rematchSetup = (setup: GameSetup): GameSetup => ({
  ...setup,
  creatorColor: opposite(setup.creatorColor),
});

export type GameEnd =
  /** Ended by the rules, a resignation, an agreed draw or a flag (the outcome is in `game`). */
  | { kind: "over"; outcome: GameOutcome }
  /** Called off before both had moved; not kept. */
  | { kind: "aborted"; by: Seat }
  /** A move that is not legal from `by`'s app stopped the game; it is kept unfinished. */
  | { kind: "illegal"; by: Seat; ply: number; uci: string }
  /**
   * The two apps' boards differ (`by`'s window found it after `ply` moves, on
   * a move's fingerprint or a sync's): the game stopped, kept unfinished.
   */
  | { kind: "mismatch"; by: Seat; ply: number; on: "move" | "sync" };

/**
 * What an end still needs besides a settled log: Rust's confirmation that the
 * log holds every frame of `seats` stamped up to `at` (the horizon is past it).
 */
export interface Proof {
  seats: Seat[];
  at: number;
}

/** An offer still waiting for its answer: who made it and its sequence number. */
export interface Offer {
  by: Seat;
  seq: number;
}

export interface Rematch {
  offer: Offer | null;
  /** Both want another game: the next one starts with `rematchSetup`. */
  agreed: boolean;
  /** The last offer was declined by this seat. */
  declinedBy: Seat | null;
  /** This seat left the room after the game: no rematch any more. */
  left: Seat | null;
  /** This seat's window found the boards differ after the game: no rematch any more. */
  mismatch: Seat | null;
}

export interface OnlineGameState {
  game: Game;
  clock: OnlineClock;
  end: GameEnd | null;
  /** What `end` waits for besides a settled log before it is final: the frames that could come before it. */
  proof: Proof | null;
  drawOffer: Offer | null;
  /** Seats whose last offer was declined: they may offer again after their next move. */
  drawBlocked: Record<Seat, boolean>;
  rematch: Rematch;
  /** Frames in the log so far (each counted once). */
  events: number;
  /** The time of the last frame placed, null for an empty log. */
  lastStamp: number | null;
}

/**
 * What Rust promises about the log (docs/online-bindings.md, "Flags and the
 * horizon"), as this app (`me`) holds it:
 * - `settled`: every stamp is final (none missing, none waiting for the
 *   friend's app to confirm it);
 * - `horizon`: every message of the friend placed before it is in the log (one
 *   at that very moment may still come); null when nothing can be promised yet.
 */
export interface Evidence {
  me: Seat;
  settled: boolean;
  horizon: number | null;
}

const SEAT_ORDER: Record<Seat, number> = { creator: 0, joiner: 1 };
const COPY_ORDER = { receiver: 0, sender: 1 } as const;

/** A frame's identity: one per sender and sequence number. */
const identity = (e: LogEvent) => `${e.sender}:${e.seq}`;

/** Which of two copies of one frame counts: the receiver's, then the earlier stamp, then by contents. */
function better(a: LogEvent, b: LogEvent): boolean {
  const copy = COPY_ORDER[a.copy ?? "receiver"] - COPY_ORDER[b.copy ?? "receiver"];
  if (copy !== 0) return copy < 0;
  if (a.stamp !== b.stamp) return a.stamp < b.stamp;
  // The same frame with other contents (only a broken app sends one) is settled the same way on both sides.
  return JSON.stringify(a.body) < JSON.stringify(b.body);
}

/** Each frame once (see `better`), whatever the order of arrival and however often it came. */
export function uniqueFrames(events: readonly LogEvent[]): LogEvent[] {
  const kept = new Map<string, LogEvent>();
  for (const event of events) {
    const id = identity(event);
    const before = kept.get(id);
    if (!before || better(event, before)) kept.set(id, event);
  }
  return [...kept.values()];
}

const byTime = (a: { at: number; e: LogEvent }, b: { at: number; e: LogEvent }) =>
  a.at - b.at || SEAT_ORDER[a.e.sender] - SEAT_ORDER[b.e.sender] || a.e.seq - b.e.seq;

type Item = { at: number; e: LogEvent; kind: "move" | "wrongSide" | "other" };

/**
 * The frames in the order the game is played: the moves in ply order (each
 * placed no earlier than the move before it), the other frames merged in by
 * stamp. Moves for plies the game has not reached (one before them is
 * missing) wait; later copies of a ply already taken are left out.
 */
export function timeline(setup: GameSetup, events: readonly LogEvent[], startFen?: string): Item[] {
  const frames = uniqueFrames(events.filter((e) => !isChat(e.body)));
  const first = positionFromFen(startFen ?? INITIAL_FEN).turn;
  const moverAt = (ply: number): Seat => seatOf(setup, ply % 2 === 0 ? first : opposite(first));

  const moves = frames.filter((e) => e.body.type === "move").sort((a, b) => a.seq - b.seq);
  const plyOf = (e: LogEvent) => (e.body.type === "move" ? e.body.ply : Number.NaN);
  const others: Item[] = [];
  for (const e of frames) {
    if (e.body.type !== "move") others.push({ at: e.stamp, e, kind: "other" });
    else {
      const ply = plyOf(e);
      // A move for a ply that belongs to the other side (or no ply at all): wrong whenever it came.
      if (!Number.isInteger(ply) || ply < 0 || moverAt(ply) !== e.sender) {
        others.push({ at: e.stamp, e, kind: "wrongSide" });
      }
    }
  }
  others.sort(byTime);

  const chain: Item[] = [];
  let at = Number.NEGATIVE_INFINITY;
  for (let ply = 0; ; ply++) {
    const seat = moverAt(ply);
    const move = moves.find((e) => e.sender === seat && plyOf(e) === ply);
    if (!move) break;
    at = Math.max(at, move.stamp);
    chain.push({ at, e: move, kind: "move" });
  }

  // Merge, keeping the moves in ply order even where their stamps disagree.
  const merged: Item[] = [];
  let i = 0;
  let j = 0;
  while (i < chain.length || j < others.length) {
    const move = chain[i];
    const other = others[j];
    if (move && (!other || byTime(move, other) <= 0)) {
      merged.push(move);
      i++;
    } else if (other) {
      merged.push(other);
      j++;
    }
  }
  return merged;
}

/** Whether a message is chat (never part of the game). */
export const isChat = (body: EventBody): body is Extract<EventBody, { type: "chat" }> => body.type === "chat";

/** The state before the first frame. Online games start from the usual position; tests may give another. */
export function initialState(setup: GameSetup, startFen?: string): OnlineGameState {
  return {
    game: newGame(startFen),
    clock: newOnlineClock(setup.timeControl),
    end: null,
    proof: null,
    drawOffer: null,
    drawBlocked: { creator: false, joiner: false },
    rematch: { offer: null, agreed: false, declinedBy: null, left: null, mismatch: null },
    events: 0,
    lastStamp: null,
  };
}

/** The side to move while the game goes on; null once it is over (or waiting to be confirmed over). */
export function sideToMove(state: OnlineGameState): Color | null {
  return state.end ? null : currentPosition(state.game).turn;
}

/** Whether either player may abort now: the game goes on and one side has yet to make its first move. */
export function canAbort(state: OnlineGameState): boolean {
  return state.end === null && state.game.moves.length < 2;
}

/**
 * Whether the game's end can no longer change. No end is final before the
 * log is settled: while a stamp still waits for the friend's app to confirm
 * it, the two apps may place a frame on different sides of a deadline (one
 * sees a resignation, the other a flag that fell just before it). Then each
 * end waits for the frames that could still come before it (`proof`): a flag
 * or an abort, decided from a message not coming, for the friend's messages
 * up to that moment; an end decided by a frame of this app's own (a
 * resignation, an accepted draw, a mating move) for the friend's frames up
 * to it, as one stamped earlier and still on its way would come first. The
 * friend's messages are known up to the horizon. An end the friend's frame
 * decided needs only the settled log: its earlier frames are all here.
 */
export function endIsFinal(state: OnlineGameState, evidence: Evidence): boolean {
  if (!state.end) return false;
  if (!evidence.settled) return false;
  const proof = state.proof;
  if (proof === null) return true;
  const horizon = evidence.horizon;
  return proof.seats.every((seat) => seat === evidence.me || (horizon !== null && proof.at < horizon));
}

/**
 * A flag at `at` waits for both sides' frames up to it: the flagged side's (a
 * move in time would cancel it) and the other side's (a resignation or an
 * accepted draw stamped before it ended the game first). Even the flagged
 * side's own app must wait: the friend's frame can still be on its way after
 * this app's line dropped, while this app's own late move is already back
 * (#74).
 */
const flagProof = (at: number): Proof => ({ seats: ["creator", "joiner"], at });

/**
 * The flag of the side to move once relay time is known to be past its
 * deadline with no message stamped after it: the horizon is past the deadline
 * (relay time has passed it, and every message of the friend up to it is
 * here). As with any flag, it is final only as `endIsFinal` says.
 */
export function withHorizon(
  state: OnlineGameState,
  _setup: GameSetup,
  horizon: number | null,
): OnlineGameState {
  if (state.end || horizon === null) return state;
  const toMove = currentPosition(state.game).turn;
  const due = deadline(state.clock, toMove);
  if (due === null || due >= horizon) return state;
  return settled(state, flag(state.game), flagClock(state.clock, toMove, due), flagProof(due));
}

/** The game over by its own rules (checkmate, a flag, a resignation…): `end` follows the game. */
function settled(
  state: OnlineGameState,
  game: Game,
  clock: OnlineClock,
  proof: Proof | null = null,
): OnlineGameState {
  const outcome = outcomeOf(game);
  return {
    ...state,
    game,
    clock,
    end: outcome ? { kind: "over", outcome } : state.end,
    proof: outcome ? proof : state.proof,
    drawOffer: outcome ? null : state.drawOffer,
  };
}

/**
 * What an end decided by a frame of `sender`'s placed at `at` waits for: the
 * other seat's frames up to that moment. One of them stamped earlier (still
 * on its way) would have come first: the friend's resignation before yours,
 * a draw accepted before your mating move; so would one stamped at the same
 * time by the creator (equal stamps after a relay restart). So they must be
 * known up to `at` itself: the horizon at least `at`, past `at − 1`. The
 * sender's own earlier frames are all held wherever its frame is (they come
 * in order), so an end the friend's frame decided needs only a settled log.
 */
const before = (sender: Seat, at: number): Proof => ({ seats: [otherSeat(sender)], at: at - 1 });

const illegal = (state: OnlineGameState, e: LogEvent, uci: unknown): OnlineGameState => ({
  ...state,
  end: { kind: "illegal", by: e.sender, ply: state.game.moves.length, uci: String(uci) },
  proof: before(e.sender, e.stamp),
});

/** A move placed at `at` (its stamp, or the move before it's time where its stamp looks older). */
function applyMove(
  state: OnlineGameState,
  setup: GameSetup,
  e: LogEvent,
  at: number,
  move: Extract<EventBody, { type: "move" }>,
): OnlineGameState {
  const mover = colorOf(setup, e.sender);
  const next = currentPosition(state.game).turn === mover ? playUci(state.game, move.uci) : null;
  if (!next) return illegal(state, e, move.uci);

  const timing = timeMove(state.clock, mover, at, move.thinkMs);
  if (!timing.onTime) {
    // The mover's own clock had run out (or the move came too late): the flag fell before it.
    // A stamp of ours can still be corrected, so this waits for the stamp to be confirmed.
    return settled(state, flag(state.game), flagClock(state.clock, mover, at), flagProof(at));
  }
  // A move by the friend declines the offer standing against them (FIDE 9.1.2); the mover may offer again.
  const offer = state.drawOffer;
  const lapsed = offer !== null && offer.by !== e.sender;
  const after: OnlineGameState = {
    ...state,
    drawOffer: lapsed ? null : offer,
    drawBlocked: {
      ...state.drawBlocked,
      [e.sender]: false,
      ...(lapsed && offer ? { [offer.by]: true } : {}),
    },
  };
  const over = outcomeOf(next) !== null;
  return settled(after, next, over ? { ...timing.clock, stoppedAt: at } : timing.clock, before(e.sender, at));
}

function inGame(state: OnlineGameState, setup: GameSetup, item: Item): OnlineGameState {
  const { e, kind } = item;
  const body = e.body;
  if (kind === "wrongSide") return illegal(state, e, body.type === "move" ? body.uci : "");
  const toMove = currentPosition(state.game).turn;
  switch (body.type) {
    case "move":
      return applyMove(state, setup, e, item.at, body);
    case "resign":
      return settled(
        state,
        resign(state.game, colorOf(setup, e.sender)),
        stopOnlineClock(state.clock, toMove, e.stamp),
        before(e.sender, e.stamp),
      );
    case "boardMismatch":
      // The two apps play different games: it stops where it was found, no result.
      return {
        ...state,
        end: { kind: "mismatch", by: e.sender, ply: body.ply, on: body.on },
        proof: before(e.sender, e.stamp),
        drawOffer: null,
        clock: stopOnlineClock(state.clock, toMove, e.stamp),
      };
    case "abort":
      if (!canAbort(state)) return state;
      // A move of either side stamped before it would make it too late: it waits for both to be confirmed.
      return {
        ...state,
        end: { kind: "aborted", by: e.sender },
        proof: { seats: ["creator", "joiner"], at: e.stamp },
        drawOffer: null,
        clock: stopOnlineClock(state.clock, toMove, e.stamp),
      };
    case "drawOffer": {
      const open = state.drawOffer;
      // Offers that cross: both want the draw.
      if (open && open.by !== e.sender) {
        return settled(
          state,
          agreeDraw(state.game),
          stopOnlineClock(state.clock, toMove, e.stamp),
          before(e.sender, e.stamp),
        );
      }
      if (open || state.drawBlocked[e.sender]) return state;
      return { ...state, drawOffer: { by: e.sender, seq: e.seq } };
    }
    case "drawAccept": {
      const open = state.drawOffer;
      if (!open || open.by === e.sender || open.seq !== body.offerSeq) return state;
      return settled(
        state,
        agreeDraw(state.game),
        stopOnlineClock(state.clock, toMove, e.stamp),
        before(e.sender, e.stamp),
      );
    }
    case "drawDecline": {
      const open = state.drawOffer;
      if (!open || open.by === e.sender || open.seq !== body.offerSeq) return state;
      return { ...state, drawOffer: null, drawBlocked: { ...state.drawBlocked, [open.by]: true } };
    }
    default:
      // A flag claim, and anything meant for after the game: only its stamp counts.
      return state;
  }
}

function afterGame(state: OnlineGameState, e: LogEvent): OnlineGameState {
  const r = state.rematch;
  const body = e.body;
  // After an app sent a move that is not legal, or the boards differed, or once a player has
  // left, there is no rematch.
  const stopped = state.end?.kind === "illegal" || state.end?.kind === "mismatch";
  if (stopped || r.left !== null || r.mismatch !== null || r.agreed) return state;
  switch (body.type) {
    case "boardMismatch":
      // Found after the game ended: its result stands, but the two apps no longer agree.
      return { ...state, rematch: { ...r, offer: null, mismatch: e.sender } };
    case "rematchOffer":
      if (r.offer && r.offer.by !== e.sender)
        return { ...state, rematch: { ...r, offer: null, agreed: true } };
      if (r.offer) return state;
      return { ...state, rematch: { ...r, offer: { by: e.sender, seq: e.seq }, declinedBy: null } };
    case "rematchAccept":
      if (!r.offer || r.offer.by === e.sender) return state;
      return { ...state, rematch: { ...r, offer: null, agreed: true } };
    case "rematchDecline":
      if (!r.offer || r.offer.by === e.sender) return state;
      return { ...state, rematch: { ...r, offer: null, declinedBy: e.sender } };
    case "leave":
      return { ...state, rematch: { ...r, offer: null, left: e.sender } };
    default:
      return state;
  }
}

/**
 * What the player has sent and the relay has not stamped yet, shown at once
 * (a move stays on the board): applied on top of the log without touching the
 * clocks, which only stamps decide. Anything that would not count is left out.
 */
export function withPending(
  state: OnlineGameState,
  setup: GameSetup,
  seat: Seat,
  pending: readonly EventBody[],
): OnlineGameState {
  let s = state;
  for (const body of pending) {
    if (isChat(body)) continue;
    const e: LogEvent = { sender: seat, seq: Number.MAX_SAFE_INTEGER, stamp: s.lastStamp ?? 0, body };
    if (body.type === "move" && body.ply !== s.game.moves.length) continue;
    const next = s.end ? afterGame(s, e) : inGame(s, setup, { at: e.stamp, e, kind: "other" });
    if (next.end?.kind === "illegal") continue;
    s = { ...next, clock: s.clock };
  }
  return s;
}

/** One more frame, in the order of `timeline`. */
function step(state: OnlineGameState, setup: GameSetup, item: Item): OnlineGameState {
  let s: OnlineGameState = { ...state, events: state.events + 1, lastStamp: item.at };
  if (!s.end) {
    // Any frame at or after the deadline settles the flag of the side to move first. It was
    // decided from frames not coming, so it is final only once both sides' frames up to the
    // deadline are confirmed (`flagProof`).
    const toMove = currentPosition(s.game).turn;
    const due = deadline(s.clock, toMove);
    if (due !== null && item.at >= due) {
      s = settled(s, flag(s.game), flagClock(s.clock, toMove, due), flagProof(due));
    }
  }
  return s.end ? afterGame(s, item.e) : inGame(s, setup, item);
}

/** The game the log describes (see the module comment). */
export function replay(setup: GameSetup, events: readonly LogEvent[], startFen?: string): OnlineGameState {
  return timeline(setup, events, startFen).reduce(
    (state, item) => step(state, setup, item),
    initialState(setup, startFen),
  );
}
