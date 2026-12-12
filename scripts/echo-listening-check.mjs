#!/usr/bin/env node
/**
 * Opt-in, for a person to listen to: the echo canceller of voice calls
 * (docs/voice-channel-plan.md, "Echo cancelling") on real speech. Two voices
 * of the app's own speech models (Kokoro's Heart as the friend, Piper's
 * LJSpeech as us, answering in the middle) in a simulated room: the
 * friend's voice comes back into our microphone 120 ms later, 10 dB down,
 * with reflections. Writes four WAV files: what the friend's voice played,
 * the microphone before, what is sent after echo cancelling, and what we
 * said. Nothing is played; listen to them with any player.
 *
 *   pnpm echo:listen --tts-data <folder> [--out <folder>]
 *
 * <folder> is a data folder with the voice models downloaded (as the voice
 * tests use, EIGHTH_RANK_TTS_DATA).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT } from "./online/relay.mjs";

const args = process.argv.slice(2);
const value = (name) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const data = value("--tts-data") ?? process.env.EIGHTH_RANK_TTS_DATA;
if (!data) {
  console.error("usage: pnpm echo:listen --tts-data <folder with the voice models> [--out <folder>]");
  process.exit(2);
}
const out = resolve(value("--out") ?? mkdtempSync(join(tmpdir(), "eighth-rank-echo-")));
const result = spawnSync(
  "cargo",
  [
    "test",
    "--manifest-path",
    join(ROOT, "src-tauri", "Cargo.toml"),
    "--features",
    "dev-tools",
    "--lib",
    "--",
    "--ignored",
    "--exact",
    "--nocapture",
    "online::media::listening::echo_listening_check",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, EIGHTH_RANK_TTS_DATA: resolve(data), EIGHTH_RANK_LISTEN_OUT: out },
  },
);
if (result.status === 0) console.log(`The WAV files are in ${out}`);
process.exit(result.status ?? 1);
