import {
  Button,
  Checkbox,
  FocusTrap,
  Group,
  Modal,
  Paper,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { useState } from "react";
import {
  acknowledgeSafety,
  allowed,
  answerAge,
  changePermission,
  lockedMessage,
  useFamily,
} from "@/lib/family";

const failed = "Couldn’t save the setting. Try again.";
export function AgeQuestion() {
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  async function choose(value: boolean) {
    try {
      if (saving) return;
      setSaving(true);
      await answerAge(value);
    } catch {
      setSaving(false);
      setError(true);
    }
  }
  return (
    <Modal
      opened
      centered
      title="Are you 13 or older?"
      withCloseButton={false}
      closeOnEscape={false}
      closeOnClickOutside={false}
      onClose={() => {}}
    >
      <FocusTrap.InitialFocus />
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          8th Rank saves your answer locally.
        </Text>
        {error && (
          <Text role="alert" c="red">
            {failed}
          </Text>
        )}
        <Group grow>
          <Button disabled={saving} variant="default" onClick={() => choose(true)}>
            Yes
          </Button>
          <Button disabled={saving} variant="default" onClick={() => choose(false)}>
            No
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
export function useOnlineEntry() {
  const [proceed, setProceed] = useState<(() => void) | null>(null);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState(false);
  const family = useFamily();
  function enter(next: () => void) {
    const { age, safety } = useFamily.getState();
    if (age === null) return;
    if (age === "child" && !safety) return setProceed(() => next);
    next();
  }
  function close() {
    setProceed(null);
    setChecked(false);
    setError(false);
  }
  const prompt =
    !proceed || family.age !== "child" || family.safety ? null : (
      <Modal opened centered title="Play safely" onClose={close}>
        <Stack gap="md">
          <Text size="sm">
            Use codes only with people you know. Keep your address, school and phone number private. Never
            meet someone from a game on your own.
          </Text>
          {!allowed(family) && (
            <Text size="sm" c="dimmed">
              {lockedMessage}
            </Text>
          )}
          <Checkbox
            checked={checked}
            onChange={(e) => setChecked(e.currentTarget.checked)}
            label="I understand"
          />
          {error && (
            <Text c="red" role="alert">
              {failed}
            </Text>
          )}
          <Button
            disabled={!checked}
            onClick={async () => {
              try {
                await acknowledgeSafety();
                close();
                proceed();
              } catch {
                setError(true);
                return;
              }
            }}
          >
            Continue
          </Button>
        </Stack>
      </Modal>
    );
  return { enter, prompt };
}

export function ParentControls({ busy }: { busy: boolean }) {
  const { pin, enabled } = useFamily();
  const [opened, setOpened] = useState(false);
  const [digits, setDigits] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const blocked = enabled && busy;
  const action = enabled ? "Turn off communication" : "Allow communication";
  function reset() {
    setOpened(false);
    setDigits("");
    setRepeat("");
    setError(null);
  }
  async function submit() {
    if (pending || blocked) return;
    setPending(true);
    try {
      const problem = await changePermission(digits, repeat);
      if (problem) {
        setError(problem);
        setDigits("");
        setRepeat("");
      } else reset();
    } catch {
      setError(failed);
    } finally {
      setPending(false);
    }
  }
  const field = { type: "password", inputMode: "numeric", autoComplete: "off", maxLength: 6 } as const;
  return (
    <Paper withBorder p="md">
      <Group justify="space-between">
        <Title order={4}>Parent controls</Title>
        <Button variant="light" size="compact-sm" onClick={() => setOpened(true)}>
          Manage
        </Button>
      </Group>
      <Text size="sm" mt={6}>
        Communication is {enabled ? "on" : "off"}.
      </Text>
      <Modal
        opened={opened}
        onClose={() => {
          if (!pending) reset();
        }}
        centered
        title="Parent controls"
      >
        <Stack gap="sm">
          <Text size="sm">
            Allow chat and voice calls with people you play with. Chess and puzzles always work.
          </Text>
          {blocked ? (
            <Text size="sm">
              Finish your online game, chat, call or session before turning communication off.
            </Text>
          ) : (
            <>
              {!pin && (
                <Text size="sm">
                  Parents, choose a six-digit PIN and keep it private. You’ll only need it to change this
                  setting.
                </Text>
              )}
              <TextInput
                {...field}
                label={pin ? "Parent PIN" : "Create parent PIN"}
                value={digits}
                onChange={(e) => setDigits(e.currentTarget.value)}
              />
              {!pin && (
                <TextInput
                  {...field}
                  label="Confirm PIN"
                  value={repeat}
                  onChange={(e) => setRepeat(e.currentTarget.value)}
                />
              )}
              {error && (
                <Text role="alert" size="sm" c="red">
                  {error}
                </Text>
              )}
              <Button loading={pending} onClick={() => void submit()}>
                {action}
              </Button>
            </>
          )}
        </Stack>
      </Modal>
    </Paper>
  );
}
