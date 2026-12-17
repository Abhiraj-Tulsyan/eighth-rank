import { Alert, Button, Group, Modal, Paper, Stack, Switch, Text, Title } from "@mantine/core";
import {
  IconBug,
  IconBulb,
  IconChevronRight,
  IconCoffee,
  IconShieldLock,
  IconVersions,
} from "@tabler/icons-react";
import { getVersion } from "@tauri-apps/api/app";
import { useEffect, useRef, useState } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { EngineSettingsFields, MoveFeedbackSwitch } from "@/features/analysis/EngineSettings";
import { online } from "@/features/online/backend";
import { useCallStore, voiceElsewhere } from "@/features/online/callStore";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useReportIssueStore, useRequestFeatureStore } from "@/features/report/userReportStore";
import { useClassroom, useSessionInProgress } from "@/features/sessions/classroom";
import { BoardSoundSettings } from "@/features/settings/BoardSoundSettings";
import { GameSettings } from "@/features/settings/GameSettings";
import { PlayerNameSetting } from "@/features/settings/PlayerNameSetting";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useFamily } from "@/lib/family";
import { openLink, PRIVACY_URL, RELEASES_URL, SUPPORT_URL } from "@/lib/links";
import classes from "./AndroidApp.module.css";
import { ParentControls } from "./FamilyControls";
import { directReports, requestUpdate, type UpdateStatus } from "./phoneServices";

export function EvaluationSwitches() {
  const { settings, update } = useSettingsStore();
  return (
    <>
      <Switch
        label="Eval bar"
        checked={settings.showEvalBar}
        onChange={(e) => void update("showEvalBar", e.currentTarget.checked)}
      />
      <MoveFeedbackSwitch />
      <Switch
        label="Safety view"
        checked={settings.showSafetyView}
        onChange={(e) => void update("showSafetyView", e.currentTarget.checked)}
      />
      <Switch
        label="Computer voice"
        description="Read both sides’ moves in Blindfold"
        checked={settings.computerVoice}
        onChange={(e) => void update("computerVoice", e.currentTarget.checked)}
      />
      <Switch
        label="Engine lines"
        checked={settings.showEngineLines}
        onChange={(e) => void update("showEngineLines", e.currentTarget.checked)}
      />
    </>
  );
}

function onlineBusy(s: ReturnType<typeof useOnlineStore.getState>) {
  return s.dialogOpen || !!s.dialogGame || onlineGameInProgress(s);
}

const FEEDBACK_KEY = "android.feedback.v1";
const DAY = 86_400_000;
const SUPPORT_KEY = "android.support.v1";
type Reminder = "first" | "last" | "support";

function firstSunday(now: number, nextMonth = false) {
  const date = new Date(now);
  const day = new Date(date.getFullYear(), date.getMonth() + Number(nextMonth), 1);
  day.setDate(1 + ((7 - day.getDay()) % 7));
  return day.getTime();
}

/** Check once at startup, before the online service restores any games. */
export async function reminderOnLaunch(resuming: boolean, onlineEnabled: boolean): Promise<Reminder | null> {
  try {
    const now = Date.now();
    const feedback = localStorage.getItem(FEEDBACK_KEY);
    const support = localStorage.getItem(SUPPORT_KEY);
    if (feedback === null) localStorage.setItem(FEEDBACK_KEY, JSON.stringify({ due: now + 3 * DAY }));
    if (support === null)
      localStorage.setItem(SUPPORT_KEY, JSON.stringify({ due: firstSunday(now, firstSunday(now) <= now) }));
    const record = JSON.parse(feedback ?? "{}");
    const donation = JSON.parse(support ?? "{}");
    const feedbackDue = Number.isFinite(record?.due) && record.due <= now;
    const supportDue = Number.isFinite(donation?.due) && donation.due <= now;
    if (
      (!feedbackDue && !supportDue) ||
      resuming ||
      (onlineEnabled && (await online().games()).some((g) => g.running && !g.over)) ||
      onlineBusy(useOnlineStore.getState()) ||
      useClassroom.getState().phase !== "idle" ||
      voiceElsewhere(useCallStore.getState().calls, "")
    )
      return null;
    // Closing the app with the question still open also dismisses it.
    localStorage.setItem(feedbackDue ? FEEDBACK_KEY : SUPPORT_KEY, "{}");
    if (!feedbackDue) return "support";
    return record.last ? "last" : "first";
  } catch {
    // Unavailable WebView storage must never interrupt Play.
    return null;
  }
}

function FeedbackActions({ onChoose }: { onChoose?: () => void }) {
  return (
    <>
      <button
        type="button"
        onClick={() => {
          onChoose?.();
          useReportIssueStore.getState().open();
        }}
      >
        <IconBug /> Report an issue
        <IconChevronRight />
      </button>
      <button
        type="button"
        onClick={() => {
          onChoose?.();
          useRequestFeatureStore.getState().open();
        }}
      >
        <IconBulb />
        Request a feature
        <IconChevronRight />
      </button>
    </>
  );
}

export function FeedbackReminder({ reminder, close }: { reminder: Reminder; close(): void }) {
  const [failed, setFailed] = useState(false);
  if (reminder === "support")
    return (
      <Modal opened onClose={close} centered title="Keep 8th Rank free" size="sm">
        <Stack gap="sm">
          <Text size="sm">
            If you enjoy 8th Rank, you can help keep it free for everyone with an optional donation.
          </Text>
          {failed && <Alert color="red">Couldn’t open Buy Me a Coffee. You can try again in Settings.</Alert>}
          <Button onClick={() => void openLink(SUPPORT_URL).then(close, () => setFailed(true))}>
            Donate now
          </Button>
          <Button variant="default" onClick={later}>
            Remind me next month
          </Button>
          <Button variant="subtle" color="gray" onClick={close}>
            Don’t show again
          </Button>
        </Stack>
      </Modal>
    );
  function later() {
    try {
      if (reminder === "support")
        localStorage.setItem(SUPPORT_KEY, JSON.stringify({ due: firstSunday(Date.now(), true) }));
      else localStorage.setItem(FEEDBACK_KEY, JSON.stringify({ due: Date.now() + 7 * DAY, last: true }));
    } catch {
      // Storage may be unavailable. Dismiss even if we cannot reschedule.
    }
    close();
  }
  return (
    <Modal opened onClose={close} centered title="Help improve 8th Rank" size="sm">
      <Text size="sm" mb="sm">
        Found a problem or have an idea? You can also find these options in Settings.
      </Text>
      <div className={classes.help}>
        <FeedbackActions onChoose={close} />
      </div>
      <Group mt="md" justify="flex-end" gap="xs">
        <Button variant="subtle" color="gray" onClick={close}>
          Don’t show again
        </Button>
        {reminder === "first" && (
          <Button variant="default" onClick={later}>
            Later
          </Button>
        )}
      </Group>
    </Modal>
  );
}

export function PhoneSettings({ available = false }: { available?: boolean }) {
  const child = useFamily((s) => s.age === "child");
  const playing = useOnlineStore(onlineBusy);
  const session = useSessionInProgress();
  const inCall = useCallStore((s) => !!voiceElsewhere(s.calls, ""));
  const blocked = playing || session || inCall;
  // Calls and chats can survive the last move, even with the local microphone paused.
  const callOpen = useCallStore(
    (s) => child && Object.values(s.calls).some(({ view }) => view && view.phase !== "idle"),
  );
  const chatOpen = useOnlineStore(
    (s) =>
      child &&
      Object.values(s.boards).some(
        ({ chatConsent }) => chatConsent?.phase === "open" || chatConsent?.phase === "inviting",
      ),
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const saveError = useSettingsStore((s) => s.saveError);
  const { settings, update } = useSettingsStore();
  const [status, setStatus] = useState<UpdateStatus | "checking" | "error" | null>(
    available ? "available" : null,
  );
  async function check() {
    const install = status === "available";
    setStatus("checking");
    try {
      setStatus(
        await requestUpdate(
          install,
          () =>
            !mounted.current ||
            onlineBusy(useOnlineStore.getState()) ||
            useClassroom.getState().phase !== "idle" ||
            !!voiceElsewhere(useCallStore.getState().calls, ""),
        ),
      );
    } catch {
      setStatus("error");
    }
  }
  const [version, setVersion] = useState("");
  useEffect(() => {
    void getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  return (
    <div className={classes.settings}>
      <Stack gap={0}>
        <Title order={2}>Settings</Title>
        {saveError && <Alert color="red">{saveError}</Alert>}
        {child && <ParentControls busy={blocked || callOpen || chatOpen} />}
        <PlayerNameSetting compact />
        <BoardSoundSettings compact />
        <Paper withBorder p="md">
          <Stack gap="sm">
            <Title order={4}>Analysis</Title>
            <EvaluationSwitches />
            <EngineSettingsFields phone />
          </Stack>
        </Paper>
        <GameSettings compact />
        <Paper withBorder p="md">
          {directReports && (
            <Switch
              mb="md"
              label="Send error reports automatically"
              description="Reports create public GitHub issues and include diagnostic details."
              checked={settings.errorReportsAutoSend}
              onChange={(e) => void update("errorReportsAutoSend", e.currentTarget.checked)}
            />
          )}
          <Title order={4}>Help and support</Title>
          <div className={classes.help}>
            <FeedbackActions />
            <ExternalLink url={SUPPORT_URL}>
              <IconCoffee />
              Buy me a coffee
            </ExternalLink>
            <ExternalLink url={PRIVACY_URL}>
              <IconShieldLock />
              Privacy policy
            </ExternalLink>
            <ExternalLink url={RELEASES_URL}>
              <IconVersions />
              Release notes
            </ExternalLink>
          </div>
          <Text mt="lg" size="sm" c="dimmed">
            Android {version} · Stockfish 19
          </Text>
          <Switch
            mt="md"
            label="Check for updates on startup"
            checked={settings.updatesCheckOnStart}
            onChange={(e) => void update("updatesCheckOnStart", e.currentTarget.checked)}
          />
          <Button
            disabled={status === "available" && blocked}
            loading={status === "checking"}
            variant="light"
            onClick={check}
            mt="sm"
          >
            {status === "available" ? "Update with Google Play" : "Check for updates"}
          </Button>
          <Text role="status" size="sm" mt={6}>
            {status === "available" && blocked
              ? "Finish your online game, call or session before updating."
              : status === "preview"
                ? "This preview updates by installing a newer APK."
                : status === "current"
                  ? "You’re up to date."
                  : status === "error"
                    ? "Could not check Google Play. Try again."
                    : null}
          </Text>
        </Paper>
      </Stack>
    </div>
  );
}
