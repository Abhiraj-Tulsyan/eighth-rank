import { Button, Group, Modal, NumberInput, Radio, SimpleGrid, Stack, Switch, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import {
  MAX_INCREMENT,
  MAX_MINUTES,
  MIN_MINUTES,
  parseTimeControl,
  sameTimeControl,
  TIME_PRESETS,
  type TimeControl,
  timeControlKind,
  timeControlName,
} from "@/features/game/clock";
import type { FriendGameSettings } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import classes from "./FriendGameDialog.module.css";

const CUSTOM = "custom";
const NO_CLOCK = "none";

export interface FriendGameDialogProps {
  opened: boolean;
  onClose(): void;
  onStart(settings: FriendGameSettings): void;
}

/** The tile chosen for a time control: a preset's name, "custom" or "none". */
function choiceFor(control: TimeControl | null): string {
  if (!control) return NO_CLOCK;
  return TIME_PRESETS.some((p) => sameTimeControl(p, control)) ? timeControlName(control) : CUSTOM;
}

/**
 * Two people on this computer: the time for each (a common time control, one
 * of their own, or no clock) and whether the board turns for each player. The
 * choices are remembered.
 */
export function FriendGameDialog({ opened, onClose, onStart }: FriendGameDialogProps) {
  const saved = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [choice, setChoice] = useState(() => choiceFor(saved.friendTimeControl));
  const [minutes, setMinutes] = useState<number | string>(saved.friendTimeControl?.minutes ?? 10);
  const [increment, setIncrement] = useState<number | string>(saved.friendTimeControl?.increment ?? 0);
  const [turnBoard, setTurnBoard] = useState(saved.friendTurnBoard);

  // Start from the remembered choices each time the dialog opens.
  useEffect(() => {
    if (!opened) return;
    setChoice(choiceFor(saved.friendTimeControl));
    setMinutes(saved.friendTimeControl?.minutes ?? 10);
    setIncrement(saved.friendTimeControl?.increment ?? 0);
    setTurnBoard(saved.friendTurnBoard);
  }, [opened, saved.friendTimeControl, saved.friendTurnBoard]);

  const custom = parseTimeControl({ minutes, increment });
  const control: TimeControl | null | undefined =
    choice === NO_CLOCK
      ? null
      : choice === CUSTOM
        ? custom
        : TIME_PRESETS.find((p) => timeControlName(p) === choice);

  const start = () => {
    if (control === undefined) return;
    void update("friendTimeControl", control);
    void update("friendTurnBoard", turnBoard);
    onStart({ timeControl: control, turnBoard });
  };

  const tile = (value: string, name: string, caption: string) => (
    <Radio.Card key={value} value={value} radius="sm" className={classes.tile}>
      <Text fw={700} className={classes.name}>
        {name}
      </Text>
      <Text size="xs" c="dimmed">
        {caption}
      </Text>
    </Radio.Card>
  );

  return (
    <Modal opened={opened} onClose={onClose} title="Play a friend here" centered size="md">
      <Stack gap="md">
        <div>
          <Text size="sm" fw={600} mb={6} id="time-control-label">
            Time for each player
          </Text>
          <Radio.Group value={choice} onChange={setChoice} aria-labelledby="time-control-label">
            <SimpleGrid cols={3} spacing="xs">
              {TIME_PRESETS.map((p) => tile(timeControlName(p), timeControlName(p), timeControlKind(p)))}
              {tile(CUSTOM, "Custom", "Your own")}
              {tile(NO_CLOCK, "No clock", "Take your time")}
            </SimpleGrid>
          </Radio.Group>
          <Text size="xs" c="dimmed" mt={6}>
            Minutes each + seconds added per move. The clocks start after White's first move.
          </Text>
          {choice === CUSTOM && (
            <Group grow mt="sm" align="flex-start">
              <NumberInput
                label="Minutes"
                min={MIN_MINUTES}
                max={MAX_MINUTES}
                allowDecimal={false}
                allowNegative={false}
                clampBehavior="strict"
                value={minutes}
                onChange={setMinutes}
                error={custom ? undefined : `${MIN_MINUTES}–${MAX_MINUTES}`}
              />
              <NumberInput
                label="Seconds per move"
                min={0}
                max={MAX_INCREMENT}
                allowDecimal={false}
                allowNegative={false}
                clampBehavior="strict"
                value={increment}
                onChange={setIncrement}
                error={custom ? undefined : `0–${MAX_INCREMENT}`}
              />
            </Group>
          )}
        </div>
        <Switch
          label="Turn the board for each player"
          description="The player to move sees the board from their side."
          checked={turnBoard}
          onChange={(e) => setTurnBoard(e.currentTarget.checked)}
        />

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={start} disabled={control === undefined}>
            Start game
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
