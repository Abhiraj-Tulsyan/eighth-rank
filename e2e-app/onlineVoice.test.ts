/**
 * Voice calls between two real apps on one computer (docs/voice-channel-plan.md,
 * "Tests"): the relay in `wrangler dev --local` with made-up voice settings,
 * a local stand-in for Cloudflare's Realtime SFU (`fake-realtime`, which only
 * ever sees the apps' encrypted audio), and two apps of the `online-test`
 * build talking through it with their real `talk` channels, microphone and
 * speaker.
 *
 * The sound is the private, silent PipeWire of scripts/virtual-audio.mjs
 * (`pnpm virtual-audio pnpm e2e:online`): never the computer's own devices.
 * Both apps hear the same test microphone (a 1 kHz tone played into its feed)
 * and play into the same test speaker (recorded from its monitor), so each
 * direction is proven by muting the other side: with B muted, a tone in the
 * speaker can only be A's voice played by B, and the other way round.
 * Without the virtual devices only the call's screens are checked.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFakeRealtime, startFakeRealtime } from "../scripts/online/fake-realtime.mjs";
import {
  clickTestId,
  exists,
  type Online,
  startGame,
  startOnline,
  waitForTestId,
  waitForText,
} from "./online";

const ONLINE = process.env.E2E_APP_ONLINE === "1";
const has = (cmd: string) => spawnSync("which", [cmd]).status === 0;
const canRecord =
  process.platform === "linux" &&
  !!process.env.EIGHTH_RANK_VIRTUAL_AUDIO && // the private PipeWire, never the computer's own
  has("pw-record") &&
  has("pw-play");
const SPEAKER = "eighth-rank-test-speaker";
const MIC_FEED = "eighth-rank-test-mic-feed";
const dir = mkdtempSync(join(tmpdir(), "eighth-rank-voice-"));

let online: Online | undefined;
let fake: Awaited<ReturnType<typeof startFakeRealtime>> | undefined;
const children: ReturnType<typeof spawn>[] = [];

afterEach(async () => {
  for (const child of children.splice(0)) {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((r) => child.once("exit", r));
      child.kill("SIGINT");
      await exited;
    }
  }
  const running = online;
  online = undefined;
  try {
    await running?.stop();
  } finally {
    await fake?.stop();
    fake = undefined;
  }
}, 120_000);

/** A 16-bit mono WAV of a sine. */
function toneWav(file: string, hz: number, seconds: number, rate = 48_000): void {
  const n = rate * seconds;
  const bytes = Buffer.alloc(44 + n * 2);
  bytes.write("RIFF", 0, "ascii");
  bytes.writeUInt32LE(36 + n * 2, 4);
  bytes.write("WAVEfmt ", 8, "ascii");
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write("data", 36, "ascii");
  bytes.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++)
    bytes.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * i) / rate) * 0.3 * 32767), 44 + i * 2);
  writeFileSync(file, bytes);
}

/** Mono samples (-1…1) of a 16-bit PCM WAV that pw-record wrote. */
function samples(file: string): { data: Float64Array; rate: number } {
  const bytes = readFileSync(file);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const channels = view.getUint16(22, true);
  const rate = view.getUint32(24, true);
  let at = 12;
  while (bytes.toString("ascii", at, at + 4) !== "data") at += 8 + view.getUint32(at + 4, true);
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

/** How much of `hz` is in `x`: the Goertzel power, per sample (a full-scale sine gives about 0.25). */
function toneLevel(x: Float64Array, rate: number, hz: number): number {
  const coeff = 2 * Math.cos((2 * Math.PI * hz) / rate);
  let s1 = 0;
  let s2 = 0;
  for (const v of x) {
    const s0 = v + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return (s1 * s1 + s2 * s2 - coeff * s1 * s2) / (x.length * x.length);
}

/** Records the test speaker for `ms` and says how much 1 kHz it held (the last second). */
async function speakerTone(ms: number): Promise<number> {
  const file = join(mkdtempSync(join(dir, "rec-")), "out.wav");
  const recorder = spawn("pw-record", [
    "-P",
    "{ stream.capture.sink=true }",
    "--target",
    SPEAKER,
    "--rate",
    "48000",
    "--channels",
    "1",
    "--format",
    "s16",
    file,
  ]);
  await new Promise((r) => setTimeout(r, ms));
  const exited = new Promise((r) => recorder.once("exit", r));
  recorder.kill("SIGINT");
  await exited;
  const { data, rate } = samples(file);
  return toneLevel(data.subarray(Math.max(0, data.length - rate)), rate, 1_000);
}

/** Both apps in a game, A calls, B accepts: both in the call. Screenshots go to `shots`. */
async function callBetween(o: Online, shots: string): Promise<void> {
  await startGame(o);
  await waitForTestId(o.A.app, "online-call-talk", 30_000);
  await clickTestId(o.A.app, "online-call-talk");
  await waitForTestId(o.B.app, "online-call-ringing", 30_000);
  await o.B.app.saveScreenshot(join(shots, "b-ringing.png"));
  await clickTestId(o.B.app, "online-call-accept");
  await Promise.all([
    waitForTestId(o.A.app, "online-call-on", 30_000),
    waitForTestId(o.B.app, "online-call-on", 30_000),
  ]);
}

describe.runIf(ONLINE)("voice calls between two real apps", () => {
  it("without voice settings the relay says no: Talk shows, and pressing it says so", async () => {
    online = await startOnline();
    await startGame(online);
    await waitForTestId(online.A.app, "online-call-talk", 30_000);
    await clickTestId(online.A.app, "online-call-talk");
    await waitForText(online.A.app, "online-call-notice", /Voice is not available right now\./, 30_000);
    // The friend was never asked.
    expect(await exists(online.B.app, "online-call-ringing")).toBe(false);
  }, 180_000);

  it("a call through a local stand-in for Cloudflare: Talk, Accept, Mute, Hang up", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const shots = mkdtempSync(join(dir, "shots-"));
    await callBetween(online, shots);
    await online.A.app.saveScreenshot(join(shots, "a-in-call.png"));
    await online.B.app.saveScreenshot(join(shots, "b-in-call.png"));
    console.warn(`[real-app] voice call screenshots: ${shots}`);

    if (canRecord) {
      const tone = join(dir, "tone.wav");
      toneWav(tone, 1_000, 60);
      const player = spawn("pw-play", ["--target", MIC_FEED, tone]);
      children.push(player);
      await new Promise((r) => setTimeout(r, 1_500));
      // A → B: B muted, so only B plays (A's voice).
      await clickTestId(online.B.app, "online-call-mute");
      const aToB = await speakerTone(3_000);
      // B → A: A muted, B speaking.
      await clickTestId(online.B.app, "online-call-mute");
      await clickTestId(online.A.app, "online-call-mute");
      const bToA = await speakerTone(3_000);
      // Both muted: nothing.
      await clickTestId(online.B.app, "online-call-mute");
      const muted = await speakerTone(3_000);
      console.warn(`[real-app] 1 kHz in the speaker: A to B ${aToB}, B to A ${bToA}, both muted ${muted}`);
      expect(aToB, "A's voice reached B's speaker").toBeGreaterThan(20 * muted + 1e-6);
      expect(bToA, "B's voice reached A's speaker").toBeGreaterThan(20 * muted + 1e-6);
    }

    await clickTestId(online.A.app, "online-call-hang-up");
    for (const app of [online.A.app, online.B.app])
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
    if (canRecord) {
      // After the hang-up the speaker is silent although the microphone still hears the tone.
      expect(await speakerTone(2_000)).toBeLessThan(1e-4);
    }
  }, 300_000);
});
