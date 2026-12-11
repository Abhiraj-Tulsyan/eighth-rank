/**
 * The move and game-over sounds as they really leave the app (Linux with
 * PipeWire only).
 *
 * WebKitGTK once started each Web Audio sound 6–20 ms late *by cutting its
 * beginning off*: the click's loudest part is in its first milliseconds, so
 * moves sounded weak and dull, each by a different amount; the game-over
 * sound (two taps of about 10 ms) would lose its first tap altogether. These
 * tests send the app's sound to a silent virtual speaker, record it, and check
 * that every sound arrives whole, its first milliseconds as loud as the rest.
 *
 * Runs only inside the private, silent PipeWire of scripts/virtual-audio.mjs
 * (`pnpm virtual-audio pnpm e2e:app`), never against the computer's own sound
 * server: adding and removing a speaker there made the real speakers thump
 * while the tests ran. Skipped otherwise, and where `pw-cli` and `pw-record`
 * are missing.
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type App, clickButton, closeApp, launchApp, moves, playMove } from "./driver";

const has = (cmd: string) => spawnSync("which", [cmd]).status === 0;
const soundServer = () => spawnSync("pw-cli", ["info", "0"], { timeout: 5_000 }).status === 0;
const canRecord =
  process.platform === "linux" &&
  !!process.env.EIGHTH_RANK_VIRTUAL_AUDIO && // the private PipeWire, never the computer's own
  has("pw-cli") &&
  has("pw-record") &&
  soundServer();

const SINK = `eighth-rank-test-${process.pid}`;
const dir = mkdtempSync(join(tmpdir(), "eighth-rank-sound-"));
let recording = "";

/** Mono samples (-1…1) of a 16-bit PCM WAV file. */
function samples(file: string): { data: Float64Array; rate: number } {
  const bytes = readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  let at = 12;
  while (bytes.toString("ascii", at, at + 4) !== "data") at += 8 + view.getUint32(at + 4, true);
  // pw-record leaves the size open while it records; read to the end of the file.
  const end = Math.min(bytes.length, at + 8 + (view.getUint32(at + 4, true) || bytes.length));
  const frames = Math.floor((end - at - 8) / (2 * channels));
  const data = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += view.getInt16(at + 8 + (f * channels + c) * 2, true);
    data[f] = sum / channels / 32768;
  }
  return { data, rate };
}

function correlation(a: Float64Array, b: Float64Array): number {
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    ab += (a[i] ?? 0) * (b[i] ?? 0);
    aa += (a[i] ?? 0) ** 2;
    bb += (b[i] ?? 0) ** 2;
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0;
}

const rms = (x: Float64Array) => Math.sqrt(x.reduce((sum, v) => sum + v * v, 0) / (x.length || 1));

/**
 * For each sound in `rec`: its level in the file's 4th to 10th millisecond
 * (where the click is loudest), relative to its level later on. 1 means the
 * beginning arrived whole; 0 means it was cut off. Each click is lined up with
 * the file by its tail (20–50 ms), which is never cut.
 */
function startLevels(rec: Float64Array, file: Float64Array, rate: number): number[] {
  const at = (ms: number) => Math.round((ms * rate) / 1000);
  const tail = file.subarray(at(20), at(50));
  const out: number[] = [];
  let quiet = 0;
  for (let i = 0; i < rec.length; i++) {
    const loud = Math.abs(rec[i] ?? 0) > 0.003;
    if (loud && quiet > at(150)) {
      let best = { c: -1, start: i };
      for (let d = -at(30); d <= at(30); d++) {
        const c = correlation(rec.subarray(i + d, i + d + tail.length), tail);
        if (c > best.c) best = { c, start: i + d - at(20) };
      }
      const level = (from: number, to: number) =>
        rms(rec.subarray(best.start + at(from), best.start + at(to))) / rms(file.subarray(at(from), at(to)));
      out.push(Math.round((level(4, 10) / level(20, 50)) * 100) / 100);
      i += at(120);
      quiet = 0;
      continue;
    }
    quiet = loud ? 0 : quiet + 1;
  }
  return out;
}

/**
 * Where `file` plays in `rec`: near each sound that begins after a quiet
 * stretch, the offset where the two match best, kept when they match closely
 * (normalised correlation of at least `min` over the whole file). A sound with
 * a part missing matches less and is not found.
 */
function findSound(rec: Float64Array, file: Float64Array, rate: number, min = 0.85): number[] {
  const at = (ms: number) => Math.round((ms * rate) / 1000);
  const found: number[] = [];
  let quiet = 0;
  for (let i = 0; i < rec.length; i++) {
    const loud = Math.abs(rec[i] ?? 0) > 0.003;
    if (loud && quiet > at(150)) {
      let best = { c: -1, start: i };
      for (let d = -at(30); d <= at(30); d++) {
        const c = correlation(rec.subarray(i + d, i + d + file.length), file);
        if (c > best.c) best = { c, start: i + d };
      }
      if (best.c >= min) {
        found.push(best.start);
        i = best.start + file.length;
      }
      quiet = 0;
      continue;
    }
    quiet = loud ? 0 : quiet + 1;
  }
  return found;
}

/**
 * How loud the part of a recorded sound between `head` ms is, against the
 * part between `body` ms, compared with the file: 1 when the recording keeps
 * the file's balance, 0 when the head was cut off.
 */
function headLevel(
  rec: Float64Array,
  start: number,
  file: Float64Array,
  rate: number,
  head: [number, number],
  body: [number, number],
): number {
  const at = (ms: number) => Math.round((ms * rate) / 1000);
  const part = (x: Float64Array, from: number, [a, b]: [number, number]) =>
    rms(x.subarray(from + at(a), from + at(b)));
  const ratio = (x: Float64Array, from: number) => part(x, from, head) / part(x, from, body);
  return Math.round((ratio(rec, start) / ratio(file, 0)) * 100) / 100;
}

let app: App;
let recorder: ChildProcess | undefined;

/** Stops the recorder, if it still runs, and waits until it has exited. */
async function stopRecorder(signal: NodeJS.Signals): Promise<void> {
  const r = recorder;
  recorder = undefined;
  if (!r || r.exitCode !== null || r.signalCode !== null) return;
  const exited = new Promise((resolve) => r.once("exit", resolve));
  r.kill(signal);
  await exited;
}

/**
 * The PipeWire ids of this test's silent speakers. `pw-cli create-node` prints
 * the id of its own proxy, not the node's global id, so destroying that id
 * left one speaker behind per run (they pile up in the system's sound
 * settings); look the node up by name instead. `pw-cli ls Node` lists each
 * node as "id N, type …" with its properties below; pw-dump was used before,
 * but while a node is being removed it prints the change after the dump, which
 * is then no longer one JSON document.
 */
function testSinkIds(name: string): string[] {
  const ids: string[] = [];
  let id = "";
  for (const line of execFileSync("pw-cli", ["ls", "Node"]).toString().split("\n")) {
    const node = /^\s*id (\d+), type /.exec(line);
    if (node?.[1]) id = node[1];
    else if (line.trim() === `node.name = "${name}"`) ids.push(id);
  }
  return ids;
}

/** Removes this test's silent speakers and waits until PipeWire no longer lists them. */
async function removeTestSinks(): Promise<void> {
  for (const id of testSinkIds(SINK)) spawnSync("pw-cli", ["destroy", id]);
  for (let i = 0; i < 20 && testSinkIds(SINK).length > 0; i++) await new Promise((r) => setTimeout(r, 100));
}

describe.skipIf(!canRecord)("the sounds, recorded from the real app", () => {
  beforeEach(async () => {
    recording = join(mkdtempSync(join(dir, "run-")), "out.wav");
    execFileSync("pw-cli", [
      "create-node",
      "adapter",
      `{ factory.name=support.null-audio-sink node.name=${SINK} media.class=Audio/Sink audio.position=[FL FR] object.linger=true }`,
    ]);
    process.env.PULSE_SINK = SINK; // the app's sound goes to the silent speaker
    app = await launchApp();
    recorder = spawn("pw-record", [
      "-P",
      "{ stream.capture.sink=true }",
      "--target",
      SINK,
      "--rate",
      "44100",
      "--channels",
      "2",
      "--format",
      "s16",
      recording,
    ]);
    await new Promise((r) => setTimeout(r, 1000));
  });

  afterEach(async () => {
    await stopRecorder("SIGTERM"); // let go of the speaker before removing it
    await closeApp(app);
    await removeTestSinks();
    expect(testSinkIds(SINK)).toEqual([]); // nothing left behind
  });

  /** Stops recording and reads what was recorded. */
  async function recorded(): Promise<{ data: Float64Array; rate: number }> {
    await stopRecorder("SIGINT"); // SIGINT: pw-record finishes the file
    return samples(recording);
  }

  it("every click starts at its beginning (nothing cut off)", async () => {
    await (await app.$('//nav[@aria-label="App"]//a[normalize-space(.)="Settings"]')).click();
    // Uneven gaps, like moves in a game.
    for (const gap of [400, 2500, 700, 1500, 300, 3000, 900, 2000, 600, 1200]) {
      await clickButton(app, "Play the move sound");
      await new Promise((r) => setTimeout(r, gap));
    }
    const rec = await recorded();
    const file = samples(join(process.cwd(), "src/assets/sounds/move.wav"));
    expect(rec.rate).toBe(file.rate);
    const starts = startLevels(rec.data, file.data, rec.rate);
    expect(starts).toHaveLength(10);
    for (const level of starts) expect(level).toBeGreaterThan(0.9);
  }, 120_000);

  it("the game-over sound after resigning arrives whole: both taps, the first as loud as in the file", async () => {
    // Five real games against Stockfish, each resigned after an uneven pause
    // (the sound comes after silence, where WebKitGTK used to cut).
    const pauses = [400, 2500, 700, 1500, 3000];
    for (const [n, pause] of pauses.entries()) {
      if (n === 0) {
        await clickButton(app, "Play the computer");
        const dialog = await app.$('[role="dialog"]');
        await dialog.waitForDisplayed();
        await (await dialog.$('//label[normalize-space(.)="White"]')).click();
        await (await dialog.$('[role="slider"]')).click();
        await app.keys("Home"); // level 1: fast
        await clickButton(app, "Start game");
      } else {
        // The game-over card's (the panel has one too).
        const again = await (await app.$('[data-testid="game-over"]')).$(
          './/button[normalize-space(.)="Play again"]',
        );
        await again.waitForClickable({ timeout: 10_000 });
        await again.click();
      }
      await app.waitUntil(async () => (await moves(app)).length === 0, { timeout: 10_000 });
      // The game-over card is gone and the board is still before the first click.
      await (await app.$('[data-testid="game-over"]')).waitForExist({ reverse: true, timeout: 10_000 });
      await app.pause(300);
      await playMove(app, "e2", "e4");
      await app.waitUntil(async () => (await moves(app)).length === 2, {
        timeout: 20_000,
        timeoutMsg: "the computer did not answer",
      });
      await new Promise((r) => setTimeout(r, pause));
      await clickButton(app, "Resign");
      await new Promise((r) => setTimeout(r, 800));
    }
    const rec = await recorded();
    const file = samples(join(process.cwd(), "src/assets/sounds/game_over.wav"));
    expect(rec.rate).toBe(file.rate);
    const found = findSound(rec.data, file.data, rec.rate);
    expect(found).toHaveLength(pauses.length); // each resignation, once, and nothing missing
    // The first tap (0–15 ms) as loud, against the second (125–145 ms), as in the file.
    for (const start of found) {
      expect(headLevel(rec.data, start, file.data, rec.rate, [0, 15], [125, 145])).toBeGreaterThan(0.9);
    }
  }, 240_000);
});
