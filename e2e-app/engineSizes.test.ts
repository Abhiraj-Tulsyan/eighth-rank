/**
 * The engines' threads, memory and priority in the real app: the whole chain from what the app
 * reads of the computer (src-tauri/src/system.rs), through the owner's rules
 * (src/engine/resources.ts) and the `setoption`s, to the Stockfish 19 processes the app runs.
 * Read from Linux's /proc, so these tests run on Linux only.
 *
 * Each test finds the app by its data folder (every test has its own) and its engines among its
 * children by their program file (the Stockfish bundled next to the app), then checks:
 *
 * - Threads: the threads Stockfish runs are its search threads plus 2 of its own. Measured with
 *   the bundled Stockfish 19 alone (2026-12-21): `Threads 1` runs 3 threads, `Threads 4` runs 6;
 *   the two besides the search threads are the one reading commands and one that waits in
 *   poll(). Each test also checks this on the bundled Stockfish alone.
 * - Memory (`Hash`, its table of positions, in MiB): Stockfish writes its whole table when Hash
 *   is set, so the process's private memory (RssAnon) holds at least that much. Its network is
 *   not in RssAnon: Stockfish 19 keeps it in shared memory (a memfd, RssShmem, 110 MB). Besides
 *   the table, RssAnon holds about 35 MB, and 23 to 38 MB more for each further search thread,
 *   not in proportion (measured on a 24-thread x86-64 desktop, RssAnon in MB right after the
 *   options are set):
 *
 *       Threads, Hash   1, 1    1, 64   2, 1    2, 64   4, 1    6, 256   9, 1    12, 512   16, 1
 *       RssAnon         36.5    98.5    60.5    122.5   106.6   440.6    340.6   868.7     382.7
 *
 *   A search of 30 s on 12 threads adds 3 MB. So each test measures the same Stockfish alone at
 *   the expected threads with a 1 MB table, and expects the app's engine to hold that plus the
 *   rest of its table, within 16 MB + 3 MB per search thread. The margin grows with the threads
 *   because Stockfish asks for huge (2 MB) pages: when the kernel has none free at that moment, a
 *   process gets small pages and less private memory (measured, Stockfish alone with and without
 *   huge pages: 6.4 MB less at 1 search thread, 14.5 at 4, 24.0 at 8, 33.6 at 12, 43.1 at 16), and
 *   the app's engine and the one measured here allocate at different moments. Even so, at the
 *   smallest table the app uses (64 MB: Learn at 1 thread, margin 19 MB; the opponent at 2,
 *   margin 22 MB) it tells apart Stockfish's default 16 MB (48 MB short), half the table (32 MB
 *   short) and twice it (64 MB over), and the larger tables by more.
 * - Priority: every thread of the engine runs at nice 10, or at the app's own nice value if that
 *   is lower (engines are only ever lowered, never above the app: owner, 2026-12-21;
 *   ENGINE_NICE in src-tauri/src/engine/mod.rs).
 *
 * The expected threads and memory are the owner's rules (2026-12-21), written out here, not taken
 * from resources.ts: on a computer, analysis gets every thread the app may use up to 4, above
 * that half (rounded down), at least 4 and at most 16; and 512 MB from a computer sold with 4 GB,
 * 256 MB from 2 GB, else 128 MB. A computer reports less memory than it is sold with (firmware
 * and the kernel keep some): it counts as sold with N GB from 0.83 × N GiB. Learn gets 1 thread
 * and 64 MB on every device; the computer opponent at levels 1–7 2 threads (fewer if analysis has
 * fewer) and 64 MB; at level 8 (Maximum) half analysis's threads rounded up, at least 2 and never
 * more than analysis's, and half its memory, never less than 64 MB. The threads the app may use
 * and the computer's memory are read here as the app reads them: the threads this process may
 * run on (availableParallelism) and MemTotal (totalmem).
 *
 * With E2E_APP_SHOTS=<folder> the analysis test also saves the page with its engine lines there.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { readdirSync, readFileSync, readlinkSync, realpathSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  APP_BINARY,
  type App,
  appDataDir,
  clickButton,
  closeApp,
  launchApp,
  moves,
  playMove,
  text,
  treeMoves,
  waitUntilStill,
} from "./driver";

/** The Stockfish the build bundles: Tauri puts it next to the app (scripts/lib/smoke.mjs). */
const ENGINE = join(dirname(APP_BINARY), "stockfish");
/** Stockfish 19's threads besides its search threads (measured: see above). */
const OWN_THREADS = 2;
/** How far the app's engine's private memory may be from Stockfish alone plus the table (see above). */
function marginMb(searchThreads: number): number {
  return 16 + 3 * searchThreads;
}
/** The table Stockfish alone is measured with, in MiB (the smallest it takes). */
const ALONE_HASH_MB = 1;
/** Engines run at nice 10 on a computer (owner, 2026-12-21). */
const ENGINE_NICE = 10;

const GIB = 1024 ** 3;

interface Sizes {
  threads: number;
  hashMb: number;
}

/** Analysis's threads and memory on this computer, by the owner's rules (see above). */
function analysisSizes(): Sizes {
  const usable = availableParallelism();
  const threads = usable <= 4 ? usable : Math.min(16, Math.max(4, Math.floor(usable / 2)));
  const soldWith = (gb: number) => totalmem() >= 0.83 * gb * GIB;
  const hashMb = soldWith(4) ? 512 : soldWith(2) ? 256 : 128;
  return { threads, hashMb };
}

const LEARN: Sizes = { threads: 1, hashMb: 64 };

function opponentSizes(): Sizes {
  return { threads: Math.min(2, analysisSizes().threads), hashMb: 64 };
}

function maximumSizes(): Sizes {
  const analysis = analysisSizes();
  return {
    threads: Math.min(analysis.threads, Math.max(2, Math.ceil(analysis.threads / 2))),
    hashMb: Math.max(64, analysis.hashMb / 2),
  };
}

/** The fields of a /proc/…/stat line after the program name (which may hold spaces): [0] is field 3. */
function statFields(file: string): string[] {
  const stat = readFileSync(file, "utf8");
  return stat.slice(stat.lastIndexOf(")") + 2).split(" ");
}

const parentOf = (pid: number) => Number(statFields(`/proc/${pid}/stat`)[1]); // field 4, ppid
const niceOf = (file: string) => Number(statFields(file)[16]); // field 19, nice

/** The nice value of each thread of `pid`. */
function threadNices(pid: number): number[] {
  return readdirSync(`/proc/${pid}/task`).map((tid) => niceOf(`/proc/${pid}/task/${tid}/stat`));
}

/** Every running process's id (those that end while being read are left out by the callers). */
function processIds(): number[] {
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .map(Number);
}

/** `read`'s answer, or undefined for a process that has ended or is not this user's. */
function tryRead<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** The running app: the one program "eighth-rank" whose data folder is this test's. */
function appPid(): number {
  const wanted = `EIGHTH_RANK_DATA_DIR=${appDataDir()}`;
  const found = processIds().filter((pid) =>
    tryRead(
      () =>
        readFileSync(`/proc/${pid}/comm`, "utf8").trim() === "eighth-rank" &&
        readFileSync(`/proc/${pid}/environ`, "utf8").split("\0").includes(wanted),
    ),
  );
  expect(found, `the app with ${wanted}`).toHaveLength(1);
  return found[0] as number;
}

/** The engines the app runs: its children whose program is the bundled Stockfish. */
function enginesOf(app: number): number[] {
  const engine = realpathSync(ENGINE);
  return processIds().filter(
    (pid) => tryRead(() => parentOf(pid) === app && readlinkSync(`/proc/${pid}/exe`) === engine) ?? false,
  );
}

interface Measured {
  threads: number;
  /** RssAnon in MiB. */
  rssAnonMb: number;
}

function measure(pid: number): Measured {
  const status = readFileSync(`/proc/${pid}/status`, "utf8");
  const field = (name: string) => Number(status.match(new RegExp(`^${name}:\\s+(\\d+)`, "m"))?.[1]);
  return { threads: field("Threads"), rssAnonMb: field("RssAnon") / 1024 };
}

/** The bundled Stockfish this test starts by itself, stopped after each test whatever happens. */
const alone = new Set<ChildProcess>();

async function stopAlone(): Promise<void> {
  await Promise.all(
    [...alone].map(async (child) => {
      alone.delete(child);
      // No process id: it never started (its error is reported by stockfishAlone).
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      const gone = new Promise((done) => child.once("exit", done));
      child.kill("SIGKILL");
      await gone;
    }),
  );
}

/** The bundled Stockfish alone (not the app's) at `threads` threads and a 1 MB table: its threads and memory. */
async function stockfishAlone(threads: number): Promise<Measured> {
  const child = spawn(ENGINE, [], { cwd: dirname(ENGINE), stdio: ["pipe", "pipe", "ignore"] });
  alone.add(child);
  let output = "";
  let failed: Error | undefined;
  child.on("error", (err) => {
    failed = err;
  });
  child.stdin?.on("error", () => {}); // an engine that has ended: reported as one that never answered
  child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
    output += chunk;
  });
  const answer = async (word: string) => {
    const deadline = Date.now() + 30_000;
    while (!new RegExp(`^${word}$`, "m").test(output)) {
      if (failed) throw new Error(`Stockfish alone (${ENGINE}) could not start: ${failed.message}`);
      if (child.exitCode !== null || child.signalCode !== null || Date.now() > deadline)
        throw new Error(`Stockfish alone never said ${word}: ${output}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  try {
    child.stdin?.write("uci\n");
    await answer("uciok");
    child.stdin?.write(`setoption name Threads value ${threads}\n`);
    child.stdin?.write(`setoption name Hash value ${ALONE_HASH_MB}\nisready\n`);
    await answer("readyok");
    return measure(child.pid as number);
  } finally {
    await stopAlone();
  }
}

/**
 * Checks the app's engine `pid` has the threads and memory `sizes` and runs below the app
 * (see above). `what` names it in the failures.
 */
async function expectEngine(pid: number, app: number, sizes: Sizes, what: string): Promise<void> {
  const reference = await stockfishAlone(sizes.threads);
  expect(
    reference.threads,
    `Stockfish alone at Threads ${sizes.threads}: its own threads are not ${OWN_THREADS} (measure them again)`,
  ).toBe(sizes.threads + OWN_THREADS);

  const seen = measure(pid);
  const wanted = reference.rssAnonMb - ALONE_HASH_MB + sizes.hashMb;
  const margin = marginMb(sizes.threads);
  const shown =
    `${what}: ${seen.threads} threads, RssAnon ${seen.rssAnonMb.toFixed(1)} MB; expected ` +
    `${sizes.threads} search threads + ${OWN_THREADS}, Hash ${sizes.hashMb} MB: RssAnon ` +
    `${wanted.toFixed(1)} ± ${margin} MB (Stockfish alone at ${sizes.threads} threads and a ` +
    `${ALONE_HASH_MB} MB table: ${reference.rssAnonMb.toFixed(1)} MB)`;
  console.warn(`[engine sizes] ${shown}`);
  expect(seen.threads, shown).toBe(sizes.threads + OWN_THREADS);
  expect(seen.rssAnonMb, shown).toBeGreaterThanOrEqual(sizes.hashMb);
  expect(seen.rssAnonMb, shown).toBeGreaterThanOrEqual(wanted - margin);
  expect(seen.rssAnonMb, shown).toBeLessThanOrEqual(wanted + margin);

  const appNice = niceOf(`/proc/${app}/stat`);
  const nice = Math.max(ENGINE_NICE, appNice);
  const nices = threadNices(pid);
  console.warn(
    `[engine sizes] ${what}: the app at nice ${appNice}, the engine's threads at ${nices.join(" ")}`,
  );
  expect(nices, `${what}: every thread at nice ${nice} (the app runs at ${appNice})`).toEqual(
    nices.map(() => nice),
  );
}

/** Waits until the app runs exactly one engine besides `before`, and gives it. */
async function newEngine(app: App, pid: number, before: number[], what: string): Promise<number> {
  let started: number[] = [];
  await app.waitUntil(
    async () => {
      started = enginesOf(pid).filter((engine) => !before.includes(engine));
      return started.length > 0;
    },
    { timeout: 10_000, timeoutMsg: `no engine was started for ${what}` },
  );
  expect(started, `the engines started for ${what}`).toHaveLength(1);
  return started[0] as number;
}

/** Starts a game against the computer at `level` (1 or 8), playing White. */
async function startComputerGame(app: App, level: 1 | 8): Promise<void> {
  await clickButton(app, "Play the computer");
  const dialog = await app.$('[role="dialog"]');
  await dialog.waitForDisplayed();
  // It slides in: a click sent meanwhile lands beside the control it was meant for.
  await waitUntilStill(app, dialog, "the new game dialog");
  await (await dialog.$('//label[normalize-space(.)="White"]')).click();
  // The slider's thumb dragged past its end (keys pressed on it can do nothing in WebKitGTK:
  // app.test.ts, startComputerGame).
  const thumb = await dialog.$('[role="slider"]');
  const [at, size, edge, width] = [
    await thumb.getLocation(),
    await thumb.getSize(),
    await dialog.getLocation(),
    (await dialog.getSize()).width,
  ];
  const to = level === 1 ? edge.x + 4 : edge.x + width - 4;
  await thumb.dragAndDrop({ x: Math.round(to - (at.x + size.width / 2)), y: 0 });
  await app.waitUntil(
    async () => (await text(app, '[data-testid="level-description"]')).startsWith(`${level} ·`),
    { timeout: 5_000, timeoutMsg: `level ${level} was not chosen` },
  );
  await clickButton(app, "Start game");
  // It fades out over the board: wait until it has gone.
  await app.waitUntil(async () => !(await app.$('[role="dialog"]').isExisting()), {
    timeout: 5_000,
    timeoutMsg: "the new game dialog did not close",
  });
}

let app: App | undefined;

describe.runIf(process.platform === "linux")("the engines' threads, memory and priority", () => {
  beforeEach(async () => {
    app = await launchApp(); // a new app on a new, empty data folder
  });

  afterEach(async () => {
    await stopAlone();
    await closeApp(app);
    app = undefined;
  });

  it("Analysis: the analysis engine has analysis's threads and memory, at nice 10", async () => {
    const a = app as App;
    const pid = appPid();
    const before = enginesOf(pid);
    await (await a.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Analysis"]')).click();
    await (await a.$('//h4[normalize-space(.)="Analysis"]')).waitForDisplayed();
    await clickButton(a, "New board");
    await playMove(a, "e2", "e4", treeMoves);
    const line = await a.$('(//*[@data-testid="engine-line"])[1]');
    await line.waitForDisplayed({ timeout: 20_000, timeoutMsg: "no engine line from the real Stockfish" });
    const engine = await newEngine(a, pid, before, "Analysis");
    await expectEngine(engine, pid, analysisSizes(), "the analysis engine");
    if (process.env.E2E_APP_SHOTS)
      await a.saveScreenshot(join(process.env.E2E_APP_SHOTS, "engine-sizes-analysis.png"));
  });

  it("Learn: the Theoretical draws judge has 1 thread and 64 MB, at nice 10", async () => {
    const a = app as App;
    const pid = appPid();
    const before = enginesOf(pid);
    await (await a.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Learn"]')).click();
    const section = await a.$('//nav[@aria-label="Main"]//a[normalize-space(.)="Theoretical draws"]');
    await section.waitForClickable({ timeout: 10_000 });
    await section.click();
    const lesson = await a.$('//button[@aria-label="Queen against a pawn on the seventh"]');
    await lesson.waitForClickable({ timeout: 10_000 });
    await lesson.click();
    const step = await a.$('//ol[@aria-label="Steps"]//button[@aria-label="Step 2"]');
    await step.waitForClickable({ timeout: 10_000 });
    await step.click();
    await a.waitUntil(async () => (await text(a, '[data-testid="draws-counter"]')) === "Step 2 / 5", {
      timeout: 5_000,
      timeoutMsg: "the question did not open",
    });
    // A move tried on the question is judged by the Learn engine (app.test.ts checks the verdict).
    await playMove(a, "h1", "e1");
    await a.waitUntil(async () => (await text(a, '[data-testid="draws-try-mark"]')).startsWith("Qe1+:"), {
      timeout: 30_000,
      timeoutMsg: "the Learn engine did not judge 1.Qe1+",
    });
    const engine = await newEngine(a, pid, before, "Theoretical draws");
    await expectEngine(engine, pid, LEARN, "the Learn engine");
  });

  it("the computer opponent: levels 1–7 2 threads and 64 MB, level 8 its own sizes, at nice 10", async () => {
    const a = app as App;
    const pid = appPid();
    // The Play page's engine starts with the app; it gets its sizes when the computer first thinks.
    const started = enginesOf(pid);
    expect(started, "the engines running when the app has started").toHaveLength(1);
    const engine = started[0] as number;

    await startComputerGame(a, 1);
    await playMove(a, "e2", "e4");
    await a.waitUntil(async () => (await moves(a)).length >= 2, {
      timeout: 20_000,
      timeoutMsg: "the computer did not answer at level 1",
    });
    await expectEngine(engine, pid, opponentSizes(), "the computer at level 1");

    // A new game at level 8 gives the same engine Maximum's sizes.
    await clickButton(a, "New game");
    await startComputerGame(a, 8);
    await playMove(a, "e2", "e4");
    await a.waitUntil(async () => (await moves(a)).length >= 2, {
      timeout: 20_000,
      timeoutMsg: "the computer did not answer at level 8",
    });
    const running = enginesOf(pid);
    expect(running, "the Play page's engine is still the one the app started with").toContain(engine);
    for (const other of running.filter((p) => p !== engine))
      console.warn(`[engine sizes] another engine runs beside the game: ${JSON.stringify(measure(other))}`);
    await expectEngine(engine, pid, maximumSizes(), "the computer at level 8 (Maximum)");
  });
});
