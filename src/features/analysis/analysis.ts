/**
 * Live analysis for the eval bar, the engine lines and hints. It uses its own
 * engine process at full strength (the computer opponent plays weaker on
 * purpose), runs only while someone looks at it, and closes the engine when
 * nothing needs it, so it costs no CPU in the background.
 */
import { type Color, parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { makeSanAndPlay } from "chessops/san";
import { useEffect } from "react";
import { create } from "zustand";
import { type AnalysisRequest, EngineConnection, errorMessage } from "@/engine/engineService";
import { applySizes, type EngineSizes, loadEngineSizes, systemResources } from "@/engine/resources";
import type { EngineTransport } from "@/engine/transport";
import type { InfoLine } from "@/engine/uciInfo";
import { currentFen, type Game, newGame, playUci, positionFromFen } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import type { Platform } from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import {
  JUDGE_DEPTH,
  MIN_JUDGE_DEPTH,
  type MoveQuality,
  moveFeedbackEnabled,
  moveKey,
  newJudgements,
  type PositionEval,
  positionKey,
  settled,
} from "./moveQuality";

/** A hint is shown once the search is at least this deep, or once it has ended (`hintReady`). */
export const HINT_MIN_DEPTH = 12;

/**
 * The time limit: the longest any analysis search runs, at every depth, by
 * device (the owner's decision, 2026-12-21): 20 seconds on a phone, a minute
 * on a computer. A search that has not reached its depth by then is stopped
 * and its deepest lines are kept: `finished`, not `reached`, and `timeUp`.
 * Most searches end long before (depth 22 on a computer in about a second);
 * some positions take Stockfish far longer on many threads: a drawn fortress
 * (8/5k2/7P/8/8/3B4/5K2/8 w) to depth 22 took 0.29 s on one thread, 52 s on
 * 8 and over a minute on 12 (owner's measurements, 2026-12-21).
 */
export const TIME_LIMIT_MS: Readonly<Record<Platform, number>> = { android: 20_000, desktop: 60_000 };

/**
 * How long an engine gets to end its search after "stop". One that has not
 * answered by then is closed, and a new one starts when something needs it.
 */
export const STOP_GRACE_MS = 5_000;

export type AnalysisStatus = "off" | "starting" | "running" | "error";

interface AnalysisState {
  status: AnalysisStatus;
  error: string | null;
  /** The engine whose lines these are (its name in the Engines list). */
  engineName: string | null;
  /** The position the lines belong to. */
  fen: string | null;
  /** Best line first. Only final scores (no bounds). */
  lines: InfoLine[];
  /**
   * True once the search has ended: it reached the chosen depth, the time
   * limit ended it (TIME_LIMIT_MS), or there is nothing to search (the game
   * is over). `reached` tells them apart. Once it is true, a hint may show
   * the best line, however deep (`hintReady`).
   */
  finished: boolean;
  /**
   * True only when the search really reached the chosen depth: its best line
   * reached the chosen depth (other lines may be one shallower). Never for a
   * search the time limit cut short. Only such a search gives a final
   * evaluation for move marks (here and in Sessions).
   */
  reached: boolean;
  /**
   * Set when the time limit ended the search before its chosen depth: the
   * limit in ms and that depth ("Time's up (1 minute) · depth 19 of 22").
   */
  timeUp: { limitMs: number; depth: number } | null;
  /**
   * Hints come in two steps: 1 = which piece to move, 2 = where it goes.
   * 0 = no hint asked for in this position.
   */
  hintStep: 0 | 1 | 2;
  /** Play pages currently showing (analysis runs only while one is open). */
  viewers: number;
  /**
   * The position the Analysis page shows, while it is open (null otherwise).
   * It takes precedence over the game on the Play page.
   */
  // A fixed-depth board collects its own feedback, independent of Play.
  board: {
    startFen: string;
    moves: string[];
    fen: string;
    multiPv?: number;
    depth?: number;
    /**
     * The whole line whose moves get feedback: `moves`, then what follows on the board.
     * Positions of it that were never searched deeply enough while shown (skipped by
     * quick steps) are searched after the shown one.
     */
    judge?: string[];
  } | null;
  /** The engine's view of each position of this game (for move feedback), by positionKey. */
  evals: Record<string, PositionEval>;
  /** How good each move of this game was, by moveKey. Decided once, then never changed. */
  judgements: Record<string, MoveQuality>;
  requestHint(): void;
}

export const useAnalysisStore = create<AnalysisState>()((set) => ({
  status: "off",
  error: null,
  engineName: null,
  fen: null,
  lines: [],
  finished: false,
  reached: false,
  timeUp: null,
  hintStep: 0,
  viewers: 0,
  board: null,
  evals: {},
  judgements: {},
  requestHint() {
    set((s) => ({ hintStep: s.hintStep === 0 ? 1 : 2 }));
  },
}));

/**
 * Whether a hint may show `best` (the best line of the position shown): it is
 * at least HINT_MIN_DEPTH deep, or the search has `finished`: it reached its
 * chosen depth (a lower one, as on a phone) or the time limit ended it. A
 * search the time limit cut short below HINT_MIN_DEPTH gives its best line
 * as the hint: nothing searches that position again, so waiting for depth
 * HINT_MIN_DEPTH would leave "Looking for a good move…" for good.
 */
export function hintReady(best: InfoLine | undefined, finished: boolean): best is InfoLine {
  return best !== undefined && (best.depth >= HINT_MIN_DEPTH || finished);
}

/** Turn the best unbounded engine line into a position for move grading. */
export function positionEval(turn: Color, info: InfoLine): PositionEval | null {
  const best = info.pv[0];
  if (!best || info.multipv !== 1 || info.bound !== null) return null;
  return { score: info.score, turn, depth: info.depth, best, line: info.pv.slice(0, 6) };
}

/** Prefer a completed search to a provisional line, even after lowering the requested depth. */
function recordEval(fen: string, turn: Color, info: InfoLine, final = false): void {
  const key = positionKey(fen);
  const known = useAnalysisStore.getState().evals[key];
  // A finished shallow search must not pin the position below the grading threshold.
  if (known && ((known.final && known.depth >= MIN_JUDGE_DEPTH) || (!final && known.depth > info.depth)))
    return;
  const entry = positionEval(turn, info);
  if (!entry) return;
  if (final) entry.final = true;
  useAnalysisStore.setState((s) => ({ evals: { ...s.evals, [key]: entry } }));
  judgeReadyMoves();
}

/** The line shown on the analysis board as a game (built once per line; FIDE draw rules, as the board plays). */
let boardLine: { board: AnalysisState["board"]; game: Game | null } = { board: null, game: null };
onTestReset(() => {
  boardLine = { board: null, game: null };
});
function analysisBoardGame(): Game | null {
  const { board } = useAnalysisStore.getState();
  if (!board || board.depth !== undefined) return null;
  if (boardLine.board !== board) {
    let game: Game | null = newGame(board.startFen);
    for (const uci of board.judge ?? board.moves) game = game && playUci(game, uci, "fide");
    boardLine = { board, game };
  }
  return boardLine.game;
}

/**
 * Judges moves whose two positions are settled: the game's (for your moves) and
 * the analysis board's line (both sides' moves). Earlier judgements are kept as they are.
 */
function judgeReadyMoves(): void {
  const { evals, judgements } = useAnalysisStore.getState();
  let found = newJudgements(useGameStore.getState().game, evals, judgements);
  const line = analysisBoardGame();
  if (line) found = { ...found, ...newJudgements(line, evals, { ...judgements, ...found }) };
  if (Object.keys(found).length > 0) {
    useAnalysisStore.setState((s) => ({ judgements: { ...s.judgements, ...found } }));
  }
}

/**
 * A position of the analysis board's line that a move's mark still waits for: one
 * that was never searched deeply enough because the reader stepped past it. The
 * nearest to the shown position comes first, the one before it first of all, so
 * the move on the board is marked next. `done` holds positions already searched.
 */
function unsettledPosition(
  done: ReadonlySet<string>,
): { startFen: string; moves: string[]; fen: string } | null {
  const { board, evals, judgements } = useAnalysisStore.getState();
  if (!board?.judge || !moveFeedbackEnabled(useSettingsStore.getState().settings)) return null;
  const line = analysisBoardGame();
  if (!line) return null;
  const fens = [line.startFen, ...line.moves.map((m) => m.fenAfter)];
  const needed = new Set<number>();
  line.moves.forEach((move, i) => {
    if (moveKey(fens[i] ?? "", move.uci) in judgements) return;
    needed.add(i);
    needed.add(i + 1);
  });
  const here = board.moves.length;
  const order = [...needed].sort((a, b) => Math.abs(a - here) - Math.abs(b - here) || a - b);
  for (const i of order) {
    const fen = fens[i] ?? "";
    const key = positionKey(fen);
    if (done.has(key) || settled(evals[key], JUDGE_DEPTH) || positionFromFen(fen).isEnd()) continue;
    return { startFen: line.startFen, moves: line.moves.slice(0, i).map((m) => m.uci), fen };
  }
  return null;
}

/** Lines in SAN from `fen`, up to `max` moves (stops at anything illegal). */
export function lineToSan(fen: string, uciMoves: readonly string[], max = 8): string[] {
  const pos = positionFromFen(fen);
  const sans: string[] = [];
  for (const uci of uciMoves.slice(0, max)) {
    const move = parseUci(uci);
    if (!move || !pos.isLegal(normalizeMove(pos, move))) break;
    sans.push(makeSanAndPlay(pos, normalizeMove(pos, move)));
  }
  return sans;
}

/** Moves of a line written with numbers: "12. Nf3 Nc6 13. d4" / "12... Nc6 13. d4". */
export function numberLine(fen: string, sans: readonly string[]): string {
  const pos = positionFromFen(fen);
  let number = pos.fullmoves;
  let white = pos.turn === "white";
  const parts: string[] = [];
  sans.forEach((san, i) => {
    if (white) parts.push(`${number}. ${san}`);
    else parts.push(i === 0 ? `${number}... ${san}` : san);
    if (!white) number++;
    white = !white;
  });
  return parts.join(" ");
}

interface Want {
  multiPv: number;
  /** The search stops at this depth (a setting), and the CPU rests afterwards. */
  depth: number;
  /** Null when there is nothing to analyse (the game is over). */
  target: { independent: boolean; key: string; fen: string; startFen: string; moves: string[] } | null;
}

/** What to search: `moves` from `startFen`, reaching `fen`. */
function targetFor(
  multiPv: number,
  depth: number,
  startFen: string,
  moves: string[],
  fen: string,
  independent = false,
): Want {
  // Checkmate, stalemate or insufficient material: nothing to analyse.
  if (positionFromFen(fen).isEnd()) return { multiPv, depth, target: null };
  return {
    multiPv,
    depth,
    target: {
      independent,
      key: `${independent}|${multiPv}|${depth}|${startFen}|${moves.join(" ")}`,
      fen,
      startFen,
      moves,
    },
  };
}

function wanted(): Want | null {
  const { settings } = useSettingsStore.getState();
  const { viewers, hintStep, board } = useAnalysisStore.getState();
  if (viewers === 0) return null;
  const depth = settings.analysisDepth;
  // The analysis board always shows engine lines.
  if (board)
    return targetFor(
      board.multiPv ?? settings.engineLineCount,
      board.depth ?? depth,
      board.startFen,
      board.moves,
      board.fen,
      board.depth !== undefined,
    );
  // The free board is a plain board: the engine only helps during a game.
  if (useGameStore.getState().mode !== "vs_engine") return null;
  if (
    !settings.showEvalBar &&
    !settings.showEngineLines &&
    !moveFeedbackEnabled(settings) &&
    hintStep === 0
  ) {
    return null;
  }
  const multiPv = settings.showEngineLines ? settings.engineLineCount : 1;
  const { game } = useGameStore.getState();
  // (After a resignation or a draw by rule the position is still worth a look.)
  return targetFor(
    multiPv,
    depth,
    game.startFen,
    game.moves.map((m) => m.uci),
    currentFen(game),
  );
}

export interface AnalysisDeps {
  /** The engine to analyse with, once the app knows it (the one chosen in Analysis, or the bundled one). */
  engine(): { id: number; name?: string } | null;
  createTransport(engineId: number): EngineTransport;
  /** Subscribes to anything else that changes `engine()`. */
  subscribeEngine(listener: () => void): () => void;
  /** The engine's threads and memory (resources.ts). Default: analysis's, for this computer. */
  sizes?: () => Promise<EngineSizes>;
  /** The time limit in ms. Default: this device's (TIME_LIMIT_MS). */
  timeLimitMs?: number;
}

/** A search on the analysis engine: of the position shown, or of one for a move's mark. */
interface Search {
  key: string;
  /**
   * Settles once the engine has answered, or STOP_GRACE_MS after a stop it
   * ignored (that engine is closed then).
   */
  done: Promise<unknown>;
  /**
   * Stops it (unless it has ended) and waits for `done` and for "stop" to be written, at
   * most STOP_GRACE_MS (the engine is closed then).
   */
  halt(): Promise<void>;
}

/** The engine to analyse with: the chosen one if it is still installed, else the bundled one. */
export function analysisEngine<E extends { id: number; isBundled: boolean }>(
  engines: readonly E[],
  chosenId: number | null,
): E | null {
  return engines.find((e) => e.id === chosenId) ?? engines.find((e) => e.isBundled) ?? engines[0] ?? null;
}

/** Counts an open Play page while mounted (analysis runs only while one is open). */
export function addAnalysisViewer(): () => void {
  useAnalysisStore.setState((s) => ({ viewers: s.viewers + 1 }));
  return () => useAnalysisStore.setState((s) => ({ viewers: s.viewers - 1 }));
}

/** Follow a board while its page is open. Temporary search options belong
 * to this view only and leave the user's Analysis preferences alone. */
export function useEngineHelp(
  on: boolean,
  startFen: string,
  moves: readonly string[],
  fen: string,
  multiPv?: number,
  depth?: number,
  /** The whole line to mark (see `board.judge`), when every move of it should get feedback. */
  judge?: readonly string[],
) {
  const line = moves.join(" ");
  const judgeLine = judge?.join(" ");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the lines' text stands for their moves
  useEffect(() => {
    if (!on) return;
    useAnalysisStore.setState({
      board: { startFen, moves: [...moves], fen, multiPv, depth, ...(judge ? { judge: [...judge] } : {}) },
    });
  }, [on, startFen, line, fen, multiPv, depth, judgeLine]);
  useEffect(() => {
    if (!on) return;
    const leave = addAnalysisViewer();
    return () => {
      leave();
      useAnalysisStore.setState({ board: null });
    };
  }, [on]);
}

/** Keeps the analysis in step with the board and the display settings. Returns a stop function. */
export function startAnalysis(deps: AnalysisDeps): () => void {
  // A slow UCI handshake can outlive its screen. Only the active service
  // may publish lines or clear the next screen's results.
  const set = (patch: Partial<AnalysisState>) => {
    if (!stopped) useAnalysisStore.setState(patch);
  };
  const reset = () =>
    set({ status: "off", error: null, lines: [], fen: null, finished: false, reached: false, timeUp: null });
  let connection: EngineConnection | null = null;
  /**
   * The engine `connection` belongs to (still set after it was closed for ignoring a
   * stop, so that choosing another engine starts that one), and the last one that
   * failed to start.
   */
  let connectedEngine: number | null = null;
  let failedEngine: number | null = null;
  let configuredLines = 0;
  /** The time limit in ms, read when an engine starts. */
  let limitMs = 0;
  let running: Search | null = null;
  /** The shown search that completed, so the engine may go on to positions still waiting for a mark. */
  let finishedKey: string | null = null;
  /**
   * Positions searched for a mark already, and shown ones the time limit ended (not on
   * a board with its own depth): once each until a new game starts (a search that
   * settles nothing is not repeated).
   */
  const searchedForMarks = new Set<string>();
  /** The last stop until it is written and its search has ended (at most STOP_GRACE_MS). */
  let lastStop: Promise<unknown> | null = null;
  let busy = false;
  let again = false;
  let stopped = false;
  let lastGame: Game = useGameStore.getState().game;
  let lastSerial = useGameStore.getState().gameSerial;

  async function closeEngine(): Promise<void> {
    const c = connection;
    connection = null;
    connectedEngine = null;
    running = null;
    finishedKey = null;
    if (c) await c.close().catch(() => undefined);
  }

  /**
   * Closes an engine at once, without waiting for it: one that ignored a stop (what it
   * found stays; a new one starts when needed), or the service's when it stops.
   */
  function drop(c: EngineConnection): void {
    if (connection === c) connection = null;
    void c.close().catch(() => undefined);
  }

  /**
   * Starts a search on `c` that the time limit stops. `onInfo` gets the
   * engine's lines until it is stopped: what Stockfish says after a stop
   * belongs to a depth it did not finish ("depth 14" with depth 13's scores).
   * `onTimeUp` is called when the time limit stops it, at once, even if the
   * engine then ignores the stop; never for a search stopped before.
   */
  function search(
    c: EngineConnection,
    key: string,
    request: AnalysisRequest,
    onInfo: (info: InfoLine) => void,
    onTimeUp: () => void,
  ): Search {
    let halted = false;
    let ended = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    let giveUp: ((value: null) => void) | undefined;
    // Settles STOP_GRACE_MS after a stop the engine did not answer.
    const ignored = new Promise<null>((resolve) => {
      giveUp = resolve;
    });
    const done = Promise.race([
      c.analyse(request, (info) => {
        if (!halted) onInfo(info);
      }),
      ignored,
    ]).finally(() => {
      ended = true;
      clearTimeout(limit);
    });
    /** Settles once the search has ended and its stop, if any, is written, or the grace is over. */
    let stopping: Promise<unknown> = done;
    const halt = async () => {
      if (!halted && !ended) {
        halted = true;
        clearTimeout(limit);
        const grace = setTimeout(() => {
          drop(c);
          giveUp?.(null);
        }, STOP_GRACE_MS);
        // "stop" is written before anything the next search sends: written after its "go"
        // (each line is written apart), it would end that search at once. An engine that
        // does not take it or answer it within the grace is closed, and nothing waits longer.
        stopping = Promise.race([Promise.allSettled([c.stop(), done]), ignored]).finally(() => {
          clearTimeout(grace);
          if (lastStop === stopping) lastStop = null;
        });
        lastStop = stopping;
      }
      await Promise.allSettled([stopping]);
    };
    limit = setTimeout(() => {
      onTimeUp();
      void halt();
    }, limitMs);
    return { key, done, halt };
  }

  async function step(): Promise<void> {
    const want = stopped ? null : wanted();
    if (!want) {
      // A new viewer may attach before the old engine has shut down.
      reset();
      await closeEngine();
      return;
    }
    const engine = deps.engine();
    if (!engine) return;
    if (connectedEngine !== null && connectedEngine !== engine.id) await closeEngine(); // another engine was chosen
    const shownKey = want.target?.key ?? "game over";
    // Once the shown position is done, positions skipped by quick steps get their search.
    const pending = finishedKey === shownKey ? unsettledPosition(searchedForMarks) : null;
    if (!connection) {
      // No restart loops: an engine that failed is tried again only after the display was switched off and on.
      if (useAnalysisStore.getState().status === "error" && failedEngine === engine.id) return;
      // An engine closed for ignoring a stop starts again only when something needs it.
      if (finishedKey === shownKey && !pending) return;
      set({ status: "starting", error: null });
      try {
        const c = await EngineConnection.connect(deps.createTransport(engine.id), {
          onExit: () => {
            if (connection === c) {
              connection = null;
              running = null;
              finishedKey = null;
              set({ status: "error", error: "The analysis engine stopped unexpectedly." });
            }
          },
        });
        if (stopped) {
          await c.close();
          return;
        }
        connection = c;
        connectedEngine = engine.id;
        configuredLines = 0;
        await applySizes(c, await (deps.sizes ?? (() => loadEngineSizes("analysis")))());
        limitMs = deps.timeLimitMs ?? TIME_LIMIT_MS[(await systemResources()).platform];
        failedEngine = null;
        set({ status: "running", engineName: engine.name ?? c.info.name });
      } catch (err) {
        // An engine that stopped answering is not left running.
        await closeEngine();
        failedEngine = engine.id;
        set({ status: "error", error: `The analysis engine could not start: ${errorMessage(err)}` });
        return;
      }
      again = true; // things may have changed while it started
      return;
    }

    const key = pending ? `marks|${pending.startFen}|${pending.moves.join(" ")}` : shownKey;
    if (running && running.key === key) return;
    if (running) {
      // A stopped search also emits bestmove. Invalidate it before stop
      // so that a partial score cannot be published as a finished one.
      const previous = running;
      running = null;
      await previous.halt();
    }
    // The time limit's stop of a search that has also ended on its own (it is no longer
    // `running`) is written before the next search's position too.
    if (lastStop) await lastStop;
    // It ignored the stop and was closed: a new engine takes over.
    if (!connection) {
      again = true;
      return;
    }
    if (pending) {
      await searchForMarks(connection, key, pending, Math.min(want.depth, JUDGE_DEPTH));
      return;
    }
    if (finishedKey === shownKey) return;
    // A new search for the shown position: the screen no longer shows the finished one.
    finishedKey = null;
    if (!want.target) {
      set({
        status: "running",
        lines: [],
        fen: currentFen(useGameStore.getState().game),
        finished: true,
        reached: false,
        timeUp: null,
      });
      finishedKey = key;
      again = true;
      return;
    }
    if (configuredLines !== want.multiPv) {
      await connection.configure({ MultiPV: want.multiPv });
      configuredLines = want.multiPv;
    }
    if (stopped) return;
    const { target, depth } = want;
    set({
      status: "running",
      error: null,
      fen: target.fen,
      lines: [],
      finished: false,
      reached: false,
      timeUp: null,
    });
    const lines: InfoLine[] = [];
    const turn = positionFromFen(target.fen).turn;
    // A bestmove can arrive early (a stop). Only a search whose best line
    // reached the chosen depth (other lines may be one shallower) may
    // settle a grade below the normal judging depth.
    const atDepth = () => (lines[0]?.depth ?? 0) >= depth;
    /** Set when the time limit ended it before its depth: the game it ended in (gameSerial). */
    let cutIn: number | null = null;
    const shown: Search = search(
      connection,
      target.key,
      { startFen: target.startFen, moves: target.moves, depth },
      (info) => {
        if (stopped || running !== shown) return;
        if (!target.independent) recordEval(target.fen, turn, info);
        if (info.bound !== null || info.multipv > want.multiPv) return;
        lines[info.multipv - 1] = info;
        set({ lines: lines.filter(Boolean) });
      },
      () => {
        if (atDepth()) return;
        cutIn = lastSerial;
        // Not searched again for a mark in this game, even if the reader moves on before the
        // engine answers the stop. A board with its own depth (Sessions) gives no marks.
        if (!target.independent) searchedForMarks.add(positionKey(target.fen));
      },
    );
    running = shown;
    void shown.done.then(
      () => {
        if (stopped || running !== shown) return;
        // A new game began between the time limit and the engine's answer: the time's up was
        // the last game's, and the new game's position is searched again (by a new engine if
        // this one ignored the stop and was closed). A board with its own depth (Sessions):
        // its search stands.
        if (cutIn !== null && cutIn !== lastSerial && !target.independent) {
          running = null;
          void reconcile();
          return;
        }
        const best = lines[0];
        const reached = atDepth();
        if (best && reached && !target.independent) recordEval(target.fen, turn, best, true);
        set({ finished: true, reached, timeUp: cutIn !== null ? { limitMs, depth } : null });
        finishedKey = target.key;
        void reconcile();
      },
      (err) => {
        if (running === shown) set({ status: "error", error: errorMessage(err) });
      },
    );
  }

  /**
   * Searches a position only for move marks, in the background of the shown one:
   * one line, to the judging depth, within the time limit. The shown position's
   * lines stay on screen. Ended either way, it is not searched for a mark again.
   */
  async function searchForMarks(
    c: EngineConnection,
    key: string,
    target: { startFen: string; moves: string[]; fen: string },
    depth: number,
  ): Promise<void> {
    if (configuredLines !== 1) {
      await c.configure({ MultiPV: 1 });
      configuredLines = 1;
    }
    if (stopped) return;
    const turn = positionFromFen(target.fen).turn;
    let best: InfoLine | undefined;
    const marks: Search = search(
      c,
      key,
      { startFen: target.startFen, moves: target.moves, depth },
      (info) => {
        if (stopped || running !== marks) return;
        recordEval(target.fen, turn, info);
        if (info.multipv === 1 && info.bound === null) best = info;
      },
      // Even if the reader moves on before the engine answers the stop.
      () => searchedForMarks.add(positionKey(target.fen)),
    );
    running = marks;
    void marks.done.then(
      () => {
        if (stopped || running !== marks) return;
        if (best && best.depth >= depth) recordEval(target.fen, turn, best, true);
        searchedForMarks.add(positionKey(target.fen));
        running = null;
        void reconcile();
      },
      (err) => {
        if (running === marks) set({ status: "error", error: errorMessage(err) });
      },
    );
  }

  async function reconcile(): Promise<void> {
    if (busy) {
      again = true;
      return;
    }
    busy = true;
    try {
      do {
        again = false;
        await step();
      } while (again);
    } catch (err) {
      set({ status: "error", error: errorMessage(err) });
    } finally {
      busy = false;
    }
  }

  const unsubscribers = [
    useGameStore.subscribe((s) => {
      if (s.gameSerial !== lastSerial) {
        lastSerial = s.gameSerial;
        set({ evals: {}, judgements: {} }); // a different game
        searchedForMarks.clear();
        // The new game may start on the position whose search just finished (or the time
        // limit ended): it is searched again, or 1.e4 would get no mark, its evaluation
        // gone. A board with its own depth (Sessions) records none: its search stands.
        if (useAnalysisStore.getState().board?.depth === undefined && finishedKey !== null) {
          if (running?.key === finishedKey) running = null; // it has ended
          finishedKey = null;
        }
      }
      if (s.game === lastGame) return;
      lastGame = s.game;
      if (useAnalysisStore.getState().hintStep !== 0) set({ hintStep: 0 });
      judgeReadyMoves(); // e.g. a mating move: nothing to search after it
      void reconcile();
    }),
    useSettingsStore.subscribe(() => void reconcile()),
    useAnalysisStore.subscribe((s, prev) => {
      if (s.board !== prev.board) judgeReadyMoves(); // e.g. back on a line whose positions are known
      if (s.viewers !== prev.viewers || s.hintStep !== prev.hintStep || s.board !== prev.board)
        void reconcile();
    }),
    deps.subscribeEngine(() => void reconcile()),
  ];
  void reconcile();

  return () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
    reset();
    stopped = true;
    // At once, even while a search waits for an engine that ignores its stop.
    if (connection) drop(connection);
    void reconcile();
  };
}
