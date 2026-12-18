import { Button, Group, Modal, SegmentedControl, Slider, Stack, Text } from "@mantine/core";
import { type ReactNode, useEffect, useState } from "react";
import type { ColorChoice, ComputerGameSettings } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { COMPUTER_LEVELS, computerLevel } from "./levels";

export interface ComputerGameDialogProps {
  opened: boolean;
  resume?: ReactNode;
  onClose(): void;
  onStart(settings: ComputerGameSettings): void;
}

/** Choose your colour and the computer's level. The choices are remembered. */
export function ComputerGameDialog({ opened, onClose, onStart, resume }: ComputerGameDialogProps) {
  const saved = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [color, setColor] = useState<ColorChoice>(saved.newGameColor);
  const [level, setLevel] = useState(saved.newGameLevel);

  // Start from the remembered choices each time the dialog opens.
  useEffect(() => {
    if (!opened) return;
    setColor(saved.newGameColor);
    setLevel(saved.newGameLevel);
  }, [opened, saved.newGameColor, saved.newGameLevel]);

  const info = computerLevel(level);

  const start = () => {
    void update("newGameColor", color);
    void update("newGameLevel", level);
    onStart({ color, level });
  };

  return (
    <Modal opened={opened} onClose={onClose} title="Play the computer" centered size="md">
      <Stack gap="lg">
        {resume}
        <div>
          <Text size="sm" fw={600} mb={6}>
            You play
          </Text>
          <SegmentedControl
            fullWidth
            aria-label="You play"
            value={color}
            onChange={(v) => setColor(v as ColorChoice)}
            data={[
              { label: "White", value: "white" },
              { label: "Random", value: "random" },
              { label: "Black", value: "black" },
            ]}
          />
        </div>
        <div>
          <Group justify="space-between" mb={6}>
            <Text size="sm" fw={600} id="level-label">
              Computer level
            </Text>
            <Text size="sm" data-testid="level-description">
              {info.level} · {info.name} ({info.rating})
            </Text>
          </Group>
          <Slider
            aria-labelledby="level-label"
            min={1}
            max={COMPUTER_LEVELS.length}
            step={1}
            value={level}
            onChange={setLevel}
            marks={COMPUTER_LEVELS.map((l) => ({ value: l.level, label: String(l.level) }))}
            label={(v) => computerLevel(v).name}
            mb="md"
          />
        </div>

        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={start}>Start game</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
