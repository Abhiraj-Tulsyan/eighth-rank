import {
  Alert,
  Button,
  Code,
  Divider,
  Group,
  Modal,
  Paper,
  ScrollArea,
  SegmentedControl,
  Select,
  Slider,
  Stack,
  Switch,
  Text,
  Title,
} from "@mantine/core";
import { IconPlayerPlay } from "@tabler/icons-react";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { VoiceSetup } from "@/features/blindfold/VoiceSetup";
import { playMoveSound } from "@/features/sound/player";
import { commands } from "@/lib/bindings";
import { ListenKeySetting } from "./ListenKeySetting";
import { type ColorSchemeSetting, useSettingsStore } from "./settingsStore";

const KEEP_OPTIONS = [
  { value: "0", label: "Forever" },
  { value: "1", label: "1 year" },
  { value: "2", label: "2 years" },
  { value: "3", label: "3 years" },
  { value: "5", label: "5 years" },
  { value: "10", label: "10 years" },
];

const yearsLabel = (y: number) => (y === 1 ? "1 year" : `${y} years`);

/** Where new versions are published. */
export const RELEASES_URL = "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases";
/** Where people who like 8th Rank can support it (as in the README). */
export const SUPPORT_URL = "https://buymeacoffee.com/abhiraj_tulsyan";

/** A web address and a button that copies it (opening the browser comes with in-app updates). */
function CopyableLink({ url, testId }: { url: string; testId: string }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <Group mt="xs" gap="xs" wrap="nowrap">
      <Code>{url}</Code>
      <Button
        size="xs"
        variant="default"
        onClick={() =>
          navigator.clipboard.writeText(url).then(
            () => setNotice("Link copied."),
            () => setNotice("Could not copy: select the address instead."),
          )
        }
      >
        Copy link
      </Button>
      {notice && (
        <Text size="xs" c="dimmed" data-testid={testId}>
          {notice}
        </Text>
      )}
    </Group>
  );
}

export function SettingsPage() {
  const { settings, update, saveError } = useSettingsStore();
  const info = useAppStore((s) => s.info);
  const [pendingKeep, setPendingKeep] = useState<{ years: number; count: number } | null>(null);
  const [keepError, setKeepError] = useState<string | null>(null);
  // "Set up voice" in a blindfold game comes here: show that section.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "blindfold") document.getElementById("blindfold")?.scrollIntoView({ block: "start" });
  }, [hash]);

  const chooseKeep = async (value: string | null) => {
    const years = Number(value ?? 0);
    setKeepError(null);
    try {
      const count = years > 0 ? await commands.gamesCountOlderThan(years) : 0;
      if (count > 0) setPendingKeep({ years, count });
      else await update("gamesKeepYears", years);
    } catch (err) {
      setKeepError(String((err as { message?: string }).message ?? err));
    }
  };

  const confirmKeep = async () => {
    const target = pendingKeep;
    setPendingKeep(null);
    if (!target) return;
    try {
      if (await update("gamesKeepYears", target.years)) await commands.gamesPurgeOlderThan(target.years);
    } catch (err) {
      setKeepError(String((err as { message?: string }).message ?? err));
    }
  };

  return (
    <ScrollArea h="100%">
      <Stack p="lg" gap="lg" maw={720}>
        <Title order={2}>Settings</Title>

        {saveError && (
          <Alert color="red" title="The setting could not be saved">
            {saveError}
          </Alert>
        )}

        <Paper withBorder p="md">
          <Title order={4} mb="sm">
            Appearance
          </Title>
          <Text size="sm" mb={6}>
            Colour scheme
          </Text>
          <SegmentedControl
            aria-label="Colour scheme"
            value={settings.colorScheme}
            onChange={(v) => void update("colorScheme", v as ColorSchemeSetting)}
            data={[
              { label: "System", value: "auto" },
              { label: "Light", value: "light" },
              { label: "Dark", value: "dark" },
            ]}
          />
        </Paper>

        <Paper withBorder p="md">
          <Title order={4} mb="sm">
            Board
          </Title>
          <Switch
            label="Show coordinates (a–h, 1–8)"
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
            Volume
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

        <Paper withBorder p="md" id="blindfold">
          <Title order={4} mb="sm">
            Blindfold
          </Title>
          <Title order={5} mb={6}>
            Voice setup
          </Title>
          <VoiceSetup />
          <Divider my="md" />
          <ListenKeySetting />
        </Paper>

        <Paper withBorder p="md">
          <Title order={4} mb="sm">
            Games
          </Title>
          <Select
            label="Keep finished games for"
            description="Older finished games are removed automatically. Unfinished games are always kept. A game takes about 1–2 KB, so even 10,000 games use only around 20 MB."
            data={KEEP_OPTIONS}
            value={String(settings.gamesKeepYears)}
            onChange={(v) => void chooseKeep(v)}
            allowDeselect={false}
            maw={360}
          />
          {keepError && (
            <Alert color="red" mt="sm">
              {keepError}
            </Alert>
          )}
        </Paper>

        <Modal
          opened={pendingKeep !== null}
          onClose={() => setPendingKeep(null)}
          title="Remove old games?"
          centered
        >
          <Text size="sm" mb="md">
            {pendingKeep?.count} finished {pendingKeep?.count === 1 ? "game is" : "games are"} older than{" "}
            {pendingKeep ? yearsLabel(pendingKeep.years) : ""} and will be deleted now. Games older than that
            will keep being removed automatically.
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setPendingKeep(null)}>
              Keep them
            </Button>
            <Button color="red" onClick={() => void confirmKeep()}>
              Delete {pendingKeep?.count} {pendingKeep?.count === 1 ? "game" : "games"}
            </Button>
          </Group>
        </Modal>

        {info && (
          <Paper withBorder p="md" id="about">
            <Title order={4} mb="sm">
              About 8th Rank
            </Title>
            <Text size="sm" data-testid="settings-version">
              Version {info.version}
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              New versions are published on GitHub. Updating from inside the app comes in a later version.
            </Text>
            <CopyableLink url={RELEASES_URL} testId="settings-link-notice" />
            <Title order={5} mt="md" mb={4}>
              Support 8th Rank
            </Title>
            <Text size="sm" c="dimmed" data-testid="settings-support">
              8th Rank is free and open source, made in spare time. If it helps you, you can support it with a
              coffee ☕. Thank you!
            </Text>
            <CopyableLink url={SUPPORT_URL} testId="settings-support-notice" />
          </Paper>
        )}

        {info && (
          <Paper withBorder p="md">
            <Title order={4} mb="sm">
              Your data
            </Title>
            <Text size="sm">
              Everything is stored on this computer, in <Code data-testid="data-dir">{info.dataDir}</Code>
            </Text>
            <Text size="sm" c="dimmed" mt={4}>
              Database schema version {info.database.schemaVersion}. Automatic backups arrive in a later
              version; a verified backup is always taken before any upgrade changes your data.
            </Text>
          </Paper>
        )}
      </Stack>
    </ScrollArea>
  );
}
