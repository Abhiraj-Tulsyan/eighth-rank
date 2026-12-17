import { Button, Paper, Slider, Switch, Text, Title } from "@mantine/core";
import { IconPlayerPlay } from "@tabler/icons-react";
import { playMoveSound } from "@/features/sound/player";
import { useSettingsStore } from "./settingsStore";

export function BoardSoundSettings({ compact = false }: { compact?: boolean }) {
  const { settings, update } = useSettingsStore();
  return (
    <>
      <Paper withBorder p="md">
        <Title order={4} mb="sm">
          Board
        </Title>
        <Switch
          label={compact ? "Board coordinates" : "Show coordinates (a–h, 1–8)"}
          checked={settings.boardCoordinates}
          onChange={(e) => void update("boardCoordinates", e.currentTarget.checked)}
        />
      </Paper>

      <Paper withBorder p="md">
        <Title order={4} mb="sm">
          Sound
        </Title>
        <Switch
          label="Play sounds for moves"
          checked={settings.soundEnabled}
          onChange={(e) => void update("soundEnabled", e.currentTarget.checked)}
        />
        <Text size="sm" mt="md" mb={6} id="volume-label">
          Volume {compact && <strong>{settings.soundVolume}%</strong>}
        </Text>
        <Slider
          aria-labelledby="volume-label"
          disabled={!settings.soundEnabled}
          value={settings.soundVolume}
          onChange={(v) =>
            useSettingsStore.setState((s) => ({ settings: { ...s.settings, soundVolume: v } }))
          }
          onChangeEnd={(v) => void update("soundVolume", v)}
          label={(v) => `${v}%`}
          maw={360}
        />
        <Button
          mt="md"
          size="xs"
          variant="default"
          leftSection={<IconPlayerPlay size={12} />}
          disabled={!settings.soundEnabled}
          onClick={() => void playMoveSound(settings.soundVolume)}
        >
          Play the move sound
        </Button>
      </Paper>
    </>
  );
}
