/**
 * The move sound as it really leaves the app (Linux with PipeWire only).
 *
 * WebKitGTK once started each Web Audio sound 6–20 ms late *by cutting its
 * beginning off*: the click's loudest part is in its first milliseconds, so
 * moves sounded weak and dull, each by a different amount. This test sends the
 * app's sound to a silent virtual speaker, records it, and checks that every
 * click arrives whole, its first milliseconds as loud as the rest.
 *
 * Needs `pw-cli` and `pw-record` and a running PipeWire; skipped where there
 * is none (CI installs the tools for the Rust voice tests, but runs no sound
 * server outside them).
 */
import { type ChildProcess, execFileSync, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type App, clickButton, closeApp, launchApp } from "./driver";

const has = (cmd: string) => spawnSync("which", [cmd]).status === 0;
const soundServer = () => spawnSync("pw-cli", ["info", "0"], { timeout: 5_000 }).status === 0;
const canRecord =
  process.platform === "linux" && has("pw-cli") && has("pw-record") && has("pw-dump") && soundServer();

const SINK = `eighth-rank-test-${process.pid}`;
const dir = mkdtempSync(join(tmpdir(), "eighth-rank-sound-"));
const recording = join(dir, "out.wav");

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

let app: App;
let recorder: ChildProcess | undefined;

/**
 * The PipeWire ids of this test's silent speakers. `pw-cli create-node` prints
 * the id of its own proxy, not the node's global id, so destroying that id
 * left one speaker behind per run (they pile up in the system's sound
 * settings); look the node up by name instead.
 */
function testSinkIds(name: string): string[] {
  const dump = JSON.parse(execFileSync("pw-dump").toString()) as {
    id: number;
    info?: { props?: Record<string, unknown> };
  }[];
  return dump.filter((o) => o.info?.props?.["node.name"] === name).map((o) => String(o.id));
}

describe.skipIf(!canRecord)("the move sound, recorded from the real app", () => {
  beforeAll(async () => {
    execFileSync("pw-cli", [
      "create-node",
      "adapter",
      `{ factory.name=support.null-audio-sink node.name=${SINK} media.class=Audio/Sink audio.position=[FL FR] object.linger=true }`,
    ]);
    process.env.PULSE_SINK = SINK; // the app's sound goes to the silent speaker
    app = await launchApp();
    await (await app.$('//nav[@aria-label="App"]//a[normalize-space(.)="Settings"]')).click();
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

  afterAll(async () => {
    recorder?.kill();
    await closeApp(app);
    for (const id of testSinkIds(SINK)) spawnSync("pw-cli", ["destroy", id]);
    expect(testSinkIds(SINK)).toEqual([]); // nothing left behind
  });

  it("every click starts at its beginning (nothing cut off)", async () => {
    // Uneven gaps, like moves in a game.
    for (const gap of [400, 2500, 700, 1500, 300, 3000, 900, 2000, 600, 1200]) {
      await clickButton(app, "Play the move sound");
      await new Promise((r) => setTimeout(r, gap));
    }
    recorder?.kill("SIGINT");
    await new Promise((r) => setTimeout(r, 500));
    const rec = samples(recording);
    const file = samples(join(process.cwd(), "src/assets/sounds/move.wav"));
    expect(rec.rate).toBe(file.rate);
    const starts = startLevels(rec.data, file.data, rec.rate);
    expect(starts).toHaveLength(10);
    for (const level of starts) expect(level).toBeGreaterThan(0.9);
  }, 120_000);
});
