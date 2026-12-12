/**
 * The computer's engine for the endgame positions: its own process of the
 * bundled engine, at full strength, started when the first move is asked for
 * and closed when the Endgames tab closes. It is not the Play page's engine,
 * whose strength is set for the game in progress and must not change under it.
 */
import { type AnalysisRequest, EngineConnection, type SearchRequest } from "@/engine/engineService";
import type { EngineTransport } from "@/engine/transport";
import type { InfoLine, Score } from "@/engine/uciInfo";
import type { MoveFinder } from "./endgameSession";

export interface EngineSource {
  /** The engine to start (null while none is installed). */
  engine(): { id: number } | null;
  createTransport(engineId: number): EngineTransport;
}

export class EngineUnavailableError extends Error {
  override name = "EngineUnavailableError";
}

/** The engine to play with: the bundled one, else the first one installed. */
export function bundledEngine<E extends { id: number; isBundled: boolean }>(engines: readonly E[]): E | null {
  return engines.find((e) => e.isBundled) ?? engines[0] ?? null;
}

export class LearnEngine implements MoveFinder {
  #connection: Promise<EngineConnection> | null = null;
  #closed = false;

  constructor(private readonly source: EngineSource) {}

  #connect(): Promise<EngineConnection> {
    if (this.#closed) return Promise.reject(new EngineUnavailableError("the engine was closed"));
    if (this.#connection) return this.#connection;
    const engine = this.source.engine();
    if (!engine) return Promise.reject(new EngineUnavailableError("no engine is installed"));
    const connecting = EngineConnection.connect(this.source.createTransport(engine.id), {
      // A crashed engine is started again for the next move.
      onExit: () => {
        if (this.#connection === connecting) this.#connection = null;
      },
    });
    this.#connection = connecting;
    connecting.catch(() => {
      if (this.#connection === connecting) this.#connection = null;
    });
    return connecting;
  }

  /** Tells the engine a new position starts (it forgets what it learnt about the last one). */
  async newGame(): Promise<void> {
    if (this.#connection) await (await this.#connection).newGame();
  }

  async bestMove(request: SearchRequest): Promise<string | null> {
    return (await this.#connect()).bestMove(request);
  }

  /**
   * The engine's evaluation of a position, searched to `request.depth` from a
   * fresh start (no memory of earlier searches, so the same position always
   * gets the same answer): the score of its best line, from the side to
   * move's point of view, its best move (null when the game is over) and
   * that line's moves (UCI; empty without one).
   */
  async evaluate(
    request: AnalysisRequest,
  ): Promise<{ score: Score | null; best: string | null; line: string[] }> {
    const connection = await this.#connect();
    await connection.newGame();
    let last: InfoLine | null = null;
    const best = await connection.analyse(request, (info) => {
      if (info.multipv === 1 && info.bound === null) last = info;
    });
    const scored = last as InfoLine | null;
    return { score: scored?.score ?? null, best, line: scored ? [...scored.pv] : [] };
  }

  /** Ends the search in progress early (its answer is then ignored by the caller). */
  async stop(): Promise<void> {
    const connection = await this.#connection?.catch(() => null);
    await connection?.stop();
  }

  async close(): Promise<void> {
    this.#closed = true;
    const connecting = this.#connection;
    this.#connection = null;
    const connection = await connecting?.catch(() => null);
    await connection?.close();
  }
}
