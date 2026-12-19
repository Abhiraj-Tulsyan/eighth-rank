/** Types for processes.mjs, for the TypeScript that uses it (e2e-app/online.ts). */
import type { ChildProcess, SpawnOptions } from "node:child_process";

export function freePort(): Promise<number>;
export function freePorts(count: number): Promise<number[]>;
export function portOpen(port: number): Promise<boolean>;
export function waitFor(check: () => boolean | Promise<boolean>, what: string, ms: number): Promise<void>;
export function startGroup(command: string, args: string[], options?: SpawnOptions): ChildProcess;
export const GROUPS_FILE_ENV: string;
export function recordGroup(pid: number | undefined): void;
export function stopRecordedGroups(file: string | undefined): number[];
export function stopGroup(
  child: ChildProcess | null | undefined,
  options?: { graceMs?: number },
): Promise<void>;
export function groupMembers(pgid: number): { pid: number; name: string }[];
export function processesOf(programs: string[]): { pid: number; program: string }[];
