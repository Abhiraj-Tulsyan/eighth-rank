import { create } from "zustand";
import { log } from "@/lib/log";
import { onTestReset } from "@/lib/resettable";
import { EngineConnection, type EngineInfo, type EngineLogEntry } from "./engineService";
import { TauriTransport } from "./tauriTransport";
import type { EngineTransport } from "./transport";

export type EngineStatus =
  | { kind: "idle" }
  | { kind: "starting"; engineName: string }
  | { kind: "ready"; info: EngineInfo }
  | { kind: "error"; engineName: string; message: string };

/** The engine log keeps this many recent lines. */
export const MAX_LOG_LINES = 500;

export type TransportFactory = (engineId: number) => EngineTransport;

const tauriTransportFactory: TransportFactory = (engineId) => new TauriTransport(engineId);
let transportFactory: TransportFactory = tauriTransportFactory;

/** Tests and the browser-only e2e build swap in a scripted engine here. */
export function setTransportFactory(factory: TransportFactory): void {
  transportFactory = factory;
}

/** A transport for `engineId` (the analysis uses a second process of the same engine). */
export function createTransport(engineId: number): EngineTransport {
  return transportFactory(engineId);
}

onTestReset(() => resetTransportFactory());

export function resetTransportFactory(): void {
  transportFactory = tauriTransportFactory;
}

interface EngineStore {
  status: EngineStatus;
  log: EngineLogEntry[];
  connection: EngineConnection | null;
  /** Starts an engine, replacing any running one. */
  start(engineId: number, engineName: string, timeoutMs?: number): Promise<void>;
  /** Stops the running engine, if any. */
  stop(): Promise<void>;
  clearLog(): void;
}

let attempt = 0;

export const useEngineStore = create<EngineStore>()((set, get) => ({
  status: { kind: "idle" },
  log: [],
  connection: null,

  async start(engineId, engineName, timeoutMs) {
    // Claim this attempt and show "starting" synchronously, so a stop() or
    // start() called right after this one always wins.
    const thisAttempt = ++attempt;
    const previous = get().connection;
    set({ connection: null, status: { kind: "starting", engineName }, log: [] });
    if (previous) await previous.close();
    if (thisAttempt !== attempt) return;

    let connection: EngineConnection | null = null;
    try {
      connection = await EngineConnection.connect(transportFactory(engineId), {
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        onLog: (entry) => set((s) => ({ log: [...s.log.slice(-(MAX_LOG_LINES - 1)), entry] })),
        onExit: (code) => {
          if (connection !== null && get().connection === connection) {
            log("error", `engine ${engineName} stopped unexpectedly (exit code ${code ?? "none"})`);
            set({
              connection: null,
              status: {
                kind: "error",
                engineName,
                message: `${engineName} stopped unexpectedly (exit code ${code ?? "none"})`,
              },
            });
          }
        },
      });
    } catch (err) {
      if (thisAttempt === attempt) {
        log("error", `engine ${engineName} failed to start: ${(err as Error).message}`);
        set({ status: { kind: "error", engineName, message: (err as Error).message } });
      }
      return;
    }

    if (thisAttempt !== attempt) {
      // A newer start() or stop() happened while this one was connecting.
      await connection.close();
      return;
    }
    log("info", `engine ready: ${connection.info.name} (${connection.info.options.length} options)`);
    set({ connection, status: { kind: "ready", info: connection.info } });
  },

  async stop() {
    attempt++;
    const connection = get().connection;
    set({ connection: null, status: { kind: "idle" } });
    if (connection) await connection.close();
  },

  clearLog() {
    set({ log: [] });
  },
}));

/** One line for the status bar. */
export function engineStatusLabel(status: EngineStatus): string {
  switch (status.kind) {
    case "idle":
      return "No engine running";
    case "starting":
      return `Starting ${status.engineName}…`;
    case "ready":
      return `${status.info.name} ready`;
    case "error":
      return `${status.engineName}: ${status.message}`;
  }
}

/**
 * The name to show for the computer: the running engine's own name, or the
 * registered name while it is still starting (so the UI never flickers).
 */
export function engineDisplayName(status: EngineStatus, registered: string | undefined): string {
  if (status.kind === "ready") return status.info.name;
  return registered ?? "Computer";
}
