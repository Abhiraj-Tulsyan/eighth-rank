import {
  Alert,
  Button,
  Code,
  Group,
  Loader,
  Paper,
  Progress,
  ScrollArea,
  Stack,
  Switch,
  Text,
  Title,
} from "@mantine/core";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconDownload,
  IconRefresh,
  IconWifiOff,
} from "@tabler/icons-react";
import { RetrySave } from "@/app/AppProviders";
import { ExternalLink } from "@/app/ExternalLink";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { RELEASES_URL } from "@/lib/links";
import { noteLines } from "./notes";
import { UNSAVED, useGoingOn, useUnsavedGame } from "./unsaved";
import type { AvailableUpdate } from "./updater";
import { isBlocked, type UpdateStatus, useUpdateStore } from "./updateStore";

/** What happens before an update is installed (here and in the start-up dialog). */
export const INSTALL_SAFETY =
  "The download is checked against 8th Rank's signature, and your data is backed up, before anything is installed.";

/**
 * A version's notes (its CHANGELOG section) as plain text with a little
 * structure: headings, list items and paragraphs. Here and in the start-up
 * dialog.
 */
export function ReleaseNotes({
  notes,
  maxHeight = 220,
  testId = "update-notes",
}: {
  notes: string;
  maxHeight?: number;
  testId?: string;
}) {
  return (
    <ScrollArea.Autosize mah={maxHeight} type="auto" mt={4}>
      <Stack gap={4} data-testid={testId}>
        {noteLines(notes).map((line) =>
          line.kind === "heading" ? (
            <Text key={line.id} size="sm" fw={600} mt={line.id > 0 ? 6 : 0}>
              {line.text}
            </Text>
          ) : (
            <Text
              key={line.id}
              size="sm"
              pl={line.kind === "item" ? 12 + line.depth * 14 : 0}
              style={{ overflowWrap: "anywhere" }}
            >
              {line.kind === "item" ? `• ${line.text}` : line.text}
            </Text>
          ),
        )}
      </Stack>
    </ScrollArea.Autosize>
  );
}

/** Why an update waits for a game that could not be saved, with Retry save. */
export function UnsavedGame() {
  return (
    <Alert color="yellow" data-testid="update-waits-for-save">
      <Text size="sm">{UNSAVED}</Text>
      <RetrySave />
    </Alert>
  );
}

/** The version found: its number, its notes (plain text) and how to get it. */
function Available({
  update,
  failure,
  playedOn = false,
}: {
  update: AvailableUpdate;
  failure?: Extract<UpdateStatus, { kind: "installFailed" }>;
  playedOn?: boolean;
}) {
  const install = useUpdateStore((s) => s.install);
  // Installing restarts the app: it waits until an online game is over (online-play.md §10).
  const goingOn = useGoingOn();
  const unsaved = useUnsavedGame();
  const wait = goingOn !== null || unsaved;
  const backupFailed = failure?.backupFailed ?? false;
  return (
    <Paper withBorder p="sm" data-testid="update-available">
      <Title order={5}>Version {update.version} is available</Title>
      <Text size="sm" c="dimmed">
        You have version {update.currentVersion}.
      </Text>
      {update.required && update.install.kind !== "other" && (
        <Text size="sm" c="red.8" fw={600} mt={4} data-testid="update-required-note">
          This update is required: 8th Rank fixes a problem with it, and cannot be used without it.
        </Text>
      )}
      {update.notes && (
        <>
          <Text size="sm" fw={600} mt="sm">
            What is new
          </Text>
          <ReleaseNotes notes={update.notes} />
        </>
      )}
      {playedOn && (
        <Alert color="yellow" mt="sm">
          <Text size="sm" data-testid="update-played-on">
            The update was not installed: it closes 8th Rank, and you were playing. Press the button when you
            want to stop. Your game is saved, and you can go on with it after the update.
          </Text>
        </Alert>
      )}
      {failure && !backupFailed && (
        <Alert
          color="yellow"
          mt="sm"
          icon={<IconAlertTriangle size={16} />}
          title="The update was not installed"
        >
          <Text size="sm" data-testid="update-failure">
            Nothing was changed. {failure.message}
          </Text>
        </Alert>
      )}
      {failure && backupFailed && (
        <Alert
          color="orange"
          mt="sm"
          icon={<IconAlertTriangle size={16} />}
          title="Your data could not be backed up"
          data-testid="update-backup-failed"
        >
          <Stack gap={6}>
            <Text size="sm" data-testid="update-failure">
              Before every update, 8th Rank makes a copy of your games and progress. This time the copy could
              not be made, so nothing has been installed yet.
            </Text>
            <Text size="sm">
              You can try again (for example after freeing some disk space), or install without this backup.
              Installing does not change your games or progress, and the new version makes its own backup
              before it changes how they are stored.
            </Text>
            <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
              What went wrong: {failure.message}
            </Text>
          </Stack>
        </Alert>
      )}
      {update.install.canInstall ? (
        <Stack gap={4} mt="sm">
          <Group>
            <Button leftSection={<IconDownload size={16} />} onClick={() => void install()} disabled={wait}>
              {failure ? "Try again" : "Download and install"}
            </Button>
            {backupFailed && (
              <Button variant="light" color="orange" onClick={() => void install(true)} disabled={wait}>
                Install without a backup
              </Button>
            )}
          </Group>
          {unsaved && <UnsavedGame />}
          {goingOn && (
            <Text size="sm" data-testid="update-waits">
              Installing waits {goingOn}.
            </Text>
          )}
          <Text size="xs" c="dimmed" data-testid="update-safety">
            {backupFailed
              ? "Either way, the download is checked against 8th Rank's signature before anything is installed."
              : INSTALL_SAFETY}
          </Text>
        </Stack>
      ) : (
        <Stack gap={4} mt="sm">
          <Text size="sm" data-testid="update-manual">
            {update.install.reason}
          </Text>
          <div>
            <ExternalLink url={update.releaseUrl}>Open the page of version {update.version}</ExternalLink>
          </div>
        </Stack>
      )}
    </Paper>
  );
}

const STEP_LABEL = {
  downloading: "Downloading",
  backingUp: "Backing up your data…",
  installing: "Installing…",
} as const;

export function Installing({ status }: { status: Extract<UpdateStatus, { kind: "installing" }> }) {
  const kind = status.update.install.kind;
  const label =
    status.step === "downloading"
      ? `Downloading version ${status.update.version}…${status.percent === null ? "" : ` ${status.percent}%`}`
      : STEP_LABEL[status.step];
  return (
    <Stack gap={6} data-testid="update-installing">
      <Text size="sm">{label}</Text>
      <Progress
        value={status.percent ?? 100}
        animated={status.percent === null || status.step !== "downloading"}
        striped={status.percent === null || status.step !== "downloading"}
        aria-label="Update progress"
      />
      {status.step === "installing" && kind === "windowsSetup" && (
        <Text size="xs" c="dimmed">
          8th Rank closes now and opens again by itself when the new version is in place.
        </Text>
      )}
      {status.step === "installing" && kind === "windowsMsi" && (
        <Text size="xs" c="dimmed">
          Windows asks for permission to install it (8th Rank was installed for every user of this computer).
          8th Rank closes now and opens again by itself when the new version is in place; if you say no, open
          it again from the Start menu.
        </Text>
      )}
    </Stack>
  );
}

export function Installed({
  status,
}: {
  status: Extract<UpdateStatus, { kind: "installed" | "restartFailed" }>;
}) {
  const restart = useUpdateStore((s) => s.restart);
  const unsaved = useUnsavedGame();
  // A required update covers what goes on: only restarting brings it back.
  const blocked = useUpdateStore(isBlocked);
  const goingOn = useGoingOn();
  const wait = blocked ? null : goingOn;
  const { result } = status;
  return (
    <Alert color="teal" icon={<IconCircleCheck size={16} />} title={`Version ${result.version} is installed`}>
      <Stack gap={6}>
        <Text size="sm">Restart 8th Rank to finish.</Text>
        <Group>
          <Button
            size="xs"
            leftSection={<IconRefresh size={14} />}
            onClick={() => void restart()}
            disabled={unsaved || wait !== null}
          >
            Restart now
          </Button>
        </Group>
        {unsaved && <UnsavedGame />}
        {wait && (
          <Text size="sm" data-testid="update-waits">
            Restarting waits {wait}.
          </Text>
        )}
        {status.kind === "restartFailed" && (
          <Text size="sm" data-testid="update-restart-failed">
            8th Rank could not restart itself ({status.message}). Close it and open it again.
          </Text>
        )}
        {result.backupPath ? (
          <Text size="xs" c="dimmed" data-testid="update-backup">
            Your data was backed up first: <Code>{result.backupPath}</Code>
          </Text>
        ) : (
          <Text size="xs" c="dimmed" data-testid="update-backup">
            No backup was made before this update (you chose to install without one). The new version still
            backs up your data before it changes how it is stored.
          </Text>
        )}
        <Text size="xs" c="dimmed">
          If the new version gives you trouble,{" "}
          {result.backupPath ? "the backup holds your data as it was, and " : ""}
          <ExternalLink url={result.previousReleaseUrl} size="xs">
            version {result.previousVersion}
          </ExternalLink>{" "}
          can be installed again. The README explains how to go back.
        </Text>
      </Stack>
    </Alert>
  );
}

function Status({ status }: { status: UpdateStatus }) {
  switch (status.kind) {
    case "idle":
      return null;
    case "checking":
      return (
        <Group gap="xs" data-testid="update-status">
          <Loader size="xs" />
          <Text size="sm">Checking for updates…</Text>
        </Group>
      );
    case "upToDate":
      return (
        <Group gap="xs" wrap="nowrap" data-testid="update-status">
          <IconCircleCheck size={16} color="var(--mantine-color-teal-6)" aria-hidden />
          <Text size="sm">You have the newest version.</Text>
        </Group>
      );
    case "unreachable":
      return (
        <Group gap="xs" wrap="nowrap" align="flex-start" data-testid="update-status">
          <IconWifiOff
            size={16}
            color="var(--mantine-color-dimmed)"
            aria-hidden
            style={{ flexShrink: 0, marginTop: 2 }}
          />
          <Text size="sm" c="dimmed">
            Could not get the update information from GitHub just now (no internet, or GitHub did not answer).
            Everything in 8th Rank works without the internet; try again later.
          </Text>
        </Group>
      );
    case "error":
      return (
        <Text size="sm" c="orange.8" data-testid="update-status">
          The check did not work: {status.message}
        </Text>
      );
    case "available":
      return <Available update={status.update} playedOn={status.playedOn} />;
    case "installFailed":
      return <Available update={status.update} failure={status} />;
    case "installing":
      return <Installing status={status} />;
    case "installed":
    case "restartFailed":
      return <Installed status={status} />;
  }
}

/** Settings → Updates: the version, updates and where versions are published. */
export function UpdateSection({ version }: { version: string }) {
  const status = useUpdateStore((s) => s.status);
  const check = useUpdateStore((s) => s.check);
  const { settings, update } = useSettingsStore();
  const busy = status.kind === "checking" || status.kind === "installing";
  const done = status.kind === "installed" || status.kind === "restartFailed";
  return (
    <Stack gap="sm">
      <Group justify="space-between" align="center">
        <Text size="sm" data-testid="settings-version">
          Version {version}
        </Text>
        {!done && (
          <Button
            size="xs"
            variant="default"
            leftSection={<IconRefresh size={14} />}
            disabled={busy}
            onClick={() => void check()}
          >
            Check for updates
          </Button>
        )}
      </Group>
      <Status status={status} />
      <Switch
        label="Check for updates when 8th Rank starts"
        description="Once per start, in the background, and only when you are online. 8th Rank asks GitHub for one small file that names the newest version; nothing about you or your games is sent (GitHub sees the request, as with any web page). When this is off, 8th Rank never goes online by itself."
        checked={settings.updatesCheckOnStart}
        onChange={(e) => void update("updatesCheckOnStart", e.currentTarget.checked)}
      />
      <Text size="sm" c="dimmed">
        Every version is published on GitHub:{" "}
        <ExternalLink url={RELEASES_URL} testId="link-releases">
          Releases page
        </ExternalLink>
      </Text>
    </Stack>
  );
}
