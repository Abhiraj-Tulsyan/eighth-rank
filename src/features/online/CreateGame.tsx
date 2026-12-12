import { Alert, Button, Group, Loader, SegmentedControl, Stack, Text } from "@mantine/core";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { timeControlName } from "@/features/game/clock";
import { choiceFor, controlFor, TimeControlTiles } from "@/features/play/TimeControlTiles";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { copyText } from "@/lib/clipboard";
import type { ColorChoice } from "./backend";
import { codeLife, endMessage } from "./messages";
import classes from "./Online.module.css";
import { useOnlineStore } from "./onlineStore";

const COLORS: { value: ColorChoice; label: string }[] = [
  { value: "white", label: "White" },
  { value: "random", label: "Random" },
  { value: "black", label: "Black" },
];

/** Redraws every few seconds (a code's life, an away timer). */
export function useTick(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

function CreateForm() {
  const saved = useSettingsStore((s) => s.settings);
  const createGame = useOnlineStore((s) => s.createGame);
  const close = useOnlineStore((s) => s.closeDialog);
  const [choice, setChoice] = useState(() => choiceFor(saved.onlineTimeControl));
  const [minutes, setMinutes] = useState<number | string>(saved.onlineTimeControl.minutes);
  const [increment, setIncrement] = useState<number | string>(saved.onlineTimeControl.increment);
  const [color, setColor] = useState<ColorChoice>(saved.onlineColor);
  const control = controlFor(choice, minutes, increment);

  return (
    <Stack gap="md">
      <TimeControlTiles
        choice={choice}
        onChoice={setChoice}
        minutes={minutes}
        onMinutes={setMinutes}
        increment={increment}
        onIncrement={setIncrement}
        noClock={false}
        labelId="online-time-label"
        label="Time for each player"
      />
      <div>
        <Text size="sm" fw={600} mb={6} id="online-color-label">
          Your colour
        </Text>
        <SegmentedControl
          fullWidth
          aria-labelledby="online-color-label"
          value={color}
          onChange={(v) => setColor(v as ColorChoice)}
          data={COLORS}
        />
      </div>
      <Group justify="flex-end">
        <Button variant="default" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!control}
          onClick={() => control && void createGame({ timeControl: control, color })}
          data-testid="online-create"
        >
          Create game
        </Button>
      </Group>
    </Stack>
  );
}

function CodeShown({
  code,
  expiresAt,
  reason,
  friendJoining,
}: {
  code: string;
  expiresAt: number;
  reason: "new" | "wrongCode" | "friendLeft";
  friendJoining: boolean;
}) {
  const close = useOnlineStore((s) => s.closeDialog);
  const control = useSettingsStore((s) => s.settings.onlineTimeControl);
  const color = useSettingsStore((s) => s.settings.onlineColor);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const now = useTick(5_000);
  const copy = () =>
    copyText(code).then(
      () => setCopied("yes"),
      () => setCopied("failed"),
    );

  return (
    <Stack gap="sm" data-testid="online-code">
      <Text size="sm">Send this code to your friend. It works once, for 30 minutes.</Text>
      <Group gap="sm" wrap="wrap">
        <span className={classes.code} data-testid="online-code-text">
          {code}
        </span>
        <Button
          variant="default"
          leftSection={copied === "yes" ? <IconCheck size={16} /> : <IconCopy size={16} />}
          onClick={() => void copy()}
          data-testid="online-copy-code"
        >
          {copied === "yes" ? "Copied" : "Copy"}
        </Button>
      </Group>
      {copied === "failed" && (
        <Text size="xs" c="red">
          The code could not be copied. Select it and copy it by hand.
        </Text>
      )}
      <Text size="xs" c="dimmed" data-testid="online-code-life">
        {timeControlName(control)}, you play{" "}
        {color === "random" ? "a colour drawn at random" : color === "white" ? "White" : "Black"}. The code
        works for {codeLife(expiresAt, now)} more.
      </Text>
      {reason === "wrongCode" && (
        <Alert color="yellow" variant="light" data-testid="online-new-code">
          Someone entered a wrong code. Here is a new one.
        </Alert>
      )}
      {reason === "friendLeft" && (
        <Alert color="gray" variant="light">
          Your friend left before the game started. The same code works again.
        </Alert>
      )}
      <Group gap="xs" data-testid="online-waiting">
        <Loader size="xs" />
        <Text size="sm">
          {friendJoining ? "Your friend is entering the code…" : "Waiting for your friend…"}
        </Text>
      </Group>
      <Group justify="flex-end">
        <Button variant="default" onClick={close}>
          Cancel
        </Button>
      </Group>
    </Stack>
  );
}

/** Create a game: the time and your colour, then the code to send. */
export function CreateGame() {
  const step = useOnlineStore((s) => s.create);
  const again = useOnlineStore((s) => s.createAgain);
  const retry = useOnlineStore((s) => s.retryCreate);
  switch (step.step) {
    case "form":
      return <CreateForm />;
    case "creating":
      return (
        <Stack gap="sm">
          <Group gap="xs">
            <Loader size="xs" />
            <Text size="sm">Making a code…</Text>
          </Group>
        </Stack>
      );
    case "waiting":
      return <CodeShown {...step} />;
    case "ended":
    case "failed":
      return (
        <Stack gap="sm">
          <Alert
            color={step.step === "failed" ? "red" : "yellow"}
            variant="light"
            data-testid="online-create-ended"
          >
            {step.step === "ended"
              ? endMessage(step.end, false)
              : `The game could not be made: ${step.message}`}
          </Alert>
          <Group justify="flex-end">
            {step.step === "ended" && step.end.kind === "unreachable" ? (
              <>
                <Button variant="default" onClick={again}>
                  Back
                </Button>
                <Button onClick={() => void retry()} data-testid="online-retry">
                  Retry
                </Button>
              </>
            ) : (
              <Button onClick={again}>Make a new code</Button>
            )}
          </Group>
        </Stack>
      );
  }
}
