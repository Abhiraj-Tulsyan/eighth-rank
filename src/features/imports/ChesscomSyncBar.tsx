import { Alert, Button, Group, Loader, Paper, Stack, Text } from "@mantine/core";
import { IconPlugConnected, IconRefresh } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { LISTED_LATER, useChesscomStore } from "./chesscomStore";

const message = (err: unknown) =>
  typeof err === "object" && err && "message" in err ? String(err.message) : String(err);

const when = (ms: number) =>
  new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** "8:01 PM" today, else "Dec 19". */
const short = (ms: number) =>
  new Date(ms).toDateString() === new Date().toDateString()
    ? new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** "November 2026" (the month as Chess.com files games: in UTC). */
const monthName = ({ year, month }: { year: number; month: number }) =>
  new Date(Date.UTC(year, month - 1, 15)).toLocaleDateString(undefined, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * Above the list of Chess.com games, on the desktop and on Android: without an account, the way
 * to connect one (in Settings, `onConnect`); with one, Sync, the month it is reading, and how the
 * last sync ended (kept in the store: shown even if the page changed while it ran).
 */
export function ChesscomSyncBar({ onConnect, compact = false }: { onConnect(): void; compact?: boolean }) {
  const { account, loaded, syncing, lastSync, progress, load, sync, dismissSync } = useChesscomStore();
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    load().catch((err: unknown) => setError(`Your Chess.com account could not be read: ${message(err)}`));
  }, [load]);

  if (!loaded) return error ? <Alert color="red">{error}</Alert> : <Loader size="sm" />;
  if (!account)
    return (
      <Paper withBorder p="lg" data-testid="chesscom-connect-first">
        <Text mb="md">Connect your Chess.com account to get your Chess.com games.</Text>
        <Button leftSection={<IconPlugConnected size={16} />} onClick={onConnect}>
          Connect in Settings
        </Button>
      </Paper>
    );
  return (
    <Stack gap={compact ? "xs" : "md"}>
      <Group
        gap={compact ? "xs" : "md"}
        wrap={compact ? "nowrap" : "wrap"}
        justify={compact ? "space-between" : undefined}
        data-testid="chesscom-account"
      >
        <Text size={compact ? "xs" : "sm"} truncate={compact} style={{ minWidth: 0 }}>
          {compact ? "" : "Chess.com: "}
          <b>{account.username}</b>
          {account.syncedAt !== null && (
            <Text span size={compact ? "xs" : "sm"} c="dimmed">
              {" "}
              · {compact ? `synced ${short(account.syncedAt)}` : `last synced ${when(account.syncedAt)}`}
            </Text>
          )}
        </Text>
        <Button
          size={compact ? "compact-sm" : "xs"}
          variant={compact ? "light" : "filled"}
          style={compact ? { flex: "none" } : undefined}
          leftSection={<IconRefresh size={14} />}
          onClick={() => void sync().catch(() => undefined)}
          loading={syncing}
          data-testid="chesscom-sync"
        >
          Sync
        </Button>
        {!compact && syncing && progress && (
          <Text size="sm" c="dimmed" data-testid="chesscom-sync-progress">
            Reading {monthName(progress)} ({progress.index} of {progress.count})…
          </Text>
        )}
      </Group>
      {compact && syncing && progress && (
        <Text size="xs" c="dimmed" mt={-6} data-testid="chesscom-sync-progress">
          Reading {monthName(progress)} ({progress.index} of {progress.count})…
        </Text>
      )}
      {!compact && (
        <Text size="xs" c="dimmed" mt={-8} data-testid="chesscom-sync-reach">
          Sync brings in the games you played in the last two months. {LISTED_LATER}.
        </Text>
      )}
      {error && (
        <Alert color="red" withCloseButton onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {lastSync && "error" in lastSync && (
        <Alert color="red" withCloseButton onClose={dismissSync} data-testid="chesscom-sync-error">
          Chess.com games could not be synced: {lastSync.error}
        </Alert>
      )}
      {lastSync &&
        "message" in lastSync &&
        (compact ? (
          // On a phone, one small line: the list below already shows what came in.
          <Text size="xs" c="dimmed" mt={-6} data-testid="chesscom-sync-notice">
            {lastSync.message}
          </Text>
        ) : (
          <Alert color="teal" withCloseButton onClose={dismissSync} data-testid="chesscom-sync-notice">
            {lastSync.message}
          </Alert>
        ))}
    </Stack>
  );
}
