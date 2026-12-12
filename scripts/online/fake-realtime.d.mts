/** Types for fake-realtime.mjs, for the TypeScript that uses it (e2e-app/onlineVoice.test.ts). */
import type { VoiceSettings } from "./relay.mjs";

export const FAKE_REALTIME_BINARY: string;
export function buildFakeRealtime(): void;
export function startFakeRealtime(options?: { binary?: string; limitGb?: string }): Promise<{
  voice: VoiceSettings;
  pid: number | undefined;
  blackhole(on: boolean): Promise<void>;
  /** Frames forwarded, and every API request as "METHOD path" (e.g. "POST sessions/new"). */
  stats(): Promise<{ forwarded: number; requests: string[] }>;
  stop(): Promise<void>;
}>;
