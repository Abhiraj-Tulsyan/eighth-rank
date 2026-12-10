import { useCallback, useState } from "react";
import { listening, listeningError, meterPercent, roomLabel } from "./listening";
import { stopSpeaking } from "./speech";

export type RoomResult =
  | { kind: "done"; level: number; label: ReturnType<typeof roomLabel> }
  | { kind: "error"; message: string };

/**
 * Two seconds of the room while the player stays quiet: the noise removal
 * learns the room, and the meter shows how loud it is. Used by the voice
 * setup and each time blindfold starts.
 */
export function useRoomCheck() {
  const [busy, setBusy] = useState(false);
  const [meter, setMeter] = useState(0);
  const [result, setResult] = useState<RoomResult | null>(null);

  const run = useCallback(async (): Promise<RoomResult> => {
    setBusy(true);
    setResult(null);
    setMeter(0);
    let outcome: RoomResult;
    try {
      await stopSpeaking();
      const level = await listening().calibrate((l) => setMeter(meterPercent(l)));
      outcome = { kind: "done", level, label: roomLabel(level) };
    } catch (err) {
      outcome = { kind: "error", message: listeningError(err) };
    }
    setBusy(false);
    setMeter(0);
    setResult(outcome);
    return outcome;
  }, []);

  return { busy, meter, result, run };
}
