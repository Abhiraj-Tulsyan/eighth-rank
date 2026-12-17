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
 * and play into the same test speaker (recorded from its monitor). Each app
 * speaks into its own virtual microphone at its own pitch (A 1 kHz, B 600 Hz,
 * C 1.5 kHz), so a pitch in the speaker says whose voice is played: who hears
 * whom is proven by the pitch (Mute, which did it before, is gone since
 * 0.8.0's Voice off silences both ways). Without the virtual devices only the
 * call's screens are checked.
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
import { watchAudio } from "./audioProcess";
import { playMove } from "./driver";
import {
  clickTestId,
  exists,
  expectSameBoard,
  invoke,
  type Online,
  openChat,
  playLine,
  type Seat,
  sayInChat,
  showBoard,
  startBoard,
  startGame,
  startOnline,
  visibleText,
  waitForChat,
  waitForMoves,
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
/** The third microphone, and the second speaker (what one app plays, alone). */
const MIC3_FEED = "eighth-rank-test-mic3-feed";
const MIC3_NAME = "8th Rank test microphone 3";
const SPEAKER_2 = "eighth-rank-test-speaker-2";
/** Each feed's virtual microphone, as the sound server names it (scripts/virtual-audio.mjs). */
const MICROPHONE_OF: Record<string, string> = {
  [MIC_FEED]: "eighth-rank-test-microphone",
  [MIC2_FEED]: "eighth-rank-test-microphone-2",
  [MIC3_FEED]: "eighth-rank-test-microphone-3",
};
const SPEAKER_2_NAME = "8th Rank test speaker 2";
/** Each app's pitch: A's (the default microphone), B's and C's. */
const A_HZ = 1_000;
const B_HZ = 600;
const C_HZ = 1_500;
const dir = mkdtempSync(join(tmpdir(), "eighth-rank-voice-"));

let online: Online | undefined;
let fake: Awaited<ReturnType<typeof startFakeRealtime>> | undefined;
const children: ReturnType<typeof watchAudio>[] = [];
/** The tone each virtual microphone's feed is playing in this test, with what its player said. */
const tones = new Map<string, { hz: number; child: ReturnType<typeof spawn>; said: string[] }>();

afterEach(async () => {
  const running = online,
    server = fake,
    audio = children.splice(0);
  online = undefined;
  fake = undefined;
  tones.clear();
  try {
    const stopped = await Promise.allSettled(audio.map((child) => child.stop()));
    const failure = stopped.find((result) => result.status === "rejected");
    if (failure) throw failure.reason;
  } finally {
    try {
      await running?.stop();
    } finally {
      await server?.stop();
    }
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

/** Plays a tone (1 kHz unless said) into a virtual microphone's feed for three minutes (stopped after the test). */
function playTone(feed: string, hz = 1_000): void {
  const tone = join(dir, `tone-${hz}.wav`);
  toneWav(tone, hz, 180);
  const child = spawn("pw-play", ["--target", feed, tone]);
  const said: string[] = [];
  child.stderr?.on("data", (d) => said.push(String(d)));
  children.push(watchAudio(child));
  tones.set(feed, { hz, child, said });
}

/**
 * Waits until every virtual microphone a tone was started on carries it, before a call's sound
 * is measured. On GitHub's runner an app's own microphone was sometimes silent for a whole test
 * while the default one worked: a tone player that could not start, or ended, gives no tone. Such
 * a player is started again (twice at most) and the log says what it said; a microphone that
 * stays silent fails the test, naming it, instead of "never heard its friend" later.
 */
async function tonesPlaying(): Promise<void> {
  for (const [feed, tone] of tones) {
    const microphone = MICROPHONE_OF[feed];
    if (!microphone) continue;
    for (let attempt = 1; ; attempt++) {
      const heard = (await recordTones(800, [tone.hz], microphone, false))[tone.hz] as Heard;
      if (heard.share >= 0.5) break;
      const player = tones.get(feed) ?? tone;
      const ended = player.child.exitCode !== null || player.child.signalCode !== null;
      const why = ended
        ? `its player ended (${player.child.exitCode ?? player.child.signalCode})${player.said.length > 0 ? `: ${player.said.join("").trim()}` : ""}`
        : "its player is still running";
      console.warn(`[real-app] ${microphone} carried no ${tone.hz} Hz tone (try ${attempt}): ${why}`);
      if (attempt === 3)
        throw new Error(`the test microphone ${microphone} never carried its ${tone.hz} Hz tone: ${why}`);
      if (!ended) player.child.kill("SIGINT");
      playTone(feed, tone.hz);
      await new Promise((r) => setTimeout(r, 300));
    }
  }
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

function heardTone(x: Float64Array, rate: number, hz = 1_000): Heard {
  const piece = Math.round(rate / 50);
  let sum = 0;
  let withTone = 0;
  let pieces = 0;
  for (let at = 0; at + piece <= x.length; at += piece) {
    const p = toneLevel(x.subarray(at, at + piece), rate, hz);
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
  return (await speakerTones(ms, [1_000]))[1_000] as Heard;
}

/** Records a speaker (the test speaker unless said) for `ms`: how much of each pitch it held (the last second). */
async function speakerTones(ms: number, pitches: number[], sink = SPEAKER): Promise<Record<number, Heard>> {
  return recordTones(ms, pitches, sink, true);
}

/** Records `target` for `ms` (a speaker's monitor, or a microphone itself): how much of each pitch it held (the last second). */
async function recordTones(
  ms: number,
  pitches: number[],
  target: string,
  monitor: boolean,
): Promise<Record<number, Heard>> {
  const file = join(mkdtempSync(join(dir, "rec-")), "out.wav");
  const recorder = watchAudio(
    spawn("pw-record", [
      ...(monitor ? ["-P", "{ stream.capture.sink=true }"] : []),
      "--target",
      target,
      "--rate",
      "48000",
      "--channels",
      "1",
      "--format",
      "s16",
      file,
    ]),
  );
  children.push(recorder);
  await new Promise((r) => setTimeout(r, ms));
  await recorder.finishRecording();
  const { data, rate } = samples(file);
  const last = data.subarray(Math.max(0, data.length - rate));
  return Object.fromEntries(pitches.map((hz) => [hz, heardTone(last, rate, hz)]));
}

/** Nothing of a pitch: in under a tenth of the second, and far below a tone played (about 1e-3). */
function expectQuiet(h: Heard, what: string): void {
  expect(h.share, what).toBeLessThan(0.1);
  expect(h.level, what).toBeLessThan(1e-5);
}

/**
 * Gives an app its own microphone (and speaker) for its calls, by the names
 * the computer lists them by (the settings the window would save). False
 * where the system has no names of its own for them (ALSA only).
 */
async function ownDevices(seat: Seat, microphone: string | null, speaker?: string): Promise<boolean> {
  type Device = { id: string; name: string };
  const devices = await invoke<{ microphones: Device[]; speakers: Device[] }>(seat.app, "call_devices");
  const mic = microphone === null ? null : devices?.microphones.find((d) => d.name === microphone);
  const out = speaker ? devices?.speakers.find((d) => d.name === speaker) : null;
  if (mic === undefined || out === undefined) return false;
  if (mic)
    await invoke(seat.app, "settings_set", { key: "call.microphone", valueJson: JSON.stringify(mic.id) });
  if (out) await invoke(seat.app, "settings_set", { key: "call.speaker", valueJson: JSON.stringify(out.id) });
  return true;
}

/** Opens Settings, Voice in `seat`'s window (the microphone and speaker are chosen there). */
async function voiceSettings(seat: Seat): Promise<void> {
  await (await seat.app.$('//nav//a[normalize-space(.)="Settings"]')).click();
  await (await seat.app.$('//button[@role="tab" and normalize-space(.)="Voice"]')).click();
  await waitForTestId(seat.app, "call-devices", 10_000);
}

/** Back to the online board from another page. */
async function backToTheGame(seat: Seat): Promise<void> {
  await (await seat.app.$('//nav//a[starts-with(normalize-space(.), "Online")]')).click();
  await waitForTestId(seat.app, "online-game", 10_000);
}

/** Both apps in a game, A calls, B accepts: both in the call. Screenshots go to `shots`. */
/**
 * Waits until `seat` shows its friend speaking on the board it shows: the friend's tone arrives
 * (each microphone plays its own pitch). A call's sound starts a moment after the call is on,
 * longer on a busy computer, so the sound is measured only then.
 */
function hearsFriend(seat: Seat): Promise<unknown> {
  return seat.app.waitUntil(
    () => seat.app.$('[data-testid="online-call-level-friend"] [data-state="speaking"]').isExisting(),
    { timeout: 30_000, timeoutMsg: `${seat.label} never heard its friend` },
  );
}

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

it.runIf(ONLINE && canRecord)(
  "the virtual microphone keeps its tone and buffer size across recorder changes",
  async () => {
    // Ask the running private server. Opening a call can otherwise resize a live pw-play buffer.
    const dump = spawnSync("pw-dump", ["0"], { encoding: "utf8", timeout: 5_000 });
    expect(dump.status, dump.stderr).toBe(0);
    const clock = JSON.parse(dump.stdout)[0].info.props;
    const quantum = clock["default.clock.quantum"];
    expect(quantum).toBeGreaterThan(0);
    expect(clock["default.clock.min-quantum"]).toBe(quantum);
    expect(clock["default.clock.max-quantum"]).toBe(quantum);

    playTone(MIC2_FEED, B_HZ);
    const microphone = MICROPHONE_OF[MIC2_FEED] as string;
    for (const step of ["first recording", "reopened microphone"]) {
      const heard = await recordTones(1_000, [A_HZ, B_HZ], microphone, false);
      expectQuiet(heard[A_HZ] as Heard, step);
      expectHeard(heard[B_HZ] as Heard, heard[A_HZ] as Heard, step);
    }
  },
);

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

  it("a call through a local stand-in for Cloudflare: Talk, Accept, each heard, Hang up", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const shots = mkdtempSync(join(dir, "shots-"));
    // B speaks into its own microphone at its own pitch: the pitch says whose voice is played.
    const pitched = canRecord && (await ownDevices(online.B, MIC2_NAME));
    await callBetween(online, shots);
    await online.A.app.saveScreenshot(join(shots, "a-in-call.png"));
    await online.B.app.saveScreenshot(join(shots, "b-in-call.png"));
    console.warn(`[real-app] voice call screenshots: ${shots}`);

    let heard: Record<number, Heard> = {};
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      await tonesPlaying();
      await new Promise((r) => setTimeout(r, 1_500));
      // A's pitch played means B plays A's voice; B's pitch, A plays B's.
      heard = await speakerTones(3_000, [A_HZ, B_HZ]);
    }

    await clickTestId(online.A.app, "online-call-hang-up");
    for (const app of [online.A.app, online.B.app])
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
    if (pitched) {
      const quiet = await speakerTones(2_000, [A_HZ, B_HZ]);
      console.warn(
        `[real-app] in the speaker: A to B ${said(heard[A_HZ] as Heard)}, B to A ${said(heard[B_HZ] as Heard)}, after the hang-up ${said(quiet[A_HZ] as Heard)}`,
      );
      expectHeard(heard[A_HZ] as Heard, quiet[A_HZ] as Heard, "A's voice reached B's speaker");
      expectHeard(heard[B_HZ] as Heard, quiet[B_HZ] as Heard, "B's voice reached A's speaker");
      // After the hang-up the speaker is silent although the microphones still hear the tones.
      expect((quiet[A_HZ] as Heard).level).toBeLessThan(1e-4);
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
    // Voice off keeps the row as it was (checked in the browser tests); here, its picture.
    await clickTestId(A.app, "online-call-voice");
    await waitForText(A.app, "online-call-voice", "Voice on");
    await A.app.saveScreenshot(join(shots, "5-paused.png"));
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
    const pitched = canRecord && (await ownDevices(online.B, MIC2_NAME));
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
    let heard: Record<number, Heard> = {};
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      await tonesPlaying();
      await new Promise((r) => setTimeout(r, 1_500));
      heard = await speakerTones(3_000, [A_HZ, B_HZ]);
    }
    await clickTestId(online.A.app, "online-call-hang-up");
    for (const app of [online.A.app, online.B.app])
      await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
    if (pitched) {
      const quiet = await speakerTones(2_000, [A_HZ, B_HZ]);
      console.warn(
        `[real-app] after reconnecting: A to B ${said(heard[A_HZ] as Heard)}, B to A ${said(heard[B_HZ] as Heard)}, after the hang-up ${said(quiet[A_HZ] as Heard)}`,
      );
      expectHeard(heard[A_HZ] as Heard, quiet[A_HZ] as Heard, "A's voice reached B's speaker again");
      expectHeard(heard[B_HZ] as Heard, quiet[B_HZ] as Heard, "B's voice reached A's speaker again");
    }
  }, 300_000);

  it("a microphone chosen during a call is used at once, without dropping the call", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const shots = mkdtempSync(join(dir, "shots-"));
    await callBetween(online, shots);
    // Chosen in Settings, Voice (the call row has no button for them any more), the call going on.
    await voiceSettings(online.B);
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
    if (canRecord) {
      playTone(MIC2_FEED);
      await tonesPlaying();
    }
    await new Promise((r) => setTimeout(r, 1_500));
    const before = canRecord ? await speakerTone(3_000) : { level: 0, share: 0 };
    await options[second]?.click();
    await backToTheGame(online.B);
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

  it("Voice off: silent both ways at once, the friend sees On hold and cannot turn it on; Voice on: both heard again, no new Accept", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const { A, B } = online;
    const shots = mkdtempSync(join(dir, "shots-"));
    const pitched = canRecord && (await ownDevices(B, MIC2_NAME));
    await callBetween(online, shots);
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      await tonesPlaying();
      await new Promise((r) => setTimeout(r, 1_500));
    }
    const on = pitched ? await speakerTones(3_000, [A_HZ, B_HZ]) : {};
    // A turns its voice off: A sees it paused, B sees it on hold, and the call stays.
    await clickTestId(A.app, "online-call-voice");
    await waitForText(A.app, "online-call-paused", "You paused this call.", 30_000);
    await waitForText(B.app, "online-call-paused", "On hold: your friend paused this call.", 30_000);
    await A.app.saveScreenshot(join(shots, "a-paused.png"));
    await B.app.saveScreenshot(join(shots, "b-on-hold.png"));
    console.warn(`[real-app] pause screenshots: ${shots}`);
    // B's own switch is still on: B has nothing that turns A's side on.
    await waitForText(B.app, "online-call-voice", "Voice off");
    const off = pitched ? await speakerTones(3_000, [A_HZ, B_HZ]) : {};
    // A turns it on again: both heard, nobody asked to accept again.
    await clickTestId(A.app, "online-call-voice");
    await waitForText(A.app, "online-call-voice", "Voice off", 30_000);
    await B.app.waitUntil(async () => !(await exists(B.app, "online-call-paused")), {
      timeout: 30_000,
      timeoutMsg: "B still shows the call on hold",
    });
    expect(await exists(B.app, "online-call-accept")).toBe(false);
    if (pitched) {
      const again = await speakerTones(3_000, [A_HZ, B_HZ]);
      console.warn(
        `[real-app] A's pitch: on ${said(on[A_HZ] as Heard)}, paused ${said(off[A_HZ] as Heard)}, on again ${said(again[A_HZ] as Heard)}; B's: ${said(on[B_HZ] as Heard)}, ${said(off[B_HZ] as Heard)}, ${said(again[B_HZ] as Heard)}`,
      );
      // Paused: nobody hears anybody, either way.
      expectQuiet(off[A_HZ] as Heard, "B hears nothing of A while A paused");
      expectQuiet(off[B_HZ] as Heard, "A hears nothing of B while A paused");
      expectHeard(again[A_HZ] as Heard, off[A_HZ] as Heard, "B hears A again");
      expectHeard(again[B_HZ] as Heard, off[B_HZ] as Heard, "A hears B again");
    }
    await clickTestId(A.app, "online-call-hang-up");
    for (const app of [A.app, B.app]) await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
  }, 300_000);

  it("the relay restarts during a call: the game and the call come back by themselves, heard both ways, nobody accepting again", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice });
    const { A, B, relay } = online;
    const shots = mkdtempSync(join(dir, "shots-"));
    const pitched = canRecord && (await ownDevices(B, MIC2_NAME));
    await callBetween(online, shots);
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      await tonesPlaying();
    }
    // The relay goes down and comes back on the same address (wrangler stopped and started).
    await relay.restart();
    for (const seat of [A, B]) await waitForText(seat.app, "online-connection", /^Connected/, 60_000);
    await Promise.all([
      waitForTestId(A.app, "online-call-on", 60_000),
      waitForTestId(B.app, "online-call-on", 60_000),
    ]);
    for (const app of [A.app, B.app]) expect(await exists(app, "online-call-accept")).toBe(false);
    // The game goes on.
    await playLine(online, [
      ["e2", "e4"],
      ["e7", "e5"],
    ]);
    let heard: Record<number, Heard> = {};
    if (pitched) {
      await Promise.all([hearsFriend(A), hearsFriend(B)]);
      heard = await speakerTones(3_000, [A_HZ, B_HZ]);
    }
    await clickTestId(A.app, "online-call-hang-up");
    for (const app of [A.app, B.app]) await waitForText(app, "online-call-notice", /Call ended\./, 30_000);
    if (pitched) {
      const quiet = await speakerTones(2_000, [A_HZ, B_HZ]);
      console.warn(
        `[real-app] after the relay restart: A to B ${said(heard[A_HZ] as Heard)}, B to A ${said(heard[B_HZ] as Heard)}, after the hang-up ${said(quiet[A_HZ] as Heard)}`,
      );
      expectHeard(heard[A_HZ] as Heard, quiet[A_HZ] as Heard, "B hears A after the relay restart");
      expectHeard(heard[B_HZ] as Heard, quiet[B_HZ] as Heard, "A hears B after the relay restart");
    }
  }, 300_000);

  it("E13: voice drops for a few seconds with two calls, one live and one on hold: both come back by themselves, the held one still on hold, the live one heard again; nobody accepts again; both games go on", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice, third: true });
    const { A, B } = online;
    const C = online.C as Seat;
    const pitched =
      canRecord && (await ownDevices(B, MIC2_NAME, SPEAKER_2_NAME)) && (await ownDevices(C, MIC3_NAME));
    const ab = await startBoard(A, B);
    const ac = await startBoard(A, C);
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      playTone(MIC3_FEED, C_HZ);
      await tonesPlaying();
    }
    const talkOn = async (caller: Seat, friend: Seat, board: string) => {
      await Promise.all([showBoard(caller.app, board), showBoard(friend.app, board)]);
      await clickTestId(caller.app, "online-call-talk");
      await waitForTestId(friend.app, "online-call-ringing", 30_000);
      await clickTestId(friend.app, "online-call-accept");
      await Promise.all([
        waitForTestId(caller.app, "online-call-on", 30_000),
        waitForTestId(friend.app, "online-call-on", 30_000),
      ]);
    };
    // A calls C and puts it on hold, then calls B: one call live (A–B), one on hold (A–C).
    await talkOn(A, C, ac);
    await clickTestId(A.app, "online-call-voice");
    await waitForText(C.app, "online-call-paused", "On hold: your friend paused this call.", 30_000);
    await talkOn(A, B, ab);
    if (pitched) await Promise.all([hearsFriend(A), hearsFriend(B)]);
    // The SFU's UDP is blocked both ways for a few seconds (a Wi-Fi drop): the live call notices.
    await fake.blackhole(true);
    await Promise.all([
      waitForTestId(A.app, "online-call-reconnecting", 30_000),
      waitForTestId(B.app, "online-call-reconnecting", 30_000),
    ]);
    await new Promise((r) => setTimeout(r, 3_000));
    await fake.blackhole(false);
    // Both calls back by themselves: A–B on, A–C still on hold; nobody asked to accept again.
    await Promise.all([
      waitForTestId(A.app, "online-call-on", 40_000),
      waitForTestId(B.app, "online-call-on", 40_000),
    ]);
    await waitForText(C.app, "online-call-paused", "On hold: your friend paused this call.", 40_000);
    for (const seat of [A, B, C])
      expect(await exists(seat.app, "online-call-accept"), seat.label).toBe(false);
    let shared: Record<number, Heard> = {};
    let b: Record<number, Heard> = {};
    if (pitched) {
      await Promise.all([hearsFriend(A), hearsFriend(B)]);
      shared = await speakerTones(3_000, [A_HZ, B_HZ, C_HZ]);
      b = await speakerTones(3_000, [A_HZ, C_HZ], SPEAKER_2);
    }
    // Both games go on.
    for (const [board, friend] of [
      [ab, B],
      [ac, C],
    ] as [string, Seat][]) {
      await Promise.all([showBoard(A.app, board), showBoard(friend.app, board)]);
      await playMove(A.app, "e2", "e4");
      await waitForMoves(friend.app, 1);
      await playMove(friend.app, "e7", "e5");
      await waitForMoves(A.app, 2);
      await expectSameBoard(A, friend, board);
    }
    await showBoard(A.app, ab);
    await clickTestId(A.app, "online-call-hang-up");
    await waitForText(B.app, "online-call-notice", /Call ended\./, 30_000);
    if (pitched) {
      const quiet = await speakerTones(2_000, [A_HZ, B_HZ, C_HZ]);
      const quietB = await speakerTones(2_000, [A_HZ, C_HZ], SPEAKER_2);
      console.warn(
        `[real-app] after the drop: B hears A ${said(b[A_HZ] as Heard)}, A hears B ${said(shared[B_HZ] as Heard)}, C (on hold) heard ${said(shared[C_HZ] as Heard)}, B hears C ${said(b[C_HZ] as Heard)}`,
      );
      expectHeard(b[A_HZ] as Heard, quietB[A_HZ] as Heard, "B hears A again");
      expectHeard(shared[B_HZ] as Heard, quiet[B_HZ] as Heard, "A hears B again");
      expectQuiet(shared[C_HZ] as Heard, "nobody hears C, still on hold");
      expectQuiet(b[C_HZ] as Heard, "B never hears C");
    }
  }, 420_000);

  it("three apps: A talks to B, pauses B, then talks to C: B hears nothing and nobody hears B; back to B, C hears nothing", async () => {
    buildFakeRealtime();
    fake = await startFakeRealtime();
    online = await startOnline({ voice: fake.voice, third: true });
    const { A, B } = online;
    const C = online.C as Seat;
    // Each app its own microphone and pitch; B its own speaker, so what B plays is heard alone.
    const pitched =
      canRecord && (await ownDevices(B, MIC2_NAME, SPEAKER_2_NAME)) && (await ownDevices(C, MIC3_NAME));
    const ab = await startBoard(A, B);
    const ac = await startBoard(A, C);
    if (pitched) {
      playTone(MIC_FEED, A_HZ);
      playTone(MIC2_FEED, B_HZ);
      playTone(MIC3_FEED, C_HZ);
      await tonesPlaying();
    }
    const talk = async (caller: Seat, friend: Seat, board: string) => {
      await Promise.all([showBoard(caller.app, board), showBoard(friend.app, board)]);
      await clickTestId(caller.app, "online-call-talk");
      await waitForTestId(friend.app, "online-call-ringing", 30_000);
      await clickTestId(friend.app, "online-call-accept");
      await Promise.all([
        waitForTestId(caller.app, "online-call-on", 30_000),
        waitForTestId(friend.app, "online-call-on", 30_000),
      ]);
      if (pitched) await Promise.all([hearsFriend(caller), hearsFriend(friend)]);
    };
    /** What the shared speaker (A and C) and B's own speaker hold now. */
    const listen = async () =>
      pitched
        ? {
            shared: await speakerTones(3_000, [A_HZ, B_HZ, C_HZ]),
            b: await speakerTones(3_000, [A_HZ, C_HZ], SPEAKER_2),
          }
        : null;
    // A and B in a call on their board.
    await talk(A, B, ab);
    const first = await listen();
    // On the A–C board, A cannot call while its voice is on with B: it says so.
    await showBoard(A.app, ac);
    expect(await exists(A.app, "online-call-talk")).toBe(true);
    expect(await (await A.app.$('[data-testid="online-call-talk"]')).isEnabled()).toBe(false);
    await waitForText(A.app, "online-call-blocked", `Turn off voice in '${ab}' first.`);
    // A pauses B, then calls C.
    await showBoard(A.app, ab);
    await clickTestId(A.app, "online-call-voice");
    await waitForText(B.app, "online-call-paused", "On hold: your friend paused this call.", 30_000);
    await talk(A, C, ac);
    const second = await listen();
    // Back to B: A pauses C and turns B on again (no new Accept).
    await clickTestId(A.app, "online-call-voice");
    await waitForText(C.app, "online-call-paused", "On hold: your friend paused this call.", 30_000);
    await showBoard(A.app, ab);
    await clickTestId(A.app, "online-call-voice");
    await B.app.waitUntil(async () => !(await exists(B.app, "online-call-paused")), {
      timeout: 30_000,
      timeoutMsg: "B still shows the call on hold",
    });
    if (pitched) await Promise.all([hearsFriend(A), hearsFriend(B)]);
    const third = await listen();
    if (first && second && third) {
      const at = (r: Record<number, Heard>, hz: number) => r[hz] as Heard;
      console.warn(
        `[real-app] B's speaker, A's pitch: ${said(at(first.b, A_HZ))} / ${said(at(second.b, A_HZ))} / ${said(at(third.b, A_HZ))}; shared speaker, B's pitch: ${said(at(first.shared, B_HZ))} / ${said(at(second.shared, B_HZ))} / ${said(at(third.shared, B_HZ))}; C's pitch: ${said(at(first.shared, C_HZ))} / ${said(at(second.shared, C_HZ))} / ${said(at(third.shared, C_HZ))}`,
      );
      // 1. A and B talk: B hears A; A hears B; nobody hears C.
      expectHeard(at(first.b, A_HZ), at(second.b, A_HZ), "B hears A");
      expectHeard(at(first.shared, B_HZ), at(second.shared, B_HZ), "A hears B");
      expectQuiet(at(first.shared, C_HZ), "nobody hears C before C's call");
      // 2. B on hold, A and C talk: B hears nothing at all; nobody hears B; A and C hear each other.
      expectQuiet(at(second.b, A_HZ), "B hears nothing of A while on hold");
      expectQuiet(at(second.b, C_HZ), "B never hears C");
      expectQuiet(at(second.shared, B_HZ), "nobody hears B while on hold");
      expectHeard(at(second.shared, C_HZ), at(first.shared, C_HZ), "A hears C");
      // 3. Back to B: B hears A again, A hears B; C on hold is heard by nobody.
      expectHeard(at(third.b, A_HZ), at(second.b, A_HZ), "B hears A again");
      expectHeard(at(third.shared, B_HZ), at(second.shared, B_HZ), "A hears B again");
      expectQuiet(at(third.shared, C_HZ), "nobody hears C while on hold");
    }
  }, 420_000);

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
