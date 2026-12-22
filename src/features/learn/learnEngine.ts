/**
 * The computer's engine for the endgame positions and the Theoretical draws
 * judge: its own process of the bundled engine, at full strength, started
 * when the first move is asked for and closed when the Endgames tab closes.
 * It is not the Play page's engine, whose strength is set for the game in
 * progress and must not change under it. On the phone it is paused while
 * the app is hidden (PauseWhenHidden).
 */
import { createContext, type RefObject, useContext, useEffect } from "react";
import { type AnalysisRequest, EngineConnection, type SearchRequest } from "@/engine/engineService";
import { applySizes, type EngineSizes, loadEngineSizes } from "@/engine/resources";
import type { EngineTransport } from "@/engine/transport";
import type { InfoLine, Score } from "@/engine/uciInfo";
import type { MoveFinder } from "./endgameSession";

export interface EngineSource {
  /** The engine to start (null while none is installed). */
  engine(): { id: number } | null;
  createTransport(engineId: number): EngineTransport;
  /** The engine's threads and memory (resources.ts). Default: Learn's (one thread and 64 MB on every device). */
  sizes?: () => Promise<EngineSizes>;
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
  /**
   * Set while paused: the process is closed, and requests wait for
   * `resume()`. `started`: there was an engine to start again.
   */
  #paused: { resumed: Promise<void>; resume: () => void; started: boolean } | null = null;
  /** Bumped by every pause: a request whose engine a pause closed runs again after it. */
  #pauses = 0;
  /** Bumped by every stop: a request waiting or cut short by a pause is not run again after one. */
  #stops = 0;
  /** The evaluations asked for, run one after another (see `evaluate`). */
  #evaluations: Promise<unknown> = Promise.resolve();

  constructor(private readonly source: EngineSource) {}

  /**
   * Runs `request` on the engine. One that a pause cut short (its engine was
   * closed, or it answered while closing, perhaps early) runs again from the
   * start once the engine is resumed; one asked for while paused waits until
   * then. One stopped since `stops` (when it was asked for) answers `stopped` instead.
   */
  async #run<T>(
    request: (connection: EngineConnection) => Promise<T>,
    stopped: T,
    stops = this.#stops,
  ): Promise<T> {
    for (;;) {
      if (this.#paused) await this.#paused.resumed;
      if (this.#stops !== stops) return stopped;
      const pauses = this.#pauses;
      let answer: T;
      try {
        answer = await request(await this.#connect());
      } catch (err) {
        if (this.#pauses === pauses || this.#closed) throw err;
        continue;
      }
      if (this.#pauses === pauses || this.#closed) return answer;
    }
  }

  /**
   * Closes the engine's process (the phone's app is hidden). A request it cuts
   * short runs again after `resume()`, and new ones wait for it.
   */
  pause(): void {
    if (this.#paused || this.#closed) return;
    let resume = () => {};
    const resumed = new Promise<void>((r) => {
      resume = r;
    });
    this.#paused = { resumed, resume, started: this.#connection !== null };
    this.#pauses++;
    const connecting = this.#connection;
    this.#connection = null;
    void connecting?.then(
      (connection) => connection.close().catch(() => undefined),
      () => undefined,
    );
  }

  /** Starts the engine again (if it was started before the pause), and lets the requests waiting go on. */
  resume(): void {
    const paused = this.#paused;
    if (!paused) return;
    this.#paused = null;
    paused.resume();
    if (paused.started && !this.#closed) this.#connect().catch(() => undefined);
  }

  #connect(): Promise<EngineConnection> {
    if (this.#closed) return Promise.reject(new EngineUnavailableError("the engine was closed"));
    if (this.#connection) return this.#connection;
    const engine = this.source.engine();
    if (!engine) return Promise.reject(new EngineUnavailableError("no engine is installed"));
    const connecting = (async () => {
      const connection = await EngineConnection.connect(this.source.createTransport(engine.id), {
        // A crashed engine is started again for the next move.
        onExit: () => {
          if (this.#connection === connecting) this.#connection = null;
        },
      });
      try {
        await applySizes(connection, await (this.source.sizes ?? (() => loadEngineSizes("learn")))());
      } catch (err) {
        // An engine that stopped answering is not left running.
        await connection.close().catch(() => undefined);
        throw err;
      }
      return connection;
    })();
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
    return this.#run((connection) => connection.bestMove(request), null);
  }

  /**
   * The engine's evaluation of a position, searched to `request.depth` from a
   * fresh start (no memory of earlier searches, so on Learn's one thread and
   * 64 MB the same position gets the same answer on every device): the score
   * of its best line, from the side to move's point of view, its best move
   * (null when the game is over) and that line's moves (UCI; empty without one).
   *
   * Evaluations asked for together run one after another, each whole (its
   * fresh start, then its search, again from the fresh start if a pause cut
   * it short): one's fresh start never comes before the other's search. One
   * that fails does not hold up the next.
   */
  evaluate(request: AnalysisRequest): Promise<{ score: Score | null; best: string | null; line: string[] }> {
    const stops = this.#stops;
    const evaluation = this.#evaluations.then(() =>
      this.#run(
        async (connection) => {
          await connection.newGame();
          let last: InfoLine | null = null;
          const best = await connection.analyse(request, (info) => {
            if (info.multipv === 1 && info.bound === null) last = info;
          });
          const scored = last as InfoLine | null;
          return { score: scored?.score ?? null, best, line: scored ? [...scored.pv] : [] };
        },
        { score: null, best: null, line: [] },
        stops,
      ),
    );
    this.#evaluations = evaluation.catch(() => undefined);
    return evaluation;
  }

  /** Ends the search in progress early (its answer is then ignored by the caller). */
  async stop(): Promise<void> {
    this.#stops++;
    const connection = await this.#connection?.catch(() => null);
    await connection?.stop();
  }

  async close(): Promise<void> {
    this.#closed = true;
    // Requests waiting for a resume go on, to find the engine closed.
    this.#paused?.resume();
    this.#paused = null;
    const connecting = this.#connection;
    this.#connection = null;
    const connection = await connecting?.catch(() => null);
    await connection?.close();
  }
}

/**
 * Set by the phone's Learn (PhoneLearn): a page's Learn engine is paused
 * while the app is hidden, so a phone in a pocket runs no search, and goes
 * on when the app is shown again (as the phone's Analysis and Play do).
 */
export const PauseWhenHidden = createContext(false);

/** Pauses the page's engine while the app is hidden, when PauseWhenHidden says so. */
export function usePauseWhenHidden(engine: RefObject<LearnEngine | null>): void {
  const pauseWhenHidden = useContext(PauseWhenHidden);
  useEffect(() => {
    if (!pauseWhenHidden) return;
    const sync = () => {
      if (document.hidden) engine.current?.pause();
      else engine.current?.resume();
    };
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => document.removeEventListener("visibilitychange", sync);
  }, [pauseWhenHidden, engine]);
}
