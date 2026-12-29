import type { DrawShape } from "@lichess-org/chessground/draw";
import { create } from "zustand";
import { puzzleProblem } from "@/features/customPuzzles/puzzleFormat";
import { solutionGame } from "@/features/customPuzzles/solution";
import { type Game, newGame, playUci } from "@/features/game/game";
import {
  expectedMove,
  type PuzzleSession,
  playReply,
  playYourMove,
  startPuzzle,
  takeHint,
} from "@/features/puzzles/puzzleSession";
import type {
  Participant_Serialize as Member,
  PuzzleAttempt,
  PuzzleData,
  PuzzleNotice,
} from "@/lib/bindings";
import { annotationChange, MAX_ANNOTATIONS, pack, unpack } from "./annotations";

import { SCORE_ROWS } from "./sessionStore";

export const GOALS = [
  "Find the best move",
  "Find checkmate",
  "Win material",
  "Improve the position",
  "Defend",
  "Save a draw",
];
export const MOTIFS = [
  "None",
  "Fork",
  "Pin",
  "Skewer",
  "Deflection",
  "Discovered attack",
  "Back rank",
  "Double check",
  "Overloading",
];
export const ROUND_SECONDS = [60, 180, 300, 600];
/** A student's clock starts when Start arrives, and an answer takes time to
 * travel: a move that arrives this soon after zero still counts. */
const LATE_MS = 1000;
export type PreparedPuzzle = { fen: string; line: string[]; saved: boolean };

type Link = {
  send(id: number, notice: PuzzleNotice): void;
  attempt(attempt: PuzzleAttempt): void;
};
type Scores = Extract<PuzzleData, { kind: "results" }>["scores"];
type FinishedRound = {
  // Only the teacher can have scores before publication.
  scores: Scores | null;
  published: boolean;
  // Private teacher summary. Never attached to a results or recap message.
  details?: Record<number, ReturnType<typeof puzzleDetails>>;
  // Keep the starting position and UCI line, not a Game for every replay.
  solution?: { fen: string; line: string };
  revealed: boolean;
};
type Player = {
  name: string;
  play: PuzzleSession;
  allowed: boolean;
  grant: number;
  mark: string;
  seq: number;
  hints: number;
  mistakes: number;
  joined: number;
  elapsed: number | null;
  left: boolean;
  /** An answer came after the round had ended. */
  late?: boolean;
};
/** Nothing in the solver's state depends on a local puzzle ID or contains future moves. */
type Solver = {
  game: Game;
  locked: boolean;
  seq: number;
  pending: PuzzleAttempt | null;
  feedback: "ready" | "wrong" | "correct" | "solved";
  mark: string;
  allowed: boolean;
  grant: number;
  hints: number;
  mistakes: number;
  /** The round ended before the last answer was counted. */
  late?: boolean;
};
type Room = {
  visible: boolean;
  choosing: boolean;
  teacherVisible: boolean;
  round: number;
  phase: "setup" | "playing" | "ended";
  source: PreparedPuzzle | null;
  goal: number;
  motif: number;
  total: number;
  seconds: number;
  deadline: number | null;
  players: Record<number, Player>;
  rounds: Record<number, FinishedRound>;
  // Names survive departure for this session only. A seat is never reused.
  former: Record<number, string>;
  local: Solver | null;
  review: Game | null;
  shapes: DrawShape[];
  annotationOverflow: boolean;
  activeResults: number | null;
  roster(members: Member[], teacher?: boolean): void;
  show(visible: boolean): void;
  prepare(puzzle: PreparedPuzzle | null): boolean;
  start(goal: number, seconds: number, motif: number): void;
  allow(allowed: boolean, id?: number): void;
  handle(id: number, attempt: PuzzleAttempt): void;
  finish(): void;
  reveal(ply: number): void;
  draw(shapes: DrawShape[]): void;
  shareSolution(round: number): void;
  share(round?: number): void;
  request(uci?: string): void;
  receive(notice: PuzzleNotice, followingBoard?: boolean): void;
  reset(): void;
};

function solved(player: Player | Solver) {
  return "play" in player ? player.elapsed !== null : player.feedback === "solved";
}
function resultLabel(done: boolean, late: boolean, moves: number, mistakes: number, hints: number) {
  if (done) return hints ? "Solved with hints" : mistakes ? "Solved after retry" : "Solved";
  if (late) return "Too late";
  return moves || mistakes || hints ? "Unfinished" : "No attempt";
}
export function resultOf(player: Player | Solver | null | undefined) {
  if (!player) return;
  const moves = "play" in player ? player.play.step : player.game.moves.length;
  return resultLabel(solved(player), player.late === true, moves, player.mistakes, player.hints);
}
const points = (done: boolean, hints: number) => (done ? 10 : 0) - hints;
export function pointsFor(player: Player | Solver) {
  return points(solved(player), player.hints);
}
function puzzleDetails(player: Player) {
  const { mistakes, hints, elapsed } = player;
  return {
    attempts: Math.ceil(player.play.step / 2) + mistakes,
    mistakes,
    hints,
    elapsed,
    result: resultOf(player),
  };
}
export function puzzleTime(ms: number) {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
// A late publication changes the total once, regardless of publication order.
// A null cell means unavailable, unlike a real zero earned for an unsolved puzzle.
export function roundScores(rounds: Room["rounds"], round: number, ids: number[]) {
  const totals = new Map<number, number>();
  const available = rounds[round]?.scores;
  let hasResults = false;
  for (const record of Object.values(rounds)) {
    if (!record.scores) continue;
    hasResults = true;
    for (const [id, score] of record.scores) totals.set(id, (totals.get(id) ?? 0) + score);
  }
  const scores = new Map(available);
  // A student who missed a published round gets zero. Private scores stay hidden.
  return ids.map(
    (id) =>
      [id, available ? (scores.get(id) ?? 0) : null, hasResults ? (totals.get(id) ?? 0) : null] as const,
  );
}

const blank = () => ({
  visible: false,
  choosing: false,
  teacherVisible: false,
  round: 0,
  phase: "setup" as const,
  source: null,
  goal: 0,
  motif: 0,
  total: 0,
  seconds: 60,
  deadline: null,
  players: {},
  rounds: {},
  former: {},
  local: null,
  review: null,
  shapes: [],
  annotationOverflow: false,
  activeResults: null,
});

/** The room owns the clock and per-seat attempts across navigation. Only
 * the teacher calls prepare, start and handle. Students call request
 * and receive. The transport gets its sender ID from the encrypted channel. */
export function createPuzzleRoom(link: Link) {
  return create<Room>()((set, get) => {
    let seats: Member[] = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    let allAllowed = false;
    const now = () => performance.now();
    const send = (id: number, data: PuzzleData, round = get().round) => link.send(id, { round, data });
    const publish = (data: PuzzleData, round = get().round) => {
      for (const seat of seats) send(seat.id, data, round);
    };
    // The encrypted channel delivers these in order. Results or Recap commits
    // the entire round, so a client never ranks a partially received class.
    const parts = new Map<number, Map<number, number>>();
    function sendScores(
      to: number,
      round: number,
      scores: Scores,
      kind: "results" | "recap",
      named = new Set<number>(),
    ) {
      const { former } = get();
      for (const [id] of scores) {
        const name = former[id];
        if (name && !named.has(id)) {
          send(to, { kind: "scoreName", id, name }, round);
          named.add(id);
        }
      }
      let start = 0;
      while (scores.length - start > SCORE_ROWS) {
        send(to, { kind: "scorePart", scores: scores.slice(start, start + SCORE_ROWS) }, round);
        start += SCORE_ROWS;
      }
      send(to, { kind, scores: scores.slice(start) }, round);
    }
    function complete(round: number, scores: Scores | null) {
      const pending = parts.get(round);
      parts.delete(round);
      if (!pending || !scores) return scores;
      for (const [id, score] of scores) pending.set(id, score);
      return [...pending.entries()];
    }
    const saveRound = (round: number, entry: FinishedRound) =>
      set((s) => ({ rounds: { ...s.rounds, [round]: entry } }));
    const expired = (at = now()) => {
      const { phase, deadline } = get();
      if (phase !== "playing") return true;
      if (deadline === null || at < deadline + LATE_MS) return false;
      get().finish();
      return true;
    };
    function add(seat: Member) {
      const { source, goal, phase, deadline, total, visible, review, motif } = get();
      if (!source || phase === "setup") return;
      const { id, name } = seat;
      const closed = phase === "ended";
      if (!closed) {
        const play = startPuzzle(
          { id: "", fen: source.fen, moves: source.line, rating: 0, themes: [] },
          "yours",
        );
        const player: Player = {
          name: name ?? `Student ${id}`,
          play,
          allowed: allAllowed,
          grant: 0,
          seq: 0,
          mark: "",
          hints: 0,
          mistakes: 0,
          elapsed: null,
          left: false,
          joined: now(),
        };
        set((s) => ({ players: { ...s.players, [id]: player } }));
      }
      send(id, {
        kind: "start",
        fen: source.fen,
        goal,
        total,
        active: visible,
        allowed: !closed && allAllowed,
        remaining: deadline === null ? 0 : Math.max(1, Math.ceil(deadline - now())),
        closed,
      });
      if (review) {
        send(id, { kind: "review", motif, line: review.moves.map((m) => m.uci).join(" ") });
        const { shapes } = get();
        if (shapes.length) send(id, { kind: "drawings", ply: review.moves.length, marks: shapes.map(pack) });
      }
    }
    function update(id: number, p: Player) {
      set((s) => ({ players: { ...s.players, [id]: p } }));
    }
    function patch(changes: Partial<Solver>) {
      set((s) => (s.local ? { local: { ...s.local, ...changes } } : {}));
    }
    return {
      ...blank(),
      roster(members, teacher = true) {
        const old = seats;
        seats = members.filter((m) => m.id > 0);
        for (const { id, name } of old) {
          if (seats.some((m) => m.id === id)) continue;
          if (name) set((s) => ({ former: { ...s.former, [id]: name } }));
          const player = get().players[id];
          if (player) update(id, { ...player, left: true });
        }
        if (!teacher) return;
        expired();
        for (const seat of seats) {
          if (old.some((m) => m.id === seat.id)) continue;
          add(seat);
          // Send the live board first. Catch-up messages are private to the
          // new seat and never open a drawer or replay notifications.
          const named = new Set<number>();
          for (const [key, entry] of Object.entries(get().rounds)) {
            if (entry.published && entry.scores)
              sendScores(seat.id, Number(key), entry.scores, "recap", named);
            else send(seat.id, { kind: "recap", scores: null }, Number(key));
            if (entry.revealed && entry.solution)
              send(seat.id, { kind: "solution", ...entry.solution, notify: false }, Number(key));
          }
        }
      },
      show(visible) {
        if (visible === get().visible) return;
        set({ visible, activeResults: null });
        if (get().source && get().phase !== "setup") publish({ kind: "tab", active: visible });
      },
      prepare(puzzle) {
        if (get().phase === "playing" || (puzzle && puzzleProblem(puzzle.fen, puzzle.line))) return false;
        if (get().phase === "ended") publish({ kind: "clear" });
        // A king dropped on the rook and one dropped on g/c mean the same castle.
        // Store the same standard UCI that our board sends for a student's move.
        const source = puzzle
          ? { ...puzzle, line: solutionGame(puzzle.fen, puzzle.line).moves.map((m) => m.uci) }
          : null;
        const { round, rounds, seconds } = get();
        set({ ...blank(), round, rounds, former: get().former, seconds, visible: true, source });
        return true;
      },
      start(goal, seconds, motif) {
        const { source, round, phase } = get();
        if (
          !source ||
          phase !== "setup" ||
          !GOALS[goal] ||
          !MOTIFS[motif] ||
          !ROUND_SECONDS.includes(seconds)
        )
          return;
        const deadline = now() + seconds * 1000;
        allAllowed = false;
        set({
          round: round + 1,
          phase: "playing",
          total: Math.ceil(source.line.length / 2),
          goal,
          seconds,
          motif,
          deadline,
          players: {},
          activeResults: null,
          review: null,
          visible: true,
        });
        timer = setTimeout(() => get().finish(), seconds * 1000 + LATE_MS);
        for (const seat of seats) add(seat);
      },
      allow(allowed, id) {
        if (expired()) return;
        if (id === undefined) allAllowed = allowed;
        for (const seat of seats) {
          if (id !== undefined && seat.id !== id) continue;
          const p = get().players[seat.id];
          if (!p || p.allowed === allowed || p.elapsed !== null) continue;
          const grant = p.grant + 1;
          update(seat.id, { ...p, allowed, grant, mark: "" });
          send(seat.id, { kind: "allow", grant, allowed });
        }
      },
      handle(id, { round, seq, step, action }) {
        // Grade at receipt. Processing a last-millisecond solve can cross the deadline.
        const received = now();
        const { deadline, seconds } = get();
        const p = get().players[id];
        if (
          !p ||
          p.left ||
          p.elapsed !== null ||
          round !== get().round ||
          step !== p.play.step ||
          seq <= p.seq
        )
          return;
        if (expired(received)) {
          // It earns nothing, but the teacher sees that there was an answer.
          const entry = get().rounds[round];
          if (action.kind !== "move" || !entry) return;
          const late = { ...p, late: true };
          update(id, late);
          saveRound(round, { ...entry, details: { ...entry.details, [id]: puzzleDetails(late) } });
          return;
        }
        if (action.kind === "hint") {
          // Past zero a hint finds the student's board locked: it would cost a point and never be seen.
          if (deadline !== null && received >= deadline) return;
          const move = expectedMove(p.play);
          if (!p.allowed || p.grant !== action.grant || !move || p.mark.length > 2) return;
          const mark = move.slice(0, p.mark ? 4 : 2);
          update(id, { ...p, seq, mark, hints: p.hints + 1, play: takeHint(p.play) });
          send(id, { kind: "hint", seq, step, grant: p.grant, mark });
          return;
        }
        const { session, result } = playYourMove(p.play, action.uci);
        if (result === "illegal") return;
        const correct = result !== "wrong";
        const play = result === "correct" ? playReply(session) : session;
        const reply = result === "correct" ? (play.game.moves.at(-1)?.uci ?? "") : "";
        update(id, {
          ...p,
          seq,
          play,
          mark: correct ? "" : p.mark,
          mistakes: p.mistakes + Number(!correct),
          // Counted in the extra second, it was still played in time: never longer than the round.
          elapsed: result === "solved" ? Math.min(Math.round(received - p.joined), seconds * 1000) : null,
        });
        send(id, { kind: "answer", seq, step, correct, reply });
      },
      finish() {
        const { source, phase } = get();
        if (!source || phase !== "playing") return;
        clearTimeout(timer);
        // Only finishing awards points. Publishing and reviewing are optional.
        const scores: Scores = [];
        const details: Record<number, ReturnType<typeof puzzleDetails>> = {};
        for (const [key, player] of Object.entries(get().players)) {
          const id = Number(key);
          scores.push([id, pointsFor(player)]);
          details[id] = puzzleDetails(player);
        }
        saveRound(get().round, {
          scores,
          details,
          published: false,
          revealed: false,
          solution: { fen: source.fen, line: source.line.join(" ") },
        });
        set({ phase: "ended", deadline: null });
        publish({ kind: "stop" });
      },
      reveal(ply) {
        const { source, phase, motif } = get();
        if (!source || phase !== "ended" || ply < 0 || ply > source.line.length) return;
        const moves = source.line.slice(0, ply);
        get().shareSolution(get().round);
        set({ review: solutionGame(source.fen, moves), shapes: [], annotationOverflow: false });
        publish({ kind: "review", line: moves.join(" "), motif });
      },
      shareSolution(round) {
        const entry = get().rounds[round];
        if (!entry?.solution || entry.revealed) return;
        saveRound(round, { ...entry, revealed: true });
        publish({ kind: "solution", ...entry.solution, notify: true }, round);
      },
      draw(next) {
        const { source, review, shapes } = get();
        if (!source || !review) return;
        const change = annotationChange(shapes, next);
        set(change);
        if (!change.annotationOverflow)
          publish({ kind: "drawings", ply: review.moves.length, marks: change.shapes.map(pack) });
      },
      share(round = get().round) {
        const entry = get().rounds[round];
        if (!entry?.scores || entry.published) return;
        saveRound(round, { ...entry, published: true });
        for (const seat of seats) sendScores(seat.id, round, entry.scores, "results");
      },
      request(uci) {
        const { round, local, phase, deadline } = get();
        if (
          !local ||
          phase !== "playing" ||
          local.locked ||
          local.pending ||
          local.feedback === "solved" ||
          (deadline !== null && now() >= deadline)
        )
          return;
        const move = uci === undefined ? undefined : playUci(local.game, uci, "fide")?.moves.at(-1);
        if (uci !== undefined ? !move : !local.allowed || local.mark.length > 2) return;
        const pending: PuzzleAttempt = {
          round,
          step: local.game.moves.length,
          seq: local.seq + 1,
          action: move ? { kind: "move", uci: move.uci } : { kind: "hint", grant: local.grant },
        };
        patch({ seq: pending.seq, pending });
        link.attempt(pending);
      },
      receive({ round, data }, followingBoard = true) {
        const { local, phase, teacherVisible, visible, rounds } = get();
        const entry = rounds[round];
        if (data.kind === "scoreName" || data.kind === "scorePart") {
          if (entry?.published || (round >= get().round && phase === "playing")) return;
          if (data.kind === "scoreName") {
            if (!get().former[data.id]) set((s) => ({ former: { ...s.former, [data.id]: data.name } }));
          } else {
            const pending = parts.get(round) ?? new Map<number, number>();
            for (const [id, score] of data.scores) pending.set(id, score);
            parts.set(round, pending);
          }
          return;
        }
        if (data.kind === "recap") {
          if (entry || (round >= get().round && phase === "playing")) return;
          saveRound(round, {
            scores: complete(round, data.scores ?? null),
            published: data.scores != null,
            revealed: false,
          });
          return;
        }
        if (data.kind === "results") {
          if (!entry || entry.published) return;
          saveRound(round, { ...entry, scores: complete(round, data.scores), published: true });
          return;
        }
        if (data.kind === "solution") {
          if (!entry || entry.solution || !data.line) return;
          try {
            solutionGame(data.fen, data.line.split(" "));
            saveRound(round, { ...entry, revealed: true, solution: { fen: data.fen, line: data.line } });
          } catch {
            // An invalid solution cannot replace the live board.
          }
          return;
        }
        if (data.kind === "start") {
          if (round <= get().round || data.closed !== (data.remaining === 0)) return;
          let game: Game;
          try {
            game = newGame(data.fen);
          } catch {
            return;
          }
          clearTimeout(timer);
          // At zero stop input and hide marks immediately. Keep the request
          // until Stop so accepted moves and hint counts agree on both ends.
          if (!data.closed)
            timer = setTimeout(() => patch({ locked: true, mark: "", allowed: false }), data.remaining);
          set({
            ...blank(),
            round,
            rounds,
            former: get().former,
            phase: data.closed ? "ended" : "playing",
            visible: data.active,
            teacherVisible: data.active,
            goal: data.goal,
            total: data.total,
            deadline: data.remaining ? now() + data.remaining : null,
            local: {
              game,
              locked: data.closed,
              seq: 0,
              pending: null,
              feedback: "ready",
              mark: "",
              allowed: data.allowed,
              grant: 0,
              hints: 0,
              mistakes: 0,
            },
          });
          return;
        }
        if (!local || round !== get().round) return;
        switch (data.kind) {
          case "clear":
            clearTimeout(timer);
            set({ ...blank(), round, rounds, former: get().former });
            return;
          case "tab": {
            const next = (teacherVisible ? visible : !visible && followingBoard) ? data.active : visible;
            set({
              teacherVisible: data.active,
              visible: next,
              activeResults: next ? get().activeResults : null,
            });
            return;
          }
          case "stop":
            if (phase !== "playing") return;
            clearTimeout(timer);
            // The teacher answers before Stop: a move still waiting was not counted.
            patch({
              locked: true,
              allowed: false,
              mark: "",
              pending: null,
              late: local.pending?.action.kind === "move",
            });
            saveRound(round, { scores: null, published: false, revealed: false });
            set({ phase: "ended", deadline: null });
            return;
          case "review":
            if (phase === "ended") {
              try {
                set({
                  review: solutionGame(local.game.startFen, data.line ? data.line.split(" ") : []),
                  shapes: [],
                  annotationOverflow: false,
                  motif: data.motif,
                });
              } catch {
                return;
              }
            }
            return;
          case "drawings":
            if (
              phase === "ended" &&
              get().review?.moves.length === data.ply &&
              data.marks.length <= MAX_ANNOTATIONS &&
              data.marks.every((m) => Number.isInteger(m) && m >= 0 && m < 1 << 14)
            ) {
              set({ shapes: data.marks.map(unpack) });
            }
            return;
        }
        if (phase !== "playing" || local.feedback === "solved") return;
        const { pending } = local;
        if (data.kind === "allow") {
          if (!local.locked && data.grant > local.grant)
            patch({
              allowed: data.allowed,
              grant: data.grant,
              mark: "",
              pending: pending?.action.kind === "hint" ? null : pending,
            });
          return;
        }
        if (!pending || pending.seq !== data.seq || pending.step !== data.step) return;
        if (data.kind === "hint") {
          if (pending.action.kind === "hint" && local.grant === data.grant)
            patch({ mark: local.locked ? "" : data.mark, hints: local.hints + 1, pending: null });
          return;
        }
        if (pending.action.kind !== "move") return;
        if (!data.correct) {
          patch({ feedback: "wrong", mistakes: local.mistakes + 1, pending: null });
          return;
        }
        const move = playUci(local.game, pending.action.uci, "fide");
        const game = move && data.reply ? playUci(move, data.reply, "fide") : move;
        if (game) patch({ game, pending: null, feedback: data.reply ? "correct" : "solved", mark: "" });
      },
      reset() {
        clearTimeout(timer);
        seats = [];
        parts.clear();
        allAllowed = false;
        set(blank());
      },
    };
  });
}
