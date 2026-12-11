/**
 * The start-up sound check: with sound on, the move sound is decoded once,
 * silently (an OfflineAudioContext renders nothing to the speakers), the way
 * WebKitGTK decodes every sound. A failure (0.3.2's AppImage carried none of
 * the plugins that decode sound) is offered as an error report at once,
 * before the first move is played.
 */
import { onTestReset } from "@/lib/resettable";
import { MOVE_SOUND_URL, reportSoundFailure } from "./player";

/** Decodes the sound file at `url`; throws when it cannot. */
export type Decoder = (url: string) => Promise<void>;

/** In this window's own audio engine, playing nothing; null where there is none (tests). */
export function windowDecoder(): Decoder | null {
  const Ctor = (globalThis as { OfflineAudioContext?: typeof OfflineAudioContext }).OfflineAudioContext;
  if (!Ctor) return null;
  return async (url) => {
    const bytes = await (await fetch(url)).arrayBuffer();
    await new Ctor(1, 4800, 48000).decodeAudioData(bytes);
  };
}

let swapped: Decoder | null | undefined;
onTestReset(() => setStartDecoder(undefined));

/** Tests and the browser test build swap in a decoder; `undefined` restores the window's own. */
export function setStartDecoder(next: Decoder | null | undefined): void {
  swapped = next;
}

/** Checks once; true when the sound decoded (or there was nothing to check), false when it was reported. */
export async function checkSoundAtStart(
  soundEnabled: boolean,
  decode: Decoder | null = swapped === undefined ? windowDecoder() : swapped,
): Promise<boolean> {
  if (!soundEnabled || !decode) return true;
  try {
    await decode(MOVE_SOUND_URL);
    return true;
  } catch (err) {
    reportSoundFailure("The sounds cannot be played: the move sound could not be decoded at start", err);
    return false;
  }
}
