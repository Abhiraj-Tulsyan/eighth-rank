#!/usr/bin/env node
// Downloads the engines pinned in scripts/engines.lock.json, verifies each
// archive's SHA-256, and places the binary where Tauri expects an externalBin:
//   src-tauri/binaries/<name>-<target-triple>[.exe]
//
// Usage:
//   pnpm fetch-engines                      # engines for this machine
//   pnpm fetch-engines --target <triple>    # engines for another target
//   pnpm fetch-engines --force              # re-download even if present

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const lock = JSON.parse(readFileSync(join(root, "scripts", "engines.lock.json"), "utf8"));
const binDir = join(root, "src-tauri", "binaries");

const args = process.argv.slice(2);
const force = args.includes("--force");
const targetIdx = args.indexOf("--target");
const target = targetIdx >= 0 ? args[targetIdx + 1] : hostTriple();

function hostTriple() {
  const out = spawnSync("rustc", ["-vV"], { encoding: "utf8" });
  if (out.status !== 0) throw new Error("rustc not found: install Rust (https://rustup.rs)");
  const line = out.stdout.split("\n").find((l) => l.startsWith("host:"));
  if (!line) throw new Error("could not read host triple from `rustc -vV`");
  return line.slice("host:".length).trim();
}

function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`download failed (${res.status}): ${url}`);
  writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

function extract(archive, into) {
  mkdirSync(into, { recursive: true });
  // bsdtar (Windows, macOS) reads both .zip and .tar.gz. GNU tar (Linux) needs unzip for .zip.
  const isZip = archive.endsWith(".zip");
  const result =
    isZip && process.platform === "linux"
      ? spawnSync("unzip", ["-q", "-o", archive, "-d", into], { stdio: "inherit" })
      : spawnSync("tar", ["-xf", archive, "-C", into], { stdio: "inherit" });
  if (result.status !== 0) throw new Error(`could not extract ${basename(archive)}`);
}

function findEngineBinary(dir, prefix) {
  // The release archives contain the binary plus its source code. Pick the
  // largest file whose name starts with the engine name (the binary ~100 MB).
  const candidates = [];
  const walk = (d) => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p);
      else if (entry.name.startsWith(`${prefix}-`)) candidates.push(p);
    }
  };
  walk(dir);
  if (candidates.length === 0) throw new Error(`no ${prefix} binary found in archive`);
  return candidates.sort((a, b) => statSync(b).size - statSync(a).size)[0];
}

async function fetchEngine(name, spec) {
  const entry = spec.targets[target];
  if (!entry) {
    console.warn(`- ${name}: no pinned build for ${target}, skipped`);
    return;
  }
  const exe = target.includes("windows") ? ".exe" : "";
  const dest = join(binDir, `${name}-${target}${exe}`);
  if (existsSync(dest) && !force) {
    console.log(`- ${name} ${spec.version}: already present (${basename(dest)})`);
    return;
  }

  const work = join(tmpdir(), `eighth-rank-engine-${name}-${process.pid}`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  try {
    const archive = join(work, basename(new URL(entry.url).pathname));
    console.log(`- ${name} ${spec.version}: downloading ${entry.url}`);
    await download(entry.url, archive);

    const actual = sha256(archive);
    if (actual !== entry.sha256) {
      throw new Error(
        `checksum mismatch for ${basename(archive)}\n  expected ${entry.sha256}\n  actual   ${actual}`,
      );
    }
    console.log(`  checksum ok (${actual.slice(0, 16)}…)`);

    extract(archive, join(work, "x"));
    const bin = findEngineBinary(join(work, "x"), name);
    mkdirSync(binDir, { recursive: true });
    copyFileSync(bin, dest);
    if (!exe) chmodSync(dest, 0o755);
    console.log(`  installed ${basename(dest)} (${(statSync(dest).size / 1e6).toFixed(1)} MB)`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

console.log(`Fetching engines for ${target}`);
for (const [name, spec] of Object.entries(lock)) {
  if (name.startsWith("$")) continue;
  await fetchEngine(name, spec);
}
