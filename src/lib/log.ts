/**
 * Writes frontend events into the app's log file (through tauri-plugin-log),
 * next to the Rust logs. Useful when a user reports a problem, and the smoke
 * test reads it to confirm the whole app works.
 *
 * Outside the desktop app (unit tests, the browser-only e2e build) this does
 * nothing. Logging must never break the app, so errors are ignored.
 */
import { isTauri } from "@tauri-apps/api/core";
import { error as logError, info as logInfo, warn as logWarn } from "@tauri-apps/plugin-log";

type Level = "info" | "warn" | "error";

const writers = { info: logInfo, warn: logWarn, error: logError } as const;

export function log(level: Level, message: string): void {
  if (!isTauri()) return;
  writers[level](message).catch(() => undefined);
}
