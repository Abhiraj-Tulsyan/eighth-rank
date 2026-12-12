/**
 * What the smoke test (scripts/smoke-test.mjs) does differently on each
 * system: where the app keeps its data, how a quit is asked for, and how a
 * Stockfish left running is found. Each function takes the system
 * (`process.platform`) so the tests can check all three on one machine.
 */
import { dirname, join, resolve } from "node:path";

/** A program's file name on `platform` ("stockfish" → "stockfish.exe" on Windows). */
export function programFile(name, platform) {
  return platform === "win32" ? `${name}.exe` : name;
}

/** The app to test: the given file, else the release build; ".exe" added on Windows when left out. */
export function appBinary(given, root, platform) {
  const app = resolve(given ?? join(root, "src-tauri", "target", "release", "eighth-rank"));
  return platform === "win32" && !app.toLowerCase().endsWith(".exe") ? `${app}.exe` : app;
}

/** The Stockfish the build bundles: Tauri puts it next to the app, without its target triple. */
export function bundledEngine(app, platform) {
  return join(dirname(app), programFile("stockfish", platform));
}

/**
 * The environment the app runs with, and the database file it must create,
 * for a test folder `scratch`.
 *
 * - Linux: the normal data folder, under XDG_DATA_HOME (so the real lookup of
 *   the data folder is tested too).
 * - Windows and macOS: the app's own switch, EIGHTH_RANK_DATA_DIR (Windows
 *   finds its folder through a system call that ignores APPDATA). On Windows
 *   WEBVIEW2_USER_DATA_FOLDER also moves the window's own files (WebView2's
 *   profile) into the test folder; WebView2 ignores it when the app runs as
 *   administrator, as CI does, and then uses its usual folder.
 *
 * Every run: no update check (a test never asks GitHub).
 */
export function appEnvironment(scratch, platform) {
  const base = { EIGHTH_RANK_NO_UPDATE_CHECK: "1" };
  if (platform === "linux") {
    return {
      env: { ...base, XDG_DATA_HOME: scratch, WEBKIT_DISABLE_DMABUF_RENDERER: "1" },
      database: join(scratch, "org.eighthrank.chess", "eighth-rank.db"),
    };
  }
  const data = join(scratch, "data");
  const env = { ...base, EIGHTH_RANK_DATA_DIR: data };
  if (platform === "win32") env.WEBVIEW2_USER_DATA_FOLDER = join(scratch, "webview");
  return { env, database: join(data, "eighth-rank.db") };
}

/** The command that lists every running program, as `isListed` reads its output. */
export function processListCommand(platform) {
  if (platform === "win32") {
    // Every process's program file, one per line (blank for those this user may not see), in UTF-8.
    const list = "(Get-CimInstance Win32_Process).ExecutablePath";
    return {
      command: "powershell.exe",
      args: [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); ${list}`,
      ],
    };
  }
  // macOS's ps: -e would add the environment; -A lists every process, -ww in full.
  if (platform === "darwin") return { command: "ps", args: ["-Aww", "-o", "args"] };
  return { command: "ps", args: ["-eo", "args"] };
}

/** A Windows path as compared: no byte-order mark or "\\?\" prefix, any case. */
const windowsKey = (path) =>
  path
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^\\\\\?\\/, "")
    .toLowerCase();

/** Whether the output of `processListCommand` shows `program` running. */
export function isListed(output, program, platform) {
  const lines = output.split(/\r?\n/);
  if (platform === "win32") return lines.some((line) => windowsKey(line) === windowsKey(program));
  // The command line starts with the program, as the app started it (a full path).
  return lines.some((line) => line.startsWith(program));
}

/**
 * How a normal quit is asked for. Linux and macOS: SIGTERM. Windows has no
 * signals (Node's kill() there always ends the process at once), so the app
 * is asked as its window's close button does: `taskkill` without /F sends
 * the window WM_CLOSE.
 */
export function quitCommand(pid, platform) {
  if (platform === "win32") return { command: "taskkill", args: ["/PID", String(pid)] };
  return { signal: "SIGTERM" };
}
