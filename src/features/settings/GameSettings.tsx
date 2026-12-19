import { Alert, Button, Group, Modal, Paper, Select, Switch, Text, Title } from "@mantine/core";
import { useState } from "react";
import { commands } from "@/lib/bindings";
import { useSettingsStore } from "./settingsStore";

const KEEP_OPTIONS = [
  { value: "0", label: "Forever" },
  { value: "1", label: "1 year" },
  { value: "2", label: "2 years" },
  { value: "3", label: "3 years" },
  { value: "5", label: "5 years" },
  { value: "10", label: "10 years" },
];

const yearsLabel = (y: number) => (y === 1 ? "1 year" : `${y} years`);

export function GameSettings({ compact = false }: { compact?: boolean }) {
  const { settings, update } = useSettingsStore();
  const [pendingKeep, setPendingKeep] = useState<{ years: number; count: number } | null>(null);
  const [keepError, setKeepError] = useState<string | null>(null);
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
    <>
      <Paper withBorder p="md">
        <Title order={4} mb="sm">
          Games
        </Title>
        <Select
          label="Keep finished games for"
          description={
            compact
              ? "Unfinished games are always kept."
              : "Older finished games are removed automatically. Unfinished games and games from Chess.com are always kept. A game takes about 1–2 KB, so even 10,000 games use only around 20 MB."
          }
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
        {!compact && (
          <Switch
            mt="md"
            label="Offer a review after every game against the computer"
            description="When a game ends, the moments that cost you most are shown, and they can become puzzles (Puzzles → My puzzles). Puzzles stay when their game is removed."
            checked={settings.reviewOfferAfterGame}
            onChange={(e) => void update("reviewOfferAfterGame", e.currentTarget.checked)}
          />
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
    </>
  );
}
