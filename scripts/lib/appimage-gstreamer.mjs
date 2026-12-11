/**
 * The GStreamer plugins the Linux AppImage carries.
 *
 * WebKitGTK plays the app's sounds through GStreamer (Web Audio: the WAV
 * files are decoded, then played), and an AppImage sees only the plugins
 * inside it: 0.3.2 carried none and was silent. These are the plugins the web
 * process loaded to decode and play the sounds (measured with
 * GST_DEBUG=GST_PLUGIN_LOADING:4 while e2e-app/sound.test.ts ran), plus ALSA
 * for systems without PulseAudio or PipeWire. The microphone does not use
 * GStreamer (it is cpal, in Rust).
 */
export const APPIMAGE_GST_PLUGINS = [
  "coreelements", // queues and the like (GStreamer itself)
  "app", // appsrc/appsink: WebKit feeds the file in and takes the samples out
  "gio",
  "typefindfunctions", // recognises the file as WAV
  "playback", // decodebin
  "wavparse", // WAV
  "audioconvert",
  "audioresample",
  "interleave", // Web Audio's channels in and out
  "autodetect", // autoaudiosink: picks the system's sound output
  "pulseaudio", // PulseAudio, and PipeWire through pipewire-pulse
  "alsa", // plain ALSA, where there is no sound server
];

/** The Ubuntu packages that hold them (PulseAudio's is in plugins-good). */
export const GST_PACKAGES = ["gstreamer1.0-plugins-base", "gstreamer1.0-plugins-good", "gstreamer1.0-alsa"];

/** The plugin's file name: "wavparse" → "libgstwavparse.so". */
export const pluginFile = (name) => `libgst${name}.so`;

/** Which of `names` are missing from the files in a folder. */
export function missingPlugins(files, names = APPIMAGE_GST_PLUGINS) {
  const present = new Set(files);
  return names.filter((name) => !present.has(pluginFile(name)));
}

/** "2.35" → [2, 35], for comparing glibc versions. */
const glibcParts = (v) => v.split(".").map(Number);

/** The highest glibc version a list of objdump -T lines asks for ("GLIBC_2.34"), or null. */
export function highestGlibc(lines) {
  let best = null;
  for (const m of lines.join("\n").matchAll(/GLIBC_(\d+\.\d+(?:\.\d+)?)/g)) {
    const v = m[1];
    if (!best || compareGlibc(v, best) > 0) best = v;
  }
  return best;
}

/** Negative, zero or positive as glibc version `a` is older, the same or newer than `b`. */
export function compareGlibc(a, b) {
  const [x, y] = [glibcParts(a), glibcParts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}
