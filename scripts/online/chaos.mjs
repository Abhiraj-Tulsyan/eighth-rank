#!/usr/bin/env node
/**
 * Breaks the connection of window A or B of `pnpm online:local` (or of any
 * chaos proxy with `--port <its control port>`), through its control API.
 *
 *   pnpm online:chaos A drop
 *   pnpm online:chaos A offline 20
 *   pnpm online:chaos B slow 800
 *   pnpm online:chaos both clear
 *   pnpm online:chaos help
 */
import { readFileSync } from "node:fs";
import { request } from "node:http";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./relay.mjs";

const STATE_FILE = join(ROOT, ".online-local", "current.json");

export const HELP = `usage: pnpm online:chaos <A|B|both> <command> [values]
       pnpm online:chaos --port <control port> <command> [values]   (a proxy started on its own)

  drop [close]             cut the connection now: reset (default) or a clean close
  offline <seconds> [silent] [board <name>]
                           no network for that long: the connection is cut (with "silent" it
                           just goes quiet) and new connections are refused until it is back;
                           with "board 7KQ2", only that board's (its default name: the code's
                           first group), the other boards go on
  slow <ms> [jitter-ms]    every message takes this much longer each way (also: delay)
  bandwidth <bytes/s>      at most this many bytes a second each way
  loss <percent>           this share of packets is lost and sent again (late, never missing)
  slice <bytes>            the stream arrives in pieces this small
  blackhole up|down        what goes that way vanishes (up: from the app; down: to the app)
  halfopen                 the connection goes silent both ways without closing; new ones work
  stall [seconds]          nothing moves for that long (or until clear), then all of it arrives
  random-drops <per-minute>
                           the connection is cut at random, this often on average
  cut-after-send           the app's next move reaches the relay, then the connection is cut
                           before its receipt comes back
  cut-before-send          the app's next move never reaches the relay; the connection is cut
  refuse | accept          refuse new connections, or accept them again
  clear                    back to normal (a connection that lost data stays broken)
  status                   what the proxy is doing
  kill                     the app crashes (pnpm online:local only)
  reopen                   open the app again on its data folder (pnpm online:local only)`;

/** The request for one command: `{method, path, body}` (path without the side). */
export function requestFor(command, values) {
  const n = (i, name) => {
    const v = Number(values[i]);
    if (values[i] === undefined || !Number.isFinite(v) || v < 0) throw new Error(`${command} needs ${name}`);
    return v;
  };
  const faults = (body) => ({ method: "POST", path: "/faults", body });
  switch (command) {
    case "drop":
      return { method: "POST", path: "/drop", body: { mode: values[0] === "close" ? "close" : "reset" } };
    case "offline":
      return {
        method: "POST",
        path: "/offline",
        body: {
          seconds: n(0, "a number of seconds"),
          silent: values[1] === "silent",
          ...(values.includes("board") ? { room: values[values.indexOf("board") + 1] ?? "" } : {}),
        },
      };
    case "slow":
    case "delay":
      return faults({
        both: { delayMs: n(0, "milliseconds"), jitterMs: values[1] === undefined ? 0 : n(1, "jitter") },
      });
    case "bandwidth":
      return faults({ both: { bytesPerSecond: n(0, "bytes a second") } });
    case "loss":
      return faults({ both: { lossPercent: n(0, "a percentage") } });
    case "slice":
      return faults({ both: { sliceBytes: n(0, "bytes") } });
    case "blackhole":
      if (values[0] !== "up" && values[0] !== "down") throw new Error("blackhole needs up or down");
      return faults({ [values[0]]: { blackhole: true } });
    case "halfopen":
      return { method: "POST", path: "/halfopen", body: {} };
    case "stall":
      return {
        method: "POST",
        path: "/stall",
        body: { seconds: values[0] === undefined ? null : n(0, "seconds") },
      };
    case "random-drops":
      return faults({ randomDropsPerMinute: n(0, "drops a minute") });
    case "cut-after-send":
      return { method: "POST", path: "/cut", body: { when: "after-send" } };
    case "cut-before-send":
      return { method: "POST", path: "/cut", body: { when: "before-send" } };
    case "refuse":
      return { method: "POST", path: "/refuse", body: { on: true } };
    case "accept":
      return { method: "POST", path: "/refuse", body: { on: false } };
    case "clear":
      return { method: "POST", path: "/clear", body: {} };
    case "status":
      return { method: "GET", path: "/status" };
    case "kill":
      return { method: "POST", path: "/kill", body: {} };
    case "reopen":
      return { method: "POST", path: "/reopen", body: {} };
    default:
      throw new Error(`unknown command ${command}\n\n${HELP}`);
  }
}

/** One line about a proxy's state, for people. */
export function summary(status) {
  if (status.done) return status.done;
  const parts = [];
  const { up, down, randomDropsPerMinute } = status.faults;
  const each = (key, unit) =>
    up[key] === down[key]
      ? up[key]
        ? `${up[key]}${unit} each way`
        : null
      : `${up[key]}${unit} up, ${down[key]}${unit} down`;
  const delay = each("delayMs", " ms");
  if (delay)
    parts.push(
      `slow: ${delay}${up.jitterMs || down.jitterMs ? ` (±${Math.max(up.jitterMs, down.jitterMs)} ms)` : ""}`,
    );
  const bandwidth = each("bytesPerSecond", " B/s");
  if (bandwidth) parts.push(`bandwidth ${bandwidth}`);
  const loss = each("lossPercent", "%");
  if (loss) parts.push(`loss ${loss}`);
  const slice = each("sliceBytes", " B");
  if (slice) parts.push(`slices of ${slice}`);
  if (up.blackhole) parts.push("blackhole up");
  if (down.blackhole) parts.push("blackhole down");
  if (randomDropsPerMinute) parts.push(`random drops ${randomDropsPerMinute}/min`);
  if (status.stalled) parts.push("stalled");
  if (status.refusing)
    parts.push(
      status.offlineMs === null
        ? "refusing connections"
        : `offline ${Math.ceil(status.offlineMs / 1000)} s more`,
    );
  if (status.pendingCut) parts.push(`cut armed: ${status.pendingCut}`);
  const live = status.links.filter((l) => !l.silent && !l.up.dead && !l.down.dead).length;
  const dead = status.links.length - live;
  const links = `${live} connection${live === 1 ? "" : "s"}${dead ? ` (+${dead} broken)` : ""}`;
  return `${status.name}: ${parts.length ? parts.join("; ") : "normal"}; ${links}`;
}

function call(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method, path, timeout: 10_000 }, (res) => {
      let text = "";
      res.on("data", (chunk) => {
        text += chunk;
      });
      res.on("end", () => {
        const json = text ? JSON.parse(text) : {};
        if ((res.statusCode ?? 500) >= 400) reject(new Error(json.error ?? `HTTP ${res.statusCode}`));
        else resolve(json);
      });
    });
    req.on("timeout", () => req.destroy(new Error("no answer")));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function main(argv) {
  let port = null;
  if (argv[0] === "--port") {
    port = Number(argv[1]);
    argv = argv.slice(2);
  }
  if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help") {
    console.log(HELP);
    return;
  }
  if (port !== null) {
    const { method, path, body } = requestFor(argv[0], argv.slice(1));
    console.log(summary(await call(port, method, path, body)));
    return;
  }
  let state;
  try {
    state = JSON.parse(readFileSync(STATE_FILE, "utf8"));
  } catch {
    throw new Error("pnpm online:local is not running in this folder (start it first, or use --port)");
  }
  const [side, command, ...values] = argv;
  const sides = side === "both" ? ["A", "B"] : side === "A" || side === "B" ? [side] : null;
  if (!sides || !command) throw new Error(`say which window: A, B or both\n\n${HELP}`);
  const { method, path, body } = requestFor(command, values);
  for (const s of sides) {
    const answer = await call(state.control, method, `/${s}${path}`, body);
    console.log(summary(answer));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
