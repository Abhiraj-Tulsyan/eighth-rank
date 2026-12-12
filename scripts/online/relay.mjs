/**
 * The online-play relay (workers/online-relay) on this computer, with
 * `wrangler dev --local` (the pinned devDependency): for `pnpm online:local`,
 * the real-app tests and the soak.
 *
 * Nothing here can reach the owner's Cloudflare account. Wrangler runs with a
 * HOME and XDG_CONFIG_HOME of its own inside the run folder, so it never sees
 * a `wrangler login`, and with every CLOUDFLARE_* variable removed. The secrets
 * are random for each relay and live in a `.dev.vars` file (mode 600) in the
 * run folder, next to a copy of wrangler.toml whose `main` points at the
 * relay's source; wrangler's own files (.wrangler/) go there too, so nothing is
 * written into the source tree.
 *
 * Voice (docs/voice-channel-plan.md): `voice` adds the voice settings to that
 * same `.dev.vars` (mode 600): the Realtime app's id and secret, read from
 * files whose contents are never printed, or those of a local stand-in
 * (`fake-realtime`, with `REALTIME_API_BASE`), and a made-up monthly limit.
 * `removeSecrets()` deletes the file (the run folder may be kept).
 */
import { randomBytes } from "node:crypto";
import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { freePort, startGroup, stopGroup, waitFor } from "./processes.mjs";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const RELAY_DIR = join(ROOT, "workers", "online-relay");
const WRANGLER = join(ROOT, "node_modules", "wrangler", "bin", "wrangler.js");

/** Whether this checkout has the relay and wrangler (the relay is built on its own branch). */
export function relayAvailable() {
  try {
    readFileSync(join(RELAY_DIR, "wrangler.toml"));
    readFileSync(join(RELAY_DIR, "src", "index.ts"));
    readFileSync(WRANGLER);
    return true;
  } catch {
    return false;
  }
}

/** wrangler.toml for this run: the relay's own, with `main` made absolute and, if asked, another per-address limit. */
export function devConfig(toml, { connectionsPerMinute } = {}) {
  const main = join(RELAY_DIR, "src", "index.ts").replaceAll("\\", "/");
  let out = toml.replace(/^main = ".*"$/m, `main = "${main}"`);
  if (!out.includes(`main = "${main}"`))
    throw new Error("wrangler.toml has no `main` line to point at the relay");
  if (connectionsPerMinute !== undefined) {
    const limited = out.replace(/(\[ratelimits\.simple\][^[]*?limit = )\d+/, `$1${connectionsPerMinute}`);
    if (limited === out) throw new Error("wrangler.toml has no [ratelimits.simple] limit to change");
    out = limited;
  }
  return out;
}

/** The environment wrangler runs in: none of the owner's Cloudflare settings. */
export function wranglerEnv(runDir, base = process.env) {
  const env = {};
  for (const [key, value] of Object.entries(base)) {
    if (/^(CLOUDFLARE_|CF_|WRANGLER_)/.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    HOME: join(runDir, "home"),
    USERPROFILE: join(runDir, "home"),
    XDG_CONFIG_HOME: join(runDir, "config"),
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_HIDE_BANNER: "true",
  };
}

/**
 * Starts the relay in `runDir` (a fresh folder the caller removes later) on
 * `port` (0: a free one). Returns `{url, port, restart(), stop()}`; `url` is
 * the WebSocket base an app takes in EIGHTH_RANK_ONLINE_RELAY. A restart keeps
 * the port, the secrets and the stored budget, as a Cloudflare restart would.
 */
/**
 * The voice settings for `.dev.vars`, checked but never shown: `appId` and
 * `secret` must look like a Realtime app's (letters, digits, `-`, `_`).
 */
export function voiceVars({ appId, secret, limitGb = "1", apiBase = null }) {
  const ok = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{8,256}$/.test(v);
  if (!ok(appId) || !ok(secret))
    throw new Error("the voice app id or secret does not look like one (not shown)");
  if (!/^\d{1,4}(\.\d{1,3})?$/.test(String(limitGb)))
    throw new Error("the voice limit must be a number of GB");
  const lines = [
    `REALTIME_APP_ID=${appId}`,
    `REALTIME_APP_SECRET=${secret}`,
    `VOICE_MONTHLY_LIMIT_GB=${limitGb}`,
  ];
  if (apiBase) lines.push(`REALTIME_API_BASE=${apiBase}`);
  return lines;
}

/** Reads `<prefix>-app-id` and `<prefix>-app-secret` (trimmed); their contents are never printed. */
export function readVoiceKeys(prefix) {
  const read = (name) => {
    try {
      return readFileSync(`${prefix}-${name}`, "utf8").trim();
    } catch (err) {
      throw new Error(`cannot read ${prefix}-${name}: ${err?.code ?? "error"}`);
    }
  };
  return { appId: read("app-id"), secret: read("app-secret") };
}

export async function startRelay({
  runDir,
  port = 0,
  connectionsPerMinute,
  readyMs = 60_000,
  voice = null,
  protocol1Until = null,
} = {}) {
  if (!relayAvailable())
    throw new Error(
      "the relay is not in this checkout (workers/online-relay, from feat/online-relay) or wrangler is missing",
    );
  mkdirSync(join(runDir, "home"), { recursive: true });
  mkdirSync(join(runDir, "config"), { recursive: true });
  const relayPort = port || (await freePort());
  writeFileSync(
    join(runDir, "wrangler.toml"),
    devConfig(readFileSync(join(RELAY_DIR, "wrangler.toml"), "utf8"), { connectionsPerMinute }),
  );
  const vars = [
    `RELAY_SECRET=${randomBytes(32).toString("hex")}`,
    `RATE_SALT=${randomBytes(16).toString("hex")}`,
  ];
  if (voice) vars.push(...voiceVars(voice));
  // Until when 0.6.0's protocol 1 is served (docs/online-relay-protocol.md, "Versions").
  if (protocol1Until) vars.push(`PROTOCOL_1_UNTIL=${protocol1Until}`);
  const varsFile = join(runDir, ".dev.vars");
  writeFileSync(varsFile, `${vars.join("\n")}\n`, { mode: 0o600 });
  chmodSync(varsFile, 0o600);
  const logFile = join(runDir, "relay.log");
  let child = null;

  async function start() {
    const log = openSync(logFile, "a");
    child = startGroup(
      process.execPath,
      [
        WRANGLER,
        "dev",
        "--local",
        "--config",
        join(runDir, "wrangler.toml"),
        "--ip",
        "127.0.0.1",
        "--port",
        String(relayPort),
        "--inspector-port",
        String(await freePort()),
        "--persist-to",
        join(runDir, "state"),
        "--show-interactive-dev-session=false",
        "--log-level",
        "warn",
      ],
      { cwd: runDir, env: wranglerEnv(runDir), stdio: ["ignore", log, log] },
    );
    closeSync(log);
    const started = child;
    try {
      await waitFor(
        async () => {
          if (started.exitCode !== null) throw new Error(`wrangler stopped (exit ${started.exitCode})`);
          return (await httpStatus(relayPort)) !== null;
        },
        `the relay on port ${relayPort}`,
        readyMs,
      );
    } catch (err) {
      await stopGroup(started);
      const tail = readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n");
      throw new Error(`${err instanceof Error ? err.message : err}\n--- ${logFile} ---\n${tail}`);
    }
  }

  await start();
  return {
    url: `ws://127.0.0.1:${relayPort}`,
    port: relayPort,
    logFile,
    get pid() {
      return child?.pid;
    },
    /** Stops wrangler (the clients see 1006) and starts it again on the same port with the same secrets. */
    async restart() {
      await stopGroup(child);
      await start();
    },
    async stop() {
      await stopGroup(child);
      child = null;
    },
    /** Deletes `.dev.vars` (its secrets), e.g. before a kept run folder is left behind. */
    removeSecrets() {
      rmSync(varsFile, { force: true });
    },
  };
}

/** The HTTP status of GET / on the relay, or null when nothing answers. */
function httpStatus(port) {
  return new Promise((done) => {
    const req = request({ host: "127.0.0.1", port, path: "/", timeout: 2_000 }, (res) => {
      res.resume();
      done(res.statusCode ?? null);
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => done(null));
    req.end();
  });
}
