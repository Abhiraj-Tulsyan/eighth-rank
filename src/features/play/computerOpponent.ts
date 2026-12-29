/**
 * Plays the computer's moves. Watches the game and the engine; whenever it is
 * the computer's turn it asks its opponent, Stockfish or Maia, for a move and
 * plays it. The two never stand in for each other.
 *
 * Safety: every search is tagged with the game's `generation`. A new game, a
 * take-back or a resignation bumps it, stops the running search, and the late
 * answer is dropped, so an old move can never land on a new position.
 */
import { type EngineConnection, errorMessage } from "@/engine/engineService";
import { applySizes, type EngineSizes, loadEngineSizes } from "@/engine/resources";
import { currentPosition, outcomeOf } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { type ComputerLevel, computerLevel } from "./levels";
import { MAIA_MIN_THINK_MS, maiaMove } from "./maia";

export interface ComputerOpponentDeps {
  getConnection: () => EngineConnection | null;
  /** Re-checks whenever this fires (e.g. the engine becomes ready). */
  subscribeEngine: (listener: () => void) => () => void;
  /** Leaves games against Maia alone: on a phone they have an opponent without a Stockfish. */
  stockfishOnly?: boolean;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /**
   * The engine's threads and memory for a level's use (resources.ts): levels
   * 1–7 one size, Maximum another. Default: those of this computer.
   */
  sizes?: (use: ComputerLevel["use"]) => Promise<EngineSizes>;
}

export function startComputerOpponent(deps: ComputerOpponentDeps): () => void {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;
  const sizes = deps.sizes ?? loadEngineSizes;
  const store = useGameStore;
  /**
   * The search in progress (a question to Maia has no engine and cannot be
   * stopped); `stopping` once it has been asked to stop (only ever ask once).
   */
  let running: { generation: number; connection: EngineConnection | null; stopping: boolean } | null = null;
  let configured: { connection: EngineConnection; gameSerial: number; level: number } | null = null;
  /**
   * The engine and the threads and memory it was given. They are sent only
   * when a game's level needs other sizes (each change clears its table).
   */
  let sized: { connection: EngineConnection; sizes: EngineSizes } | null = null;
  let stopped = false;

  /** Stockfish's move at the game's level; undefined if the game changed while it was prepared. */
  async function stockfishMove(connection: EngineConnection, generation: number) {
    const s = store.getState();
    const level = computerLevel(s.level);
    if (
      configured?.connection !== connection ||
      configured.gameSerial !== s.gameSerial ||
      configured.level !== s.level
    ) {
      const wanted = await sizes(level.use);
      if (
        sized?.connection !== connection ||
        sized.sizes.threads !== wanted.threads ||
        sized.sizes.hashMb !== wanted.hashMb
      ) {
        sized = null;
        await applySizes(connection, wanted);
        sized = { connection, sizes: wanted };
      }
      if (configured?.connection !== connection || configured.gameSerial !== s.gameSerial) {
        await connection.newGame();
      }
      await connection.configure(level.options);
      configured = { connection, gameSerial: s.gameSerial, level: s.level };
    }
    // Something may have changed while the engine was being prepared.
    if (stopped || store.getState().generation !== generation) return;
    const started = now();
    const move = await connection.bestMove({
      startFen: s.game.startFen,
      moves: s.game.moves.map((m) => m.uci),
      limits: level.limits,
    });
    return { move, wait: level.minThinkMs - (now() - started) };
  }

  async function think(connection: EngineConnection | null, generation: number): Promise<void> {
    const s = store.getState();
    running = { generation, connection, stopping: false };
    s.setThinking(true);
    s.setEngineError(null);
    try {
      const found =
        s.maia !== null
          ? { move: await maiaMove(s.game, s.maia), wait: MAIA_MIN_THINK_MS }
          : connection && (await stockfishMove(connection, generation));
      if (!found) return;
      const { move, wait } = found;
      if (wait > 0) await sleep(wait);
      if (stopped || store.getState().generation !== generation) return;
      if (move === null) {
        store.getState().setEngineError("the engine found no move in this position");
      } else {
        store.getState().applyComputerMove(move, generation);
      }
    } catch (err) {
      if (!stopped && store.getState().generation === generation) {
        // Never empty: without an error, check() would ask again at once, for ever.
        store.getState().setEngineError(errorMessage(err) || "It gave no reason.");
      }
      if (connection) configured = null;
    } finally {
      if (running?.generation === generation) running = null;
      // Stopped, the page may already be thinking with another opponent.
      if (!stopped && store.getState().generation === generation) store.getState().setThinking(false);
      // The situation may have changed while this search ran (e.g. a new game
      // where the computer moves first): look again.
      queueMicrotask(check);
    }
  }

  function check(): void {
    if (stopped) return;
    const s = store.getState();
    // Something invalidated the running search: stop it, the answer will be dropped.
    if (running && running.generation !== s.generation) {
      // Ask once. Sending "stop" itself changes things (the engine log), which
      // calls check() again: asking every time looped until the stack ran out.
      if (!running.stopping) {
        running.stopping = true;
        void running.connection?.stop();
      }
      if (running.connection) return;
      running = null; // Maia's old answer is dropped whenever it comes: the new game does not wait for it
    }
    if (running || s.mode !== "vs_engine" || outcomeOf(s.game) || s.engineError) return;
    if (deps.stockfishOnly && s.maia !== null) return;
    if (currentPosition(s.game).turn === s.playerColor) return;
    const connection = s.maia === null ? deps.getConnection() : null;
    if (s.maia === null && !connection) return; // waits until the engine is ready
    void think(connection, s.generation);
  }

  const unsubscribeGame = store.subscribe(check);
  const unsubscribeEngine = deps.subscribeEngine(check);
  check();
  return () => {
    stopped = true;
    unsubscribeGame();
    unsubscribeEngine();
    void running?.connection?.stop();
    if (running?.generation === store.getState().generation) store.getState().setThinking(false);
  };
}
