/**
 * The required-update window (docs/signing.md, "Required updates"). When the
 * newest version is marked required and has been confirmed genuine
 * (updateStore.ts, `required`), the whole window shows only this: the app's
 * pages are not drawn underneath (so nothing there can be clicked, focused or
 * reached with a key), there is no Later and no ×, and Escape or a click
 * outside does nothing. It offers **Update now** (the usual install: the
 * download checked, the data backed up first, "Install without a backup"
 * after a failed backup, then Restart now) and **Quit**. A .deb or .rpm copy,
 * which cannot install it itself, offers **Open the download page** and Quit.
 *
 * It never interrupts a game: it waits while an online game goes on (on any
 * page), while a game against the computer or a friend is played on the Play
 * page, and while a dialog the app opened by itself is open (the game review,
 * an error report, the voice offer). Then it blocks: a game that has just ended is blocked at once (its review, which
 * opens a moment later, does not come; the game is saved).
 */
import { Alert, Button, Group, Modal, Stack, Text, Title } from "@mantine/core";
import { IconAlertTriangle, IconDownload, IconExternalLink, IconPower } from "@tabler/icons-react";
import { useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useVoiceOfferStore } from "@/features/blindfold/VoiceOffer";
import { useErrorReportStore } from "@/features/errors/errorReportStore";
import { outcomeOf } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { useReviewStore } from "@/features/myPuzzles/reviewStore";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useNameAskStore } from "@/features/settings/NameAsk";
import { openLink } from "@/lib/links";
import { INSTALL_SAFETY, Installed, Installing, ReleaseNotes, UnsavedGame } from "./UpdateSection";
import { useGoingOn, useUnsavedGame } from "./unsaved";
import type { AvailableUpdate } from "./updater";
import { type RequiredState, useUpdateStore } from "./updateStore";

export interface BlockMoment {
  /** The page shown. */
  pathname: string;
  /** A game against the computer or a friend is on the board and not over. */
  gameInProgress: boolean;
  /** An online game, a session or a call goes on. */
  onlineGame: boolean;
  /** Another dialog the app opened by itself is open (the game review, an error report, the voice offer). */
  otherDialog: boolean;
}

/** Whether a confirmed required update may block the app now, or must wait. */
export function blockMoment(moment: BlockMoment): "block" | "wait" {
  if (moment.onlineGame || moment.otherDialog) return "wait";
  if (moment.pathname === "/" && moment.gameInProgress) return "wait";
  return "block";
}

type Ready = Extract<RequiredState, { kind: "ready" }>;

/**
 * The required update blocking the app now, or null. Once it blocks it stays so, but for an online
 * game that goes on (back on its board after the start, or a rematch the friend accepts): the person
 * plays it to its end first, also while the update is still downloaded or the backup made (it is
 * then not installed). Not while the new version is being put in place.
 */
export function useRequiredBlock(): Ready | null {
  const required = useUpdateStore((s) => s.required);
  const block = useUpdateStore((s) => s.block);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const gameInProgress = useGameStore(
    (s) => (s.mode === "vs_engine" || s.mode === "vs_friend") && outcomeOf(s.game) === null,
  );
  const reviewOpen = useReviewStore((s) => s.phase !== "closed");
  const reportOpen = useErrorReportStore((s) => s.status.kind !== "idle");
  const voiceOfferOpen = useVoiceOfferStore((s) => s.open);
  const nameAskOpen = useNameAskStore((s) => s.open);
  const onlineGame = useGoingOn() !== null;
  const playingOnline = useOnlineStore(onlineGameInProgress);
  const installing = useUpdateStore(
    ({ status }) => status.kind === "installing" && status.step === "installing",
  );
  const now =
    required.kind === "ready" &&
    ((required.blocked && (installing || !playingOnline)) ||
      blockMoment({
        pathname,
        gameInProgress,
        onlineGame,
        otherDialog: reviewOpen || reportOpen || voiceOfferOpen || nameAskOpen,
      }) === "block");
  useEffect(() => {
    if (required.kind === "ready") block(now);
  }, [now, required, block]);
  return now && required.kind === "ready" ? required : null;
}

/** The ways out of the window when this copy installs the update itself. */
function SelfUpdate({ update }: { update: AvailableUpdate }) {
  const status = useUpdateStore((s) => s.status);
  const install = useUpdateStore((s) => s.install);
  const unsaved = useUnsavedGame();
  // While it installs: only its progress (nothing to press).
  if (status.kind === "installing") return <Installing status={status} />;
  if (status.kind === "installed" || status.kind === "restartFailed") {
    return (
      <Stack gap="sm">
        <Installed status={status} />
        <Group justify="flex-end">
          <QuitButton />
        </Group>
      </Stack>
    );
  }
  const failure = status.kind === "installFailed" && status.update.version === update.version ? status : null;
  return (
    <Stack gap="sm">
      {failure && !failure.backupFailed && (
        <Alert color="yellow" icon={<IconAlertTriangle size={16} />} title="The update was not installed">
          <Text size="sm" data-testid="required-update-failure">
            Nothing was changed. {failure.message}
          </Text>
        </Alert>
      )}
      {failure?.backupFailed && (
        <Alert
          color="orange"
          icon={<IconAlertTriangle size={16} />}
          title="Your data could not be backed up"
          data-testid="required-update-backup-failed"
        >
          <Stack gap={6}>
            <Text size="sm">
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
      <Text size="xs" c="dimmed">
        {failure?.backupFailed
          ? "Either way, the download is checked against 8th Rank's signature before anything is installed."
          : INSTALL_SAFETY}
      </Text>
      {unsaved && <UnsavedGame />}
      <Group justify="flex-end" gap="sm">
        <QuitButton />
        {failure?.backupFailed && (
          <Button variant="light" color="orange" onClick={() => void install(true)} disabled={unsaved}>
            Install without a backup
          </Button>
        )}
        <Button
          leftSection={<IconDownload size={16} />}
          onClick={() => void install()}
          disabled={unsaved}
          data-autofocus
        >
          {failure ? "Try again" : "Update now"}
        </Button>
      </Group>
    </Stack>
  );
}

/** A copy that cannot install it itself (a .deb or .rpm package): the download page, or Quit. */
function ManualUpdate({ update }: { update: AvailableUpdate }) {
  const [error, setError] = useState<string | null>(null);
  const unsaved = useUnsavedGame();
  const kind = update.install.kind;
  if (kind === "snap") {
    return (
      <Stack gap="sm">
        <Text size="sm" data-testid="required-update-manual">
          {update.install.reason}
        </Text>
        <Text size="sm" fw={600}>
          Version {update.version} is required before 8th Rank can be used again.
        </Text>
        {unsaved && <UnsavedGame />}
        <Group justify="flex-end">
          <QuitButton />
        </Group>
      </Stack>
    );
  }
  const what = kind === "deb" ? "new .deb package" : kind === "rpm" ? "new .rpm package" : "new version";
  return (
    <Stack gap="sm">
      <Text size="sm" data-testid="required-update-manual">
        {update.install.reason}
      </Text>
      <Text size="sm" fw={600}>
        The {what} must be installed before 8th Rank can be used again. Download it from the page of version{" "}
        {update.version}, install it, then open 8th Rank again.
      </Text>
      {unsaved && <UnsavedGame />}
      {error && (
        <Text size="xs" c="dimmed" role="status" style={{ overflowWrap: "anywhere" }}>
          {error}
        </Text>
      )}
      <Group justify="flex-end" gap="sm">
        <QuitButton />
        <Button
          leftSection={<IconExternalLink size={16} />}
          data-autofocus
          onClick={() => {
            setError(null);
            openLink(update.releaseUrl).catch((err: unknown) => {
              const message =
                typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
              setError(`The browser could not be opened (${message}). The address is ${update.releaseUrl}`);
            });
          }}
        >
          Open the download page
        </Button>
      </Group>
    </Stack>
  );
}

function QuitButton() {
  const quit = useUpdateStore((s) => s.quit);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      {error && (
        <Text size="xs" c="dimmed" role="status">
          8th Rank could not close itself ({error}). Close its window.
        </Text>
      )}
      <Button
        variant="default"
        leftSection={<IconPower size={16} />}
        onClick={() => {
          setError(null);
          quit().catch((err: unknown) =>
            setError(typeof err === "object" && err && "message" in err ? String(err.message) : String(err)),
          );
        }}
      >
        Quit
      </Button>
    </>
  );
}

/**
 * Drawn instead of the whole app in the moment before Windows closes it for an update (`closing`):
 * nothing can begin that would not be saved.
 */
export function ClosingForUpdate() {
  const status = useUpdateStore((s) => s.status);
  if (status.kind !== "installing") return null;
  return (
    <Stack gap="md" maw={680} mx="auto" pt="8vh" px="md" data-testid="update-closing">
      <Title order={2}>Updating 8th Rank</Title>
      <Installing status={status} />
    </Stack>
  );
}

/** Drawn instead of the whole app while a required update blocks it (AppLayout.tsx). */
export function RequiredUpdate({ required }: { required: Ready }) {
  const { update } = required;
  return (
    <Modal.Root
      opened
      onClose={() => {}}
      fullScreen
      closeOnEscape={false}
      closeOnClickOutside={false}
      trapFocus
      returnFocus={false}
      transitionProps={{ duration: 0 }}
    >
      {/* The dialog's name is its title (Modal.Title). No close button: it has none. */}
      <Modal.Content data-testid="required-update">
        <Modal.Body>
          <Stack gap="md" maw={680} mx="auto" pt="8vh" pb="xl">
            <Group gap="sm" wrap="nowrap">
              <IconAlertTriangle size={28} color="var(--mantine-color-red-7)" aria-hidden />
              <Modal.Title fz={24} fw={700}>
                Update required
              </Modal.Title>
            </Group>
            <Alert color="red" variant="light">
              <Text size="sm" data-testid="required-update-reason">
                This version of 8th Rank has a problem that is fixed in {update.version}. It must be updated
                before you can go on.
              </Text>
            </Alert>
            <Text size="sm" c="dimmed">
              You have version {update.currentVersion}.
            </Text>
            {update.notes && (
              <div>
                <Text size="sm" fw={600}>
                  What is new in {update.version}
                </Text>
                <ReleaseNotes notes={update.notes} maxHeight={320} testId="required-update-notes" />
              </div>
            )}
            {update.install.canInstall ? <SelfUpdate update={update} /> : <ManualUpdate update={update} />}
          </Stack>
        </Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}
