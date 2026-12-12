/** Types for relay.mjs, for the TypeScript that uses it (e2e-app/online.ts). */

export const ROOT: string;
export const RELAY_DIR: string;
export function relayAvailable(): boolean;
export function devConfig(toml: string, options?: { connectionsPerMinute?: number }): string;
export function wranglerEnv(runDir: string, base?: NodeJS.ProcessEnv): Record<string, string | undefined>;

export interface LocalRelay {
  /** The WebSocket base, e.g. ws://127.0.0.1:8799. */
  readonly url: string;
  readonly port: number;
  readonly logFile: string;
  readonly pid: number | undefined;
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export function startRelay(options: {
  runDir: string;
  port?: number;
  connectionsPerMinute?: number;
  readyMs?: number;
}): Promise<LocalRelay>;
