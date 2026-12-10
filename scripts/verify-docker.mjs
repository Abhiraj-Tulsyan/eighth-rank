#!/usr/bin/env node
/**
 * Runs the whole test suite in a Linux container that has every system
 * package it needs (docker/test.Dockerfile), so contributors only need Docker.
 *
 *   pnpm verify:docker                     install, fetch engines, then `pnpm verify`
 *   pnpm verify:docker pnpm test:rust      the same set-up, then another command
 *   pnpm verify:docker bash                a shell in the container
 *
 * The repository is mounted at /work and the commands run as your own user, so
 * the files they write (dist, coverage, test reports) belong to you.
 * node_modules, src-tauri/target and the download caches live in named Docker
 * volumes, so the container never overwrites your own installs and builds.
 * To start from scratch, remove them:
 *   docker volume rm eighth-rank-node-modules eighth-rank-target eighth-rank-cache
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const IMAGE = "eighth-rank-test";
const VOLUMES = {
  "eighth-rank-node-modules": "/work/node_modules",
  "eighth-rank-target": "/work/src-tauri/target",
  "eighth-rank-cache": "/cache",
};

const started = Date.now();
const docker = (args, options = {}) => spawnSync("docker", args, { stdio: "inherit", ...options });

if (docker(["version", "--format", "{{.Server.Version}}"], { stdio: "ignore" }).status !== 0) {
  console.error(
    "Docker is not available (is it installed and running?): https://docs.docker.com/get-docker/",
  );
  process.exit(1);
}

// Versions come from the repository, so the image always matches it.
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const nodeVersion = readFileSync(join(root, ".nvmrc"), "utf8").trim().replace(/^v/, "");
const pnpmVersion = /^pnpm@([^+]+)/.exec(pkg.packageManager ?? "")?.[1] ?? "latest";
const playwrightVersion = (pkg.devDependencies?.["@playwright/test"] ?? "latest").replace(/^[\^~]/, "");

const build = docker(
  [
    "build",
    "--file",
    join(root, "docker", "test.Dockerfile"),
    "--tag",
    IMAGE,
    "--build-arg",
    `NODE_VERSION=${nodeVersion}`,
    "--build-arg",
    `PNPM_VERSION=${pnpmVersion}`,
    "--build-arg",
    `PLAYWRIGHT_VERSION=${playwrightVersion}`,
    root,
  ],
  { stdio: ["ignore", "inherit", "inherit"] },
);
if (build.status !== 0) process.exit(build.status ?? 1);

// Run as the caller's user so nothing in the repository ends up owned by root.
// Rootless Docker already maps the container's root to the caller, and on
// Windows Docker Desktop maps file ownership itself.
const info = spawnSync("docker", ["info", "--format", "{{json .SecurityOptions}}"], { encoding: "utf8" });
const rootless = info.stdout?.includes("rootless") ?? false;
const user = !rootless && process.getuid ? `${process.getuid()}:${process.getgid()}` : null;

// The volumes' mount points must exist first, or the Docker daemon creates
// them in the repository as root.
mkdirSync(join(root, "node_modules"), { recursive: true });
mkdirSync(join(root, "src-tauri", "target"), { recursive: true });

const volumeArgs = Object.entries(VOLUMES).flatMap(([name, path]) => ["--volume", `${name}:${path}`]);

// New volumes belong to root: hand them to the caller (top folder only, so
// this stays instant on a full target folder).
if (user) {
  const prepare = docker([
    "run",
    "--rm",
    "--user",
    "0:0",
    ...volumeArgs,
    IMAGE,
    "sh",
    "-c",
    `mkdir -p /cache/home && chown ${user} ${Object.values(VOLUMES).join(" ")} /cache/home`,
  ]);
  if (prepare.status !== 0) process.exit(prepare.status ?? 1);
}

const args = process.argv.slice(2);
if (args[0] === "--") args.shift();
const command = args.length > 0 ? args : ["pnpm", "verify"];
const setup = 'set -e; mkdir -p "$HOME"; pnpm install --frozen-lockfile; pnpm fetch-engines; exec "$@"';

const tty = process.stdin.isTTY && process.stdout.isTTY;
const run = docker([
  "run",
  "--rm",
  "--init",
  ...(tty ? ["--interactive", "--tty"] : []),
  // Chromium and WebKit need more shared memory than Docker's default 64 MB.
  "--shm-size=2g",
  ...(user ? ["--user", user] : []),
  "--volume",
  `${root}:/work`,
  ...volumeArgs,
  "--workdir",
  "/work",
  ...(process.env.CI ? ["--env", "CI"] : []),
  IMAGE,
  "bash",
  "-c",
  setup,
  "bash",
  ...command,
]);

const minutes = ((Date.now() - started) / 60_000).toFixed(1);
console.log(
  `\nverify:docker: ${run.status === 0 ? "passed" : "FAILED"} in ${minutes} min (${command.join(" ")})`,
);
process.exit(run.status ?? 1);
