import { Alert, Button, Group, Loader, Modal, Progress, Stack, Text } from "@mantine/core";
import { IconBrandGithub, IconRefresh } from "@tabler/icons-react";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { ExternalLink } from "@/app/ExternalLink";
import { useCallStore, voiceElsewhere } from "@/features/online/callStore";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { RELEASES_URL } from "@/lib/links";
import { onTestReset } from "@/lib/resettable";
import { androidUpdate, requestUpdate } from "./phoneServices";

type Step =
  | { kind: "checking" }
  | { kind: "downloading"; percent: number }
  /** Android has the file: it may ask first, then it closes the app. */
  | { kind: "installing" }
  | { kind: "failed"; reason: string; busy?: boolean };

export const usePhoneUpdate = create<{ step: Step | null }>()(() => ({ step: null }));
onTestReset(() => usePhoneUpdate.setState({ step: null }));

const REASONS: Record<string, string> = {
  network: "The download stopped. Check your connection.",
  space: "There is not enough free space on this phone for the update.",
  failed: "Android did not install the update.",
};

export function onlineBusy(s: ReturnType<typeof useOnlineStore.getState>) {
  return s.dialogOpen || !!s.dialogGame || onlineGameInProgress(s);
}
/** An update closes the app, so never during an online game, a call or a session. */
export const updateBlocked = () =>
  onlineBusy(useOnlineStore.getState()) ||
  useClassroom.getState().phase !== "idle" ||
  !!voiceElsewhere(useCallStore.getState().calls, "");
export const UPDATE_BLOCKED = "Finish your online game, call or session before updating.";

let run = 0;
/** Update, from Settings, Online and Sessions. Google Play copies get their page, others the APK from GitHub. */
export async function updatePhone() {
  const mine = ++run;
  const show = (step: Step | null) => {
    if (mine === run) usePhoneUpdate.setState({ step });
  };
  show({ kind: "checking" });
  // The answer can overtake the last of the progress: Android refuses a broken file at once.
  let answered = false;
  try {
    const query = androidUpdate((percent) => {
      if (!answered) show(percent === 100 ? { kind: "installing" } : { kind: "downloading", percent });
    });
    const status = await requestUpdate(true, updateBlocked, query).finally(() => {
      answered = true;
    });
    const blocked = status === "available" && updateBlocked();
    show(blocked ? { kind: "failed", reason: UPDATE_BLOCKED, busy: true } : null);
  } catch (error) {
    // Rust's codes (android.rs), or its own sentence when it could not check.
    const code = String(error);
    show(code === "cancelled" ? null : { kind: "failed", reason: REASONS[code] ?? code });
  }
}
function close() {
  run++;
  usePhoneUpdate.setState({ step: null });
}

export function PhoneUpdate() {
  const step = usePhoneUpdate((s) => s.step);
  return (
    <Modal
      opened={step !== null}
      onClose={close}
      closeOnClickOutside={false}
      closeOnEscape={false}
      withCloseButton={false}
      centered
      title={<Text fw={600}>Update 8th Rank</Text>}
      data-testid="phone-update"
    >
      {step && <Steps step={step} />}
    </Modal>
  );
}

function Steps({ step }: { step: Step }) {
  if (step.kind === "checking")
    return (
      <Group gap="xs">
        <Loader size="xs" />
        <Text size="sm">Looking for the newest version…</Text>
      </Group>
    );
  if (step.kind === "downloading")
    return (
      <Stack>
        <Text size="sm" role="status">
          Downloading, {step.percent}%. It is about 200 MB, so{" "}
          <span style={{ whiteSpace: "nowrap" }}>Wi-Fi</span> is best.
        </Text>
        <Progress value={step.percent} aria-label="Downloaded" />
        <Button
          variant="default"
          onClick={() => {
            close();
            void invoke("android_update_cancel").catch(() => {});
          }}
        >
          Cancel
        </Button>
      </Stack>
    );
  if (step.kind === "installing")
    return (
      <Stack>
        <Text size="sm" role="status">
          Android is installing it, and may ask you first. 8th Rank closes when it is done: open it again.
          Your games and settings stay.
        </Text>
        <Button variant="default" onClick={close}>
          Close
        </Button>
      </Stack>
    );
  return (
    <Stack>
      <Alert color="yellow">{step.reason}</Alert>
      {!step.busy && (
        <>
          <Button leftSection={<IconRefresh size={16} />} onClick={() => void updatePhone()}>
            Try again
          </Button>
          <ExternalLink url={RELEASES_URL}>
            <IconBrandGithub size={16} /> Download it from GitHub instead
          </ExternalLink>
        </>
      )}
      <Button variant="default" onClick={close}>
        Close
      </Button>
    </Stack>
  );
}
