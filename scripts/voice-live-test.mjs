#!/usr/bin/env node
/**
 * Opt-in, never in CI: a voice call through Cloudflare's real Realtime SFU
 * (docs/voice-channel-plan.md, "Tests"). It starts the online relay on this
 * computer (`wrangler dev --local`, scripts/online/relay.mjs) with the
 * Realtime app's keys, then runs the Rust test
 * `a_call_through_the_real_cloudflare_sfu`: two apps' runners play a game
 * through that relay, call each other with `talk` on test audio (440 Hz and
 * 660 Hz tones, no device is opened), and check each hears the other with no
 * frame failing to decrypt; then one side's connection is replaced in the
 * middle of the call (a new socket, peer connection and Cloudflare session,
 * as after a lost network: `voice-replace`) and both are heard again on it.
 * About twenty seconds of two streams: well under a megabyte of
 * Cloudflare's allowance. It uses no fixed port (the relay's is free).
 *
 *   pnpm voice:live --voice-keys <prefix>   reads <prefix>-app-id and <prefix>-app-secret
 *
 * The keys are read into memory and written only to the run folder's
 * .dev.vars (mode 600), which is deleted afterwards with the whole folder;
 * they are never printed. The relay's own log stays in that folder too.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ROOT, readVoiceKeys, startRelay } from "./online/relay.mjs";

const args = process.argv.slice(2);
const at = args.indexOf("--voice-keys");
const prefix = at >= 0 ? args[at + 1] : process.env.EIGHTH_RANK_VOICE_KEYS;
if (!prefix) {
  console.error("usage: pnpm voice:live --voice-keys <prefix>   (<prefix>-app-id and <prefix>-app-secret)");
  process.exit(2);
}

const runDir = mkdtempSync(join(tmpdir(), "eighth-rank-voice-live-"));
let relay = null;
let status = 1;
try {
  relay = await startRelay({ runDir, voice: { ...readVoiceKeys(resolve(prefix)), limitGb: "1" } });
  console.log(`Local relay on ${relay.url}, voice through Cloudflare's Realtime SFU.`);
  const result = spawnSync(
    "cargo",
    [
      "test",
      "--manifest-path",
      join(ROOT, "src-tauri", "Cargo.toml"),
      "--lib",
      "--",
      "--ignored",
      "--exact",
      "--nocapture",
      "online::runner::tests::a_call_through_the_real_cloudflare_sfu",
    ],
    { stdio: "inherit", env: { ...process.env, EIGHTH_RANK_LIVE_RELAY: relay.url } },
  );
  status = result.status ?? 1;
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
} finally {
  await relay?.stop();
  relay?.removeSecrets();
  rmSync(runDir, { recursive: true, force: true });
}
console.log(status === 0 ? "The live voice test passed." : "The live voice test failed.");
process.exit(status);
