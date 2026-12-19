// The online game as a function of its log (docs/online-play.md §6, §8, §9, §10). Expected
// results come from the rules of chess (FIDE Laws: 6.9, 9.1.2, 5.1–5.2, 9.6), from the design's
// own rules for online play (§9), and from the clock formula worked out by hand.
import { describe, expect, it } from "vitest";
import { outcomeOf } from "@/features/game/game";
import { LogBuilder, FIVE_PLUS_THREE as SETUP } from "@/test/onlineLog";
import {
  canAbort,
  colorOf,
  endIsFinal,
  type LogEvent,
  otherSeat,
  rematchSetup,
  replay,
  seatOf,
  sideToMove,
  timeline,
  uniqueFrames,
  withHorizon,
  withPending,
} from "./log";

/** The creator plays White in SETUP. */
const W = "creator";
const B = "joiner";

const sans = (log: LogBuilder, startFen?: string) =>
  replay(SETUP, log.events, startFen).game.moves.map((m) => m.san);

describe("seats and colours", () => {
  it("knows who plays which colour, and swaps them for a rematch", () => {
    expect(colorOf(SETUP, "creator")).toBe("white");
    expect(colorOf(SETUP, "joiner")).toBe("black");
    expect(seatOf(SETUP, "white")).toBe("creator");
    expect(seatOf(SETUP, "black")).toBe("joiner");
    expect(otherSeat("creator")).toBe("joiner");
    const next = rematchSetup(SETUP);
    expect(next).toEqual({ timeControl: SETUP.timeControl, creatorColor: "black" });
    expect(colorOf(next, "creator")).toBe("black");
  });
});

describe("the order of the log", () => {
  const e = (sender: "creator" | "joiner", seq: number, stamp: number, copy?: "sender"): LogEvent => ({
    sender,
    seq,
    stamp,
    body: { type: "flagClaim" },
    ...(copy ? { copy } : {}),
  });
  const order = (events: LogEvent[]) =>
    timeline(SETUP, events).map((x) => `${x.e.sender}${x.e.seq}@${x.e.stamp}`);

  it("places frames other than moves by stamp, then the creator before the joiner, then sequence number", () => {
    expect(order([e(B, 1, 50), e(W, 2, 50), e(W, 1, 10), e(B, 2, 60)])).toEqual([
      "creator1@10",
      "creator2@50",
      "joiner1@50",
      "joiner2@60",
    ]);
  });

  it("keeps each frame once, with the earlier of two stamps of the same kind (§8)", () => {
    expect(uniqueFrames([e(W, 1, 30), e(W, 1, 10), e(W, 1, 30), e(B, 1, 20)])).toEqual([
      e(W, 1, 10),
      e(B, 1, 20),
    ]);
  });

  it("takes the receiver's copy of a stamp over the sender's own, even a later one", () => {
    // The sender's receipt said 10; the frame reached the friend stamped 30 (resent without its receipt).
    expect(uniqueFrames([e(W, 1, 10, "sender"), e(W, 1, 30)])).toEqual([e(W, 1, 30)]);
    expect(uniqueFrames([e(W, 1, 30), e(W, 1, 10, "sender")])).toEqual([e(W, 1, 30)]);
  });

  it("settles one frame sent with two contents the same way whatever arrived first", () => {
    const a: LogEvent = { sender: B, seq: 1, stamp: 5, body: { type: "resign" } };
    const b: LogEvent = { sender: B, seq: 1, stamp: 5, body: { type: "drawOffer", ply: 2 } };
    expect(uniqueFrames([a, b])).toEqual(uniqueFrames([b, a]));
    expect(uniqueFrames([a, b])).toHaveLength(1);
  });

  it("keeps the moves in ply order where their stamps disagree, the other frames placed between them", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 2_500, "e7e5"); // stamped later than White's reply below (not yet corrected)
    log.move(W, 2_400, "g1f3");
    log.add(B, 2_450, { type: "flagClaim" });
    expect(
      timeline(SETUP, log.events).map((x) => (x.e.body.type === "move" ? x.e.body.uci : x.e.body.type)),
    ).toEqual(["e2e4", "flagClaim", "e7e5", "g1f3"]);
  });
});

describe("moves and clocks", () => {
  it("plays a game to checkmate, each clock charged as §6 says and gaining the increment", () => {
    const log = new LogBuilder();
    // Scholar's mate, one move a second, each thought for 0.9 s.
    log.moves(W, 1_000, ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6", "h5f7"], 1_000, 900);
    const s = replay(SETUP, log.events);
    expect(s.game.moves.map((m) => m.san)).toEqual(["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"]);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "checkmate", winner: "white" } });
    expect(sideToMove(s)).toBeNull();
    // White's first move: no charge, +3 s. After that each move: −0.9 s +3 s.
    expect(s.clock.history).toEqual([303_000, 302_100, 305_100, 304_200, 307_200, 306_300, 309_300]);
    expect(s.clock.left).toEqual({ white: 309_300, black: 306_300 });
    expect(s.clock.stoppedAt).toBe(7_000);
  });

  it("charges the floor (elapsed − 0.5 s) to a move that reports less", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 21_000, "e7e5", 0); // 20 s on the relay's clock, 0 claimed
    expect(replay(SETUP, log.events).clock.left.black).toBe(300_000 - 19_500 + 3_000);
  });

  it("starts the clocks after White's first move: White may think as long as they like", () => {
    const log = new LogBuilder();
    log.add(B, 10_000_000, { type: "flagClaim" });
    log.move(W, 20_000_000, "e2e4", 20_000_000);
    const s = replay(SETUP, log.events);
    expect(s.end).toBeNull();
    expect(s.clock.left.white).toBe(303_000);
    expect(sideToMove(s)).toBe("black");
  });

  it("counts the move sent first when two different moves come for one ply, whatever their stamps", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4", 0, 0);
    log.move(W, 900, "d2d4", 0, 0); // a second move for the same ply (only a modified app sends one)
    log.move(B, 2_000, "d7d5", 0, 1);
    const s = replay(SETUP, log.events);
    expect(s.game.moves.map((m) => m.san)).toEqual(["e4", "d5"]);
    expect(s.end).toBeNull();
  });

  it("waits for a missing ply instead of calling the moves after it illegal (out-of-order arrival)", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4", 0, 0);
    log.move(W, 3_000, "g1f3", 900, 2); // arrived before Black's move for ply 1
    const waiting = replay(SETUP, log.events);
    expect(waiting.end).toBeNull();
    expect(waiting.game.moves.map((m) => m.san)).toEqual(["e4"]);
    expect(sideToMove(waiting)).toBe("black");
    log.move(B, 2_000, "e7e5", 900, 1);
    const s = replay(SETUP, log.events);
    expect(s.end).toBeNull();
    expect(s.game.moves.map((m) => m.san)).toEqual(["e4", "e5", "Nf3"]);
  });

  it("charges nothing for a move whose stamp looks older than the move before it (elapsed counts as zero)", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 2_500, "e7e5", 900);
    log.move(W, 2_400, "g1f3", 900); // its stamp is not corrected yet
    const s = replay(SETUP, log.events);
    expect(s.end).toBeNull();
    // Black: 1.5 s on the relay's clock, 0.9 s reported: charged max(0.9, 1.5 − 0.5) = 1 s.
    // White's reply: placed at 2 500, after Black's move, so nothing is charged.
    expect(s.clock.left).toEqual({ white: 303_000 + 3_000, black: 300_000 - 1_000 + 3_000 });
    expect(s.clock.since).toBe(2_500);
  });

  it("ends the game at threefold repetition, as Play a friend here does", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"]);
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "threefoldRepetition" } });
  });

  it("accepts promotions only with the piece named", () => {
    const fen = "8/4P1k1/8/8/8/8/8/4K3 w - - 0 1";
    const log = new LogBuilder();
    log.move(W, 1_000, "e7e8q");
    expect(sans(log, fen)).toEqual(["e8=Q"]);
    const bare = new LogBuilder();
    bare.move(W, 1_000, "e7e8");
    expect(replay(SETUP, bare.events, fen).end).toEqual({ kind: "illegal", by: W, ply: 0, uci: "e7e8" });
  });
});

describe("a move that is not legal (§9)", () => {
  it("stops the game when the friend's app sends an impossible move; nothing after it counts", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 2_000, "e7e4"); // a pawn cannot move three squares
    log.move(W, 3_000, "d2d4");
    log.add(W, 4_000, { type: "resign" });
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "illegal", by: B, ply: 1, uci: "e7e4" });
    expect(s.game.moves.map((m) => m.san)).toEqual(["e4"]);
    expect(sideToMove(s)).toBeNull();
  });

  it("calls a move for the other side's ply not legal, whenever it comes", () => {
    const wrongSide = new LogBuilder();
    wrongSide.move(W, 1_000, "e2e4");
    wrongSide.move(W, 2_000, "d2d4", 0, 1); // White again, on Black's ply
    expect(replay(SETUP, wrongSide.events).end).toEqual({ kind: "illegal", by: W, ply: 1, uci: "d2d4" });

    const negative = new LogBuilder();
    negative.move(B, 500, "e7e5", 0, -1);
    expect(replay(SETUP, negative.events).end).toEqual({ kind: "illegal", by: B, ply: 0, uci: "e7e5" });
  });

  it("lets a move for a ply the game has not reached wait (it never counts unless the plies before it come)", () => {
    const ahead = new LogBuilder();
    ahead.move(W, 1_000, "e2e4");
    ahead.move(B, 2_000, "e7e5", 0, 3); // a ply Black cannot be at yet
    const s = replay(SETUP, ahead.events);
    expect(s.end).toBeNull();
    expect(s.game.moves).toHaveLength(1);
  });

  it("calls anything that is not a move in UCI not legal", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "hello");
    expect(replay(SETUP, log.events).end).toEqual({ kind: "illegal", by: W, ply: 0, uci: "hello" });
  });

  it("offers no rematch after it", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e5");
    log.add(B, 2_000, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch.offer).toBeNull();
  });
});

describe("flags (§6, FIDE 6.9)", () => {
  it("lets any frame stamped at or after the deadline settle the flag of the side to move", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4"); // Black's deadline: 1 000 + 300 000 + 500
    log.add(W, 301_499, { type: "flagClaim" }); // a claim that came too early does nothing
    expect(replay(SETUP, log.events).end).toBeNull();
    log.add(W, 301_500, { type: "flagClaim" });
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(s.clock.left.black).toBe(0);
    expect(s.clock.stoppedAt).toBe(301_500);
  });

  it("settles it with the flagged player's own frame, and their late move does not count", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 302_000, "e7e5", 200_000);
    const s = replay(SETUP, log.events);
    expect(s.game.moves).toHaveLength(1);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
  });

  it("flags a move inside the allowance when the mover's own think time ran past the clock", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 301_300, "e7e5", 300_200);
    const s = replay(SETUP, log.events);
    expect(s.game.moves).toHaveLength(1);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(s.clock.left.black).toBe(0);
  });

  it("decides nothing while both are away; the first frame after settles the flag at its deadline (§10)", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 3_600_000, { type: "flagClaim" }); // an hour later, after a reconnect
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(s.clock.stoppedAt).toBe(301_500);
  });

  it("wins on time when the opponent can still mate (king and rook)", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "a1a2");
    log.add(W, 301_500, { type: "flagClaim" });
    expect(replay(SETUP, log.events, "4k3/8/8/8/8/8/8/R3K3 w - - 0 1").end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
  });

  it("is a draw when the opponent cannot mate by any series of legal moves: a lone king (6.9)", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "a1a2");
    log.move(B, 2_000, "e8d8");
    log.add(B, 2_000 + 303_000 + 500, { type: "flagClaim" }); // White's deadline
    expect(replay(SETUP, log.events, "4k3/8/8/8/8/8/8/R3K3 w - - 0 1").end).toEqual({
      kind: "over",
      outcome: { kind: "timeoutDraw", flagged: "white" },
    });
  });

  it("is a draw when the side whose flag fell faces a lone king, whatever it has itself", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e1d1");
    log.add(W, 301_500, { type: "flagClaim" }); // Black's deadline
    expect(replay(SETUP, log.events, "4k3/7r/8/8/8/8/8/4K3 w - - 0 1").end).toEqual({
      kind: "over",
      outcome: { kind: "timeoutDraw", flagged: "black" },
    });
  });

  it("wins on time with king and knight when the flagged side still has a pawn (a mate is possible)", () => {
    // Black king a8, pawn a7, White king c7, knight b6 is mate: a series of legal moves can reach it.
    const log = new LogBuilder();
    log.move(W, 1_000, "b1c3");
    log.add(W, 301_500, { type: "flagClaim" });
    expect(replay(SETUP, log.events, "4k3/7p/8/8/8/8/8/1N2K3 w - - 0 1").end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
  });
});

describe("resigning and aborting (§9)", () => {
  it("ends the game at once when either player resigns, at any time", () => {
    const log = new LogBuilder();
    log.add(B, 500, { type: "resign" });
    expect(replay(SETUP, log.events).end).toEqual({
      kind: "over",
      outcome: { kind: "resignation", winner: "white" },
    });
    log.move(W, 1_000, "e2e4"); // after the end: nothing counts
    expect(replay(SETUP, log.events).game.moves).toHaveLength(0);
  });

  it("decides a resignation and a flag at the same moment by the stamps (§10)", () => {
    const resignFirst = new LogBuilder();
    resignFirst.move(W, 1_000, "e2e4");
    resignFirst.add(B, 301_499, { type: "resign" });
    resignFirst.add(W, 301_500, { type: "flagClaim" });
    expect(replay(SETUP, resignFirst.events).end).toEqual({
      kind: "over",
      outcome: { kind: "resignation", winner: "white" },
    });

    // White resigns at the very moment Black's flag falls: the flag came first.
    const flagFirst = new LogBuilder();
    flagFirst.move(W, 1_000, "e2e4");
    flagFirst.add(W, 301_500, { type: "resign" });
    expect(replay(SETUP, flagFirst.events).end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
  });

  it("stops the clock of the side to move at the resignation", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 21_000, { type: "resign" });
    expect(replay(SETUP, log.events).clock.left).toEqual({ white: 303_000, black: 280_000 });
  });

  it("aborts while either side has yet to make its first move, and not later", () => {
    const atStart = new LogBuilder();
    expect(canAbort(replay(SETUP, atStart.events))).toBe(true);
    atStart.add(W, 500, { type: "abort" });
    expect(replay(SETUP, atStart.events).end).toEqual({ kind: "aborted", by: W });

    const blackToMove = new LogBuilder();
    blackToMove.move(W, 1_000, "e2e4");
    expect(canAbort(replay(SETUP, blackToMove.events))).toBe(true);
    blackToMove.add(B, 2_000, { type: "abort" });
    const s = replay(SETUP, blackToMove.events);
    expect(s.end).toEqual({ kind: "aborted", by: B });
    expect(canAbort(s)).toBe(false);

    const bothMoved = new LogBuilder();
    bothMoved.moves(W, 1_000, ["e2e4", "e7e5"]);
    expect(canAbort(replay(SETUP, bothMoved.events))).toBe(false);
    bothMoved.add(W, 5_000, { type: "abort" });
    expect(replay(SETUP, bothMoved.events).end).toBeNull();
  });
});

describe("draw offers (FIDE 9.1.2, §9)", () => {
  /** e4 e5 played: White to move at 2 000. */
  const opening = () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    return log;
  };

  it("ends the game drawn when the friend accepts the offer, clocks stopped at the answer", () => {
    const log = opening();
    const offer = log.offer(W, 2_500);
    expect(replay(SETUP, log.events).drawOffer).toEqual({ by: W, seq: offer });
    log.add(B, 3_000, { type: "drawAccept", offerSeq: offer });
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
    expect(s.drawOffer).toBeNull();
    // White to move since 2 000: 1 s counted; Black 300 − 0.9 + 3.
    expect(s.clock.left).toEqual({ white: 302_000, black: 302_100 });
  });

  it("lets an offer stand while the one who made it moves", () => {
    const log = opening();
    const offer = log.offer(W, 2_500);
    log.move(W, 3_000, "g1f3", 900);
    expect(replay(SETUP, log.events).drawOffer).toEqual({ by: W, seq: offer });
    log.add(B, 3_500, { type: "drawAccept", offerSeq: offer });
    expect(replay(SETUP, log.events).end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
  });

  it("declines the offer when the friend makes a move instead (a move after an offer declines it)", () => {
    const log = opening();
    const offer = log.offer(B, 2_500); // Black offers while White thinks
    log.move(W, 3_000, "g1f3", 900);
    expect(replay(SETUP, log.events).drawOffer).toBeNull();
    log.add(W, 3_500, { type: "drawAccept", offerSeq: offer }); // too late: it lapsed
    expect(replay(SETUP, log.events).end).toBeNull();
  });

  it("keeps an offer stamped after the friend's move: the move came first (§10, a move in flight)", () => {
    const log = opening();
    log.move(W, 2_400, "g1f3", 300); // White's move reaches the relay first
    const offer = log.offer(B, 2_500); // Black offered before seeing it
    expect(replay(SETUP, log.events).drawOffer).toEqual({ by: B, seq: offer });
    log.add(W, 3_000, { type: "drawAccept", offerSeq: offer });
    expect(replay(SETUP, log.events).end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
  });

  it("lets a declined player offer again only after their next move", () => {
    const log = opening();
    const offer = log.offer(W, 2_500);
    log.add(B, 2_600, { type: "drawDecline", offerSeq: offer });
    expect(replay(SETUP, log.events).drawOffer).toBeNull();
    log.offer(W, 2_700); // again at once: not counted
    expect(replay(SETUP, log.events).drawOffer).toBeNull();
    log.move(W, 3_000, "g1f3", 900);
    const again = log.offer(W, 3_100);
    expect(replay(SETUP, log.events).drawOffer).toEqual({ by: W, seq: again });
  });

  it("counts an offer the friend's move declined as declined too", () => {
    const log = opening();
    log.offer(W, 2_500);
    log.move(W, 3_000, "g1f3", 900);
    log.move(B, 4_000, "b8c6", 900); // declines it
    log.offer(W, 4_500);
    expect(replay(SETUP, log.events).drawOffer).toBeNull();
    log.move(W, 5_000, "f1b5", 900);
    log.offer(W, 5_500);
    expect(replay(SETUP, log.events).drawOffer?.by).toBe(W);
  });

  it("keeps one offer at a time; two offers that cross agree to the draw", () => {
    const log = opening();
    const first = log.offer(W, 2_500);
    log.offer(W, 2_550); // the same player again: still the first
    expect(replay(SETUP, log.events).drawOffer).toEqual({ by: W, seq: first });
    log.offer(B, 2_600); // Black offered before White's arrived
    expect(replay(SETUP, log.events).end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
  });

  it("ignores answers to another offer, and the offerer answering their own", () => {
    const log = opening();
    const offer = log.offer(W, 2_500);
    log.add(B, 2_600, { type: "drawAccept", offerSeq: offer + 7 });
    log.add(B, 2_650, { type: "drawDecline", offerSeq: offer + 7 });
    log.add(W, 2_700, { type: "drawAccept", offerSeq: offer });
    log.add(W, 2_750, { type: "drawDecline", offerSeq: offer });
    const s = replay(SETUP, log.events);
    expect(s.end).toBeNull();
    expect(s.drawOffer).toEqual({ by: W, seq: offer });
    // With no offer open, answers do nothing.
    const none = opening();
    none.add(B, 2_600, { type: "drawAccept", offerSeq: 1 });
    none.add(B, 2_650, { type: "drawDecline", offerSeq: 1 });
    expect(replay(SETUP, none.events).end).toBeNull();
  });

  it("closes an offer that is still open when the game ends", () => {
    const log = opening();
    log.offer(W, 2_500);
    log.add(W, 2_600, { type: "resign" });
    expect(replay(SETUP, log.events).drawOffer).toBeNull();
  });
});

describe("after the game: rematch and leave (§9)", () => {
  const finished = () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 2_000, { type: "resign" });
    return log;
  };

  it("agrees to a rematch when one offers and the other accepts", () => {
    const log = finished();
    const offer = log.add(B, 3_000, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch.offer).toEqual({ by: B, seq: offer });
    log.add(W, 3_500, { type: "rematchAccept" });
    expect(replay(SETUP, log.events).rematch).toEqual({
      offer: null,
      agreed: true,
      declinedBy: null,
      left: null,
      mismatch: null,
    });
    // Nothing changes it afterwards.
    log.add(W, 4_000, { type: "leave" });
    expect(replay(SETUP, log.events).rematch.agreed).toBe(true);
  });

  it("agrees when both offer before seeing the other's offer", () => {
    const log = finished();
    log.add(B, 3_000, { type: "rematchOffer" });
    log.add(W, 3_001, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch.agreed).toBe(true);
  });

  it("records a declined rematch; it can be offered again", () => {
    const log = finished();
    const offer = log.add(B, 3_000, { type: "rematchOffer" });
    log.add(B, 3_100, { type: "rematchOffer" }); // the same player again: one offer
    log.add(B, 3_200, { type: "rematchDecline" }); // the offerer cannot answer their own
    log.add(B, 3_250, { type: "rematchAccept" });
    expect(replay(SETUP, log.events).rematch.offer).toEqual({ by: B, seq: offer });
    log.add(W, 3_300, { type: "rematchDecline" });
    expect(replay(SETUP, log.events).rematch).toEqual({
      offer: null,
      agreed: false,
      declinedBy: W,
      left: null,
      mismatch: null,
    });
    log.add(W, 3_400, { type: "rematchAccept" }); // nothing open
    log.add(W, 3_450, { type: "rematchDecline" }); // nothing open
    const again = log.add(B, 4_000, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch).toEqual({
      offer: { by: B, seq: again },
      agreed: false,
      declinedBy: null,
      left: null,
      mismatch: null,
    });
  });

  it("allows no rematch once a player has left", () => {
    const log = finished();
    log.add(B, 3_000, { type: "rematchOffer" });
    log.add(W, 3_100, { type: "leave" });
    log.add(B, 3_200, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch).toEqual({
      offer: null,
      agreed: false,
      declinedBy: null,
      left: W,
      mismatch: null,
    });
  });

  it("ignores rematch offers and leaving while the game goes on", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 1_500, { type: "rematchOffer" });
    log.add(B, 1_600, { type: "leave" });
    const s = replay(SETUP, log.events);
    expect(s.end).toBeNull();
    expect(s.rematch).toEqual({ offer: null, agreed: false, declinedBy: null, left: null, mismatch: null });
  });

  it("offers a rematch after an aborted game too", () => {
    const log = new LogBuilder();
    log.add(W, 500, { type: "abort" });
    log.add(W, 600, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch.offer?.by).toBe(W);
  });
});

describe("what is sent but not yet stamped (shown at once)", () => {
  it("shows your move on the board without touching the clocks", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    const s = replay(SETUP, log.events);
    const shown = withPending(s, SETUP, B, [{ type: "move", ply: 1, uci: "e7e5", thinkMs: 2_000 }]);
    expect(shown.game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    expect(shown.clock).toBe(s.clock);
  });

  it("leaves out what would not count: a move for a ply already played, a move that is not legal", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    const s = replay(SETUP, log.events);
    const shown = withPending(s, SETUP, B, [
      { type: "move", ply: 1, uci: "e7e5", thinkMs: 0 }, // already stamped
      { type: "move", ply: 2, uci: "d7d5", thinkMs: 0 }, // not Black's turn
    ]);
    expect(shown.game.moves).toHaveLength(2);
    expect(shown.end).toBeNull();
  });

  it("shows a draw offer, a resignation and a rematch offer", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    const s = replay(SETUP, log.events);
    expect(withPending(s, SETUP, W, [{ type: "drawOffer", ply: 2 }]).drawOffer?.by).toBe(W);
    const resigned = withPending(s, SETUP, W, [{ type: "resign" }]);
    expect(resigned.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "black" } });
    expect(withPending(resigned, SETUP, W, [{ type: "rematchOffer" }]).rematch.offer?.by).toBe(W);
  });
});

/** What Rust promises, as one app holds the log: settled or not, and the horizon. */
const holds = (me: "creator" | "joiner", settled: boolean, horizon: number | null) => ({
  me,
  settled,
  horizon,
});

describe("flaky connections (docs/online-testing.md)", () => {
  const moves = (s: ReturnType<typeof replay>) => s.game.moves.map((m) => m.san);
  /** A frame as the other app holds it: the receiver's copy of its stamp. */
  const asReceived = (e: LogEvent, stamp = e.stamp): LogEvent => ({ ...e, stamp, copy: "receiver" });
  /** A frame of our own as its receipt gave it: the sender's copy. */
  const asSent = (e: LogEvent, stamp = e.stamp): LogEvent => ({ ...e, stamp, copy: "sender" });

  it("regression: a move resent without its receipt and stamped after the friend's reply is not illegal", () => {
    // A (creator, White) and B (joiner, Black) play e4 e5 Nf3 Nc6 Bb5; B syncs twice.
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5"], 1_000, 900);
    log.add(B, 5_500, { type: "flagClaim" });
    log.add(B, 5_600, { type: "flagClaim" });
    // 1. B sends its move (seq 5); the relay stamps it T1 and forwards it to A.
    const T1 = 6_000;
    const seq = log.move(B, T1, "a7a6", 900);
    expect(seq).toBe(5);
    // 2. B's connection drops before B gets the receipt.
    // 3. A sees B's move at T1 and replies at once; the reply is stamped T3 > T1.
    const T3 = 6_200;
    log.move(W, T3, "b5a4", 100);
    // 4. B reconnects and resends seq 5 without its receipt: the relay stamps it again, T2 > T3.
    const T2 = 6_500;
    const bMove = log.events.find((e) => e.sender === B && e.seq === 5) as LogEvent;
    const aReply = log.events.at(-1) as LogEvent;
    const before = log.events.filter((e) => e !== bMove && e !== aReply);
    const appA = [...before, asReceived(bMove, T1), asSent(aReply, T3)];
    const appB = [...before, asSent(bMove, T2), asReceived(aReply, T3)];

    // 5. B's app holds T2 for its own move and T3 < T2 for the reply: still the same game, not illegal.
    const a = replay(SETUP, appA);
    const b = replay(SETUP, appB);
    expect(a.end).toBeNull();
    expect(b.end).toBeNull();
    expect(moves(a)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"]);
    expect(moves(b)).toEqual(moves(a));
    // Until the stamp is settled the clocks differ by what B's own unconfirmed stamp says.
    expect(b.clock.left.black).toBeLessThan(a.clock.left.black);

    // A's next sync carries the stamp A holds for B's move (the receiver's copy): B's app agrees.
    const bAfterSync = replay(SETUP, [...appB, asReceived(bMove, T1)]);
    expect(bAfterSync).toEqual(a);
  });

  it("sleep and flag: a pending flag, then cancelled by a move stamped before the deadline", () => {
    // A (White) moves; Black's deadline D = 1 000 + 300 000 + 500.
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    const D = 301_500;
    // B moves at D − 1 s, but A's laptop is asleep and misses it. A wakes after D and claims.
    const bMove = {
      sender: B,
      seq: 1,
      stamp: D - 1_000,
      body: { type: "move", ply: 1, uci: "e7e5", thinkMs: 299_000 },
    };
    const claim: LogEvent = {
      sender: W,
      seq: 2,
      stamp: D + 20_000,
      body: { type: "flagClaim" },
      copy: "sender",
    };
    const asleep = replay(SETUP, [...log.events, claim]);
    expect(asleep.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(asleep.proof).toEqual({ seats: [W, B], at: D });
    // Waiting: A cannot know yet that no message of B's was stamped before D.
    expect(endIsFinal(asleep, holds(W, true, null))).toBe(false);
    expect(endIsFinal(asleep, holds(W, true, D))).toBe(false); // D must be before the horizon
    expect(endIsFinal(asleep, holds(W, false, D + 1))).toBe(false); // and the log settled

    // B's resend comes with its receipt: its first stamp (D − 1 s) stands. The flag is cancelled.
    const woke = replay(SETUP, [...log.events, claim, bMove as LogEvent]);
    expect(woke.end).toBeNull();
    expect(woke.game.moves.map((m) => m.san)).toEqual(["e4", "e5"]);
    // B was charged its own 299 s, then +3 s.
    expect(woke.clock.left.black).toBe(300_000 - 299_000 + 3_000);
  });

  describe("your own flag, while the friend's earlier frame is still on its way (#74)", () => {
    // White moves at 1 s: Black's deadline D. Black's line drops; Black's own move, sent when the
    // line is back, is stamped after D. White's frame stamped before D is still on its way.
    const D = 301_500;
    const blackLate = (log: LogBuilder) => log.move(B, D + 3_000, "e7e5", 303_000);

    it("a resignation stamped before the deadline: the flag is not final on Black's own app until White's frames are known", () => {
      const log = new LogBuilder();
      log.move(W, 1_000, "e2e4");
      blackLate(log);
      const flagged = replay(SETUP, log.events);
      expect(flagged.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
      // As Black's own app holds it: its own late move is known, White's frames before D are not.
      expect(endIsFinal(flagged, holds(B, true, null))).toBe(false);
      expect(endIsFinal(flagged, holds(B, true, D))).toBe(false);
      // White's resignation, stamped before D, arrives: the game ended by it (FIDE 5.1.2), not on time.
      log.add(W, D - 2_000, { type: "resign" });
      expect(replay(SETUP, log.events).end).toEqual({
        kind: "over",
        outcome: { kind: "resignation", winner: "black" },
      });
      // Had nothing come before D, the flag is final once the horizon is past it.
      expect(endIsFinal(flagged, holds(B, true, D + 1))).toBe(true);
    });

    it("a draw accepted before the deadline: Black's late move does not make its flag final first", () => {
      const log = new LogBuilder();
      log.move(W, 1_000, "e2e4");
      const offer = log.offer(B, 200_000); // Black offers on its own turn; the offer stands
      blackLate(log);
      const flagged = replay(SETUP, log.events);
      expect(flagged.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
      expect(endIsFinal(flagged, holds(B, true, null))).toBe(false);
      // White's acceptance, stamped before D, arrives: a draw by agreement (FIDE 9.1.2), not on time.
      log.add(W, D - 1_000, { type: "drawAccept", offerSeq: offer });
      expect(replay(SETUP, log.events).end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
    });
  });

  it("sleep and flag: final once Rust confirms the flagged side sent nothing before the deadline", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(W, 400_000, { type: "flagClaim" });
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(endIsFinal(s, holds(W, true, 301_501))).toBe(true);
    // As Black's own app holds it: its own messages are all known, White's only up to the
    // horizon (a resignation of White's stamped before the deadline could still come, #74).
    expect(endIsFinal(s, holds(B, true, null))).toBe(false);
    expect(endIsFinal(s, holds(B, true, 301_501))).toBe(true);
    expect(endIsFinal(s, holds(B, false, 301_501))).toBe(false);
  });

  it("a stamp of our own corrected by the friend's sync: flagged while unconfirmed, on time after", () => {
    // White moved at 1 000: Black's deadline is 301 500. Black's move first reached the relay at
    // 301 000 and was forwarded to White; Black's receipt was lost, and the resend was stamped 302 000.
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    const move: LogEvent = {
      sender: B,
      seq: 1,
      stamp: 301_000,
      body: { type: "move", ply: 1, uci: "e7e5", thinkMs: 299_000 },
    };
    const black = replay(SETUP, [...log.events, asSent(move, 302_000)]);
    expect(black.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(endIsFinal(black, holds(B, false, 400_000))).toBe(false); // its own stamp is not confirmed
    // White's sync reports the stamp White holds; the receiver's copy wins.
    const corrected = replay(SETUP, [...log.events, asSent(move, 302_000), asReceived(move)]);
    expect(corrected.end).toBeNull();
    expect(corrected).toEqual(replay(SETUP, [...log.events, asReceived(move)]));
  });

  it("a move whose own clock ran out waits for its stamp to be confirmed too", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.move(B, 301_300, "e7e5", 300_200);
    const s = replay(SETUP, log.events);
    expect(s.proof).toEqual({ seats: [W, B], at: 301_300 });
    // As White holds it: Black's move is in, but its stamp must be final and before the horizon.
    expect(endIsFinal(s, holds(W, true, 301_300))).toBe(false);
    expect(endIsFinal(s, holds(W, true, 301_301))).toBe(true);
  });

  it("an abort waits for both sides' frames before it; a move stamped earlier cancels it", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    const abort: LogEvent = { sender: W, seq: 2, stamp: 2_500, body: { type: "abort" } };
    const s = replay(SETUP, [...log.events, abort]);
    expect(s.end).toEqual({ kind: "aborted", by: W });
    expect(s.proof).toEqual({ seats: [W, B], at: 2_500 });
    expect(endIsFinal(s, holds(W, true, 2_000))).toBe(false);
    expect(endIsFinal(s, holds(W, true, 2_501))).toBe(true);
    expect(endIsFinal(s, holds(B, true, 2_501))).toBe(true);
    // Black had moved at 2 000, before the abort: both have moved, so it does not count.
    const late: LogEvent = {
      sender: B,
      seq: 1,
      stamp: 2_000,
      body: { type: "move", ply: 1, uci: "e7e5", thinkMs: 900 },
    };
    const goesOn = replay(SETUP, [...log.events, abort, late]);
    expect(goesOn.end).toBeNull();
    expect(goesOn.game.moves).toHaveLength(2);
  });

  it("needs no horizon for an end the friend's frame decided, only a settled log; its own needs the friend's frames up to it", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 2_000, { type: "resign" });
    const s = replay(SETUP, log.events);
    // White's frames must be known up to the resignation itself (one stamped at 2 000 too would come first).
    expect(s.proof).toEqual({ seats: [W], at: 1_999 });
    // White got Black's resignation: Black's earlier frames all came before it (in order).
    expect(endIsFinal(s, holds(W, true, null))).toBe(true);
    // Black resigned: a frame of White's stamped before it, still on its way, would come first.
    expect(endIsFinal(s, holds(B, true, null))).toBe(false);
    expect(endIsFinal(s, holds(B, true, 1_999))).toBe(false);
    expect(endIsFinal(s, holds(B, true, 2_000))).toBe(true);
    expect(endIsFinal(replay(SETUP, []), holds(W, true, 10))).toBe(false); // no end yet
  });

  it("both resign at about the same moment: the earlier counts on both apps, and this app's own waits until it knows", () => {
    // White resigns at 5 000; Black's resignation was stamped at 4 900 and is still on its way to White.
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    const black = log.add(B, 4_900, { type: "resign" });
    log.add(W, 5_000, { type: "resign" });
    const white = log.events.filter((e) => !(e.sender === B && e.seq === black));
    const alone = replay(SETUP, white);
    expect(alone.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "black" } });
    // White's app: settled (every stamp of its own is confirmed), but Black's frames are known only to 4 950.
    expect(endIsFinal(alone, holds(W, true, 4_950))).toBe(false);
    // Black's resignation arrives: it came first, on both apps.
    const both = replay(SETUP, log.events);
    expect(both.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
    expect(endIsFinal(both, holds(W, true, 4_950))).toBe(true);
    expect(endIsFinal(both, holds(B, true, 4_950))).toBe(true);
  });

  /**
   * Found by the impolite players (sim_impolite.rs through simTraces.test.ts): an end this app's
   * own frame decided (a resignation, an accepted draw, a mating move) was final on a settled log,
   * while the friend's frame stamped earlier was still on its way. When it came it came first, and
   * the result changed. It now waits for the friend's frames up to it (the horizon).
   */
  describe("an end decided by this app's own frame, against the friend's earlier frame still on its way", () => {
    const opening = () => {
      const log = new LogBuilder();
      log.moves(W, 1_000, ["e2e4", "e7e5", "g1f3"]); // Black to move
      return log;
    };
    /** The log as White holds it before Black's frame `seq` arrives. */
    const without = (log: LogBuilder, seq: number) =>
      log.events.filter((e) => !(e.sender === B && e.seq === seq));

    it("an accepted draw: Black's resignation stamped before it comes first, on both apps", () => {
      const log = opening();
      const offer = log.offer(B, 3_500);
      const resign = log.add(B, 4_900, { type: "resign" });
      log.add(W, 5_000, { type: "drawAccept", offerSeq: offer });
      const white = replay(SETUP, without(log, resign));
      expect(white.end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
      expect(endIsFinal(white, holds(W, true, 4_950))).toBe(false); // Black's frames known only to 4 950
      const both = replay(SETUP, log.events);
      expect(both.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
      expect(endIsFinal(both, holds(W, true, 4_950))).toBe(true);
      // Black's app: its own resignation, final once White's frames are known up to it.
      expect(endIsFinal(both, holds(B, true, 4_899))).toBe(false);
      expect(endIsFinal(both, holds(B, true, 4_900))).toBe(true);
    });

    it("a mating move: Black's resignation stamped before it comes first, on both apps", () => {
      // Scholar's mate: White's Qxf7# at 7 000; Black resigned at 6 950, on its way to White.
      const log = new LogBuilder();
      log.moves(W, 1_000, ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6"]);
      const resign = log.add(B, 6_950, { type: "resign" });
      log.move(W, 7_000, "h5f7");
      const white = replay(SETUP, without(log, resign));
      expect(white.end).toEqual({ kind: "over", outcome: { kind: "checkmate", winner: "white" } });
      expect(white.proof).toEqual({ seats: [B], at: 6_999 });
      expect(endIsFinal(white, holds(W, true, 6_999))).toBe(false);
      const both = replay(SETUP, log.events);
      expect(both.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
      expect(both.game.moves).toHaveLength(6); // the mating move came after the end
      expect(endIsFinal(both, holds(W, true, 6_999))).toBe(true);
    });

    it("the usual case: nothing of the friend's on its way, final as soon as the horizon reaches the frame", () => {
      const log = opening();
      log.add(B, 5_000, { type: "resign" });
      const s = replay(SETUP, log.events);
      // Black's own resignation: final once White's frames are known up to it (its receipt brings that).
      expect(endIsFinal(s, holds(B, true, 5_000))).toBe(true);
      // White got it: final at once on a settled log.
      expect(endIsFinal(s, holds(W, true, null))).toBe(true);
    });

    it("a frame of the friend's stamped after this app's own changes nothing", () => {
      const log = opening();
      log.add(B, 5_000, { type: "resign" });
      const before = replay(SETUP, log.events);
      log.add(W, 5_100, { type: "resign" });
      log.offer(W, 5_200);
      const after = replay(SETUP, log.events);
      expect(after.end).toEqual(before.end);
      expect(after.clock).toEqual(before.clock);
      expect(endIsFinal(after, holds(B, true, 5_200))).toBe(true);
    });

    it("equal stamps (after a relay restart): the creator's frame comes first, and this app waits for it", () => {
      const log = opening();
      const black = log.add(B, 5_000, { type: "resign" });
      const white = log.add(W, 5_000, { type: "resign" });
      // Both resign at 5 000: the creator (White) first (docs/online-play.md §8), on both apps.
      const both = replay(SETUP, log.events);
      expect(both.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "black" } });
      // Black's app before White's frame arrives: its own resignation, final only once White's
      // frames are known up to 5 000 itself (one stamped 5 000 comes first).
      const blackApp = replay(
        SETUP,
        log.events.filter((e) => !(e.sender === W && e.seq === white)),
      );
      expect(blackApp.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
      expect(endIsFinal(blackApp, holds(B, true, 4_999))).toBe(false);
      expect(endIsFinal(both, holds(B, true, 5_000))).toBe(true);
      // White's app: its own resignation at 5 000 comes first whatever Black stamped at 5 000.
      const whiteApp = replay(
        SETUP,
        log.events.filter((e) => !(e.sender === B && e.seq === black)),
      );
      expect(whiteApp.end).toEqual(both.end);
      expect(endIsFinal(whiteApp, holds(W, true, 5_000))).toBe(true);
      expect(replay(SETUP, log.events)).toEqual(both);
    });
  });

  // G1 (docs/online-play.md §9): every end waits for a settled log, whatever ended the game.
  it("makes no end final while the log is not settled: resignation, agreed draw, checkmate, an illegal move, boards that differ", () => {
    const resigned = new LogBuilder();
    resigned.move(W, 1_000, "e2e4");
    resigned.add(B, 2_000, { type: "resign" });

    const agreed = new LogBuilder();
    agreed.move(W, 1_000, "e2e4");
    const offer = agreed.offer(B, 1_500);
    agreed.add(W, 2_000, { type: "drawAccept", offerSeq: offer });

    // Fool's mate: 1. f3 e5 2. g4 Qh4#.
    const mated = new LogBuilder();
    mated.moves(W, 1_000, ["f2f3", "e7e5", "g2g4", "d8h4"]);

    const illegal = new LogBuilder();
    illegal.move(W, 1_000, "e2e4");
    illegal.move(B, 2_000, "e7e4");

    const differ = new LogBuilder();
    differ.move(W, 1_000, "e2e4");
    differ.add(B, 2_000, { type: "boardMismatch", ply: 1, on: "move" });

    const ends = [resigned, agreed, mated, illegal, differ].map((l) => replay(SETUP, l.events));
    // Who decided each: Black resigned, White accepted, Black mated, Black's app sent the moves.
    const by = [B, W, B, B, B] as const;
    expect(ends.map((s) => s.end?.kind)).toEqual(["over", "over", "over", "illegal", "mismatch"]);
    expect(ends.map((s) => (s.end?.kind === "over" ? s.end.outcome.kind : null))).toEqual([
      "resignation",
      "drawAgreed",
      "checkmate",
      null,
      null,
    ]);
    for (const [i, s] of ends.entries()) {
      const decider = by[i] as "creator" | "joiner";
      expect(s.proof?.seats).toEqual([decider === W ? B : W]);
      for (const me of [W, B] as const) {
        // A stamp still waiting for the friend's app: not final, whatever the horizon says.
        expect(endIsFinal(s, holds(me, false, null))).toBe(false);
        expect(endIsFinal(s, holds(me, false, 10_000_000))).toBe(false);
        // Settled: final on the app that got the deciding frame; on the app that sent it, once the
        // friend's frames are known past it.
        expect(endIsFinal(s, holds(me, true, null))).toBe(me !== decider);
        expect(endIsFinal(s, holds(me, true, 10_000_000))).toBe(true);
      }
    }
  });

  /**
   * G1, the race the research found (docs/online-play.md §9): A's move reached the relay
   * at T1 and was forwarded to B; A's receipt was lost, A resent the move without it, and the
   * relay stamped the resend T2 > T1. Until B's sync reports T1, A holds T2. Black (B) has 4 s
   * left after its last move, so its deadline is T1 + 4.5 s by B's stamp, T2 + 4.5 s by A's.
   * B's frame at T1 + 4.6 s lands after the deadline by B's stamp, before it by A's.
   */
  describe("a resent move with two stamps races a resignation or an accepted draw", () => {
    // White moves at 1 s; Black thinks 299 s: 300 − 299 + 3 = 4 s left.
    const opening = () => {
      const log = new LogBuilder();
      log.move(W, 1_000, "e2e4");
      log.move(B, 300_000, "e7e5", 299_000);
      return log;
    };
    const T1 = 310_000;
    const T2 = T1 + 300;
    const R = T1 + 4_600;

    /** The two apps' logs: A (White) with its own move's stamp as A holds it, and B with T1. */
    const apps = (last: (log: LogBuilder) => void, aMoveStamp: number) => {
      const log = opening();
      log.move(W, T1, "g1f3", 9_000);
      last(log);
      const aMove = log.events.find((e) => e.sender === W && e.seq === 2) as LogEvent;
      const appA = log.events.map((e) =>
        e === aMove ? { ...e, stamp: aMoveStamp, copy: "sender" as const } : e,
      );
      // B's sync reports the stamp B holds for A's move (the receiver's copy, which wins).
      const report: LogEvent = { ...aMove, copy: "receiver" };
      return { appA, appB: log.events, report };
    };

    it("resigning: B's flag fell first by B's stamp; A shows nothing final until B's report", () => {
      const { appA, appB, report } = apps((log) => log.add(B, R, { type: "resign" }), T2);
      // B (receiver's copy T1): the flag fell at T1 + 4.5 s, before the resignation. B's own
      // flag: final once its log is settled and A's frames are known up to the flag (#74).
      const b = replay(SETUP, appB);
      expect(b.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
      expect(b.proof).toEqual({ seats: [W, B], at: T1 + 4_500 });
      expect(endIsFinal(b, holds(B, true, null))).toBe(false);
      expect(endIsFinal(b, holds(B, true, T1 + 4_501))).toBe(true);
      // A (its own copy T2, not confirmed): a resignation in time. Not final: A's log is not settled.
      const a = replay(SETUP, appA);
      expect(a.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
      expect(endIsFinal(a, holds(W, false, R))).toBe(false);
      // B's sync reports T1 (the receiver's copy wins): A now holds B's game, and it is final.
      const reported = replay(SETUP, [...appA, report]);
      expect(reported.end).toEqual(b.end);
      expect(reported.clock).toEqual(b.clock);
      expect(endIsFinal(reported, holds(W, true, R))).toBe(true);
    });

    it("accepting a draw: a draw by A's stamp, a loss on time by B's; the same once reported", () => {
      const accepted = (log: LogBuilder) => {
        const offer = log.offer(W, T1 + 100);
        log.add(B, R, { type: "drawAccept", offerSeq: offer });
      };
      const { appA, appB, report } = apps(accepted, T2);
      const b = replay(SETUP, appB);
      expect(b.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
      const a = replay(SETUP, appA);
      expect(a.end).toEqual({ kind: "over", outcome: { kind: "drawAgreed" } });
      // Two different results: neither may be final on A until A's stamp is confirmed.
      expect(endIsFinal(a, holds(W, false, R + 1))).toBe(false);
      const reported = replay(SETUP, [...appA, report]);
      expect(reported.end).toEqual(b.end);
      expect(endIsFinal(reported, holds(W, true, R + 1))).toBe(true);
    });

    it("the same race with one stamp only (no resend): both apps hold the same game at once", () => {
      const { appA, appB } = apps((log) => log.add(B, R, { type: "resign" }), T1);
      expect(replay(SETUP, appA)).toEqual(replay(SETUP, appB));
    });
  });

  it("decides a flag from the horizon alone once relay time is known to be past the deadline", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4"); // Black's deadline: 301 500
    const s = replay(SETUP, log.events);
    expect(withHorizon(s, SETUP, null)).toBe(s);
    expect(withHorizon(s, SETUP, 301_500)).toBe(s); // not past it yet
    const flagged = withHorizon(s, SETUP, 301_501);
    expect(flagged.end).toEqual({ kind: "over", outcome: { kind: "timeout", winner: "white" } });
    expect(flagged.clock.left.black).toBe(0);
    expect(flagged.proof).toEqual({ seats: [W, B], at: 301_500 });
    expect(endIsFinal(flagged, holds(W, true, 301_501))).toBe(true);
    // Nothing to decide before White's first move, or after the end.
    expect(withHorizon(replay(SETUP, []), SETUP, 10_000_000).end).toBeNull();
    expect(withHorizon(flagged, SETUP, 999_999)).toBe(flagged);
  });
});

describe("equal stamps from the two senders (after a relay restart)", () => {
  /** Both apps' views: the same frames arriving in opposite orders. */
  const bothApps = (events: LogEvent[]) => [replay(SETUP, events), replay(SETUP, [...events].reverse())];

  it("orders a draw offer and a resignation with one stamp by sender: the creator's first, on both apps", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    // The creator (White) offers a draw and the joiner (Black) resigns, both stamped 2 500.
    log.offer(W, 2_500);
    log.add(B, 2_500, { type: "resign" });
    const [a, b] = bothApps(log.events);
    expect(a).toEqual(b);
    // The offer comes first and is still open when Black resigns: the resignation ends the game.
    expect(a?.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "white" } });
    expect(a?.drawOffer).toBeNull();

    // The other way round: the creator resigns, the joiner's offer at the same stamp comes after the end.
    const other = new LogBuilder();
    other.moves(W, 1_000, ["e2e4", "e7e5"]);
    other.offer(B, 2_500);
    other.add(W, 2_500, { type: "resign" });
    const [c, d] = bothApps(other.events);
    expect(c).toEqual(d);
    expect(c?.end).toEqual({ kind: "over", outcome: { kind: "resignation", winner: "black" } });
  });

  it("places a frame stamped like a move by the same rule: the creator's first", () => {
    // White (creator) offers a draw at 2 000, the very stamp of Black's (joiner's) move: the offer
    // comes first, and Black's move then declines it (FIDE 9.1.2).
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.offer(W, 2_000);
    log.move(B, 2_000, "e7e5", 900);
    const [a, b] = bothApps(log.events);
    expect(a).toEqual(b);
    expect(a?.drawOffer).toBeNull();
    expect(a?.drawBlocked).toEqual({ creator: true, joiner: false });

    // Black (joiner) offers at the stamp of White's (creator's) move: the move first, the offer stands.
    const other = new LogBuilder();
    other.moves(W, 1_000, ["e2e4", "e7e5"]);
    other.move(W, 3_000, "g1f3", 900);
    other.offer(B, 3_000);
    const [c, d] = bothApps(other.events);
    expect(c).toEqual(d);
    expect(c?.drawOffer?.by).toBe(B);
  });
});

describe("chat is not part of the game (owner, 2026-12-12)", () => {
  const chat = (text: string) => ({ type: "chat" as const, text });

  /** One game, the same frames at the same stamps; with `talk`, both players chat between them. */
  function game(talk: boolean): LogBuilder {
    const log = new LogBuilder();
    const say = (stamp: number) => {
      if (!talk) return;
      log.add(W, stamp, chat("<b>nice</b> move"));
      log.add(B, stamp, chat("नमस्ते 👋"));
    };
    let stamp = 1_000;
    for (const [i, uci] of ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6"].entries()) {
      log.move(i % 2 === 0 ? W : B, stamp, uci, 1_500);
      say(stamp + 500);
      stamp += 2_000;
    }
    const offer = log.offer(B, 12_500);
    say(12_600);
    log.add(W, 13_000, { type: "drawDecline", offerSeq: offer });
    say(13_500);
    log.move(W, 14_000, "h5f7", 1_000);
    say(14_500);
    return log;
  }

  it("leaves the game, the clocks and the result as they are without it", () => {
    const without = replay(SETUP, game(false).events);
    expect(without.end).toEqual({ kind: "over", outcome: { kind: "checkmate", winner: "white" } });
    const talked = game(true).events;
    expect(talked.filter((e) => e.body.type === "chat")).toHaveLength(18);
    const s = replay(SETUP, talked);
    expect(s.game.moves.map((m) => m.san)).toEqual(without.game.moves.map((m) => m.san));
    expect(s.clock).toEqual(without.clock);
    expect(s.end).toEqual(without.end);
    expect(s.drawBlocked).toEqual(without.drawBlocked);
    // Chat frames are not counted as the game's frames either.
    expect(s.events).toBe(without.events);
    expect(s.lastStamp).toBe(without.lastStamp);
  });

  it("settles no flag: a chat message stamped after the deadline is not a frame of the game", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4"); // Black's deadline: 301 500
    log.add(B, 301_600, chat("sorry, I was away"));
    log.add(W, 301_700, chat("too late?"));
    expect(replay(SETUP, log.events).end).toBeNull();
    // The horizon (Rust's promise) decides the flag, as it does with no chat at all.
    expect(withHorizon(replay(SETUP, log.events), SETUP, 301_800).end).toEqual({
      kind: "over",
      outcome: { kind: "timeout", winner: "white" },
    });
    // And Black's move stamped in time still counts, with the chat around it.
    const inTime = new LogBuilder();
    inTime.move(W, 1_000, "e2e4");
    inTime.add(B, 200_000, chat("thinking…"));
    inTime.move(B, 301_000, "e7e5", 299_000);
    inTime.add(W, 301_600, chat("phew"));
    const s = replay(SETUP, inTime.events);
    expect(s.end).toBeNull();
    expect(s.game.moves).toHaveLength(2);
  });

  it("does not decline a draw offer, answer a rematch, or count as an illegal move", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5"]);
    log.offer(W, 2_500);
    log.add(B, 2_600, chat("let me think"));
    const s = replay(SETUP, log.events);
    expect(s.drawOffer?.by).toBe(W);
    expect(s.end).toBeNull();
    log.add(B, 3_000, { type: "resign" });
    log.add(W, 3_100, { type: "rematchOffer" });
    log.add(B, 3_200, chat("e2e4"));
    const after = replay(SETUP, log.events);
    expect(after.rematch.offer?.by).toBe(W);
    expect(after.rematch.agreed).toBe(false);
    expect(after.end?.kind).toBe("over");
  });

  it("shows nothing of a chat message not stamped yet on the board", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    const state = replay(SETUP, log.events);
    expect(
      withPending(state, SETUP, B, [chat("hi"), { type: "move", ply: 1, uci: "e7e5", thinkMs: 1 }]).game
        .moves,
    ).toHaveLength(2);
    expect(withPending(state, SETUP, B, [chat("hi")])).toEqual(state);
  });
});

describe("the boards differ (protocol 2, board.ts)", () => {
  it("a boardMismatch stops the game where it falls in the log, on both apps, with no result", () => {
    const log = new LogBuilder();
    log.moves(W, 1_000, ["e2e4", "e7e5", "g1f3"]);
    log.add(B, 4_500, { type: "boardMismatch", ply: 3, on: "move" });
    // Whatever comes after it is not played.
    log.move(B, 5_000, "b8c6");
    const s = replay(SETUP, log.events);
    expect(s.end).toEqual({ kind: "mismatch", by: B, ply: 3, on: "move" });
    expect(s.game.moves.map((m) => m.uci)).toEqual(["e2e4", "e7e5", "g1f3"]);
    expect(outcomeOf(s.game)).toBeNull();
    // Final on the app that got it once settled; on the app that found it, once White's frames up to it are known.
    expect(s.proof).toEqual({ seats: [W], at: 4_499 });
    // No rematch.
    log.add(W, 6_000, { type: "rematchOffer" });
    expect(replay(SETUP, log.events).rematch.offer).toBeNull();
    // Shown at once by the app that found it, before the relay stamped it.
    const before = new LogBuilder();
    before.moves(W, 1_000, ["e2e4", "e7e5"]);
    const shown = withPending(replay(SETUP, before.events), SETUP, W, [
      { type: "boardMismatch", ply: 2, on: "sync" },
    ]);
    expect(shown.end).toEqual({ kind: "mismatch", by: W, ply: 2, on: "sync" });
  });

  it("found after the game ended: the result stands, but there is no rematch", () => {
    const log = new LogBuilder();
    log.move(W, 1_000, "e2e4");
    log.add(B, 2_000, { type: "resign" });
    log.add(W, 2_500, { type: "boardMismatch", ply: 1, on: "sync" });
    const s = replay(SETUP, log.events);
    expect(s.end?.kind).toBe("over");
    expect(s.rematch.mismatch).toBe(W);
    log.add(B, 3_000, { type: "rematchOffer" });
    log.add(W, 3_100, { type: "rematchAccept" });
    expect(replay(SETUP, log.events).rematch.agreed).toBe(false);
  });
});
