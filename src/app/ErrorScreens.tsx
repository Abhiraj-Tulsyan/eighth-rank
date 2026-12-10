import { Alert, Center, Code, Loader, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconDatabaseOff } from "@tabler/icons-react";
import type { AppInfo_Serialize } from "@/lib/bindings";

export function LoadingScreen() {
  return (
    <Center h="100dvh">
      <Loader aria-label="Loading" />
    </Center>
  );
}

export function StartupErrorScreen({ message }: { message: string }) {
  return (
    <Center h="100dvh" p="xl">
      <Alert icon={<IconAlertTriangle />} color="red" title="8th Rank could not start" maw={560}>
        {message}
      </Alert>
    </Center>
  );
}

const ADVICE: Record<string, string> = {
  databaseTooNew:
    "Your games and settings were saved by a newer version of 8th Rank. Nothing was changed. Please install the newer version again to open them.",
  databaseCorrupt:
    "Your data file failed its safety check, so 8th Rank did not open it and did not change it. Restoring from a backup will be offered here in a later version.",
};

/** Shown instead of the app when the database could not be opened safely. */
export function DatabaseErrorScreen({ info }: { info: AppInfo_Serialize }) {
  const error = info.database.error;
  const kind = error?.kind ?? "database";
  return (
    <Center h="100dvh" p="xl">
      <Stack maw={620} gap="md">
        <Title order={2}>Your data could not be opened safely</Title>
        <Alert icon={<IconDatabaseOff />} color="orange" variant="light" title="Your data is untouched">
          <Text size="sm">{ADVICE[kind] ?? "8th Rank stopped before changing anything."}</Text>
        </Alert>
        <Text size="sm" c="dimmed">
          Details: {error?.message ?? "unknown error"}
        </Text>
        <Text size="sm" c="dimmed">
          Data folder: <Code>{info.dataDir}</Code>
        </Text>
      </Stack>
    </Center>
  );
}
