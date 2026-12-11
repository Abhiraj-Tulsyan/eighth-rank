import { describe, expect, it, vi } from "vitest";
import { useErrorReportStore } from "@/features/errors/errorReportStore";
import { MOVE_SOUND_URL, playMoveSound, setAudioBackend } from "./player";
import { checkSoundAtStart, setStartDecoder } from "./soundCheck";

/** The reports offered (errorReportStore's capture), as module and message. */
function captured() {
  const offered: string[] = [];
  useErrorReportStore.setState({
    capture: async (_kind, module, error) => {
      offered.push(`${module} ${(error as Error).message}`);
    },
  });
  return offered;
}

describe("the start-up sound check", () => {
  it("decodes the move sound once and reports nothing when it decodes", async () => {
    const offered = captured();
    const asked: string[] = [];
    expect(await checkSoundAtStart(true, async (url) => void asked.push(url))).toBe(true);
    expect(asked).toEqual([MOVE_SOUND_URL]);
    expect(offered).toEqual([]);
  });

  it("a sound that cannot be decoded is offered as an error report at once", async () => {
    const offered = captured();
    const broken = async () => {
      throw new DOMException("Unable to decode audio data", "EncodingError");
    };
    expect(await checkSoundAtStart(true, broken)).toBe(false);
    expect(offered).toEqual([
      "sound The sounds cannot be played: the move sound could not be decoded at start: EncodingError: Unable to decode audio data",
    ]);
  });

  it("with sound switched off, or no audio engine (tests), nothing is checked", async () => {
    const offered = captured();
    const asked: string[] = [];
    expect(await checkSoundAtStart(false, async (url) => void asked.push(url))).toBe(true);
    expect(await checkSoundAtStart(true, null)).toBe(true);
    expect(asked).toEqual([]);
    expect(offered).toEqual([]);
  });

  it("uses the decoder swapped in by the browser test build", async () => {
    const offered = captured();
    setStartDecoder(async () => {
      throw new Error("swapped");
    });
    expect(await checkSoundAtStart(true)).toBe(false);
    expect(offered).toHaveLength(1);
  });

  it("one problem, one report: a move's sound failing after the start check reported is not offered again", async () => {
    const offered = captured();
    const broken = async () => {
      throw new DOMException("Unable to decode audio data", "EncodingError");
    };
    await checkSoundAtStart(true, broken);
    setAudioBackend({ play: broken });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await playMoveSound(50);
    expect(offered).toHaveLength(1);
  });
});
