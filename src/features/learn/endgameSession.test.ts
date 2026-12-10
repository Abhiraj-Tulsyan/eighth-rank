/**
 * Endgame goals judged by the rules of chess (FIDE Laws: 5.1.1 checkmate,
 * 5.2.1 stalemate, 5.2.2 a position where no mate is possible). Each position
 * below is built so the rule in question decides it; the comments say why.
 */
import { describe, expect, it } from "vitest";
import { EngineConnection, type SearchRequest } from "@/engine/engineService";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { type Color, currentPosition, positionFromFen, type SquareName } from "@/features/game/game";
import {
  COMPUTER_MOVETIME_MS,
  ComputerMoveError,
  computerReply,
  computerToMove,
  describeVerdict,
  type EndgameSession,
  learnerMoves,
  learnerToMove,
  materialBalance,
  playLearnerMove,
  startSession,
  verdict,
} from "./endgameSession";
import { ENDGAMES, type EndgameGoal, type EndgamePosition } from "./endgames";

function position(fen: string, goal: EndgameGoal, learner?: Color): EndgamePosition {
  return {
    id: "test",
    name: "Test",
    fen,
    goal,
    learner: learner ?? positionFromFen(fen).turn,
    source: "test",
  };
}

/** An engine that answers with the given moves, one per search. */
function scripted(...moves: string[]) {
  const requests: SearchRequest[] = [];
  return {
    requests,
    async bestMove(request: SearchRequest) {
      requests.push(request);
      return moves.shift() ?? null;
    },
  };
}

/** Plays the learner's move (must be legal), then the computer's reply if one is given. */
async function play(
  s: EndgameSession,
  from: SquareName,
  to: SquareName,
  reply?: string,
  promotion?: "queen",
) {
  const next = playLearnerMove(s, from, to, promotion);
  if (!next) throw new Error(`${from}${to} was refused`);
  return reply ? computerReply(next, scripted(reply)) : next;
}

const mate: EndgameGoal = { kind: "mate" };
const promotion: EndgameGoal = { kind: "promotion" };
const win: EndgameGoal = { kind: "win" };

describe("starting a position", () => {
  it.each(ENDGAMES.map((e) => [e.name, e] as const))(
    "%s starts open, with the right side to move",
    (_, e) => {
      const s = startSession(e);
      expect(verdict(s)).toEqual({ status: "playing" });
      expect(learnerMoves(s)).toBe(0);
      const learnerFirst = e.id !== "queen-vs-c-pawn-draw";
      expect(learnerToMove(s)).toBe(learnerFirst);
      expect(computerToMove(s)).toBe(!learnerFirst);
    },
  );

  it("refuses a move out of turn or an illegal one", () => {
    const s = startSession(position("k7/8/1K6/8/8/8/7Q/8 w - - 0 1", mate));
    expect(playLearnerMove(s, "a8", "a7")).toBeNull(); // Black's king, but it is White's move
    expect(playLearnerMove(s, "h2", "a1")).toBeNull(); // not a queen move
    const black = startSession(position("k7/8/1K6/8/8/8/7Q/8 w - - 0 1", mate, "black"));
    expect(playLearnerMove(black, "a8", "b8")).toBeNull(); // White moves first
  });
});

describe("goal: checkmate", () => {
  // White Kb6, Qh2 against Ka8.
  const fen = "k7/8/1K6/8/8/8/7Q/8 w - - 0 1";

  it("Qh8 is checkmate: the a8 king is in check and a7, b7, b8 are all covered", async () => {
    const s = await play(startSession(position(fen, mate)), "h2", "h8");
    expect(verdict(s)).toEqual({
      status: "success",
      reason: "checkmate",
      outcome: { kind: "checkmate", winner: "white" },
    });
    expect(learnerToMove(s)).toBe(false);
    expect(computerToMove(s)).toBe(false);
  });

  it("Qc7 is stalemate: Black has no legal move and is not in check, a draw, so the goal fails", async () => {
    const s = await play(startSession(position(fen, mate)), "h2", "c7");
    expect(verdict(s)).toEqual({ status: "failure", reason: "draw", outcome: { kind: "stalemate" } });
    expect(describeVerdict(verdict(s))).toBe("Stalemate");
  });

  it("losing the queen leaves king against king, a dead draw: the goal fails", async () => {
    // White Ka1, Qc1 against Kb3: Qc2+ leaves the queen unprotected next to the king.
    const s = await play(startSession(position("8/8/8/8/8/1k6/8/K1Q5 w - - 0 1", mate)), "c1", "c2", "b3c2");
    expect(verdict(s)).toEqual({
      status: "failure",
      reason: "draw",
      outcome: { kind: "insufficientMaterial" },
    });
  });
});

describe("goal: promotion", () => {
  it("a new queen the other side cannot take is the goal", async () => {
    // White Kb7, Pc7 against Ka1: c8 is next to White's king.
    const s = await play(
      startSession(position("8/1KP5/8/8/8/8/8/k7 w - - 0 1", promotion)),
      "c7",
      "c8",
      undefined,
      "queen",
    );
    expect(verdict(s)).toEqual({ status: "success", reason: "promoted" });
    expect(describeVerdict(verdict(s))).toBe("Promoted");
  });

  it("a new queen the king takes for free is not: play goes on, and the capture is a dead draw", async () => {
    // White Ka1, Pc7 against Kd7: c8 is next to Black's king and nothing guards it.
    let s = await play(
      startSession(position("8/2Pk4/8/8/8/8/8/K7 w - - 0 1", promotion)),
      "c7",
      "c8",
      undefined,
      "queen",
    );
    expect(verdict(s)).toEqual({ status: "playing" });
    expect(computerToMove(s)).toBe(true);
    s = await computerReply(s, scripted("d7c8"));
    expect(verdict(s)).toEqual({
      status: "failure",
      reason: "draw",
      outcome: { kind: "insufficientMaterial" },
    });
  });

  it("a new queen the rook can take but the king takes back still counts (the Lucena's end)", async () => {
    // White Kf7, Pg7 against Ka1, Rg1: after g8=Q, Rxg8 Kxg8 leaves White a rook up.
    const s = await play(
      startSession(position("8/5KP1/8/8/8/8/8/k5r1 w - - 0 1", promotion)),
      "g7",
      "g8",
      undefined,
      "queen",
    );
    expect(verdict(s)).toEqual({ status: "success", reason: "promoted" });
  });

  it("promoting with checkmate is checkmate", async () => {
    // White Kb6, Pc7 against Ka8: c8=Q covers b8 and the king covers a7 and b7.
    const s = await play(
      startSession(position("k7/2P5/1K6/8/8/8/8/8 w - - 0 1", promotion)),
      "c7",
      "c8",
      undefined,
      "queen",
    );
    expect(verdict(s)).toMatchObject({ status: "success", reason: "checkmate" });
  });

  it("a rook given for the pawn and taken back leaves a bare king: that wins (the Lucena defender's try)", async () => {
    // White Kf6, Pg7, Re1 against Kb8, Rg2: after Re2, Rxg7 Kxg7 leaves K+R against K.
    let s = await play(
      startSession(position("1k6/6P1/5K2/8/8/8/6r1/4R3 w - - 0 1", promotion)),
      "e1",
      "e2",
      "g2g7",
    );
    expect(verdict(s)).toEqual({ status: "playing" }); // the king can take back on g7
    s = await play(s, "f6", "g7", "b8c7");
    expect(verdict(s)).toEqual({ status: "success", reason: "won" });
  });

  it("the pawn taken, with no pawn left, fails", async () => {
    // White Kh8, Rh1, Pc2 against Ka5, Rc7: Rg1 leaves c2 to Black's rook.
    const s = await play(
      startSession(position("7K/2r5/8/k7/8/8/2P5/7R w - - 0 1", promotion)),
      "h1",
      "g1",
      "c7c2",
    );
    expect(verdict(s)).toEqual({ status: "failure", reason: "pawnLost" });
    expect(describeVerdict(verdict(s))).toBe("Pawn lost");
  });
});

describe("goal: win", () => {
  it("only a king left against a queen, with your move, is a win", async () => {
    // White Kh8, Qb1 against Kd4, Pb4: Qxb4+ takes Black's last pawn.
    let s = await play(startSession(position("7K/8/8/8/1p1k4/8/8/1Q6 w - - 0 1", win)), "b1", "b4");
    expect(verdict(s)).toEqual({ status: "playing" }); // judged once Black has replied
    s = await computerReply(s, scripted("d4d5"));
    expect(verdict(s)).toEqual({ status: "success", reason: "won" });
    expect(describeVerdict(verdict(s))).toBe("Won");
  });

  it("losing the last pawn leaves a bare king, which cannot mate: it fails", async () => {
    // White Kb6, Pc5 against Ka1, Rc1: Ka7 leaves c5 to the rook.
    const s = await play(startSession(position("8/8/1K6/2P5/8/8/8/k1r5 w - - 0 1", win)), "b6", "a7", "c1c5");
    expect(verdict(s)).toEqual({ status: "failure", reason: "cannotWin" });
    expect(describeVerdict(verdict(s))).toBe("Not enough material to mate");
  });

  it("the other side's pawn promoting fails, unless the new queen can be taken at once", async () => {
    // White Qa8, Kh8 against Kd2, Pe2: after Qa7 e1=Q nothing of White's reaches e1.
    const lost = await play(
      startSession(position("Q6K/8/8/8/8/8/3kp3/8 w - - 0 1", win)),
      "a8",
      "a7",
      "e2e1q",
    );
    expect(verdict(lost)).toEqual({ status: "failure", reason: "opponentPromoted" });
    expect(describeVerdict(verdict(lost))).toBe("The pawn promoted");
    // With the queen on h4, the h4–e1 diagonal reaches the new queen.
    const open = await play(
      startSession(position("7K/8/8/8/7Q/8/3kp3/8 w - - 0 1", win)),
      "h8",
      "g8",
      "e2e1q",
    );
    expect(verdict(open)).toEqual({ status: "playing" });
  });
});

describe("goal: draw", () => {
  it("N moves without losing material holds the draw", async () => {
    // The opposition position with a 2-move goal: White's king just walks.
    const goal: EndgameGoal = { kind: "draw", moves: 2 };
    let s = startSession(position("8/8/8/4p3/4k3/8/8/4K3 w - - 0 1", goal));
    s = await play(s, "e1", "e2", "e4d4");
    expect(learnerMoves(s)).toBe(1);
    s = await play(s, "e2", "d2");
    expect(verdict(s)).toEqual({ status: "playing" }); // judged after the reply
    s = await computerReply(s, scripted("d4e4"));
    expect(learnerMoves(s)).toBe(2);
    expect(verdict(s)).toEqual({ status: "success", reason: "held" });
    expect(describeVerdict(verdict(s))).toBe("Draw held");
  });

  it("material lost by then fails", async () => {
    // Black Kh8, Rh7 against Ke1, Ra2: Ra7 hangs the rook to Rxa7.
    const goal: EndgameGoal = { kind: "draw", moves: 1 };
    const s = await play(startSession(position("7k/7r/8/8/8/8/R7/4K3 b - - 0 1", goal)), "h7", "a7", "a2a7");
    expect(verdict(s)).toEqual({ status: "failure", reason: "notHeld" });
    expect(describeVerdict(verdict(s))).toBe("Material lost");
  });

  it("stalemate is a draw, so it holds: the bishop's-pawn trick", async () => {
    // Black Kb1 (in check from Qb3), Pc2: Ka1! and Qxc2 is stalemate (a2, b1, b2 covered, no check).
    const goal: EndgameGoal = { kind: "draw", moves: 20 };
    const s = await play(
      startSession(position("K7/8/8/8/8/1Q6/2p5/1k6 b - - 0 1", goal)),
      "b1",
      "a1",
      "b3c2",
    );
    expect(verdict(s)).toEqual({ status: "success", reason: "draw", outcome: { kind: "stalemate" } });
  });

  it("being checkmated fails", async () => {
    // Black Kh8 against Kg6, Ra1: Kg8 Ra8 is mate (f7, g7, h7 covered by the king).
    const goal: EndgameGoal = { kind: "draw", moves: 20 };
    const s = await play(startSession(position("7k/8/6K1/8/8/8/8/R7 b - - 0 1", goal)), "h8", "g8", "a1a8");
    expect(verdict(s)).toEqual({
      status: "failure",
      reason: "checkmated",
      outcome: { kind: "checkmate", winner: "white" },
    });
    expect(describeVerdict(verdict(s))).toBe("Checkmated");
  });

  it("counts only the learner's moves when the computer starts", async () => {
    const cPawn = ENDGAMES.find((e) => e.id === "queen-vs-c-pawn-draw") as EndgamePosition;
    let s = startSession(cPawn);
    s = await computerReply(s, scripted("e6e1")); // Qe1+
    expect(learnerMoves(s)).toBe(0);
    expect(learnerToMove(s)).toBe(true);
    s = (await play(s, "b1", "b2")) as EndgameSession;
    expect(learnerMoves(s)).toBe(1);
  });
});

describe("the computer's move", () => {
  it("asks the engine for the position so far with a short think, and plays its answer", async () => {
    const engine = scripted("d6e5");
    const s = startSession(position("8/8/3k4/8/8/4K3/8/4Q3 b - - 0 1", mate, "white"));
    const next = await computerReply(s, engine);
    expect(engine.requests).toEqual([
      { startFen: "8/8/3k4/8/8/4K3/8/4Q3 b - - 0 1", moves: [], limits: { movetime: COMPUTER_MOVETIME_MS } },
    ]);
    expect(next.game.moves.map((m) => m.san)).toEqual(["Ke5"]);
    expect(COMPUTER_MOVETIME_MS).toBe(300);
  });

  it("does nothing when it is not the computer's move", async () => {
    const engine = scripted("e1e2");
    const s = startSession(ENDGAMES[0] as EndgamePosition);
    expect(await computerReply(s, engine)).toBe(s);
    expect(engine.requests).toEqual([]);
  });

  it("refuses no answer or a move that is not legal", async () => {
    const s = startSession(position("8/8/3k4/8/8/4K3/8/4Q3 b - - 0 1", mate, "white"));
    await expect(computerReply(s, scripted())).rejects.toThrow(ComputerMoveError);
    await expect(computerReply(s, scripted("d6d1"))).rejects.toThrow(/not legal here: d6d1/);
  });

  it("works with a real UCI conversation (the test engine)", async () => {
    const engine = await EngineConnection.connect(
      new FakeEngineTransport({ thinkMs: 1, choose: () => "d6c5" }),
    );
    try {
      const s = startSession(position("8/8/3k4/8/8/4K3/8/4Q3 b - - 0 1", mate, "white"));
      const next = await computerReply(s, engine);
      expect(next.game.moves.map((m) => m.uci)).toEqual(["d6c5"]);
      expect(learnerToMove(next)).toBe(true);
    } finally {
      await engine.close();
    }
  });
});

describe("material", () => {
  it("counts pawn 1, knight 3, bishop 3, rook 5, queen 9", () => {
    expect(
      materialBalance(positionFromFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"), "white"),
    ).toBe(0);
    const pos = currentPosition(startSession(position("1r2k3/R7/8/4PK2/8/8/8/8 b - - 0 1", mate)).game);
    expect(materialBalance(pos, "white")).toBe(1);
    expect(materialBalance(positionFromFen("4k3/8/8/8/8/8/8/QRBNK3 w - - 0 1"), "black")).toBe(-20);
  });

  it("a verdict still being played says nothing", () => {
    expect(describeVerdict({ status: "playing" })).toBe("");
    expect(describeVerdict({ status: "success", reason: "draw" })).toBe("Draw");
  });
});
