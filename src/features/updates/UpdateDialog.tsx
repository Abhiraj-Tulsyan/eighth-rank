/**
 * The start-up update dialog. When the start-up check finds a newer version
 * (updateStore.ts decides whether it is offered in this start), it says
 * "8th Rank <new> is available", shows what is new (the notes Settings →
 * Updates shows) and offers "Update now" (the install of Settings → Updates,
 * whose progress, backup and restart offer are shown there) or "Later". A
 * release marked critical says so.
 *
 * It never interrupts: it waits while a game against the computer is being
 * played on the Play page (it comes when the game is over, or when another
 * page is opened), while an online game goes on (on any page: installing
 * waits until the game is over), and while a dialog the app also opens by itself is open
 * (the game review, an error report, the first start's voice offer). On
 * Settings → Updates it is not needed:
 * the same update is on screen there.
 */
import { Alert, Button, Group, Modal, Stack, Text } from "@mantine/core";
import { IconAlertTriangle, IconDownload } from "@tabler/icons-react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { useVoiceOfferStore } from "@/features/blindfold/VoiceOffer";
import { useErrorReportStore } from "@/features/errors/errorReportStore";
import { outcomeOf } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { useReviewStore } from "@/features/myPuzzles/reviewStore";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useSessionInProgress } from "@/features/sessions/classroom";
import { useNameAskStore } from "@/features/settings/NameAsk";
import { INSTALL_SAFETY, ReleaseNotes } from "./UpdateSection";
import { useUpdateStore } from "./updateStore";

export interface DialogMoment {
  /** The page shown and its hash (Settings' tab). */
  pathname: string;
  hash: string;
  /** A game against the computer is on the board and not over. */
  gameInProgress: boolean;
  /** Another dialog the app opened by itself is open (the game review, an error report, the voice offer). */
  otherDialog: boolean;
  /** An online game or session goes on (online-play.md §10: installing waits until it is over). */
  onlineGame?: boolean;
}

/**
 * Whether the dialog may open now ("show"), must wait ("wait"), or is not
 * needed in this start because Settings → Updates shows the same ("seen").
 */
export function dialogMoment(moment: DialogMoment): "show" | "wait" | "seen" {
  if (moment.pathname === "/settings" && moment.hash === "updates") return "seen";
  if (moment.otherDialog || moment.onlineGame) return "wait";
  if (moment.pathname === "/" && moment.gameInProgress) return "wait";
  return "show";
}

/** Mounted once, in the app's layout. */
export function UpdateDialog() {
  const dialog = useUpdateStore((s) => s.dialog);
  const status = useUpdateStore((s) => s.status);
  const later = useUpdateStore((s) => s.later);
  const updateNow = useUpdateStore((s) => s.updateNow);
  const dialogSeen = useUpdateStore((s) => s.dialogSeen);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const hash = useRouterState({ select: (s) => s.location.hash });
  const gameInProgress = useGameStore((s) => s.mode === "vs_engine" && outcomeOf(s.game) === null);
  const reviewOpen = useReviewStore((s) => s.phase !== "closed");
  const reportOpen = useErrorReportStore((s) => s.status.kind !== "idle");
  const voiceOfferOpen = useVoiceOfferStore((s) => s.open);
  const nameAskOpen = useNameAskStore((s) => s.open);
  const onlineGame = useOnlineStore(onlineGameInProgress);
  const session = useSessionInProgress();
  // A required update has its own window (RequiredUpdate.tsx).
  const requiredOnItsWay = useUpdateStore((s) => s.required.kind !== "none");
  const navigate = useNavigate();

  const moment = dialogMoment({
    pathname,
    hash,
    gameInProgress,
    otherDialog: reviewOpen || reportOpen || voiceOfferOpen || nameAskOpen,
    onlineGame: onlineGame || session,
  });
  useEffect(() => {
    if (dialog && moment === "seen") dialogSeen();
  }, [dialog, moment, dialogSeen]);

  // Only while that update is still the one on offer (not being installed from Settings).
  const offered = status.kind === "available" && dialog !== null && status.update.version === dialog.version;
  if (!dialog || !offered || moment !== "show" || requiredOnItsWay) return null;
  const { canInstall, reason } = dialog.install;
  return (
    <Modal
      opened
      onClose={later}
      closeOnClickOutside={false}
      centered
      size="lg"
      title={
        <Group gap="xs" wrap="nowrap">
          <IconDownload size={20} color="var(--mantine-primary-color-filled)" aria-hidden />
          <Text fw={600}>8th Rank {dialog.version} is available</Text>
        </Group>
      }
      data-testid="update-dialog"
    >
      <Stack gap="sm">
        {dialog.critical && (
          <Alert color="red" icon={<IconAlertTriangle size={18} />} data-testid="update-dialog-critical">
            <Text size="sm">
              <Text span fw={700} inherit>
                Important update:
              </Text>{" "}
              it fixes a serious problem. Please update.
            </Text>
          </Alert>
        )}
        <Text size="sm" c="dimmed">
          You have version {dialog.currentVersion}.
        </Text>
        {dialog.notes && (
          <div>
            <Text size="sm" fw={600}>
              What is new
            </Text>
            <ReleaseNotes notes={dialog.notes} maxHeight={280} testId="update-dialog-notes" />
          </div>
        )}
        {canInstall ? (
          <Text size="xs" c="dimmed">
            {INSTALL_SAFETY}
          </Text>
        ) : (
          <Stack gap={4}>
            <Text size="sm" data-testid="update-dialog-manual">
              {reason}
            </Text>
            <div>
              <ExternalLink url={dialog.releaseUrl}>Open the page of version {dialog.version}</ExternalLink>
            </div>
          </Stack>
        )}
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={later}>
            Later
          </Button>
          {canInstall && (
            <Button
              leftSection={<IconDownload size={16} />}
              onClick={() => {
                // The install runs as from Settings → Updates, which shows its progress and the restart.
                void navigate({ to: "/settings", hash: "updates" });
                void updateNow();
              }}
            >
              Update now
            </Button>
          )}
        </Group>
      </Stack>
    </Modal>
  );
}
