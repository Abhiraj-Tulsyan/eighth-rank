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
  Tabs,
  Text,
  Title,
} from "@mantine/core";
import {
  IconAdjustments,
  IconBug,
  IconInfoCircle,
  IconMicrophone,
  IconPlayerPlay,
  IconRefresh,
} from "@tabler/icons-react";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useAppStore } from "@/app/appStore";
import { ExternalLink } from "@/app/ExternalLink";
import { VoiceSetup } from "@/features/blindfold/VoiceSetup";
import { CallDeviceSettings } from "@/features/online/CallDevices";
import { playMoveSound } from "@/features/sound/player";
import { UpdateSection } from "@/features/updates/UpdateSection";
import { commands } from "@/lib/bindings";
import { ERROR_REPORTS_DOC_URL, SUPPORT_URL } from "@/lib/links";
import { ListenKeySetting } from "./ListenKeySetting";
import { PlayerNameSetting } from "./PlayerNameSetting";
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

/** The tabs, each with its own address (/settings#updates…). */
export const SETTINGS_TABS = ["general", "voice", "updates", "error-reports", "about"] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];

/** Older addresses still lead to the right tab. */
const TAB_ALIASES: Record<string, SettingsTab> = { blindfold: "voice" };

/** The tab an address shows ("" or anything unknown: General). */
export function tabFromHash(hash: string): SettingsTab {
  const name = TAB_ALIASES[hash] ?? hash;
  return (SETTINGS_TABS as readonly string[]).includes(name) ? (name as SettingsTab) : "general";
}

export function SettingsPage() {
  const { settings, update, saveError } = useSettingsStore();
  const info = useAppStore((s) => s.info);
  const [pendingKeep, setPendingKeep] = useState<{ years: number; count: number } | null>(null);
  const [keepError, setKeepError] = useState<string | null>(null);
  // Each tab has its own address: "Set up voice" in a blindfold game opens
  // #voice, the status bar's update notice #updates.
  const { hash } = useLocation();
  const navigate = useNavigate();
  const tab = tabFromHash(hash);
  const chooseTab = (value: string | null) => {
    if (value) void navigate({ to: "/settings", hash: value, replace: true });
  };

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

        <Tabs value={tab} onChange={chooseTab} keepMounted={false}>
          <Tabs.List>
            <Tabs.Tab value="general" leftSection={<IconAdjustments size={16} />}>
              General
            </Tabs.Tab>
            <Tabs.Tab value="voice" leftSection={<IconMicrophone size={16} />}>
              Voice
            </Tabs.Tab>
            <Tabs.Tab value="updates" leftSection={<IconRefresh size={16} />}>
              Updates
            </Tabs.Tab>
            <Tabs.Tab value="error-reports" leftSection={<IconBug size={16} />}>
              Error reports
            </Tabs.Tab>
            <Tabs.Tab value="about" leftSection={<IconInfoCircle size={16} />}>
              About
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="general" pt="lg">
            <Stack gap="lg">
              <Paper withBorder p="md" id="your-name">
                <Title order={4} mb="sm">
                  Playing online
                </Title>
                <PlayerNameSetting />
              </Paper>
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
                <Switch
                  mt="md"
                  label="Offer a review after every game against the computer"
                  description="When a game ends, the moments that cost you most are shown, and they can become puzzles (Puzzles → My puzzles). Puzzles stay when their game is removed."
                  checked={settings.reviewOfferAfterGame}
                  onChange={(e) => void update("reviewOfferAfterGame", e.currentTarget.checked)}
                />
              </Paper>

              <Modal
                opened={pendingKeep !== null}
                onClose={() => setPendingKeep(null)}
                title="Remove old games?"
                centered
              >
                <Text size="sm" mb="md">
                  {pendingKeep?.count} finished {pendingKeep?.count === 1 ? "game is" : "games are"} older
                  than {pendingKeep ? yearsLabel(pendingKeep.years) : ""} and will be deleted now. Games older
                  than that will keep being removed automatically.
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
            </Stack>
          </Tabs.Panel>

          <Tabs.Panel value="voice" pt="lg">
            <Paper withBorder p="md" mb="md" id="voice-calls">
              <Title order={4} mb={4}>
                Voice calls
              </Title>
              <Text size="sm" c="dimmed" mb="sm">
                For calls in online games. A change applies at once, during a call too.
              </Text>
              <CallDeviceSettings />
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
          </Tabs.Panel>

          <Tabs.Panel value="updates" pt="lg">
            {info && (
              <Paper withBorder p="md" id="updates">
                <Title order={4} mb="sm">
                  Updates
                </Title>
                <UpdateSection version={info.version} />
              </Paper>
            )}
          </Tabs.Panel>

          <Tabs.Panel value="error-reports" pt="lg">
            <Paper withBorder p="md">
              <Title order={4} mb="sm">
                Error reports
              </Title>
              <Text size="sm" c="dimmed" mb="sm">
                Every program has bugs, however carefully it is made and tested. When something goes wrong,
                8th Rank shows you a report of the error and asks whether to send it. A report becomes a
                public issue on GitHub so the people who work on 8th Rank can fix it: it holds only the error,
                the version and the kind of computer, never your name, games, files or address.{" "}
                <ExternalLink url={ERROR_REPORTS_DOC_URL} size="sm" testId="link-error-reports">
                  What a report holds
                </ExternalLink>
              </Text>
              <Text size="sm" c="dimmed" mb="sm" data-testid="report-issue-privacy">
                You can also write to us yourself with Report an issue or Request a feature, at the bottom of
                the menu. Each sends your words, the version and the kind of computer, and becomes a public
                issue on GitHub. The address of your computer is never stored.
              </Text>
              <Switch
                label="Send error reports automatically"
                description="Without asking each time. Off unless you turn it on."
                checked={settings.errorReportsAutoSend}
                onChange={(e) => void update("errorReportsAutoSend", e.currentTarget.checked)}
                data-testid="error-reports-auto-send"
              />
            </Paper>
          </Tabs.Panel>

          <Tabs.Panel value="about" pt="lg">
            <Stack gap="lg">
              {info && (
                <Paper withBorder p="md" id="about">
                  <Title order={4} mb="sm">
                    8th Rank
                  </Title>
                  <Text size="sm" data-testid="about-version">
                    Version {info.version}
                  </Text>
                  <Text size="sm" c="dimmed" mt={4}>
                    A free, open-source chess trainer: no account, no ads, no tracking. Licensed under the GNU
                    General Public License, version 3 or later.
                  </Text>
                  <Title order={5} mt="lg" mb={4}>
                    Support 8th Rank
                  </Title>
                  <Text size="sm" c="dimmed" data-testid="settings-support">
                    8th Rank is free and open source, made in spare time. If it helps you, you can support it
                    with a coffee ☕. Thank you!
                  </Text>
                  <ExternalLink url={SUPPORT_URL} testId="link-support">
                    Buy me a coffee
                  </ExternalLink>
                </Paper>
              )}
              {info && (
                <Paper withBorder p="md">
                  <Title order={4} mb="sm">
                    Your data
                  </Title>
                  <Text size="sm">
                    Everything is stored on this computer, in{" "}
                    <Code data-testid="data-dir">{info.dataDir}</Code>
                  </Text>
                  <Text size="sm" c="dimmed" mt={4}>
                    Database schema version {info.database.schemaVersion}. A verified backup of your data is
                    taken before an update is installed and before an upgrade changes your data, in the
                    backups folder there (the last three update backups are kept). Automatic backups arrive in
                    a later version.
                  </Text>
                </Paper>
              )}
            </Stack>
          </Tabs.Panel>
        </Tabs>
      </Stack>
    </ScrollArea>
  );
}
