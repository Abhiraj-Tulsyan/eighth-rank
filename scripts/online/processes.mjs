/**
 * Processes and ports for the online-play harness (relay, proxies, apps):
 * everything is started in a process group of its own and stopped by that
 * group's id, never by a name pattern (CLAUDE.md, "Processes").
 */
import { spawn, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";

const isWindows = process.platform === "win32";

/** A port that was free a moment ago (the system picks it). */
export function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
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
  return spawn(command, args, { ...options, detached: !isWindows, windowsHide: true });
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
