/**
 * Processes and ports for the online-play harness (relay, proxies, apps):
 * everything is started in a process group of its own and stopped by that
 * group's id, never by a name pattern (CLAUDE.md, "Processes").
 */
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";

const isWindows = process.platform === "win32";

/** A port that was free a moment ago (the system picks it). */
export async function freePort() {
  return (await freePorts(1))[0];
}

/**
 * Ports are picked between these: below every system's automatic ports (from
 * 32768 on Linux, 49152 on macOS and Windows), which the system hands to any
 * "any free port" socket and to every outgoing connection; a port picked here
 * and closed again is not handed to them before the program it is for opens it.
 */
const PICK_FROM = 20_000;
const PICK_TO = 32_000;

/**
 * `count` different ports free on 127.0.0.1 now (each held open until all are
 * picked). Only free now: a program that opens one later can still find it
 * taken by another program that picked it too, so starts check (relay.mjs).
 */
export async function freePorts(count) {
  const servers = [];
  try {
    for (let tries = 0; servers.length < count && tries < 200; tries++) {
      const port = PICK_FROM + Math.floor(Math.random() * (PICK_TO - PICK_FROM));
      const server = createServer();
      const open = await new Promise((resolve) => {
        server.once("error", () => resolve(false));
        server.listen(port, "127.0.0.1", () => resolve(true));
      });
      if (open) servers.push(server);
    }
    if (servers.length < count) throw new Error(`no ${count} free ports between ${PICK_FROM} and ${PICK_TO}`);
    return servers.map((s) => s.address().port);
  } finally {
    await Promise.all(servers.map((s) => new Promise((done) => s.close(() => done()))));
  }
}

/** Whether something listens on 127.0.0.1:`port`. */
export function portOpen(port) {
  return new Promise((done) => {
    const socket = createConnection({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

/** Waits until `check()` is true (polled every 100 ms), or throws `what` after `ms`. */
export async function waitFor(check, what, ms) {
  const start = Date.now();
  while (!(await check())) {
    if (Date.now() - start > ms) throw new Error(`timed out after ${Math.round(ms / 1000)} s: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

/**
 * Starts a program in a process group of its own (Unix), so that stopping it
 * also stops whatever it started. Returns the child process.
 */
export function startGroup(command, args, options = {}) {
  const child = spawn(command, args, { ...options, detached: !isWindows, windowsHide: true });
  recordGroup(child.pid);
  return child;
}

/**
 * The file a test run (scripts/e2e-app.mjs) keeps the process groups of its
 * drivers, relays and stand-ins in, so it can stop any a test left running:
 * a run stopped with Ctrl-C never reaches the tests' own clean-up, and its
 * leftovers would hold the next run's ports.
 */
export const GROUPS_FILE_ENV = "E2E_GROUPS_FILE";

/** Notes a process group in the run's groups file, if the run keeps one. */
export function recordGroup(pid) {
  const file = process.env[GROUPS_FILE_ENV];
  if (file && pid !== undefined) appendFileSync(file, `${pid}\n`);
}

/**
 * Stops every process group recorded in `file` that still has a process in
 * it, at once (the run is over). Returns the group ids it stopped.
 */
export function stopRecordedGroups(file) {
  if (!file || !existsSync(file)) return [];
  const stopped = [];
  for (const pgid of new Set(readFileSync(file, "utf8").split("\n").filter(Boolean).map(Number))) {
    try {
      if (isWindows) {
        spawnSync("taskkill", ["/PID", String(pgid), "/T", "/F"]);
      } else {
        process.kill(-pgid, 0); // throws if the group is gone
        process.kill(-pgid, "SIGKILL");
        stopped.push(pgid);
      }
    } catch {
      // already gone
    }
  }
  return stopped;
}

/** Whether `child` has exited. */
const exited = (child) => child.exitCode !== null || child.signalCode !== null;

/**
 * Stops a process started with `startGroup` and everything in its group: a
 * polite signal first, then, after `graceMs`, a forced one. Waits until the
 * group is empty (Linux) or the process has exited.
 */
export async function stopGroup(child, { graceMs = 5_000 } = {}) {
  const pid = child?.pid;
  if (pid === undefined) return;
  const signal = (sig) => {
    try {
      if (isWindows) spawnSync("taskkill", ["/PID", String(pid), "/T", ...(sig === "SIGKILL" ? ["/F"] : [])]);
      else process.kill(-pid, sig);
    } catch {
      // already gone
    }
  };
  const gone = () => exited(child) && groupMembers(pid).length === 0;
  if (gone()) return;
  signal("SIGTERM");
  const start = Date.now();
  while (!gone() && Date.now() - start < graceMs) await new Promise((r) => setTimeout(r, 50));
  if (!gone()) {
    signal("SIGKILL");
    const killed = Date.now();
    while (!gone() && Date.now() - killed < 5_000) await new Promise((r) => setTimeout(r, 50));
  }
}

/**
 * The processes in process group `pgid` (Linux, from /proc; elsewhere an
 * empty list). Each is `{pid, name}`.
 */
export function groupMembers(pgid) {
  if (process.platform !== "linux") return [];
  const members = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(join("/proc", entry, "stat"), "utf8");
      // pid (comm) state ppid pgrp …: comm may hold spaces and brackets, so read after its last ")".
      const close = stat.lastIndexOf(")");
      const fields = stat.slice(close + 2).split(" ");
      if (Number(fields[2]) === pgid && fields[0] !== "Z")
        members.push({ pid: Number(entry), name: stat.slice(stat.indexOf("(") + 1, close) });
    } catch {
      // the process ended while it was read
    }
  }
  return members;
}

/**
 * Running processes whose program is one of `programs` (absolute paths;
 * Linux, from /proc/<pid>/exe; elsewhere an empty list). Used to check that a
 * test left no app or engine behind: only programs of this checkout's build
 * are named, so the owner's own app is never counted.
 */
export function processesOf(programs) {
  if (process.platform !== "linux") return [];
  const wanted = new Set(programs);
  const found = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const exe = readlinkSync(join("/proc", entry, "exe")).replace(/ \(deleted\)$/, "");
      if (wanted.has(exe)) found.push({ pid: Number(entry), program: exe });
    } catch {
      // not ours to read, or already gone
    }
  }
  return found;
}
