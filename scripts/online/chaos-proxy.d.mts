/** Types for chaos-proxy.mjs, for the TypeScript that uses it (e2e-app/online.ts). */

export interface DirectionFaults {
  delayMs: number;
  jitterMs: number;
  bytesPerSecond: number;
  lossPercent: number;
  sliceBytes: number;
  blackhole: boolean;
}

export interface Faults {
  up: DirectionFaults;
  down: DirectionFaults;
  randomDropsPerMinute: number;
}

export interface FaultChange {
  up?: Partial<DirectionFaults>;
  down?: Partial<DirectionFaults>;
  both?: Partial<DirectionFaults>;
  randomDropsPerMinute?: number;
}

export interface FrameCounts {
  text: number;
  binary: number;
  other: number;
  bySize: Record<string, number>;
}

export interface PipeStatus {
  bytesIn: number;
  bytesOut: number;
  bytesLost: number;
  waiting: number;
  dead: boolean;
  frames: FrameCounts;
}

export interface ProxyStatus {
  name: string;
  port: number;
  target: string;
  faults: Faults;
  stalled: boolean;
  refusing: boolean;
  offlineMs: number | null;
  pendingCut: "after-send" | "before-send" | null;
  counters: { connections: number; refused: number; drops: number; randomDrops: number; cuts: number };
  links: {
    id: number;
    room: string | null;
    ageMs: number;
    silent: boolean;
    up: PipeStatus;
    down: PipeStatus;
  }[];
}

export interface ChaosProxy {
  readonly port: number;
  controlPort: number | null;
  readonly faults: Faults;
  set(change: FaultChange): ProxyStatus;
  drop(mode?: "reset" | "close"): ProxyStatus;
  halfOpen(): ProxyStatus;
  stall(seconds?: number | null): ProxyStatus;
  unstall(options?: { duplicateUp?: boolean }): void;
  /** With `room`: only the connections of that room (the start of its name: a code's first group). */
  offline(seconds: number, options?: { silent?: boolean; room?: string | null }): ProxyStatus;
  refuse(on?: boolean): ProxyStatus;
  cut(when: "after-send" | "before-send"): ProxyStatus;
  clear(): ProxyStatus;
  status(): ProxyStatus;
  close(): Promise<void>;
}

export const SEALED_SIZES: number[];
export const RETRANSMIT_MS: number;
export const CUT_GRACE_MS: number;
export function seededRandom(seed: number): () => number;
export function normalFaults(): Faults;
export function mergeFaults(current: Faults, change: unknown): Faults;
export function parseFrameHeader(
  bytes: Buffer,
): { opcode: number; compressed: boolean; masked: boolean; length: number; headerLength: number } | null;
export class FrameTracker {
  frames: FrameCounts;
  push(chunk: Buffer): {
    starts: { opcode: number; length: number; compressed: boolean; headerStart: number }[];
    ends: { opcode: number; length: number; compressed: boolean; end: number }[];
  };
}
export function handleControl(
  api: ChaosProxy,
  method: string,
  path: string,
  input: Record<string, unknown>,
): { status: number; body: unknown };
export function startChaosProxy(options: {
  listen?: number;
  host?: string;
  target: { host: string; port: number };
  control?: number | null;
  seed?: number;
  cutGraceMs?: number;
  name?: string;
}): Promise<ChaosProxy>;
export function jsonServer(
  handle: (
    method: string,
    path: string,
    input: Record<string, unknown>,
  ) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>,
): import("node:http").Server;
