/**
 * Replaces `node:child_process` in the app bundle (see vite.config.ts).
 * @echecs/uci imports it for its default Node.js process; we always inject
 * our own transport-backed process, so this must never be called.
 */
export function spawn(): never {
  throw new Error("node:child_process is not available in the app window: inject an EngineProcess");
}
