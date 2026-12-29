import { Button, MantineProvider, Stack } from "@mantine/core";
import { Notifications, notifications } from "@mantine/notifications";
import { type ReactNode, useEffect, useState } from "react";
import { useAutosaveStore } from "@/features/games/savedGames";
import { useOnlineSaves } from "@/features/online/onlineService";
import { ColorSchemeSync } from "./ColorSchemeSync";
import { memoryColorSchemeManager, theme } from "./theme";

/** Under the message that a game was not saved, here and on its own board. */
export function RetrySave() {
  const savingLocal = useAutosaveStore((s) => s.saving);
  const savingOnline = useOnlineSaves((s) => s.saving);
  const retryLocal = useAutosaveStore((s) => s.retryPrevious);
  const retryOnline = useOnlineSaves((s) => s.retry);
  const retry = () => {
    retryLocal();
    retryOnline();
  };
  return (
    <Stack gap="xs" fz="sm">
      Retry before closing 8th Rank to keep your moves.
      <Button size="xs" variant="light" disabled={savingLocal || savingOnline} onClick={retry}>
        Retry save
      </Button>
    </Stack>
  );
}

function PreviousSaveWarning() {
  const local = useAutosaveStore((s) => s.unsavedPrevious);
  const count = local + useOnlineSaves((s) => s.unsaved);
  useEffect(() => {
    if (!count) return;
    const id = notifications.show({
      color: "red",
      title: count === 1 ? "Previous game not saved" : `${count} previous games not saved`,
      message: <RetrySave />,
      autoClose: false,
    });
    return () => {
      notifications.hide(id);
    };
  }, [count]);
  return null;
}

export function AppProviders({ children, forceLight }: { children: ReactNode; forceLight?: boolean }) {
  const [manager] = useState(memoryColorSchemeManager);
  return (
    <MantineProvider
      forceColorScheme={forceLight ? "light" : undefined}
      theme={theme}
      defaultColorScheme="auto"
      colorSchemeManager={manager}
    >
      <Notifications position="bottom-right" />
      <PreviousSaveWarning />
      <ColorSchemeSync />
      {children}
    </MantineProvider>
  );
}
