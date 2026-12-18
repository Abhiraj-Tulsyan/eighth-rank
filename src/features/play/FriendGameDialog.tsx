import { Button, Group, Modal, Stack, Switch } from "@mantine/core";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { FriendGameSettings } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { choiceFor, controlFor, TimeControlTiles } from "./TimeControlTiles";

export interface FriendGameDialogProps {
  opened: boolean;
  resume?: ReactNode;
  onClose(): void;
  onStart(settings: FriendGameSettings): void;
}

/**
 * Two people on this computer: the time for each (a common time control, one
 * of their own, or no clock) and whether the board turns for each player. The
 * choices are remembered.
 */
export function FriendGameDialog({ opened, onClose, onStart, resume }: FriendGameDialogProps) {
  const saved = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [choice, setChoice] = useState(() => choiceFor(saved.friendTimeControl));
  const [minutes, setMinutes] = useState<number | string>(saved.friendTimeControl?.minutes ?? 10);
  const [increment, setIncrement] = useState<number | string>(saved.friendTimeControl?.increment ?? 0);
  const [turnBoard, setTurnBoard] = useState(saved.friendTurnBoard);

  // Start from the remembered choices each time the dialog opens, and only then: settings that
  // arrive while it is open (still loading at start) must not undo what the player just chose.
  const wasOpen = useRef(false);
  useEffect(() => {
    const justOpened = opened && !wasOpen.current;
    wasOpen.current = opened;
    if (!justOpened) return;
    setChoice(choiceFor(saved.friendTimeControl));
    setMinutes(saved.friendTimeControl?.minutes ?? 10);
    setIncrement(saved.friendTimeControl?.increment ?? 0);
    setTurnBoard(saved.friendTurnBoard);
  }, [opened, saved.friendTimeControl, saved.friendTurnBoard]);

  const control = controlFor(choice, minutes, increment);

  const start = () => {
    if (control === undefined) return;
    void update("friendTimeControl", control);
    void update("friendTurnBoard", turnBoard);
    onStart({ timeControl: control, turnBoard });
  };

  return (
    <Modal opened={opened} onClose={onClose} title="Play a friend here" centered size="md">
      <Stack gap="md">
        {resume}
        <TimeControlTiles
          choice={choice}
          onChoice={setChoice}
          minutes={minutes}
          onMinutes={setMinutes}
          increment={increment}
          onIncrement={setIncrement}
          noClock
          labelId="time-control-label"
          label="Time for each player"
        />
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
