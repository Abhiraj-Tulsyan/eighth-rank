/**
 * Our engine interface. The rest of the app talks to `EngineConnection`;
 * the UCI library (@echecs/uci) is used only in this file, so it can be
 * patched or replaced without touching anything else (docs/architecture.md).
 */
import { EngineProcess, UCI } from "@echecs/uci";
import { INITIAL_FEN } from "chessops/fen";
import type { EngineTransport, TransportHandlers } from "./transport";
import { type InfoLine, parseInfoLine } from "./uciInfo";

/** How long a search may run: at least one limit is required (no endless searches). */
export interface SearchLimits {
  movetime?: number;
  depth?: number;
  nodes?: number;
}

export interface SearchRequest {
  /** The game's starting position (FEN). */
  startFen: string;
  /** Moves played since, in UCI notation (castling as e1g1). */
  moves: readonly string[];
  limits: SearchLimits;
  /** Extra time beyond the limit before giving up on the engine. Default SEARCH_GRACE_MS. */
  graceMs?: number;
}

export interface AnalysisRequest {
  startFen: string;
  moves: readonly string[];
  /** The analysis stops at this depth (it never runs forever on its own). */
  depth: number;
}

export type OptionValue = string | number | boolean;

/** Extra time a search may take beyond its own limit before we give up on the engine. */
export const SEARCH_GRACE_MS = 15_000;

/** A UCI option as the engine announced it, with real number/boolean values. */
export type EngineOption =
  | { name: string; type: "spin"; default: number; min: number | null; max: number | null }
  | { name: string; type: "check"; default: boolean }
  | { name: string; type: "combo"; default: string; choices: string[] }
  | { name: string; type: "string"; default: string }
  | { name: string; type: "button" };

export interface EngineInfo {
  name: string;
  author: string;
  /** Options the engine reported during the handshake, in order. */
  options: EngineOption[];
}

/** UCI's way of writing an empty string default. */
const UCI_EMPTY = "<empty>";

function toNumber(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function toText(value: unknown): string {
  if (value === undefined || value === null) return "";
  const s = String(value);
  return s === UCI_EMPTY ? "" : s;
}

/**
 * Converts raw option fields (text, as they appear in the UCI line) into a
 * typed option. Returns null for options that do not make sense (skipped).
 */
export function normalizeOption(raw: unknown): EngineOption | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (name === "") return null;
  switch (o.type) {
    case "spin": {
      const def = toNumber(o.default);
      if (def === null) return null;
      return { name, type: "spin", default: def, min: toNumber(o.min), max: toNumber(o.max) };
    }
    case "check":
      return { name, type: "check", default: o.default === true || o.default === "true" };
    case "combo": {
      const choices = (Array.isArray(o.var) ? o.var : o.var === undefined ? [] : [o.var]).map(toText);
      return { name, type: "combo", default: toText(o.default), choices };
    }
    case "string":
      return { name, type: "string", default: toText(o.default) };
    case "button":
      return { name, type: "button" };
    default:
      return null;
  }
}

export type EngineLogDirection = "toEngine" | "fromEngine" | "stderr";

export interface EngineLogEntry {
  direction: EngineLogDirection;
  line: string;
}

export interface ConnectOptions {
  /**
   * How long the engine gets to answer, both while it starts and later.
   * Default: `START_TIMEOUT_MS` to start, then `DEFAULT_TIMEOUT_MS`.
   */
  timeoutMs?: number;
  /** Every line in and out, for the engine log. */
  onLog?: (entry: EngineLogEntry) => void;
  /** The engine process ended (after a successful connect). */
  onExit?: (code: number | null) => void;
}

export class EngineError extends Error {
  override name = "EngineError";
}

/**
 * How long an engine gets to start and complete the handshake: more than it
 * needs on a slow or busy computer (owner, 2026-12-23: 2 minutes). One that
 * ends while it starts is reported at once, so only one that never answers
 * waits this long.
 */
export const START_TIMEOUT_MS = 120_000;

/** How long a running engine gets to answer `isready`. */
export const DEFAULT_TIMEOUT_MS = 10_000;

const OPTION_FIELDS = new Set(["type", "default", "min", "max", "var"]);

/**
 * Parses one `option name … type … [default …] [min …] [max …] [var …]*` line.
 * We read option lines ourselves instead of through @echecs/uci because, in
 * 5.0.0, it returns values as strings and throws an unhandled error inside its
 * event handler when an engine announces an option type it does not know.
 */
export function parseOptionLine(line: string): EngineOption | null {
  const tokens = line.trim().split(/\s+/);
  if (tokens[0] !== "option" || tokens[1] !== "name") return null;

  const typeAt = tokens.indexOf("type", 2);
  if (typeAt < 0) return null;
  const raw: Record<string, unknown> = { name: tokens.slice(2, typeAt).join(" "), type: tokens[typeAt + 1] };

  const vars: string[] = [];
  let field: string | null = null;
  let value: string[] = [];
  const flush = () => {
    if (field === "var") vars.push(value.join(" "));
    else if (field !== null) raw[field] = value.join(" ");
  };
  for (const token of tokens.slice(typeAt + 2)) {
    if (OPTION_FIELDS.has(token) && token !== "type") {
      flush();
      field = token;
      value = [];
    } else {
      value.push(token);
    }
  }
  flush();
  if (vars.length > 0) raw.var = vars;
  return normalizeOption(raw);
}

/** Adapts our transport to @echecs/uci's process interface. Exported for tests. */
export class TransportProcess extends EngineProcess {
  /** Receives `info` lines (our own parser reads them; @echecs/uci never sees them). */
  onInfo: ((line: string) => void) | null = null;

  constructor(
    private readonly transport: EngineTransport,
    private readonly log: (entry: EngineLogEntry) => void,
    private readonly onOption: (line: string) => void,
  ) {
    super();
  }

  handlers(onExit: (code: number | null) => void): TransportHandlers {
    return {
      onLine: (line) => {
        this.log({ direction: "fromEngine", line });
        if (line.startsWith("option ")) this.onOption(line);
        else if (line.startsWith("info ")) this.onInfo?.(line);
        else void this.emit("stdout", `${line}\n`);
      },
      onStderr: (line) => this.log({ direction: "stderr", line }),
      onExit: (code) => {
        void this.emit("exit", code ?? -1);
        onExit(code);
      },
    };
  }

  kill(): void {
    void this.transport.stop().catch(() => undefined);
  }

  async write(input: string): Promise<void> {
    for (const line of input.split("\n")) {
      if (line === "") continue;
      this.log({ direction: "toEngine", line });
      await this.transport.send(line);
    }
  }
}

/** A promise that only ever rejects, plus the function that rejects it. */
function failureSignal(): { promise: Promise<never>; fail: (err: Error) => void } {
  let fail: ((err: Error) => void) | undefined;
  // The executor runs synchronously, so `fail` is always set below.
  const promise = new Promise<never>((_, reject) => {
    fail = reject;
  });
  promise.catch(() => undefined); // never an unhandled rejection
  return { promise, fail: fail as unknown as (err: Error) => void };
}

/** Wraps anything thrown during start-up as an EngineError with a readable message. */
export function toEngineError(err: unknown): EngineError {
  return err instanceof EngineError ? err : new EngineError(errorMessage(err));
}

function deadline(ms: number, what: string): { promise: Promise<never>; cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const promise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EngineError(`${what} (no answer within ${ms / 1000} s)`)), ms);
  });
  return { promise, cancel: () => clearTimeout(timer) };
}

/** A running engine that completed the UCI handshake. */
export class EngineConnection {
  #closed = false;
  #searching = false;
  /** Searches queued or running; `stop()` cancels the ones not started yet. */
  #pendingSearches = 0;
  #cancelPending = false;
  /** A search has begun (its position is on the way) but its `go` is not sent yet. */
  #starting = false;
  /** stop() came in that moment: the search is stopped as soon as it starts. */
  #stopOnStart = false;
  /** Requests run one at a time, in order. */
  #queue: Promise<unknown> = Promise.resolve();

  private constructor(
    readonly info: EngineInfo,
    private readonly uci: UCI,
    private readonly process: TransportProcess,
    private readonly transport: EngineTransport,
    private readonly exited: Promise<never>,
    private readonly timeoutMs: number,
  ) {}

  #enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(task, task);
    this.#queue = run.catch(() => undefined);
    return run;
  }

  #checkOpen(): void {
    if (this.#closed) throw new EngineError("the engine connection is closed");
  }

  /** Waits for the engine to finish processing everything sent so far. */
  async #ready(): Promise<void> {
    const readyok = this.uci.once("readyok");
    await this.uci.execute("isready");
    const limit = deadline(this.timeoutMs, "the engine stopped responding");
    try {
      await Promise.race([readyok, this.exited, limit.promise]);
    } finally {
      limit.cancel();
    }
  }

  /** Sets engine options (`setoption`), e.g. strength. Values must not contain line breaks. */
  configure(options: Readonly<Record<string, OptionValue>>): Promise<void> {
    return this.#enqueue(async () => {
      this.#checkOpen();
      for (const [name, value] of Object.entries(options)) {
        const text = String(value);
        if (/[\r\n]/.test(name) || /[\r\n]/.test(text)) {
          throw new EngineError(`invalid option ${JSON.stringify(name)}`);
        }
        await this.uci.execute(`setoption name ${name} value ${text}`);
      }
      await this.#ready();
    });
  }

  /** Tells the engine a new game starts (clears its memory of the old one). */
  newGame(): Promise<void> {
    return this.#enqueue(async () => {
      this.#checkOpen();
      await this.uci.execute("ucinewgame");
      await this.#ready();
    });
  }

  /**
   * The engine's best move in UCI notation, or null if there is none (the
   * game is over). Searches run one at a time; `stop()` ends the current one
   * early and it still resolves with the engine's choice so far.
   */
  bestMove(request: SearchRequest): Promise<string | null> {
    const parts: string[] = [];
    for (const key of ["movetime", "depth", "nodes"] as const) {
      const value = request.limits[key];
      if (value !== undefined) {
        if (!Number.isInteger(value) || value <= 0) {
          return Promise.reject(new EngineError(`invalid search limit ${key}=${value}`));
        }
        parts.push(`${key} ${value}`);
      }
    }
    if (parts.length === 0) return Promise.reject(new EngineError("a search needs a limit"));
    const timeLimit = (request.limits.movetime ?? 0) + (request.graceMs ?? SEARCH_GRACE_MS);
    return this.#search(request, `go ${parts.join(" ")}`, timeLimit, null);
  }

  /**
   * Analyses a position up to `depth`, reporting every scored line as the
   * engine finds it (set `MultiPV` with `configure` for several lines). Runs
   * until the depth is reached or `stop()` is called, without a time limit;
   * resolves with the best move (null if the game is over).
   */
  analyse(request: AnalysisRequest, onInfo: (info: InfoLine) => void): Promise<string | null> {
    if (!Number.isInteger(request.depth) || request.depth <= 0) {
      return Promise.reject(new EngineError(`invalid analysis depth ${request.depth}`));
    }
    return this.#search(request, `go depth ${request.depth}`, null, onInfo);
  }

  #search(
    position: { startFen: string; moves: readonly string[] },
    go: string,
    timeLimitMs: number | null,
    onInfo: ((info: InfoLine) => void) | null,
  ): Promise<string | null> {
    this.#pendingSearches++;
    return this.#enqueue(async () => {
      this.#pendingSearches--;
      if (this.#cancelPending) {
        // stop() was called before this search started: skip it.
        if (this.#pendingSearches === 0) this.#cancelPending = false;
        return null;
      }
      this.#checkOpen();
      const start = position.startFen === INITIAL_FEN ? "startpos" : `fen ${position.startFen}`;
      const moves = position.moves.length > 0 ? ` moves ${position.moves.join(" ")}` : "";
      this.#starting = true;
      this.#stopOnStart = false;
      try {
        await this.uci.execute(`position ${start}${moves}`);
      } finally {
        this.#starting = false;
      }
      const answer = this.uci.once("bestmove");
      const limit =
        timeLimitMs === null ? null : deadline(timeLimitMs, "the engine did not answer the search");
      this.process.onInfo = onInfo
        ? (line) => {
            const info = parseInfoLine(line);
            if (info) onInfo(info);
          }
        : null;
      this.#searching = true;
      try {
        await this.uci.execute(go);
        // stop() came while the position was on its way: stop now, with the move so far.
        if (this.#stopOnStart) {
          this.#stopOnStart = false;
          await this.uci.execute("stop");
        }
        const { move } = await Promise.race(
          limit ? [answer, this.exited, limit.promise] : [answer, this.exited],
        );
        return move && move !== "(none)" && move !== "0000" ? move : null;
      } finally {
        this.#searching = false;
        this.process.onInfo = null;
        limit?.cancel();
      }
    });
  }

  /**
   * Ends the current search early (its `bestMove` still resolves with the
   * engine's move so far) and cancels searches that have not started yet
   * (they resolve with null).
   */
  async stop(): Promise<void> {
    if (this.#pendingSearches > 0) this.#cancelPending = true;
    // A search that has begun but has not sent `go` yet stops right after it.
    if (this.#starting) this.#stopOnStart = true;
    if (this.#searching && !this.#closed) await this.uci.execute("stop");
  }

  get searching(): boolean {
    return this.#searching;
  }

  /**
   * Starts the engine and completes the handshake:
   * `uci` → id / options → `uciok`, then `isready` → `readyok`.
   */
  static async connect(transport: EngineTransport, opts: ConnectOptions = {}): Promise<EngineConnection> {
    const startTimeoutMs = opts.timeoutMs ?? START_TIMEOUT_MS;
    const log = opts.onLog ?? (() => undefined);

    let connected = false;
    const exitedDuringStartup = failureSignal();
    const exitedLater = failureSignal();

    const options: EngineOption[] = [];
    const process = new TransportProcess(transport, log, (line) => {
      const option = parseOptionLine(line);
      if (option && !options.some((o) => o.name === option.name)) options.push(option);
    });
    try {
      await transport.start(
        process.handlers((code) => {
          if (connected) {
            exitedLater.fail(new EngineError(`the engine stopped (exit code ${code ?? "none"})`));
            opts.onExit?.(code);
          } else
            exitedDuringStartup.fail(
              new EngineError(`the engine exited during startup (exit code ${code ?? "none"})`),
            );
        }),
      );
    } catch (err) {
      throw new EngineError(`could not start the engine: ${errorMessage(err)}`);
    }

    // The constructor sends `uci` immediately; replies are delivered
    // asynchronously, so listeners below are attached in time.
    const uci = new UCI("transport", { process, timeout: startTimeoutMs });
    uci.on("error", () => undefined); // reported through our own promises below

    const handshake = deadline(startTimeoutMs, "the engine did not complete the UCI handshake");
    try {
      const id = await Promise.race([
        uci.id().catch(() => {
          throw new EngineError("the engine did not report its name");
        }),
        exitedDuringStartup.promise,
        handshake.promise,
      ]);
      const readyok = uci.once("readyok");
      await uci.execute("isready");
      await Promise.race([readyok, exitedDuringStartup.promise, handshake.promise]);
      connected = true;
      return new EngineConnection(
        { name: id.name, author: id.author ?? "", options },
        uci,
        process,
        transport,
        exitedLater.promise,
        opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      );
    } catch (err) {
      await transport.stop().catch(() => undefined);
      throw toEngineError(err);
    } finally {
      handshake.cancel();
    }
  }

  /** Sends a raw UCI command (used by later milestones and the engine log). */
  async send(command: string): Promise<void> {
    if (this.#closed) throw new EngineError("the engine connection is closed");
    await this.uci.execute(command);
  }

  /** Asks the engine to quit. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    await this.transport.stop();
  }

  get closed(): boolean {
    return this.#closed;
  }
}

/** A readable message for anything thrown. */
export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}
