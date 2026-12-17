#!/usr/bin/env node
/**
 * Runs a command with its own private, silent PipeWire (Linux only), for the
 * voice tests that record and play sound (docs/testing.md, "Voice").
 *
 *   node scripts/virtual-audio.mjs <command> [args...]
 *   pnpm virtual-audio pnpm coverage:rust
 *
 * It starts a new PipeWire and WirePlumber on a new, empty runtime folder,
 * with these virtual devices and nothing else (no sound card, camera or
 * Bluetooth device is ever opened):
 *
 * - "8th Rank test speaker" (eighth-rank-test-speaker): a null sink and the
 *   default output. Tests record what the app plays from its monitor.
 * - "8th Rank test microphone feed" (eighth-rank-test-mic-feed): a null sink
 *   tests play recordings into.
 * - "8th Rank test microphone" (eighth-rank-test-microphone): the default
 *   input, a loopback of the feed: what is played into the feed, the app hears.
 * - A second microphone and speaker, never the default, for the tests that
 *   switch devices during a call: "8th Rank test microphone 2"
 *   (eighth-rank-test-microphone-2, fed through eighth-rank-test-mic2-feed)
 *   and "8th Rank test speaker 2" (eighth-rank-test-speaker-2).
 * - A third microphone, never the default, so three apps in one test each
 *   have their own voice: "8th Rank test microphone 3"
 *   (eighth-rank-test-microphone-3, fed through eighth-rank-test-mic3-feed).
 *
 * When pipewire-pulse is installed, it also starts a private PulseAudio
 * server on that PipeWire (its socket in the same folder), as desktops run
 * one: WebKitGTK plays the app's own sounds through GStreamer, which picks
 * PulseAudio first. Without it GStreamer falls back to ALSA, a path few
 * people's computers take, where the first sound after start was lost
 * (e2e-app/sound.test.ts needs the server and says so).
 *
 * The command runs with XDG_RUNTIME_DIR and PIPEWIRE_RUNTIME_DIR set to that
 * folder, so everything it plays or records stays inside the private
 * PipeWire; the computer's own sound server, devices and settings are never
 * touched. EIGHTH_RANK_VIRTUAL_AUDIO tells the tests where the folder is, and
 * the system voice (spd-say) is replaced by a stand-in that says nothing.
 * Afterwards every program is stopped by its process id and the folder is
 * removed. Needs WirePlumber 0.4 (Ubuntu 24.04).
 */
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const SPEAKER = "eighth-rank-test-speaker";
const FEED = "eighth-rank-test-mic-feed";
const MICROPHONE = "eighth-rank-test-microphone";
const FEED_2 = "eighth-rank-test-mic2-feed";
const MICROPHONE_2 = "eighth-rank-test-microphone-2";
const SPEAKER_2 = "eighth-rank-test-speaker-2";
const FEED_3 = "eighth-rank-test-mic3-feed";
const MICROPHONE_3 = "eighth-rank-test-microphone-3";
const TOOLS = ["pipewire", "wireplumber", "wpctl", "pw-play", "pw-record", "pw-link", "pw-dump"];

const command = process.argv.slice(2);
if (command.length === 0) {
  console.error("usage: node scripts/virtual-audio.mjs <command> [args...]");
  process.exit(2);
}
if (process.platform !== "linux") {
  console.error("virtual audio: Linux only (it needs PipeWire)");
  process.exit(1);
}
const has = (cmd) => spawnSync("which", [cmd]).status === 0;
const missing = TOOLS.filter((t) => !has(t));
if (missing.length > 0) {
  console.error(
    `virtual audio: ${missing.join(", ")} not found. Install them with:\n` +
      "  sudo apt install pipewire pipewire-bin pipewire-alsa wireplumber",
  );
  process.exit(1);
}
// The WirePlumber set-up below is written for WirePlumber 0.4 (Ubuntu 24.04,
// CI's runner); 0.5 changed its configuration format.
const wireplumberVersion = spawnSync("wireplumber", ["--version"], { encoding: "utf8" }).stdout ?? "";
if (!/libwireplumber 0\.4\./.test(wireplumberVersion)) {
  console.error(`virtual audio: needs WirePlumber 0.4, found:\n${wireplumberVersion}`);
  process.exit(1);
}

const root = mkdtempSync(join(tmpdir(), "eighth-rank-audio-"));
const runtime = join(root, "runtime");
const config = join(root, "config");
const state = join(root, "state");
const bin = join(root, "bin");
for (const dir of [runtime, config, state, bin]) mkdirSync(dir, { mode: 0o700 });

// The private PipeWire: the core modules, the loopback, the null devices.
const pipewireConf = join(config, "eighth-rank-test-pipewire.conf");
writeFileSync(
  pipewireConf,
  `# 8th Rank tests: a private PipeWire with silent virtual devices only.
context.properties = {
    core.daemon = true
    core.name = pipewire-0
    support.dbus = false
    mem.allow-mlock = false
    default.clock.rate = 48000
    default.clock.allowed-rates = [ 48000 ]
    # Keep the private graph at the 512 frames a call uses on Ubuntu 24.04.
    # When inputs open and close, resizing the graph can leave pw-play 1.0.5
    # feeding silence even though it is still running and linked (issue #37).
    default.clock.quantum = 512
    default.clock.min-quantum = 512
    default.clock.max-quantum = 512
    link.max-buffers = 16
    log.level = 2
}
context.spa-libs = {
    audio.convert.* = audioconvert/libspa-audioconvert
    support.* = support/libspa-support
}
context.modules = [
    { name = libpipewire-module-protocol-native }
    # Gives each client its permissions; without it they see nothing.
    { name = libpipewire-module-access args = { } }
    { name = libpipewire-module-metadata }
    { name = libpipewire-module-spa-node-factory }
    { name = libpipewire-module-client-node }
    { name = libpipewire-module-client-device }
    { name = libpipewire-module-adapter }
    { name = libpipewire-module-link-factory }
    { name = libpipewire-module-session-manager }
    { name = libpipewire-module-loopback
        args = {
            node.description = "8th Rank test microphone"
            audio.position = [ MONO ]
            capture.props = {
                node.name = "${MICROPHONE}.feed"
                target.object = "${FEED}"
                stream.capture.sink = true
            }
            playback.props = {
                node.name = "${MICROPHONE}"
                node.description = "8th Rank test microphone"
                media.class = "Audio/Source"
                priority.session = 2000
            }
        }
    }
    { name = libpipewire-module-loopback
        args = {
            node.description = "8th Rank test microphone 2"
            audio.position = [ MONO ]
            capture.props = {
                node.name = "${MICROPHONE_2}.feed"
                target.object = "${FEED_2}"
                stream.capture.sink = true
            }
            playback.props = {
                node.name = "${MICROPHONE_2}"
                node.description = "8th Rank test microphone 2"
                media.class = "Audio/Source"
                priority.session = 1000
            }
        }
    }
    { name = libpipewire-module-loopback
        args = {
            node.description = "8th Rank test microphone 3"
            audio.position = [ MONO ]
            capture.props = {
                node.name = "${MICROPHONE_3}.feed"
                target.object = "${FEED_3}"
                stream.capture.sink = true
            }
            playback.props = {
                node.name = "${MICROPHONE_3}"
                node.description = "8th Rank test microphone 3"
                media.class = "Audio/Source"
                priority.session = 900
            }
        }
    }
]
context.objects = [
    { factory = spa-node-factory
        args = {
            factory.name = support.node.driver
            node.name = Dummy-Driver
            node.group = pipewire.dummy
            priority.driver = 20000
        }
    }
    { factory = spa-node-factory
        args = {
            factory.name = support.node.driver
            node.name = Freewheel-Driver
            priority.driver = 19000
            node.group = pipewire.freewheel
            node.freewheel = true
        }
    }
    { factory = adapter
        args = {
            factory.name = support.null-audio-sink
            node.name = "${SPEAKER}"
            node.description = "8th Rank test speaker"
            media.class = Audio/Sink
            audio.position = [ FL FR ]
            priority.session = 2000
            object.linger = true
        }
    }
    { factory = adapter
        args = {
            factory.name = support.null-audio-sink
            node.name = "${FEED}"
            node.description = "8th Rank test microphone feed"
            media.class = Audio/Sink
            audio.position = [ MONO ]
            priority.session = 100
            object.linger = true
        }
    }
    { factory = adapter
        args = {
            factory.name = support.null-audio-sink
            node.name = "${FEED_2}"
            node.description = "8th Rank test microphone 2 feed"
            media.class = Audio/Sink
            audio.position = [ MONO ]
            priority.session = 90
            object.linger = true
        }
    }
    { factory = adapter
        args = {
            factory.name = support.null-audio-sink
            node.name = "${FEED_3}"
            node.description = "8th Rank test microphone 3 feed"
            media.class = Audio/Sink
            audio.position = [ MONO ]
            priority.session = 80
            object.linger = true
        }
    }
    { factory = adapter
        args = {
            factory.name = support.null-audio-sink
            node.name = "${SPEAKER_2}"
            node.description = "8th Rank test speaker 2"
            media.class = Audio/Sink
            audio.position = [ FL FR ]
            priority.session = 1000
            object.linger = true
        }
    }
]
`,
);

// The private WirePlumber: the system's own configuration, with every device
// monitor off and nothing saved between runs.
const wireplumberDir = join(config, "wireplumber");
cpSync("/usr/share/wireplumber", wireplumberDir, { recursive: true });
writeFileSync(
  join(wireplumberDir, "wireplumber.conf"),
  `context.properties = {
  log.level = 2
  wireplumber.script-engine = lua-scripting
}
context.spa-libs = {
  audio.convert.* = audioconvert/libspa-audioconvert
  support.* = support/libspa-support
}
context.modules = [
  { name = libpipewire-module-protocol-native }
  { name = libpipewire-module-client-node }
  { name = libpipewire-module-client-device }
  { name = libpipewire-module-adapter }
  { name = libpipewire-module-metadata }
  { name = libpipewire-module-session-manager }
  { name = libpipewire-module-spa-node-factory }
]
wireplumber.components = [
  { name = libwireplumber-module-lua-scripting, type = module }
  { name = main.lua, type = config/lua }
  { name = policy.lua, type = config/lua }
]
`,
);
writeFileSync(
  join(wireplumberDir, "main.lua.d", "51-eighth-rank-test.lua"),
  `-- 8th Rank tests: virtual devices only, nothing remembered between runs.
alsa_monitor.enabled = false
v4l2_monitor.enabled = false
libcamera_monitor.enabled = false
device_defaults.properties["use-persistent-storage"] = false
device_defaults.properties["auto-echo-cancel"] = false
stream_defaults.properties["restore-props"] = false
stream_defaults.properties["restore-target"] = false
default_access.properties["enable-flatpak-portal"] = false
`,
);

// The system voice is never used here: a stand-in that says nothing.
writeFileSync(join(bin, "spd-say"), "#!/bin/sh\nexit 0\n");
chmodSync(join(bin, "spd-say"), 0o755);

/** What every program started here sees: the private folders only. */
const audioEnv = {
  XDG_RUNTIME_DIR: runtime,
  PIPEWIRE_RUNTIME_DIR: runtime,
  // Clients that speak PulseAudio find the private server (or none), never the computer's own.
  PULSE_RUNTIME_PATH: join(runtime, "pulse"),
  PULSE_SERVER: `unix:${join(runtime, "pulse", "native")}`,
};
const daemonEnv = {
  ...process.env,
  ...audioEnv,
  XDG_CONFIG_HOME: config,
  XDG_STATE_HOME: state,
  XDG_DATA_HOME: join(root, "data"),
  WIREPLUMBER_CONFIG_DIR: wireplumberDir,
  // No D-Bus: nothing can reach the session's services (device reservation, portals).
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(runtime, "no-bus")}`,
};
const commandEnv = {
  ...process.env,
  ...audioEnv,
  PATH: `${bin}:${process.env.PATH ?? ""}`,
  EIGHTH_RANK_VIRTUAL_AUDIO: runtime,
};

const started = [];
let stopping = false;
let interrupted = false;

/** Starts a sound server program; its messages go to a log, shown if something goes wrong. */
function startDaemon(program, args) {
  const log = openSync(join(root, `${program}.log`), "w");
  const child = spawn(program, args, { env: daemonEnv, stdio: ["ignore", log, log] });
  child.on("exit", (code, signal) => {
    if (!stopping) {
      console.error(`virtual audio: ${program} stopped early (${code ?? signal})`);
      showLogs();
    }
  });
  started.push({ program, child });
  return child;
}

function showLogs() {
  for (const { program } of started) {
    const log = join(root, `${program}.log`);
    if (existsSync(log)) console.error(`--- ${program}:\n${readFileSync(log, "utf8")}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what, check, ms = 15_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline && !interrupted) {
    if (check()) return;
    await sleep(100);
  }
  throw new Error(
    `virtual audio: ${what} did not happen ${interrupted ? "(interrupted)" : `within ${ms / 1000} s`}`,
  );
}

/** The node.name of a wpctl target (@DEFAULT_AUDIO_SINK@ …) in the private PipeWire. */
function nodeName(target) {
  const out = spawnSync("wpctl", ["inspect", target], { env: daemonEnv, encoding: "utf8", timeout: 2_000 });
  return out.stdout?.match(/node\.name = "([^"]*)"/)?.[1];
}

const running = (child) => child.exitCode === null && child.signalCode === null;

async function stopAll() {
  stopping = true;
  for (const { child } of started.reverse()) {
    if (!running(child)) continue;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    process.kill(child.pid, "SIGTERM");
    const done = await Promise.race([exited.then(() => true), sleep(5_000).then(() => false)]);
    if (!done) {
      process.kill(child.pid, "SIGKILL");
      await exited;
    }
  }
  rmSync(root, { recursive: true, force: true });
}

// A last resort if this script itself fails: never leave a sound server running.
process.on("exit", () => {
  for (const { child } of started) if (running(child)) child.kill("SIGKILL");
  rmSync(root, { recursive: true, force: true });
});

let commandChild = null;
// Ctrl-C or a stop request: passed on to the command; the clean-up follows.
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    interrupted = true;
    if (commandChild && running(commandChild)) commandChild.kill(signal);
  });
}

let status = 1;
try {
  startDaemon("pipewire", ["-c", pipewireConf]);
  await until("the private PipeWire starting", () => existsSync(join(runtime, "pipewire-0")));
  startDaemon("wireplumber", []);
  await until(
    "the virtual devices becoming the defaults",
    () => nodeName("@DEFAULT_AUDIO_SINK@") === SPEAKER && nodeName("@DEFAULT_AUDIO_SOURCE@") === MICROPHONE,
  );
  if (has("pipewire-pulse")) {
    startDaemon("pipewire-pulse", []);
    await until("the private PulseAudio server starting", () => existsSync(join(runtime, "pulse", "native")));
  } else {
    console.error(
      "virtual audio: pipewire-pulse is not installed, so programs that use PulseAudio find no server" +
        " (e2e-app/sound.test.ts needs one: sudo apt install pipewire-pulse)",
    );
  }
  if (interrupted) throw new Error("virtual audio: interrupted");
  console.error(`virtual audio: private PipeWire ready in ${runtime}`);
  const child = spawn(command[0], command.slice(1), { env: commandEnv, stdio: "inherit" });
  commandChild = child;
  status = await new Promise((resolve) => {
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    child.on("error", (e) => {
      console.error(`virtual audio: ${command[0]} could not be started: ${e.message}`);
      resolve(1);
    });
  });
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  showLogs();
} finally {
  await stopAll();
}
process.exit(status);
