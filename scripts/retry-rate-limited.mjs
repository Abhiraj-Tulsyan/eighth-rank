#!/usr/bin/env node
/**
 * Runs a command, and runs it again only when it failed because a server
 * refused it for rate (HTTP 429 Too Many Requests). Maven Central throttles
 * GitHub's shared runners now and then, and the Android build, which fetches
 * its Gradle plugins from there, then fails within seconds. Any other failure
 * fails at once. A Gradle cache would avoid the requests, but the repository's
 * 10 GB of caches are full with main's Rust builds.
 *
 *   node scripts/retry-rate-limited.mjs -- <command> [arguments…]
 */
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** What a refusal for rate looks like in Gradle's output (and most HTTP clients'). */
export const RATE_LIMITED = /status code 429|429 Too Many Requests/;

/** Runs `command` once, passing its output on: its exit code, and whether it was refused for rate. */
export function runOnce(command, args, out = { stdout: process.stdout, stderr: process.stderr }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["inherit", "pipe", "pipe"] });
    let limited = false;
    let tail = "";
    const watch = (stream) => (chunk) => {
      stream.write(chunk);
      // The last few kilobytes are enough to find the line, even split across chunks.
      tail = (tail + chunk.toString()).slice(-4096);
      if (RATE_LIMITED.test(tail)) limited = true;
    };
    child.stdout.on("data", watch(out.stdout));
    child.stderr.on("data", watch(out.stderr));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, limited }));
  });
}

/**
 * Runs `command` until it passes, at most `tries` times, but again only after
 * a refusal for rate, waiting longer each time (`waits`, ms): 2, 4, 8 and 16
 * minutes, half an hour in all, since a refusal has lasted over 12 minutes.
 * Its exit code.
 */
export async function retryRateLimited(
  command,
  args,
  {
    tries = 5,
    waits = [120_000, 240_000, 480_000, 960_000],
    run = runOnce,
    wait = sleep,
    log = console.error,
  } = {},
) {
  for (let attempt = 1; ; attempt++) {
    const { code, limited } = await run(command, args);
    if (code === 0 || !limited || attempt >= tries) return code;
    const ms = waits[Math.min(attempt - 1, waits.length - 1)];
    log(`retry-rate-limited: refused for rate (429); try ${attempt + 1} of ${tries} in ${ms / 1000} s`);
    await wait(ms);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rest = process.argv.slice(2);
  const [command, ...args] = rest[0] === "--" ? rest.slice(1) : rest;
  if (!command) {
    console.error("usage: node scripts/retry-rate-limited.mjs -- <command> [arguments…]");
    process.exit(2);
  }
  process.exit(await retryRateLimited(command, args));
}
