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
 *
 * Also: voice lost for a few seconds (the stand-in's UDP blocked) comes back
 * by itself on new sessions; a microphone chosen during a call is used at
 * once (the second virtual microphone, named through the private
 * PulseAudio server); and an app on a computer with no sound device says
 * "No microphone found." while the game goes on.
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
  openChat,
  playLine,
  sayInChat,
  startGame,
  startOnline,
  visibleText,
  waitForChat,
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
/** The second virtual microphone's feed and the name the app lists it by (scripts/virtual-audio.mjs). */
const MIC2_FEED = "eighth-rank-test-mic2-feed";
const MIC2_NAME = "8th Rank test microphone 2";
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

/** Plays a 1 kHz tone into a virtual microphone's feed for a minute (stopped after the test). */
function playTone(feed: string): void {
  const tone = join(dir, "tone.wav");
  toneWav(tone, 1_000, 60);
  children.push(spawn("pw-play", ["--target", feed, tone]));
}

/**
 * How much 1 kHz the speaker held in the last second, in 20 ms pieces:
 * `level` is their mean Goertzel power (the tone as the test plays it comes
 * out at about 1e-3, silence at about 1e-13), `share` how many of the fifty
 * held it (within 20 dB of that). In pieces, because a busy computer drops
 * or conceals a frame now and then, and each is a jump in the tone's phase:
 * one Goertzel over the whole second lost nearly all of the tone to those
 * jumps (CI: 9.4e-7 for a second whose tone was there in 38 pieces of 50,
 * at 5e-4).
 */
interface Heard {
  level: number;
  share: number;
}

function heardTone(x: Float64Array, rate: number): Heard {
  const piece = Math.round(rate / 50);
  let sum = 0;
  let withTone = 0;
  let pieces = 0;
  for (let at = 0; at + piece <= x.length; at += piece) {
    const p = toneLevel(x.subarray(at, at + piece), rate, 1_000);
    sum += p;
    pieces += 1;
    if (p > 1e-5) withTone += 1;
  }
  return pieces === 0 ? { level: 0, share: 0 } : { level: sum / pieces, share: withTone / pieces };
}

const said = (h: Heard) => `${h.level.toExponential(2)} (tone in ${Math.round(h.share * 100)}%)`;

/** Has `h` the friend's tone: well above `quiet`, in at least a quarter of the second. */
function expectHeard(h: Heard, quiet: Heard, what: string): void {
  expect(h.level, what).toBeGreaterThan(20 * quiet.level + 1e-6);
  expect(h.share, `${what}: in at least a quarter of the last second`).toBeGreaterThanOrEqual(0.25);
}

/** Records the test speaker for `ms` and says how much 1 kHz it held (the last second). */
async function speakerTone(ms: number): Promise<Heard> {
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
  return heardTone(data.subarray(Math.max(0, data.length - rate)), rate);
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
      console.warn(
        `[real-app] 1 kHz in the speaker: A to B ${said(aToB)}, B to A ${said(bToA)}, both muted ${said(muted)}`,
      );
      expectHeard(aToB, muted, "A's voice reached B's speaker");
      expectHeard(bToA, muted, "B's voice reached A's speaker");
    }

    await clickTestId(online.A.app, "online-call-hang-up");
    for (const app of [online.A.app, online.B.app])
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
    if (canRecord) {
      // After the hang-up the speaker is silent although the microphone still hears the tone.
      expect((await speakerTone(2_000)).level).toBeLessThan(1e-4);
    }
  }, 300_000);

  it("chat and a call at the same time, each with its own invitation: ending one never ends the other", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const { A, B } = online;
    // Screenshots of each state of the panel (E2E_APP_CHAT_SHOTS keeps them where you want them).
    const shots = process.env.E2E_APP_CHAT_SHOTS || mkdtempSync(join(dir, "chat-shots-"));
    await startGame(online);
    await waitForTestId(A.app, "online-call-talk", 30_000);
    await waitForTestId(A.app, "online-chat-invite", 30_000);
    await A.app.saveScreenshot(join(shots, "1-idle.png"));
    // A invites to both; B sees both invitations, each with Accept and Decline.
    await clickTestId(A.app, "online-chat-invite");
    await clickTestId(A.app, "online-call-talk");
    await waitForTestId(B.app, "online-chat-invited", 30_000);
    await waitForTestId(B.app, "online-call-ringing", 30_000);
    await waitForText(A.app, "online-chat-waiting", "Waiting for your friend…");
    await waitForText(A.app, "online-call-calling", "Calling your friend…");
    await A.app.saveScreenshot(join(shots, "2-invited-waiting.png"));
    await B.app.saveScreenshot(join(shots, "3-friend-invited.png"));
    await clickTestId(B.app, "online-chat-accept");
    await clickTestId(B.app, "online-call-accept");
    await Promise.all(
      [A.app, B.app].flatMap((app) => [
        waitForTestId(app, "online-call-on", 30_000),
        waitForTestId(app, "online-chat-input", 30_000),
      ]),
    );
    await sayInChat(A.app, "can you hear me?");
    await waitForChat(B.app, ["Friend: can you hear me?"]);
    await sayInChat(B.app, "yes, loud and clear");
    await waitForChat(A.app, ["You: can you hear me?", "Friend: yes, loud and clear"]);
    await A.app.saveScreenshot(join(shots, "4-chat-and-call.png"));
    // Mute keeps the row as it was (checked in the browser tests); here, its picture.
    await clickTestId(A.app, "online-call-mute");
    await waitForText(A.app, "online-call-mute", "Unmute");
    await A.app.saveScreenshot(join(shots, "5-muted.png"));
    console.warn(`[real-app] chat and talk screenshots: ${shots}`);
    // B ends the chat: both told; the call goes on.
    await clickTestId(B.app, "online-chat-end");
    await waitForText(A.app, "online-chat-notice", "Chat ended.", 30_000);
    for (const app of [A.app, B.app]) expect(await exists(app, "online-call-on")).toBe(true);
    // Chat again, then hang up: the chat goes on.
    await openChat(A.app, B.app);
    await clickTestId(A.app, "online-call-hang-up");
    for (const app of [A.app, B.app]) {
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
      expect(await exists(app, "online-chat-input")).toBe(true);
    }
    await new Promise((done) => setTimeout(done, 1_100));
    await sayInChat(B.app, "still here after the call");
    await waitForChat(A.app, [
      "You: can you hear me?",
      "Friend: yes, loud and clear",
      "Friend: still here after the call",
    ]);
  }, 300_000);

  it("voice blocked for a few seconds comes back by itself: Reconnecting voice…, then the call again, heard both ways", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const shots = mkdtempSync(join(dir, "shots-"));
    await callBetween(online, shots);
    const newSessions = async () =>
      (await fake?.stats())?.requests.filter((r) => r === "POST sessions/new").length ?? 0;
    expect(await newSessions()).toBe(2);
    // The SFU's UDP is blocked both ways (a Wi-Fi drop, a sleep).
    await fake.blackhole(true);
    await Promise.all([
      waitForTestId(online.A.app, "online-call-reconnecting", 30_000),
      waitForTestId(online.B.app, "online-call-reconnecting", 30_000),
    ]);
    await online.A.app.saveScreenshot(join(shots, "a-reconnecting.png"));
    console.warn(`[real-app] reconnecting screenshots: ${shots}`);
    // Nobody is asked to accept again.
    expect(await exists(online.B.app, "online-call-accept")).toBe(false);
    await new Promise((r) => setTimeout(r, 3_000));
    await fake.blackhole(false);
    await Promise.all([
      waitForTestId(online.A.app, "online-call-on", 40_000),
      waitForTestId(online.B.app, "online-call-on", 40_000),
    ]);
    // New sessions replaced the lost ones (voice-replace through the relay).
    expect(await newSessions()).toBeGreaterThan(2);
    // The game is untouched.
    await playLine(online, [["e2", "e4"]]);
    if (canRecord) {
      playTone(MIC_FEED);
      await new Promise((r) => setTimeout(r, 1_500));
      await clickTestId(online.B.app, "online-call-mute");
      const aToB = await speakerTone(3_000);
      await clickTestId(online.B.app, "online-call-mute");
      await clickTestId(online.A.app, "online-call-mute");
      const bToA = await speakerTone(3_000);
      await clickTestId(online.B.app, "online-call-mute");
      const muted = await speakerTone(3_000);
      console.warn(
        `[real-app] after reconnecting, 1 kHz: A to B ${said(aToB)}, B to A ${said(bToA)}, both muted ${said(muted)}`,
      );
      expectHeard(aToB, muted, "A's voice reached B's speaker again");
      expectHeard(bToA, muted, "B's voice reached A's speaker again");
    }
    await clickTestId(online.A.app, "online-call-hang-up");
    for (const app of [online.A.app, online.B.app])
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
  }, 300_000);

  it("a microphone chosen during a call is used at once, without dropping the call", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const shots = mkdtempSync(join(dir, "shots-"));
    await callBetween(online, shots);
    await clickTestId(online.B.app, "online-call-devices");
    await waitForTestId(online.B.app, "online-call-devices-popover", 10_000);
    await clickTestId(online.B.app, "call-device-microphone");
    const options = await online.B.app.$$('[role="option"]');
    const names: string[] = [];
    for (const o of options) names.push(await o.getText());
    console.warn(`[real-app] microphones listed: ${JSON.stringify(names)}`);
    await online.B.app.saveScreenshot(join(shots, "b-devices.png"));
    expect(names[0]).toMatch(/^Default/);
    const second = names.indexOf(MIC2_NAME);
    if (second < 0) {
      // ALSA only (no PulseAudio server): no device names of their own to switch between.
      console.warn("[real-app] no second named microphone (no PulseAudio server): the switch is not checked");
      return;
    }
    // Before the switch: a tone said only into the second microphone reaches nobody.
    if (canRecord) playTone(MIC2_FEED);
    await new Promise((r) => setTimeout(r, 1_500));
    const before = canRecord ? await speakerTone(3_000) : { level: 0, share: 0 };
    await options[second]?.click();
    await waitForTestId(online.B.app, "online-call-on", 10_000);
    if (canRecord) {
      // A plays B's voice: the second microphone's tone.
      const after = await speakerTone(4_000);
      console.warn(
        `[real-app] 1 kHz in the speaker: before the switch ${said(before)}, after ${said(after)}`,
      );
      expectHeard(after, before, "B's new microphone reached A's speaker");
    }
    expect(await exists(online.A.app, "online-call-on")).toBe(true);
    expect(await exists(online.B.app, "online-call-on")).toBe(true);
  }, 300_000);

  it("a computer with no sound device: No microphone found., the friend's call ends, and the game goes on", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    const empty = join(dir, "no-sound-card.conf");
    writeFileSync(empty, "# no sound card at all\n");
    online = await startOnline({
      voice: fake.voice,
      env: {
        // No sound server (PulseAudio or PipeWire) and an ALSA with no card: as CI's runner was.
        A: { PULSE_SERVER: `unix:${join(dir, "no-such-socket")}`, ALSA_CONFIG_PATH: empty },
      },
    });
    await startGame(online);
    await waitForTestId(online.A.app, "online-call-talk", 30_000);
    await clickTestId(online.A.app, "online-call-talk");
    await waitForTestId(online.B.app, "online-call-ringing", 30_000);
    await clickTestId(online.B.app, "online-call-accept");
    await waitForText(online.A.app, "online-call-notice", "No microphone found.", 30_000);
    await waitForText(online.B.app, "online-call-notice", /Call ended\./, 30_000);
    console.warn(`[real-app] A showed: ${(await visibleText(online.A.app)).slice(0, 300)}`);
    await playLine(online, [["e2", "e4"]]);
  }, 300_000);
});
