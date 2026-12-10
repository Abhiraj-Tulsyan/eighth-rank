import { Alert, Button, Group, Modal, Progress, Stack, Text } from "@mantine/core";
import { IconCheck, IconMicrophone, IconVolume } from "@tabler/icons-react";
import { useEffect, useMemo, useState } from "react";
import {
  type AudioDevices,
  listening,
  listeningError,
  meterPercent,
  type VoiceModelStatus,
} from "./listening";
import { say, stopSpeaking } from "./speech";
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

type Result =
  | { kind: "ok"; heard: string }
  | { kind: "wrong"; heard: string }
  | { kind: "nothing" }
  | { kind: "error"; message: string };

interface MicCheckDialogProps {
  opened: boolean;
  onClose: () => void;
  /** Picks which move to ask for (tests pass a fixed one). */
  pick?: () => number;
}

/**
 * Checks blindfold's voice before playing: shows which microphone and speaker
 * the app uses, plays a move out loud, then asks for a move to be said and
 * shows how loud the microphone is and what it heard.
 */
export function MicCheckDialog({
  opened,
  onClose,
  pick = () => Math.floor(Math.random() * CHECK_MOVES.length),
}: MicCheckDialogProps) {
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [model, setModel] = useState<VoiceModelStatus | null>(null);
  const [download, setDownload] = useState<number | null>(null);
  const [listeningNow, setListeningNow] = useState(false);
  const [level, setLevel] = useState(0);
  const [result, setResult] = useState<Result | null>(null);
  const [asked, setAsked] = useState(0);
  const legal = useMemo(() => legalMoveInfos(CHECK_FEN), []);
  const target = CHECK_MOVES[asked] ?? CHECK_MOVES[0];

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new move each time it opens
  useEffect(() => {
    if (!opened) return;
    setResult(null);
    setAsked(pick());
    listening()
      .devices()
      .then(setDevices, () => setDevices({ microphone: null, speaker: null }));
    listening()
      .modelStatus()
      .then(setModel, () => setModel(null));
  }, [opened]);

  const startDownload = async () => {
    setDownload(0);
    try {
      await listening().downloadModel(setDownload);
      setModel((m) => (m ? { ...m, installed: true } : m));
    } catch (err) {
      setResult({ kind: "error", message: listeningError(err) });
    } finally {
      setDownload(null);
    }
  };

  const check = async () => {
    setResult(null);
    setLevel(0);
    setListeningNow(true);
    try {
      await stopSpeaking();
      await listening().cue();
      const words = await listening().listen((event) => {
        if (event.kind === "level") setLevel(meterPercent(event.level));
      });
      if (!words) setResult({ kind: "nothing" });
      else {
        const heard = routePhrase(legal, words);
        setResult({
          kind: heard.kind === "move" && heard.move.san === target.san ? "ok" : "wrong",
          heard: words,
        });
      }
    } catch (err) {
      setResult({ kind: "error", message: listeningError(err) });
    } finally {
      setListeningNow(false);
      setLevel(0);
    }
  };

  const close = () => {
    if (listeningNow) void listening().cancel();
    onClose();
  };

  return (
    <Modal opened={opened} onClose={close} title="Check your microphone and voice" centered size="md">
      <Stack gap="md">
        <div data-testid="mic-check-devices">
          <Text size="sm">
            <b>Microphone:</b> {devices ? (devices.microphone ?? "none found") : "…"}
          </Text>
          <Text size="sm">
            <b>Speaker:</b> {devices ? (devices.speaker ?? "unknown") : "…"}
          </Text>
          <Text size="xs" c="dimmed">
            These are your system's chosen devices; change them in the system's sound settings.
          </Text>
        </div>

        <Group justify="space-between" wrap="nowrap">
          <Text size="sm">1. Hear the voice say a move.</Text>
          <Button
            size="xs"
            variant="default"
            leftSection={<IconVolume size={14} />}
            onClick={() => void say("knight takes e 5, check")}
          >
            Play
          </Button>
        </Group>

        {model && !model.installed ? (
          <Stack gap="xs">
            <Text size="sm">
              2. Listening needs a one-time download of the speech model ({model.downloadMb} MB, Whisper, MIT
              licence). After that it works offline; your voice never leaves this computer.
            </Text>
            {download !== null && <Progress value={download} animated aria-label="Download progress" />}
            <Group justify="flex-end">
              <Button size="xs" onClick={() => void startDownload()} loading={download !== null}>
                Download
              </Button>
            </Group>
          </Stack>
        ) : (
          <Stack gap="xs">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">
                2. Press Start, then say: <b data-testid="mic-check-target">“{target.say}”</b>
              </Text>
              <Button
                size="xs"
                leftSection={<IconMicrophone size={14} />}
                onClick={() => void check()}
                loading={listeningNow}
                disabled={!model}
              >
                Start
              </Button>
            </Group>
            <Progress value={level} aria-label="Microphone level" color={level > 50 ? "teal" : "gray"} />
          </Stack>
        )}

        {result?.kind === "ok" && (
          <Alert color="teal" icon={<IconCheck size={16} />} data-testid="mic-check-result">
            Heard “{result.heard}”. Your microphone works.
          </Alert>
        )}
        {result?.kind === "wrong" && (
          <Alert color="orange" data-testid="mic-check-result">
            Heard “{result.heard}”, not {target.say}. Try again, a little closer to the microphone.
          </Alert>
        )}
        {result?.kind === "nothing" && (
          <Alert color="orange" data-testid="mic-check-result">
            Nothing was heard. If the bar above did not move when you spoke, the microphone above is not the
            one you speak into: change it in your system's sound settings.
          </Alert>
        )}
        {result?.kind === "error" && (
          <Alert color="red" data-testid="mic-check-result">
            {result.message}
          </Alert>
        )}

        <Group justify="flex-end">
          <Button onClick={close} variant={result?.kind === "ok" ? "filled" : "default"}>
            {result?.kind === "ok" ? "Confirm" : "Close"}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
