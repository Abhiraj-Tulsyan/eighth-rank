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
  /** Deletes the run folder's `.dev.vars` (its secrets). */
  removeSecrets(): void;
}

/** Voice settings for the local relay (never printed). */
export interface VoiceSettings {
  appId: string;
  secret: string;
  /** A made-up monthly limit in GB for this run (default "1"). */
  limitGb?: string;
  /** A local stand-in for Cloudflare's Realtime API (http://127.0.0.1:…/v1). */
  apiBase?: string | null;
}

export function voiceVars(voice: VoiceSettings): string[];
export function readVoiceKeys(prefix: string): { appId: string; secret: string };

export function startRelay(options: {
  runDir: string;
  port?: number;
  connectionsPerMinute?: number;
  readyMs?: number;
  voice?: VoiceSettings | null;
  /** PROTOCOL_1_UNTIL for this relay (an ISO time): until when 0.6.0's protocol 1 is served. */
  protocol1Until?: string | null;
}): Promise<LocalRelay>;
