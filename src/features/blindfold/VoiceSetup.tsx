import { Alert, Button, Group, List, Progress, Stack, Stepper, Text } from "@mantine/core";
import { IconCheck, IconVolume } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useSettingsStore } from "@/features/settings/settingsStore";
import {
  type AudioDevices,
  listening,
  listeningError,
  useVoiceStore,
  voicePackInstalled,
  voicePackMissingMb,
} from "./listening";
import { keyLabel } from "./listenKey";
import { useRoomCheck } from "./roomCheck";
import { CHECK_MOVES, type CheckMove, type CheckResult, SayMoveCheck } from "./SayMoveCheck";
import { say } from "./speech";

/** What the voice pack holds, as the setup describes it. */
export const PACK_PARTS = {
  listening: "Speech recognition: Cohere Transcribe 2.0 Nano, Apache-2.0 licence",
  speaking: "Voice: Kokoro 82M, the “Heart” voice, Apache-2.0 licence",
};

/** Three different moves to say. */
export function pickThree(random: () => number = Math.random): CheckMove[] {
  const moves = [...CHECK_MOVES];
  for (let i = moves.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [moves[i], moves[j]] = [moves[j] as CheckMove, moves[i] as CheckMove];
  }
  return moves.slice(0, 3);
}

/** How many of the three moves must be heard right to go on. */
export const MOVES_NEEDED = 2;

/**
 * Settings → Blindfold → Voice setup: download the voice pack once, check
 * the microphone (the room, then three moves said aloud), hear the voice.
 */
export function VoiceSetup({ pick = pickThree }: { pick?: () => CheckMove[] }) {
  const status = useVoiceStore((s) => s.status);
  const refresh = useVoiceStore((s) => s.refresh);
  const voiceReady = useSettingsStore((s) => s.settings.voiceReady);
  const listenKey = useSettingsStore((s) => s.settings.listenKey);
  const update = useSettingsStore((s) => s.update);
  const [running, setRunning] = useState(false);
  const [step, setStep] = useState(0);
  const [download, setDownload] = useState<number | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [devices, setDevices] = useState<AudioDevices | null>(null);
  const [moves, setMoves] = useState<CheckMove[]>(() => pick());
  const [results, setResults] = useState<Record<string, CheckResult["kind"]>>({});
  const room = useRoomCheck();
  const installed = voicePackInstalled(status);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  useEffect(() => {
    if (step === 1)
      listening()
        .devices()
        .then(setDevices, () => setDevices({ microphone: null, speaker: null }));
  }, [step]);

  const start = () => {
    setRunning(true);
    setStep(installed ? 1 : 0);
    setMoves(pick());
    setResults({});
  };

  const startDownload = async () => {
    setDownloadError(null);
    setDownload(0);
    try {
      await listening().download(setDownload);
      await refresh();
      setStep(1);
    } catch (err) {
      setDownloadError(listeningError(err).replace("Listening failed", "The download failed"));
    } finally {
      setDownload(null);
    }
  };

  const passed = Object.values(results).filter((r) => r === "ok").length;

  if (voiceReady && installed && !running) {
    return (
      <Stack gap="xs" data-testid="voice-setup">
        <Text size="sm" c="teal" fw={600}>
          <IconCheck size={14} /> Voice is set up. In a blindfold game, press {keyLabel(listenKey)} and say
          your move.
        </Text>
        <Group>
          <Button size="xs" variant="default" onClick={start}>
            Run the setup again
          </Button>
        </Group>
      </Stack>
    );
  }

  if (!running) {
    return (
      <Stack gap="xs" data-testid="voice-setup">
        <Text size="sm">
          Speak your moves and hear the computer's, with no internet: set up voice once. It downloads the
          voice pack ({voicePackMissingMb(status) || "about 970"} MB, one time), checks your microphone and
          plays the voice.
        </Text>
        <Group>
          <Button size="sm" onClick={start}>
            Set up voice
          </Button>
        </Group>
      </Stack>
    );
  }

  return (
    <Stack gap="md" data-testid="voice-setup">
      <Stepper active={step} size="sm" allowNextStepsSelect={false}>
        <Stepper.Step label="Download" description="One time">
          <Stack gap="xs" mt="sm">
            {installed ? (
              <Text size="sm" c="teal">
                <IconCheck size={14} /> The voice pack is downloaded.
              </Text>
            ) : (
              <>
                <Text size="sm">
                  The voice pack runs on this computer; your voice is never sent anywhere. It is downloaded
                  once ({voicePackMissingMb(status)} MB) from Hugging Face, and every file is checked against
                  its published fingerprint (SHA-256).
                </Text>
                <List size="sm">
                  <List.Item>{PACK_PARTS.listening}</List.Item>
                  {status?.speaking ? (
                    <List.Item>{PACK_PARTS.speaking}</List.Item>
                  ) : (
                    <List.Item>Voice: this computer's own voice (nothing to download)</List.Item>
                  )}
                </List>
                {download !== null && <Progress value={download} animated aria-label="Download progress" />}
                {downloadError && (
                  <Alert color="red" py={6} data-testid="voice-download-error">
                    {downloadError}
                  </Alert>
                )}
              </>
            )}
            <Group justify="flex-end">
              {installed ? (
                <Button size="xs" onClick={() => setStep(1)}>
                  Next
                </Button>
              ) : (
                <Button size="xs" onClick={() => void startDownload()} loading={download !== null}>
                  Download
                </Button>
              )}
            </Group>
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Microphone" description="Room and three moves">
          <Stack gap="sm" mt="sm">
            <div data-testid="voice-devices">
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
              <Text size="sm">First the room: press the button and stay quiet for 2 seconds.</Text>
              <Button size="xs" variant="default" onClick={() => void room.run()} loading={room.busy}>
                Check the room
              </Button>
            </Group>
            {room.busy && <Progress value={room.meter} aria-label="Room level" color="gray" />}
            {room.result?.kind === "done" && (
              <Text size="sm" data-testid="room-result">
                Room: {room.result.label}.{" "}
                {room.result.label === "noisy"
                  ? "Listening will still work; speak a little closer to the microphone."
                  : "The noise removal has learned it."}
              </Text>
            )}
            {room.result?.kind === "error" && (
              <Alert color="red" py={6} data-testid="room-result">
                {room.result.message}
              </Alert>
            )}
            {room.result?.kind === "done" && (
              <Stack gap="sm">
                <Text size="sm">Now say each move ({MOVES_NEEDED} of 3 must be heard right).</Text>
                {moves.map((m) => (
                  <SayMoveCheck
                    key={m.san}
                    target={m}
                    onResult={(r) => setResults((prev) => ({ ...prev, [m.san]: r.kind }))}
                  />
                ))}
              </Stack>
            )}
            <Group justify="space-between">
              <Button size="xs" variant="subtle" onClick={() => setStep(0)}>
                Back
              </Button>
              <Button size="xs" onClick={() => setStep(2)} disabled={passed < MOVES_NEEDED}>
                Next
              </Button>
            </Group>
          </Stack>
        </Stepper.Step>

        <Stepper.Step label="Voice" description="Hear a move">
          <Stack gap="sm" mt="sm">
            <Group justify="space-between" wrap="nowrap">
              <Text size="sm">Play a move in the app's voice: “knight takes e5, check”.</Text>
              <Button
                size="xs"
                variant="default"
                leftSection={<IconVolume size={14} />}
                onClick={() => void say("knight takes e 5, check")}
              >
                Play
              </Button>
            </Group>
            <Group justify="space-between">
              <Button size="xs" variant="subtle" onClick={() => setStep(1)}>
                Back
              </Button>
              <Button
                size="xs"
                onClick={() => {
                  void update("voiceReady", true);
                  setRunning(false);
                }}
              >
                Finish
              </Button>
            </Group>
          </Stack>
        </Stepper.Step>
      </Stepper>
    </Stack>
  );
}
