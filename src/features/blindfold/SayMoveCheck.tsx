import { Alert, Button, Group, Progress, Text } from "@mantine/core";
import { IconCheck, IconMicrophone } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { listening, listeningError, meterPercent } from "./listening";
import { stopSpeaking } from "./speech";
import { legalMoveInfos, routePhrase } from "./spokenMoves";

/** After 1.e4 e5: every one of these moves is legal for White. */
const CHECK_FEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

export const CHECK_MOVES = [
  { say: "knight f3", san: "Nf3" },
  { say: "bishop c4", san: "Bc4" },
  { say: "queen h5", san: "Qh5" },
  { say: "d4", san: "d4" },
  { say: "knight c3", san: "Nc3" },
] as const;

export type CheckMove = (typeof CHECK_MOVES)[number];

export type CheckResult =
  | { kind: "ok"; heard: string }
  | { kind: "wrong"; heard: string }
  | { kind: "nothing" }
  | { kind: "error"; message: string };

/**
 * "Say: knight f3": listens once, with a level meter, and says whether the
 * move it heard is the one asked for (matched like a real move would be).
 */
export function SayMoveCheck({
  target,
  onResult,
}: {
  target: CheckMove;
  onResult?: (result: CheckResult) => void;
}) {
  const legal = useMemo(() => legalMoveInfos(CHECK_FEN), []);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState(0);
  const [result, setResult] = useState<CheckResult | null>(null);

  const check = async () => {
    setResult(null);
    setLevel(0);
    setBusy(true);
    let outcome: CheckResult;
    try {
      await stopSpeaking();
      await listening().cue();
      const words = await listening().listen((event) => {
        if (event.kind === "level") setLevel(meterPercent(event.level));
      });
      if (!words) outcome = { kind: "nothing" };
      else {
        const heard = routePhrase(legal, words);
        outcome = {
          kind: heard.kind === "move" && heard.move.san === target.san ? "ok" : "wrong",
          heard: words,
        };
      }
    } catch (err) {
      outcome = { kind: "error", message: listeningError(err) };
    }
    setBusy(false);
    setLevel(0);
    setResult(outcome);
    onResult?.(outcome);
  };

  return (
    <div data-testid="say-move-check">
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm">
          Say: <b data-testid="say-move-target">“{target.say}”</b>
        </Text>
        <Button
          size="xs"
          leftSection={<IconMicrophone size={14} />}
          onClick={() => void check()}
          loading={busy}
          variant={result?.kind === "ok" ? "default" : "filled"}
        >
          {result ? "Again" : "Start"}
        </Button>
      </Group>
      <Progress mt={6} value={level} aria-label="Microphone level" color={level > 50 ? "teal" : "gray"} />
      {result?.kind === "ok" && (
        <Alert mt={6} py={6} color="teal" icon={<IconCheck size={16} />} data-testid="say-move-result">
          Heard “{result.heard}”: right.
        </Alert>
      )}
      {result?.kind === "wrong" && (
        <Alert mt={6} py={6} color="orange" data-testid="say-move-result">
          Heard “{result.heard}”, not {target.say}. Try again, a little closer to the microphone.
        </Alert>
      )}
      {result?.kind === "nothing" && (
        <Alert mt={6} py={6} color="orange" data-testid="say-move-result">
          Nothing was heard. If the bar did not move when you spoke, it is listening to another microphone:
          change it in your system's sound settings.
        </Alert>
      )}
      {result?.kind === "error" && (
        <Alert mt={6} py={6} color="red" data-testid="say-move-result">
          {result.message}
        </Alert>
      )}
    </div>
  );
}
