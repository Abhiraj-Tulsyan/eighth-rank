/**
 * The engine that reviews a game and checks puzzle answers: its own process
 * of the bundled engine at full strength, started when first needed and
 * closed when the review (or the puzzle page) closes. It never touches the
 * Play page's engine, whose strength is set for the game in progress.
 *
 * `lines()` searches one position to a fixed depth and returns the engine's
 * best lines (MultiPV), scored from the side to move's point of view.
 */
import { useAppStore } from "@/app/appStore";
import { EngineConnection } from "@/engine/engineService";
import { createTransport } from "@/engine/engineStore";
import { applySizes, type EngineSizes, loadEngineSizes } from "@/engine/resources";
import type { EngineTransport } from "@/engine/transport";
import type { InfoLine, Score } from "@/engine/uciInfo";
import { bundledEngine } from "@/features/learn/learnEngine";
import { onTestReset } from "@/lib/resettable";

export interface EngineLine {
  /** The line's first move (UCI). */
  move: string;
  /** From the side to move's point of view. */
  score: Score;
  /** The whole line (UCI), starting with `move`. */
  pv: string[];
  depth: number;
}

export interface LinesRequest {
  startFen: string;
  /** Moves from `startFen` to the position (the game's history, for repetitions). */
  moves: readonly string[];
  depth: number;
  /** How many lines (1 = only the best). */
  multiPv: number;
}

export interface Analyser {
  /** The engine's name, once it has started ("Stockfish 19"). */
  readonly name: string | null;
  /** The best lines, best first; empty when the side to move has no move. */
  lines(request: LinesRequest): Promise<EngineLine[]>;
  /** Ends the search in progress and closes the engine; later calls fail. */
  close(): Promise<void>;
}

export class AnalyserClosedError extends Error {
  override name = "AnalyserClosedError";
}

/** The deepest final score of each line, best line first. */
export function finalLines(infos: readonly InfoLine[]): EngineLine[] {
  const best = new Map<number, InfoLine>();
  for (const info of infos) {
    if (info.bound !== null || info.pv.length === 0) continue;
    const known = best.get(info.multipv);
    if (!known || info.depth >= known.depth) best.set(info.multipv, info);
  }
  return [...best.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, info]) => ({
      move: info.pv[0] as string,
      score: info.score,
      pv: info.pv,
      depth: info.depth,
    }));
}

export interface AnalyserSource {
  /** The engine to start (null while none is installed). */
  engine(): { id: number; name?: string } | null;
  createTransport(engineId: number): EngineTransport;
  /**
   * The engine's threads and memory (resources.ts). Default: analysis's, for
   * this computer. (Only one thread makes fixed-depth searches repeat exactly.)
   */
  sizes?: () => Promise<EngineSizes>;
}

/** An `Analyser` on a UCI engine (the bundled Stockfish in the app). */
export class EngineAnalyser implements Analyser {
  #connection: Promise<EngineConnection> | null = null;
  #closed = false;
  #multiPv = 0;
  #name: string | null = null;

  constructor(private readonly source: AnalyserSource) {}

  get name(): string | null {
    return this.#name;
  }

  #connect(): Promise<EngineConnection> {
    if (this.#closed) return Promise.reject(new AnalyserClosedError("the review engine was closed"));
    if (this.#connection) return this.#connection;
    const engine = this.source.engine();
    if (!engine) return Promise.reject(new Error("no engine is installed"));
    const connecting = (async () => {
      const connection = await EngineConnection.connect(this.source.createTransport(engine.id), {
        onExit: () => {
          if (this.#connection === connecting) this.#connection = null;
        },
      });
      this.#name = engine.name ?? connection.info.name;
      this.#multiPv = 0;
      try {
        await applySizes(connection, await (this.source.sizes ?? (() => loadEngineSizes("analysis")))());
        await connection.newGame();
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

  async lines(request: LinesRequest): Promise<EngineLine[]> {
    const infos: InfoLine[] = [];
    try {
      const connection = await this.#connect();
      if (this.#multiPv !== request.multiPv) {
        await connection.configure({ MultiPV: request.multiPv });
        this.#multiPv = request.multiPv;
      }
      await connection.analyse(
        { startFen: request.startFen, moves: request.moves, depth: request.depth },
        (info) => infos.push(info),
      );
    } catch (err) {
      // Closed before the search began, the engine only says that it is gone.
      if (!this.#closed) throw err;
    }
    if (this.#closed) throw new AnalyserClosedError("the review engine was closed");
    return finalLines(infos).slice(0, request.multiPv);
  }

  async close(): Promise<void> {
    this.#closed = true;
    const connecting = this.#connection;
    this.#connection = null;
    const connection = await connecting?.catch(() => null);
    await connection?.stop();
    await connection?.close();
  }
}

export type AnalyserFactory = () => Analyser;

let factory: AnalyserFactory | null = null;
onTestReset(() => {
  factory = null;
});

/** Replaces how the review's engine is made (the browser tests' material engine; unit tests). */
export function setAnalyserFactory(next: AnalyserFactory | null): void {
  factory = next;
}

/** A new analyser: the bundled engine (else the first one installed), unless a test replaced it. */
export function createAnalyser(): Analyser {
  if (factory) return factory();
  return new EngineAnalyser({
    engine: () => bundledEngine(useAppStore.getState().engines),
    createTransport,
  });
}
