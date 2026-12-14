import { Alert, Button, Group, Loader, SegmentedControl, Stack, Text, TextInput } from "@mantine/core";
import { IconCheck, IconCopy } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { timeControlName } from "@/features/game/clock";
import { choiceFor, controlFor, TimeControlTiles } from "@/features/play/TimeControlTiles";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { copyText } from "@/lib/clipboard";
import type { ColorChoice, OnlineSetup } from "./backend";
import { codeLife, endMessage } from "./messages";
import classes from "./Online.module.css";
import { useOnlineStore } from "./onlineStore";
import { SupportButton } from "./SupportButton";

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

/**
 * The board's name, only this computer knows it (empty: the code's first
 * group, as the friend's app names it); the pencil renames a board later.
 * Join asks for every game (`always`) and shows that group as soon as the code
 * is typed; Create asks once there are other boards (the first game's window
 * has no room for it in the smallest windows).
 */
export function BoardName({
  value,
  onChange,
  always = false,
}: {
  value: string;
  onChange(name: string): void;
  always?: boolean;
}) {
  const others = useOnlineStore((s) => s.order.length > 0);
  if (!others && !always) return null;
  return (
    <TextInput
      label="Name (only you see it)"
      placeholder="The code's first four letters"
      value={value}
      maxLength={40}
      onChange={(e) => onChange(e.currentTarget.value)}
      data-testid="online-board-name-input"
    />
  );
}

function CreateForm() {
  const saved = useSettingsStore((s) => s.settings);
  const createGame = useOnlineStore((s) => s.createGame);
  const close = useOnlineStore((s) => s.closeDialog);
  const [choice, setChoice] = useState(() => choiceFor(saved.onlineTimeControl));
  const [minutes, setMinutes] = useState<number | string>(saved.onlineTimeControl.minutes);
  const [increment, setIncrement] = useState<number | string>(saved.onlineTimeControl.increment);
  const [color, setColor] = useState<ColorChoice>(saved.onlineColor);
  const [name, setName] = useState("");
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
      <BoardName value={name} onChange={setName} />
      <Group justify="flex-end">
        <Button variant="default" onClick={close}>
          Cancel
        </Button>
        <Button
          disabled={!control}
          onClick={() => control && void createGame({ timeControl: control, color }, name)}
          data-testid="online-create"
        >
          Create game
        </Button>
      </Group>
    </Stack>
  );
}

/**
 * The code to send, its life, and the friend entering it: in the dialog (Done
 * keeps it waiting, in the list at the top right; so does Copy when there is a
 * board to go back to), or on its own board. Cancel gives it up.
 */
export function CodeShown({
  code,
  expiresAt,
  reason,
  friendJoining,
  setup,
  onCancel,
  onDone,
  onCopied,
}: {
  code: string;
  expiresAt: number;
  reason: "new" | "wrongCode" | "friendLeft";
  friendJoining: boolean;
  setup: OnlineSetup;
  onCancel(): void;
  onDone?: () => void;
  /** After the code is copied (the window gets out of the way). */
  onCopied?: () => void;
}) {
  const { timeControl: control, color } = setup;
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const now = useTick(5_000);
  const copy = () =>
    copyText(code).then(
      () => {
        setCopied("yes");
        onCopied?.();
      },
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
        <Button variant="default" onClick={onCancel}>
          Cancel
        </Button>
        {onDone && (
          <Button onClick={onDone} data-testid="online-code-done">
            Done
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** Create a game: the time and your colour, then the code to send. */
export function CreateGame() {
  const step = useOnlineStore((s) => s.create);
  const again = useOnlineStore((s) => s.createAgain);
  const retry = useOnlineStore((s) => s.retryCreate);
  const close = useOnlineStore((s) => s.closeDialog);
  const keepWaiting = useOnlineStore((s) => s.keepWaiting);
  const setup = useOnlineStore((s) => s.lastCreate);
  // A board with a game to go back to: copying the code closes the window (the code waits at the top right).
  const elsewhere = useOnlineStore((s) => s.order.some((id) => id !== s.dialogGame && s.boards[id]?.session));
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
      return (
        setup && (
          <CodeShown
            {...step}
            setup={setup}
            onCancel={close}
            onDone={keepWaiting}
            onCopied={elsewhere ? keepWaiting : undefined}
          />
        )
      );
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
          {step.step === "ended" && step.end.kind === "full" && (
            <SupportButton testId="online-full-support" />
          )}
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
