import { Button, Group, Modal, SegmentedControl, Slider, Stack, Text } from "@mantine/core";
import { type ReactNode, useEffect, useState } from "react";
import type { ColorChoice, ComputerGameSettings } from "@/features/game/gameStore";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { COMPUTER_LEVELS, computerLevel } from "./levels";
import { MAIA_RATINGS } from "./maia";

export interface ComputerGameDialogProps {
  opened: boolean;
  resume?: ReactNode;
  onClose(): void;
  onStart(settings: ComputerGameSettings): void;
}

/** Choose your colour, who plays against you and how strong. The choices are remembered. */
export function ComputerGameDialog({ opened, onClose, onStart, resume }: ComputerGameDialogProps) {
  const saved = useSettingsStore((s) => s.settings);
  const update = useSettingsStore((s) => s.update);
  const [color, setColor] = useState<ColorChoice>(saved.newGameColor);
  const [level, setLevel] = useState(saved.newGameLevel);
  const [opponent, setOpponent] = useState(saved.newGameOpponent);
  const [rating, setRating] = useState(saved.newGameMaiaRating);

  // Start from the remembered choices each time the dialog opens.
  useEffect(() => {
    if (!opened) return;
    setColor(saved.newGameColor);
    setLevel(saved.newGameLevel);
    setOpponent(saved.newGameOpponent);
    setRating(saved.newGameMaiaRating);
  }, [opened, saved.newGameColor, saved.newGameLevel, saved.newGameOpponent, saved.newGameMaiaRating]);

  const info = computerLevel(level);

  const start = () => {
    void update("newGameColor", color);
    void update("newGameLevel", level);
    void update("newGameOpponent", opponent);
    void update("newGameMaiaRating", rating);
    onStart({ color, level, maia: opponent === "maia" ? rating : null });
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
          <Text size="sm" fw={600} mb={6}>
            Opponent
          </Text>
          <SegmentedControl
            fullWidth
            aria-label="Opponent"
            value={opponent}
            onChange={(v) => setOpponent(v as typeof opponent)}
            data={[
              { label: "Stockfish", value: "stockfish" },
              { label: "Maia", value: "maia" },
            ]}
          />
          <Text size="xs" c="dimmed" mt={6} data-testid="opponent-description">
            {opponent === "maia"
              ? "Plays like people with this rating, mistakes too."
              : "A chess engine. Level 8 is its full strength."}
          </Text>
        </div>
        <div>
          <Group justify="space-between" mb={6}>
            <Text size="sm" fw={600}>
              {opponent === "maia" ? "Maia's rating" : "Computer level"}
            </Text>
            <Text size="sm" data-testid="level-description">
              {opponent === "maia" ? rating : `${info.level} · ${info.name} (${info.rating})`}
            </Text>
          </Group>
          {opponent === "maia" ? (
            <Slider
              key="maia"
              thumbLabel="Maia's rating"
              min={MAIA_RATINGS[0]}
              max={MAIA_RATINGS.at(-1)}
              step={200}
              value={rating}
              onChange={setRating}
              // Every second one is named: eleven do not fit on a phone.
              marks={MAIA_RATINGS.map((r, i) => ({ value: r, label: i % 2 === 0 ? String(r) : undefined }))}
              label={null}
              mb="md"
              mx={8} // so that "600" and "2600" end where the other controls do
            />
          ) : (
            <Slider
              key="stockfish"
              thumbLabel="Computer level"
              min={1}
              max={COMPUTER_LEVELS.length}
              step={1}
              value={level}
              onChange={setLevel}
              marks={COMPUTER_LEVELS.map((l) => ({ value: l.level, label: String(l.level) }))}
              label={(v) => computerLevel(v).name}
              mb="md"
            />
          )}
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
