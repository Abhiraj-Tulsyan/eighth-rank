#!/usr/bin/env node
/**
 * End-to-end update test: a real "old" 8th Rank updates itself to a real
 * "new" one, with no person, on this computer's own installer type:
 *
 *   Linux    the AppImage file is replaced
 *   macOS    the .app is replaced in place (in /Applications on CI)
 *   Windows  the per-user NSIS setup runs in passive mode and reopens the app
 *
 * Both apps are built here with the test-only cargo feature `update-test`
 * (src-tauri/src/update_test.rs), signed with a THROWAWAY key pair made for
 * this run (never the release key), and check a local web server instead of
 * GitHub. Each build makes every installer the release makes on this system
 * from one build (Linux AppImage, .deb and .rpm; Windows setup.exe and .msi):
 * the bundler writes the installer type into each installer's copy of the
 * program, and the app picks its update file by it. The served latest.json has
 * every entry a release's has; the entries of the other installers (and other
 * systems and processors) name a file that is never served. Checked, in order:
 *
 *   1. the old app knows how it was installed (AppImage / macOS app / NSIS
 *      setup) and stores a marker in its database;
 *   2. with the server down, a check is "unreachable" (not an error);
 *   3. the same version on the server: "up to date";
 *   4. a download with one byte changed is refused, nothing is installed and
 *      no backup is made;
 *   5. a download signed by another key is refused;
 *   6. a manifest that passes the new file off as a later version is refused;
 *   7. the real update installs while the bundled Stockfish runs (on Windows
 *      the app must stop it, or the installer cannot replace it): only this
 *      installer's file is downloaded, the engine is stopped, the new version
 *      starts by itself, reports its version and install type and starts its
 *      own Stockfish, the database still has the marker, and a verified
 *      pre-update backup with the marker is in the backups folder;
 *   8. the new version finds nothing newer.
 *
 * Then required updates (docs/signing.md, "Required updates"), from the old
 * version installed again: the app blocks only once `updates::prepare` has
 * confirmed the update (the `required` instruction does what the window does
 * before it blocks, then installs as "Update now" does):
 *
 *   9. a forged latest.json marking the release required, pointing at a file
 *      whose signature does not match: not confirmed (the window would stay
 *      usable, with Later), nothing installed, no backup;
 *  10. Linux: the old .deb's program (a copy that cannot install the file
 *      itself) is confirmed by the signed version in latest.json and a HEAD
 *      request, without downloading the package; with another key's signature
 *      it is not;
 *  11. the real required update: confirmed by downloading the file and checking
 *      its signature, then installed from that download (the file is fetched
 *      once), and the new version starts with the data kept and a new backup.
 *
 * Usage: pnpm update-test [--skip-build]   (node scripts/update-test.mjs)
 *   UPDATE_TEST_DIR   work folder (default: a folder in the system temp dir)
 *   UPDATE_TEST_PORT  the local server's port (default 47613)
 * Linux needs a display (xvfb-run -a). Takes two release builds.
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildManifest, RELEASE_PLATFORMS, verifyUpdate } from "./lib/updater-manifest.mjs";

/** How many entries of `list` are exactly `item`. */
const count = (list, item) => list.filter((x) => x === item).length;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values: options } = parseArgs({ options: { "skip-build": { type: "boolean", default: false } } });
const WORK = resolve(process.env.UPDATE_TEST_DIR ?? join(tmpdir(), "eighth-rank-update-test"));
const PORT = Number(process.env.UPDATE_TEST_PORT ?? 47613);
const PLATFORM = process.platform; // linux, darwin, win32
// What the release builds on this system (.github/workflows/release.yml; on
// macOS the .dmg only wraps the same .app), the installers each build must
// make, the one the old app is installed from and the install type it reports.
const BUNDLES = { linux: "deb,rpm,appimage", darwin: "app", win32: "nsis,msi" }[PLATFORM];
if (!BUNDLES) throw new Error(`no update test for ${PLATFORM}`);
const INSTALLERS = { linux: [".AppImage", ".deb", ".rpm"], darwin: [".app"], win32: ["-setup.exe", ".msi"] }[
  PLATFORM
];
const KIND = { linux: "appImage", darwin: "macApp", win32: "windowsSetup" }[PLATFORM];

const APP_DIR = join(WORK, "app"); // fixed in the builds: the apps' data and instructions
const DATA = join(APP_DIR, "data");
const EVENTS = join(APP_DIR, "events.jsonl");
const SERVE = join(WORK, "serve");
const KEYS = join(WORK, "keys");
const PASSWORD = "throwaway-test-key";

const conf = JSON.parse(readFileSync(join(ROOT, "src-tauri", "tauri.conf.json"), "utf8"));
const OLD = conf.version;
const [major, minor, patch] = OLD.split(".").map(Number);
const NEW = `${major}.${minor}.${patch + 1}`;
const LATER = `${major}.${minor}.${patch + 2}`;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const step = (text) => console.log(`\n== ${text}`);
let failures = 0;
function check(ok, text) {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${text}`);
  if (!ok) failures += 1;
  return ok;
}

function run(cmd, args, env = {}) {
  // Windows starts pnpm (a .cmd file) only through the shell, which needs
  // arguments with spaces quoted.
  const windows = PLATFORM === "win32";
  const result = spawnSync(
    cmd,
    windows ? args.map((a) => (/[\s"]/.test(a) ? `"${a.replaceAll('"', '\\"')}"` : a)) : args,
    {
      cwd: ROOT,
      stdio: "inherit",
      env: { ...process.env, ...env },
      shell: windows,
    },
  );
  if (result.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${result.status})`);
}

// ---------------------------------------------------------------------------
// Keys and builds
// ---------------------------------------------------------------------------

function makeKey(name) {
  const file = join(KEYS, `${name}.key`);
  run("pnpm", ["tauri", "signer", "generate", "--ci", "-p", PASSWORD, "-w", file, "-f"]);
  return {
    file,
    pubkey: readFileSync(`${file}.pub`, "utf8").trim(),
    secret: readFileSync(file, "utf8").trim(),
  };
}

/** Where the bundler puts every installer, one folder per type. */
const BUNDLE_DIR = join(ROOT, "src-tauri", "target", "release", "bundle");

function build(version, key, into) {
  step(`build ${version} (${BUNDLES}, feature update-test)`);
  const config = join(WORK, `tauri.${version}.conf.json`);
  writeFileSync(
    config,
    JSON.stringify({
      version,
      bundle: { createUpdaterArtifacts: true },
      plugins: {
        updater: {
          pubkey: key.pubkey,
          endpoints: [`http://127.0.0.1:${PORT}/latest.json`],
          dangerousInsecureTransportProtocol: true,
        },
      },
    }),
  );
  rmSync(BUNDLE_DIR, { recursive: true, force: true });
  run(
    "pnpm",
    ["tauri", "build", "--ci", "--bundles", BUNDLES, "--features", "update-test", "--config", config],
    {
      TAURI_SIGNING_PRIVATE_KEY: key.secret,
      TAURI_SIGNING_PRIVATE_KEY_PASSWORD: PASSWORD,
      EIGHTH_RANK_UPDATE_TEST_DIR: APP_DIR,
    },
  );
  rmSync(into, { recursive: true, force: true });
  mkdirSync(into, { recursive: true });
  // The installers, update files and signatures, and the macOS .app; not the
  // bundlers' work folders.
  for (const type of readdirSync(BUNDLE_DIR)) {
    for (const name of readdirSync(join(BUNDLE_DIR, type))) {
      const file = join(BUNDLE_DIR, type, name);
      if (statSync(file).isFile() || name.endsWith(".app"))
        cpSync(file, join(into, name), { recursive: true, verbatimSymlinks: true });
    }
  }
}

/** The built bundle (to install) and the update file with its signature. */
function artifacts(dir) {
  const names = readdirSync(dir);
  const find = (test) => {
    const name = names.find(test);
    if (!name) throw new Error(`no build output matching ${test} in ${dir}: ${names.join(", ")}`);
    return join(dir, name);
  };
  // One build made every installer.
  for (const installer of INSTALLERS) find((n) => n.endsWith(installer));
  if (PLATFORM === "linux") {
    const file = find((n) => n.endsWith(".AppImage"));
    return { install: file, update: file, signature: `${file}.sig` };
  }
  if (PLATFORM === "darwin") {
    const update = find((n) => n.endsWith(".app.tar.gz"));
    return { install: find((n) => n.endsWith(".app")), update, signature: `${update}.sig` };
  }
  const file = find((n) => n.endsWith("-setup.exe"));
  return { install: file, update: file, signature: `${file}.sig` };
}

/** The name a release gives the update file (as tauri-action uploads it). */
function releaseName(version) {
  if (PLATFORM === "linux") return `8th.Rank_${version}_amd64.AppImage`;
  if (PLATFORM === "darwin")
    return `8th.Rank_${version}_${process.arch === "arm64" ? "aarch64" : "x64"}.app.tar.gz`;
  return `8th.Rank_${version}_x64-setup.exe`;
}

// ---------------------------------------------------------------------------
// The installed "old" app
// ---------------------------------------------------------------------------

/**
 * macOS: on CI the old app goes where a person puts it, /Applications (a
 * fresh runner, which may write there), and is removed at the end. Elsewhere
 * (a Mac of your own, where a copy of 8th Rank you use may be in
 * /Applications) it goes to the work folder.
 */
function macInstallDir() {
  if (process.env.GITHUB_ACTIONS === "true") {
    try {
      accessSync("/Applications", constants.W_OK);
      return "/Applications";
    } catch {
      console.log("/Applications is not writable here: the old app goes to the work folder");
    }
  }
  return join(WORK, "install");
}

const INSTALL = PLATFORM === "darwin" ? macInstallDir() : join(WORK, "install");
const INSTALL_IS_OURS = INSTALL.startsWith(WORK);
/** The app this test put outside its work folder, removed at the end. */
let placedOutside = null;
const installed = {
  linux: { path: join(INSTALL, "8th-Rank.AppImage"), exe: join(INSTALL, "8th-Rank.AppImage") },
  darwin: {
    path: join(INSTALL, "8th Rank.app"),
    exe: join(INSTALL, "8th Rank.app", "Contents", "MacOS", "eighth-rank"),
  },
  win32: {
    path: join(process.env.LOCALAPPDATA ?? "", "8th Rank"),
    exe: join(process.env.LOCALAPPDATA ?? "", "8th Rank", "eighth-rank.exe"),
  },
}[PLATFORM];

function installOld(old) {
  step(`install ${OLD}`);
  if (PLATFORM === "linux") {
    rmSync(INSTALL, { recursive: true, force: true });
    mkdirSync(INSTALL, { recursive: true });
    copyFileSync(old.install, installed.path);
    chmodSync(installed.path, 0o755);
  } else if (PLATFORM === "darwin") {
    if (INSTALL_IS_OURS) {
      rmSync(INSTALL, { recursive: true, force: true });
      mkdirSync(INSTALL, { recursive: true });
    } else if (placedOutside === installed.path) {
      // This test's own copy (installed again for the required update).
      rmSync(installed.path, { recursive: true, force: true });
    } else if (existsSync(installed.path)) {
      // Never replace (or, at the end, delete) a copy this test did not put there.
      throw new Error(`${installed.path} is already there; remove it first`);
    } else {
      placedOutside = installed.path;
    }
    console.log(`  into ${installed.path}`);
    run("ditto", [old.install, installed.path]);
  } else {
    // The per-user setup, silently (no admin rights needed).
    const result = spawnSync(old.install, ["/S"], { stdio: "inherit" });
    if (result.status !== 0) throw new Error(`the ${OLD} setup failed (${result.status})`);
  }
  if (!existsSync(installed.exe)) throw new Error(`no app at ${installed.exe} after installing`);
}

/** What identifies the installed app's files (to tell whether they changed). */
function installedFingerprint() {
  if (PLATFORM === "linux") return sha256(installed.path);
  if (PLATFORM === "darwin")
    return sha256(installed.exe) + readFileSync(join(installed.path, "Contents", "Info.plist"), "utf8");
  return sha256(installed.exe);
}

// ---------------------------------------------------------------------------
// Running the app with an instruction, and reading what it reported
// ---------------------------------------------------------------------------

function events() {
  if (!existsSync(EVENTS)) return [];
  return readFileSync(EVENTS, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The program running as `pid` ("" when none): Windows and macOS reuse process ids. */
function programOf(pid) {
  if (process.platform === "win32") {
    const r = spawnSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" });
    const first = (r.stdout ?? "").trim().split(/\r?\n/)[0] ?? "";
    return first.startsWith('"') ? first.split('","')[0].replace(/^"/, "") : "";
  }
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    } catch {
      return "";
    }
  }
  const r = spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" });
  return (r.stdout ?? "").trim().split("/").pop() ?? "";
}

/**
 * Whether `pid` is still one of ours: alive, and 8th Rank, its AppImage or
 * Stockfish. A process id that now belongs to another program (Windows reuses
 * them quickly) is not ours: never waited for, never stopped.
 */
const ours = (pid) => alive(pid) && /^(eighth-rank|8th[ _-]?rank|stockfish)/i.test(programOf(pid));

/** Every app process this test started or saw, to stop any left over. */
const seenPids = new Set();

async function waitFor(what, test, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = test();
    if (found) return found;
    await sleep(250);
  }
  throw new Error(`timed out after ${timeoutMs / 1000} s waiting for ${what}`);
}

/** Waits until every one of `pids` (one run's app processes) has exited. */
async function allExited(pids, timeoutMs = 60_000) {
  await waitFor("the app to exit", () => [...pids].every((pid) => !ours(pid)), timeoutMs);
}

let runCount = 0;
/**
 * Starts the installed app with `command` and returns the events of this run
 * once `done(events)` says it is over and every app process has exited.
 */
async function runApp(command, done, timeoutMs = 120_000, exe = installed.exe) {
  writeFileSync(join(APP_DIR, "command"), command);
  const before = events().length;
  runCount += 1;
  const log = join(WORK, `run-${runCount}-${command.split(" ")[0]}.log`);
  const out = [];
  const child = spawn(exe, [], {
    env: {
      ...process.env,
      WEBKIT_DISABLE_DMABUF_RENDERER: "1",
      // Linux: the web view's own files go to the work folder, never a person's.
      XDG_DATA_HOME: join(WORK, "xdg-data"),
      XDG_CACHE_HOME: join(WORK, "xdg-cache"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.on("data", (d) => out.push(d));
  child.stderr.on("data", (d) => out.push(d));
  child.on("exit", () => writeFileSync(log, Buffer.concat(out)));
  if (child.pid) seenPids.add(child.pid);
  try {
    await waitFor(`"${command}" to finish`, () => done(events().slice(before)), timeoutMs);
    // This run's processes only: the one started, and each that reported in.
    const runPids = new Set(child.pid ? [child.pid] : []);
    for (const e of events().slice(before)) if (e.event === "started") runPids.add(e.pid);
    for (const pid of runPids) seenPids.add(pid);
    await allExited(runPids);
  } catch (err) {
    console.log(
      `  events so far:\n${events()
        .slice(before)
        .map((e) => `    ${JSON.stringify(e)}`)
        .join("\n")}`,
    );
    throw err;
  }
  return events().slice(before);
}

const has = (list, name) => list.find((e) => e.event === name);

/** The engine processes the apps reported, to stop any left over. */
const enginePids = new Set();

// ---------------------------------------------------------------------------
// The local server standing in for GitHub
// ---------------------------------------------------------------------------

const requests = [];
let server = null;

function startServer() {
  server = createServer((req, res) => {
    requests.push(req.method === "HEAD" ? `HEAD ${req.url}` : req.url);
    const file = join(SERVE, decodeURIComponent(new URL(req.url, "http://x").pathname.slice(1)));
    if (!file.startsWith(SERVE) || !existsSync(file) || statSync(file).isDirectory()) {
      res.writeHead(404).end("not found");
      return;
    }
    res.writeHead(200, { "content-length": statSync(file).size, "content-type": "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(PORT, "127.0.0.1", done);
  });
}

/** The folder of the files the manifest names for other installers: never served. */
const WRONG = "not-this-installer";

/**
 * Serves latest.json announcing `version` with `url` and `signature` (built as
 * a release builds it) for this installer. The manifest has every entry a
 * release's has (and the Linux packages'); the others name a file that is
 * never served, so an app that picks one cannot update, and the request shows.
 */
function serveManifest(version, url, signature, { required = false, deb = null } = {}) {
  const manifest = buildManifest({
    version,
    notes: required ? "### Required\n\n- Update test." : "Update test",
    pubDate: new Date().toISOString(),
    files: [{ name: releaseName(NEW), url, signature }],
    critical: required,
    required,
  });
  // The .deb's own entry (a .deb copy picks it), when the step needs one.
  if (deb) manifest.platforms["linux-x86_64-deb"] = deb;
  for (const platform of [...RELEASE_PLATFORMS, "linux-x86_64-deb", "linux-x86_64-rpm"]) {
    manifest.platforms[platform] ??= { signature, url: `http://127.0.0.1:${PORT}/${WRONG}/${platform}` };
  }
  writeFileSync(join(SERVE, "latest.json"), JSON.stringify(manifest, null, 2));
}

// ---------------------------------------------------------------------------
// The test
// ---------------------------------------------------------------------------

async function main() {
  console.log(`update test on ${PLATFORM}: ${OLD} -> ${NEW}, work folder ${WORK}, server port ${PORT}`);
  mkdirSync(WORK, { recursive: true });
  rmSync(APP_DIR, { recursive: true, force: true });
  mkdirSync(APP_DIR, { recursive: true });
  rmSync(SERVE, { recursive: true, force: true });
  mkdirSync(SERVE, { recursive: true });

  let key;
  let other;
  if (options["skip-build"]) {
    key = { pubkey: readFileSync(join(KEYS, "test.key.pub"), "utf8").trim() };
    other = { file: join(KEYS, "other.key") };
  } else {
    rmSync(KEYS, { recursive: true, force: true });
    mkdirSync(KEYS, { recursive: true });
    step("throwaway signing keys");
    key = makeKey("test");
    other = makeKey("other");
    build(OLD, key, join(WORK, "old"));
    build(NEW, key, join(WORK, "new"));
  }
  const old = artifacts(join(WORK, "old"));
  const fresh = artifacts(join(WORK, "new"));

  // The new version's update file, named as a release names it, and checked
  // the way the release workflow checks it.
  const updateName = releaseName(NEW);
  copyFileSync(fresh.update, join(SERVE, updateName));
  const signature = readFileSync(fresh.signature, "utf8").trim();
  const signed = verifyUpdate(readFileSync(fresh.update), signature, key.pubkey, NEW);
  check(signed.version === NEW, `the new update file is signed for ${NEW} with the test key`);
  const url = (name) => `http://127.0.0.1:${PORT}/${encodeURIComponent(name)}`;

  installOld(old);
  const installedBefore = installedFingerprint();

  step("1. the old app knows how it was installed and stores a marker in its database");
  const token = randomBytes(8).toString("hex");
  let run1 = await runApp(`seed ${token}`, (e) => has(e, "exiting"));
  check(has(run1, "started")?.version === OLD, `version ${OLD} started`);
  const support = has(run1, "started")?.install;
  check(support?.kind === KIND, `installed from: ${KIND} (${JSON.stringify(support)})`);
  check(support?.canInstall === true, "it can update itself");
  check(has(run1, "seeded")?.token === token, "the marker was stored");

  step("2. GitHub unreachable (no server): said so, not an error");
  run1 = await runApp("check", (e) => has(e, "exiting"));
  check(
    has(run1, "checked")?.result?.kind === "unreachable",
    `unreachable (${JSON.stringify(has(run1, "checked")?.result)})`,
  );

  await startServer();

  step("3. the same version on the server: up to date");
  serveManifest(OLD, url(updateName), signature);
  run1 = await runApp("check", (e) => has(e, "exiting"));
  check(
    has(run1, "checked")?.result?.kind === "upToDate",
    `up to date (${JSON.stringify(has(run1, "checked")?.result)})`,
  );

  const refused = async (label, manifestVersion, fileName, sig, expect) => {
    step(label);
    serveManifest(manifestVersion, url(fileName), sig);
    const got = await runApp("install", (e) => has(e, "exiting"));
    const failed = has(got, "install-failed");
    check(Boolean(failed), `refused: ${failed?.error ?? JSON.stringify(got.map((e) => e.event))}`);
    check(!failed || expect.test(failed.error), `the reason names the problem (${expect})`);
    check(!has(got, "installing") && !has(got, "installed"), "nothing was installed");
    check(installedFingerprint() === installedBefore, "the installed app is unchanged");
    const backups = existsSync(join(DATA, "backups")) ? readdirSync(join(DATA, "backups")) : [];
    check(!backups.some((n) => n.startsWith("pre-update-")), "no backup was taken for a refused update");
  };

  // 4. One byte changed on the way.
  const tamperedName = `tampered-${updateName}`;
  const bytes = readFileSync(fresh.update);
  bytes[Math.floor(bytes.length / 2)] ^= 0xff;
  writeFileSync(join(SERVE, tamperedName), bytes);
  await refused("4. a download with one byte changed", NEW, tamperedName, signature, /signature|verif/i);

  // 5. Signed by another key.
  const otherName = `other-key-${updateName}`;
  copyFileSync(fresh.update, join(SERVE, otherName));
  run("pnpm", [
    "tauri",
    "signer",
    "sign",
    "-f",
    other.file,
    "-p",
    PASSWORD,
    "--app-version",
    NEW,
    join(SERVE, otherName),
  ]);
  const otherSignature = readFileSync(join(SERVE, `${otherName}.sig`), "utf8").trim();
  await refused(
    "5. a download signed by another key",
    NEW,
    otherName,
    otherSignature,
    /key|signature|verif/i,
  );

  // 6. The genuine new file announced as a later version.
  await refused(
    `6. the new file passed off as ${LATER}`,
    LATER,
    updateName,
    signature,
    new RegExp(`signed for version ${NEW}`),
  );

  step(`7. the real update, ${OLD} -> ${NEW}`);
  serveManifest(NEW, url(updateName), signature);
  const before = requests.length;
  const mark = events().length;
  let reopenedByItself = true;
  try {
    await runApp(
      "install",
      (e) => has(e, "install-failed") || has(e, "report"),
      PLATFORM === "win32" ? 300_000 : 180_000,
    );
  } catch (err) {
    if (PLATFORM !== "win32" || has(events().slice(mark), "install-failed")) throw err;
    // Windows: the installer may not have reopened the app. Say so (a
    // failure), then open the installed app to check everything else.
    reopenedByItself = false;
    console.log(`  ${err.message}; opening the installed app to report`);
    await runApp("report", (e) => has(e, "report"));
  }
  const updateRun = events().slice(mark);
  check(reopenedByItself, "the new version was opened by itself after installing");
  check(
    !has(updateRun, "install-failed"),
    `installed without error ${has(updateRun, "install-failed")?.error ?? ""}`,
  );
  check(has(updateRun, "update-found")?.update?.version === NEW, `found ${NEW}`);
  check(
    has(updateRun, "update-found")?.update?.install?.kind === KIND,
    `the check says installed from: ${KIND}`,
  );
  check(
    requests.slice(before).some((r) => r.includes(encodeURIComponent(updateName))),
    "the update file was downloaded from the server",
  );
  check(
    !requests.some((r) => r.startsWith(`/${WRONG}/`)),
    `no other installer's file was asked for (${requests.filter((r) => r.startsWith(`/${WRONG}/`)).join(", ")})`,
  );
  const engine = has(updateRun, "engine-started")?.engine;
  if (engine?.pid) enginePids.add(engine.pid);
  check(engine?.ok === true, `${OLD}'s Stockfish was running (${JSON.stringify(engine)})`);
  check(has(updateRun, "installing")?.enginesRunning >= 1, "it was still running when the install began");
  if (engine?.pid) {
    // Windows: stopped by the app before the installer runs; elsewhere it
    // ends with the old app.
    const stopped = await waitFor("the engine to stop", () => !ours(engine.pid), 30_000).then(
      () => true,
      () => false,
    );
    check(stopped, `${OLD}'s Stockfish (process ${engine.pid}) has stopped`);
  }
  const steps = updateRun.filter((e) => e.event === "progress").map((e) => e.step.step);
  check(
    JSON.stringify(steps) === JSON.stringify(["downloading", "backingUp", "installing"]),
    `download, then backup, then install (${steps.join(", ")})`,
  );
  const report = has(updateRun, "report");
  const started = updateRun.filter((e) => e.event === "started");
  const starts = started.map((e) => e.version);
  check(starts.join(",") === `${OLD},${NEW}`, `${OLD} ran, then ${NEW} (started: ${starts.join(", ")})`);
  check(
    started.every((e) => e.install?.kind === KIND && e.install?.canInstall === true),
    `both say installed from: ${KIND}, and can update (${started.map((e) => JSON.stringify(e.install)).join(", ")})`,
  );
  if (report?.engine?.pid) enginePids.add(report.engine.pid);
  check(report?.engine?.ok === true, `${NEW}'s Stockfish starts (${JSON.stringify(report?.engine)})`);
  check(
    report?.version === NEW && report?.appInfoVersion === NEW,
    `the running version is ${NEW} (${report?.version})`,
  );
  check(
    report?.database?.ok === true && report?.database?.integrity === true,
    "the database opens and passes its integrity check",
  );
  check(report?.database?.marker === JSON.stringify(token), "the database still has the marker");
  check(report?.database?.games >= 1, "the database still has the game");
  const backupName = report?.backups
    ?.map((b) => b.name)
    .find((n) => n.startsWith(`pre-update-${OLD}-to-${NEW}-`));
  check(
    Boolean(backupName),
    `a pre-update backup was made (${report?.backups?.map((b) => b.name).join(", ")})`,
  );
  check(installedFingerprint() !== installedBefore, "the installed app's files changed");
  if (PLATFORM === "linux")
    check(sha256(installed.path) === sha256(fresh.update), "the AppImage file is the new one");
  if (PLATFORM === "darwin") {
    const plist = readFileSync(join(installed.path, "Contents", "Info.plist"), "utf8");
    check(plist.includes(`<string>${NEW}</string>`), "the .app's Info.plist has the new version");
  }

  if (backupName) {
    // Checked from outside the app too.
    const { DatabaseSync } = await import("node:sqlite");
    const backup = new DatabaseSync(join(DATA, "backups", backupName), { readOnly: true });
    check(
      backup.prepare("PRAGMA integrity_check").get()?.integrity_check === "ok",
      "the backup passes its integrity check",
    );
    const marker = backup.prepare("SELECT value FROM settings WHERE key = 'updateTest.marker'").get()?.value;
    check(marker === JSON.stringify(token), "the backup has the marker");
    backup.close();
  }

  step(`8. ${NEW} finds nothing newer`);
  const last = await runApp("install", (e) => has(e, "exiting"));
  check(has(last, "started")?.version === NEW, `version ${NEW} started`);
  check(
    has(last, "no-update")?.result?.kind === "upToDate",
    `up to date (${JSON.stringify(has(last, "no-update")?.result)})`,
  );

  await requiredUpdates({ old, fresh, key, other, token, updateName, tamperedName });
}

/** Steps 9 to 11: required updates, from the old version installed again. */
async function requiredUpdates({ old, fresh, key, other, token, updateName, tamperedName }) {
  const url = (name) => `http://127.0.0.1:${PORT}/${encodeURIComponent(name)}`;
  const signature = readFileSync(fresh.signature, "utf8").trim();
  const preUpdateBackups = () =>
    (existsSync(join(DATA, "backups")) ? readdirSync(join(DATA, "backups")) : []).filter((n) =>
      n.startsWith("pre-update-"),
    );

  installOld(old);
  const reinstalled = installedFingerprint();

  step("9. a forged latest.json marks the release required, with a file that does not match its signature");
  serveManifest(NEW, url(tamperedName), signature, { required: true });
  let backupsBefore = preUpdateBackups();
  const forged = await runApp("required", (e) => has(e, "exiting"));
  check(has(forged, "started")?.version === OLD, `version ${OLD} started`);
  check(has(forged, "update-found")?.update?.required === true, "it is found marked required");
  const refusedRequired = has(forged, "required-not-confirmed");
  check(
    Boolean(refusedRequired) && /signature|verif/i.test(refusedRequired.error),
    `not confirmed, so the window stays usable: ${refusedRequired?.error ?? JSON.stringify(forged.map((e) => e.event))}`,
  );
  check(!has(forged, "required-confirmed"), "never confirmed");
  check(!has(forged, "installing") && !has(forged, "installed"), "nothing was installed");
  check(installedFingerprint() === reinstalled, "the installed app is unchanged");
  check(preUpdateBackups().length === backupsBefore.length, "no backup was taken");

  if (PLATFORM === "linux") {
    step("10. a .deb copy: confirmed by the signed version and a HEAD request, never downloaded");
    const debOf = (dir) => {
      const name = readdirSync(dir).find((n) => n.endsWith(".deb"));
      if (!name) throw new Error(`no .deb in ${dir}`);
      return join(dir, name);
    };
    const debRoot = join(WORK, "deb-old");
    rmSync(debRoot, { recursive: true, force: true });
    run("dpkg-deb", ["-x", debOf(join(WORK, "old")), debRoot]);
    const debExe = join(debRoot, "usr", "bin", "eighth-rank");
    const newDeb = debOf(join(WORK, "new"));
    const debName = `8th.Rank_${NEW}_amd64.deb`;
    copyFileSync(newDeb, join(SERVE, debName));
    const debSignature = readFileSync(`${newDeb}.sig`, "utf8").trim();
    check(
      verifyUpdate(readFileSync(newDeb), debSignature, key.pubkey, NEW).version === NEW,
      `the new .deb is signed for ${NEW}`,
    );
    serveManifest(NEW, url(updateName), signature, {
      required: true,
      deb: { url: url(debName), signature: debSignature },
    });
    const before = requests.length;
    const debRun = await runApp("required", (e) => has(e, "exiting"), 120_000, debExe);
    const debStarted = has(debRun, "started");
    check(
      debStarted?.version === OLD &&
        debStarted?.install?.kind === "deb" &&
        debStarted?.install?.canInstall === false,
      `the old .deb's program knows it cannot update itself (${JSON.stringify(debStarted?.install)})`,
    );
    const confirmed = has(debRun, "required-confirmed")?.prepared;
    check(
      confirmed?.version === NEW && confirmed?.confirmed === "published",
      `confirmed as published, so the window would block with the download page (${JSON.stringify(confirmed ?? has(debRun, "required-not-confirmed"))})`,
    );
    const asked = requests.slice(before);
    check(
      count(asked, `HEAD /${encodeURIComponent(debName)}`) === 1,
      "the server was asked once whether the package is there",
    );
    check(
      !asked.some(
        (r) => r === `/${encodeURIComponent(debName)}` || r === `/${encodeURIComponent(updateName)}`,
      ),
      `nothing was downloaded (${asked.join(", ")})`,
    );
    check(!has(debRun, "installing"), "nothing was installed");

    // Another key's signature in latest.json: a forged entry does not block.
    const otherDebSignature = (() => {
      const name = `other-key-${debName}`;
      copyFileSync(newDeb, join(SERVE, name));
      run("pnpm", [
        "tauri",
        "signer",
        "sign",
        "-f",
        other.file,
        "-p",
        PASSWORD,
        "--app-version",
        NEW,
        join(SERVE, name),
      ]);
      return readFileSync(join(SERVE, `${name}.sig`), "utf8").trim();
    })();
    serveManifest(NEW, url(updateName), signature, {
      required: true,
      deb: { url: url(debName), signature: otherDebSignature },
    });
    const forgedDeb = await runApp("required", (e) => has(e, "exiting"), 120_000, debExe);
    const notConfirmed = has(forgedDeb, "required-not-confirmed");
    check(
      Boolean(notConfirmed) && /another key/.test(notConfirmed.error),
      `another key's signature is not confirmed: ${notConfirmed?.error ?? JSON.stringify(forgedDeb.map((e) => e.event))}`,
    );
  }

  step(
    `11. the real required update, ${OLD} -> ${NEW}: confirmed by its verified download, then installed from it`,
  );
  serveManifest(NEW, url(updateName), signature, { required: true });
  backupsBefore = preUpdateBackups();
  const before = requests.length;
  const mark = events().length;
  let reopenedByItself = true;
  try {
    await runApp(
      "required",
      (e) => has(e, "install-failed") || has(e, "required-not-confirmed") || has(e, "report"),
      PLATFORM === "win32" ? 300_000 : 180_000,
    );
  } catch (err) {
    if (PLATFORM !== "win32" || has(events().slice(mark), "install-failed")) throw err;
    reopenedByItself = false;
    console.log(`  ${err.message}; opening the installed app to report`);
    await runApp("report", (e) => has(e, "report"));
  }
  const requiredRun = events().slice(mark);
  check(reopenedByItself, "the new version was opened by itself after installing");
  const prepared = has(requiredRun, "required-confirmed")?.prepared;
  check(
    prepared?.version === NEW && prepared?.confirmed === "downloaded",
    `confirmed by downloading it and checking its signature, so the window would block (${JSON.stringify(prepared ?? has(requiredRun, "required-not-confirmed"))})`,
  );
  check(
    !has(requiredRun, "install-failed"),
    `installed without error ${has(requiredRun, "install-failed")?.error ?? ""}`,
  );
  check(
    count(requests.slice(before), `/${encodeURIComponent(updateName)}`) === 1,
    `the update file was downloaded once: the install used the verified download (${requests.slice(before).join(", ")})`,
  );
  const engine = has(requiredRun, "engine-started")?.engine;
  if (engine?.pid) enginePids.add(engine.pid);
  const steps = requiredRun.filter((e) => e.event === "progress").map((e) => e.step.step);
  check(
    JSON.stringify(steps) === JSON.stringify(["downloading", "backingUp", "installing"]),
    `downloaded (before), then backup, then install (${steps.join(", ")})`,
  );
  const starts = requiredRun.filter((e) => e.event === "started").map((e) => e.version);
  check(starts.join(",") === `${OLD},${NEW}`, `${OLD} ran, then ${NEW} (started: ${starts.join(", ")})`);
  const report = has(requiredRun, "report");
  if (report?.engine?.pid) enginePids.add(report.engine.pid);
  check(report?.version === NEW, `the running version is ${NEW} (${report?.version})`);
  check(report?.database?.integrity === true, "the database passes its integrity check");
  check(report?.database?.marker === JSON.stringify(token), "the database still has the marker");
  check(report?.database?.games >= 1, "the database still has the game");
  const newBackups = preUpdateBackups().filter((n) => !backupsBefore.includes(n));
  check(
    newBackups.length === 1 && newBackups[0].startsWith(`pre-update-${OLD}-to-${NEW}-`),
    `a new pre-update backup was made (${newBackups.join(", ")})`,
  );
  check(installedFingerprint() !== reinstalled, "the installed app's files changed");
  if (PLATFORM === "linux")
    check(sha256(installed.path) === sha256(fresh.update), "the AppImage file is the new one");
}

let error = null;
try {
  await main();
} catch (err) {
  error = err;
} finally {
  server?.close();
  for (const e of events()) if (e.event === "started") seenPids.add(e.pid);
  for (const pid of [...seenPids, ...enginePids]) {
    if (ours(pid)) {
      console.log(`  stopping process ${pid}, still running`);
      try {
        process.kill(pid);
      } catch {}
    }
  }
  if (placedOutside) {
    await waitFor("the app to exit", () => [...seenPids].every((pid) => !ours(pid)), 30_000).catch(() => {});
    console.log(`  removing ${placedOutside}`);
    rmSync(placedOutside, { recursive: true, force: true });
  }
}
if (error) {
  console.error(`\nupdate test FAILED: ${error.stack ?? error}`);
  process.exit(1);
}
if (failures > 0) {
  console.error(`\nupdate test FAILED: ${failures} check(s) failed`);
  process.exit(1);
}
console.log(`\nupdate test passed on ${PLATFORM}: ${OLD} -> ${NEW}`);
