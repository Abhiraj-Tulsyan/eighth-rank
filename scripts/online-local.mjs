#!/usr/bin/env node
/**
 * Online play on this computer, for trying it by hand: the relay in
 * `wrangler dev --local`, one chaos proxy per app, and two app windows (A and
 * B) of the `online-test` debug build, each with its own data folder.
 *
 *   pnpm online:local                 build the online-test app, then start everything
 *   pnpm online:local --sessions      one teacher and two students, no automatic navigation or joins
 *   pnpm online:local --no-build      use the last build
 *   pnpm online:local --app <binary> [--app-b <binary>]   other builds (B may be another version)
 *   pnpm online:local --keep          keep the run folder (logs, data) after stopping
 *   pnpm online:local --connections-per-minute 300   raise the relay's per-address limit (default: the real 30)
 *   pnpm online:local --screen 1920x1080+1920+0       the monitor to share between A and B (default: the primary one)
 *   pnpm online:local --voice-keys <prefix>   voice calls through Cloudflare's real Realtime SFU, with the
 *                                     app id and secret read from <prefix>-app-id and <prefix>-app-secret
 *                                     (never printed; written only to the run folder's .dev.vars, mode 600,
 *                                     deleted when stopping, even with --keep)
 *   pnpm online:local --voice-limit-gb 0.5    the made-up monthly voice limit for this run (default 1)
 *
 * Several boards: in A, Play → Play a friend online → Create, copy the code; in
 * B, Join with it. Then in A, Add board → Create, and in B, Add board → Join
 * with that code; three times makes three boards (a click on a small one picks it).
 *
 * Then, in another terminal: `pnpm online:chaos A drop`, `A offline 20`,
 * `A slow 800`, … (scripts/online/chaos.mjs). Ctrl-C stops what this started
 * (by process id) and removes its folder.
 *
 * Nothing touches the owner's own data (~/.local/share/org.eighthrank.chess)
 * or Cloudflare account: the apps get EIGHTH_RANK_DATA_DIR and XDG_DATA_HOME in
 * the run folder, and wrangler a HOME of its own (scripts/online/relay.mjs).
 */
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { buildOnlineApp, ONLINE_APP_BINARY } from "./online/build.mjs";
import { handleControl, jsonServer, startChaosProxy } from "./online/chaos-proxy.mjs";
import { portOpen, startGroup, stopGroup } from "./online/processes.mjs";
import { ROOT, readVoiceKeys, startRelay } from "./online/relay.mjs";

/** The run folders live here (ignored by git); `current.json` tells `pnpm online:chaos` where to send faults. */
export const LOCAL_DIR = join(ROOT, ".online-local");
export const STATE_FILE = join(LOCAL_DIR, "current.json");
export const DEFAULT_PORTS = { relay: 8799, A: 8801, B: 8802, control: 8810 };

function parseArgs(argv) {
  const out = {
    build: true,
    sessions: false,
    keep: false,
    app: null,
    appB: null,
    connectionsPerMinute: undefined,
    screen: null,
    voiceKeys: null,
    voiceLimitGb: "1",
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--no-build") out.build = false;
    else if (arg === "--sessions") out.sessions = true;
    else if (arg === "--keep") out.keep = true;
    else if (arg === "--app") out.app = resolve(argv[++i] ?? "");
    else if (arg === "--app-b") out.appB = resolve(argv[++i] ?? "");
    else if (arg === "--connections-per-minute") out.connectionsPerMinute = Number(argv[++i]);
    else if (arg === "--voice-keys") out.voiceKeys = resolve(argv[++i] ?? "");
    else if (arg === "--voice-limit-gb") out.voiceLimitGb = argv[++i] ?? "";
    else if (arg === "--screen") {
      out.screen = primaryMonitor(` connected ${argv[++i] ?? ""}`);
      if (!out.screen) throw new Error("--screen takes WIDTHxHEIGHT+X+Y, as xrandr shows a monitor");
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "usage: pnpm online:local [--sessions] [--no-build] [--app <binary>] [--app-b <binary>] [--keep] [--screen WxH+X+Y] [--voice-keys <prefix>] [--voice-limit-gb <n>]",
      );
      process.exit(0);
    } else throw new Error(`unknown option ${arg} (see --help)`);
  }
  return out;
}

/**
 * The primary monitor (`{x, y, width, height}`, physical pixels) from
 * `xrandr --current` output; null when there is none (not X11, no xrandr).
 */
export function primaryMonitor(xrandr) {
  const lines = xrandr.split("\n").filter((l) => / connected /.test(l));
  const line = lines.find((l) => / connected primary /.test(l)) ?? lines[0];
  const m = /(\d+)x(\d+)\+(\d+)\+(\d+)/.exec(line ?? "");
  if (!m) return null;
  const [width, height, x, y] = m.slice(1).map(Number);
  return { x, y, width, height };
}

/** Where windows A and B go: the left and right halves of the monitor, below nothing and above the panel. */
export function sideBySide(monitor) {
  if (!monitor) return null;
  const width = Math.floor(monitor.width / 2);
  // Leave room for a panel or dock and the window frames.
  const height = Math.max(600, monitor.height - 40);
  return {
    A: `${monitor.x},${monitor.y},${width},${height}`,
    B: `${monitor.x + width},${monitor.y},${width},${height}`,
  };
}

function screenLayout(screen) {
  if (screen) return sideBySide(screen);
  if (process.platform !== "linux" || !process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return null;
  const result = spawnSync("xrandr", ["--current"], { encoding: "utf8" });
  return result.status === 0 ? sideBySide(primaryMonitor(result.stdout)) : null;
}

/** The environment of app `label`: its own folders, its proxy as the relay, no version check, its place on the screen. */
export function appEnv(label, home, proxyPort, base = process.env, geometry = null) {
  return {
    ...base,
    EIGHTH_RANK_DATA_DIR: join(home, "data"),
    XDG_DATA_HOME: home,
    XDG_CACHE_HOME: join(home, "cache"),
    EIGHTH_RANK_ONLINE_RELAY: `ws://127.0.0.1:${proxyPort}`,
    EIGHTH_RANK_ONLINE_SKIP_GATE: "1",
    EIGHTH_RANK_NO_UPDATE_CHECK: "1",
    EIGHTH_RANK_WINDOW_LABEL: label,
    ...(geometry ? { EIGHTH_RANK_WINDOW_GEOMETRY: geometry } : {}),
  };
}

/** Window titles only. Each user enters a name and chooses a role in Sessions. */
export function localWindows(sessions) {
  return sessions ? { A: "Teacher", B: "Student 1", C: "Student 2" } : { A: "A", B: "B" };
}

export async function launchWindows(titles, openApp, stopping) {
  for (const label of Object.keys(titles)) {
    if (label !== "A") await new Promise((r) => setTimeout(r, 2_000));
    if (stopping()) return;
    openApp(label);
  }
}

/** The short guide printed once everything runs. */
export function guide({ runDir, ports, binaries, placed = false }) {
  if (binaries.C)
    return [
      "8th Rank · Sessions on this computer",
      "Choose a name in each window. Open Sessions in all three.",
      "Teacher → Start session → Copy",
      "Student 1 and Student 2 → Paste the same code → Join session",
      "Press Ctrl-C here to stop the three apps and the local relay.",
    ].join("\n");
  const sameBuild = binaries.A === binaries.B;
  return [
    "",
    "8th Rank: online play on this computer",
    "",
    "  Create a game in window A (Play → Play a friend online → Create), copy the code,",
    "  then in window B: Join → paste → Join. (Each new window first offers the voice download: Not now.)",
    "  More boards: in A, Add board → Create; in B, Add board → Join a game with that code.",
    "  Up to ten; a click on a small board makes it the one you play on.",
    "",
    `  Relay      ws://127.0.0.1:${ports.relay} (wrangler dev, local only; random secrets for this run)`,
    `  Window A   opened first, title "8th Rank — A"; through proxy A (port ${ports.A}). Create the game here.`,
    `  Window B   opened second, title "8th Rank — B"; through proxy B (port ${ports.B}). Join with the code.`,
    sameBuild ? `  App        ${binaries.A}` : `  Apps       A: ${binaries.A}\n             B: ${binaries.B}`,
    `  Folder     ${runDir} (removed when you stop)`,
    placed
      ? "  Windows    A on the left half of the main screen, B on the right."
      : "  Windows    if they open on top of each other, drag B aside.",
    "",
    "Break a connection, from another terminal in this folder:",
    "  pnpm online:chaos A drop          cut A's connection now (it reconnects)",
    "  pnpm online:chaos A offline 20    A has no network for 20 s",
    "  pnpm online:chaos A offline 20 board 7KQ2   only A's board 7KQ2 loses it",
    "  pnpm online:chaos A slow 800      A's messages take 800 ms longer each way",
    "  pnpm online:chaos A halfopen      A's connection goes silent without closing",
    "  pnpm online:chaos A clear         back to normal",
    "  pnpm online:chaos A status        what A's proxy is doing",
    "  pnpm online:chaos B kill          B crashes; then: pnpm online:chaos B reopen",
    "  pnpm online:chaos help            every command (B and both work too)",
    "",
    "Voice: in a game, Talk in one window, Accept in the other. Use headphones: both windows share this computer's microphone and speakers.",
    "",
    "Stop everything: Ctrl-C here.",
    "",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const titles = localWindows(args.sessions);
  const ports = args.sessions ? { ...DEFAULT_PORTS, C: 8803 } : DEFAULT_PORTS;
  for (const [name, port] of Object.entries(ports))
    if (await portOpen(port))
      throw new Error(
        `port ${port} (${name}) is in use: is another pnpm online:local running? Stop it first.`,
      );

  let binaryA = args.app ?? ONLINE_APP_BINARY;
  if (args.build && !args.app) binaryA = buildOnlineApp();
  const binaryB = args.appB ?? binaryA;
  for (const binary of new Set([binaryA, binaryB]))
    if (!existsSync(binary)) throw new Error(`no app at ${binary}: build it with pnpm online:build`);

  mkdirSync(LOCAL_DIR, { recursive: true });
  const runDir = join(LOCAL_DIR, `run-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
  mkdirSync(runDir, { recursive: true });

  const started = { relay: null, proxies: [], apps: {}, control: null };
  let stopping = false;
  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    console.log("\nStopping…");
    for (const app of Object.values(started.apps)) await stopGroup(app.child);
    for (const proxy of started.proxies) await proxy.close();
    if (started.control) await new Promise((done) => started.control.close(() => done()));
    await started.relay?.stop();
    // The voice keys never stay behind, even in a kept folder.
    started.relay?.removeSecrets();
    rmSync(STATE_FILE, { force: true });
    if (args.keep) console.log(`Kept ${runDir}`);
    else rmSync(runDir, { recursive: true, force: true });
    console.log("Stopped.");
    process.exit(code);
  };
  process.on("SIGINT", () => void stop(0));
  process.on("SIGTERM", () => void stop(0));
  // Whatever goes wrong, nothing this started is left running.
  process.on("uncaughtException", (err) => {
    console.error(err);
    void stop(1);
  });

  try {
    console.log("Starting the relay…");
    const voice = args.voiceKeys ? { ...readVoiceKeys(args.voiceKeys), limitGb: args.voiceLimitGb } : null;
    started.relay = await startRelay({
      runDir: join(runDir, "relay"),
      port: ports.relay,
      connectionsPerMinute: args.connectionsPerMinute,
      voice,
    });
    console.log(
      voice
        ? `Voice calls: on, through Cloudflare's Realtime SFU (monthly limit for this run: ${args.voiceLimitGb} GB).`
        : "Voice calls: Talk shows, but the relay says voice is not available (start with --voice-keys <prefix>).",
    );
    const target = { host: "127.0.0.1", port: ports.relay };
    const proxies = {};
    const binaries = {};
    for (const label of Object.keys(titles)) {
      const proxy = await startChaosProxy({
        listen: ports[label],
        target,
        name: label,
        seed: started.proxies.length + 1,
      });
      proxies[label] = proxy;
      started.proxies.push(proxy);
      binaries[label] = label === "A" ? binaryA : binaryB;
    }
    const layout = screenLayout(args.screen);
    const openApp = (label) => {
      const home = join(runDir, `app-${label.toLowerCase()}`);
      mkdirSync(home, { recursive: true });
      const log = openSync(join(runDir, `app-${label.toLowerCase()}.log`), "a");
      const child = startGroup(binaries[label], [], {
        cwd: home,
        env: appEnv(titles[label], home, ports[label], process.env, layout?.[label] ?? null),
        stdio: ["ignore", log, log],
      });
      closeSync(log);
      child.on("error", (err) => console.error(`Window ${label} could not start: ${err.message}`));
      const app = { child, home };
      started.apps[label] = app;
      child.once("exit", (code, signal) => {
        if (stopping || started.apps[label] !== app) return;
        if (args.sessions) {
          console.log(`${titles[label]} closed.`);
          return;
        }
        console.log(
          `Window ${label} closed (${signal ?? `exit ${code}`}). Open it again on the same data: pnpm online:chaos ${label} reopen`,
        );
      });
      return app;
    };

    // One API for `pnpm online:chaos`: /A/… and /B/… go to that side's proxy; reopen and kill act on its app.
    started.control = jsonServer(async (method, path, input) => {
      if (stopping) return { status: 409, body: { error: "Stopping" } };
      if (method === "GET" && path === "/status")
        return { status: 200, body: { A: proxies.A.status(), B: proxies.B.status(), runDir } };
      const match = /^\/(A|B)(\/.*)$/.exec(path);
      if (!match) return { status: 404, body: { error: `no such request: ${method} ${path}` } };
      const [, label, rest] = match;
      const app = started.apps[label];
      const running = app && app.child.exitCode === null && app.child.signalCode === null;
      if (rest === "/kill" && method === "POST") {
        if (!running) return { status: 409, body: { error: `window ${label} is not open` } };
        app.child.kill("SIGKILL"); // a crash: no goodbye from the app
        await stopGroup(app.child); // and its engine with it, as when the process group dies
        return { status: 200, body: { done: `window ${label} was killed` } };
      }
      if (rest === "/reopen" && method === "POST") {
        if (running) return { status: 409, body: { error: `window ${label} is still open` } };
        openApp(label);
        return { status: 200, body: { done: `window ${label} opened again on its data folder` } };
      }
      return handleControl(proxies[label], method, rest, input);
    });
    await new Promise((resolve, reject) => {
      started.control.once("error", reject);
      started.control.listen(ports.control, "127.0.0.1", resolve);
    });
    writeFileSync(STATE_FILE, JSON.stringify({ pid: process.pid, control: ports.control, runDir }, null, 2));

    await launchWindows(titles, openApp, () => stopping);
    if (!stopping) console.log(guide({ runDir, ports, binaries, placed: layout !== null }));
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    await stop(1);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  await main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
