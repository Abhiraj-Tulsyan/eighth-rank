import { Alert, Button, Group, Loader, Modal, Progress, Stack, Text } from "@mantine/core";
import { IconBrandGithub, IconRefresh } from "@tabler/icons-react";
import { invoke } from "@tauri-apps/api/core";
import { create } from "zustand";
import { RetrySave } from "@/app/AppProviders";
import { ExternalLink } from "@/app/ExternalLink";
import { useGameStore } from "@/features/game/gameStore";
import { useAutosaveStore } from "@/features/games/savedGames";
import { useCallStore } from "@/features/online/callStore";
import { useOnlineSaves } from "@/features/online/onlineService";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import {
  goingOn,
  savesDone,
  UNSAVED,
  unsavedGame,
  useSaving,
  useUnsavedGame,
} from "@/features/updates/unsaved";
import { RELEASES_URL } from "@/lib/links";
import { onTestReset } from "@/lib/resettable";
import { androidUpdate, cancelUpdate, requestUpdate } from "./phoneServices";

type Step =
  | { kind: "checking" }
  | { kind: "downloading"; percent: number }
  /** Android has the file: it may ask first, then it closes the app. */
  | { kind: "installing"; asks: boolean }
  /** A game waits to be saved: Retry first, as an update closes the app. */
  | { kind: "unsaved" }
  | { kind: "failed"; reason: string; busy?: boolean; github?: boolean };

/** `hidden`: closed while Android installs. The update goes on, and nothing of it is shown any more. */
export const usePhoneUpdate = create<{ step: Step | null; hidden: boolean }>()(() => ({
  step: null,
  hidden: false,
}));

/** Android's part has begun with these, so this is a direct copy (android.rs). */
const REASONS: Record<string, string> = {
  network: "The download stopped. Check your connection.",
  space: "There is not enough free space on this phone for the update.",
  blocked: "This phone's protection or settings stopped the update.",
  failed: "Android did not install the update.",
};

export function onlineBusy(s: ReturnType<typeof useOnlineStore.getState>) {
  return s.dialogOpen || !!s.dialogGame || onlineGameInProgress(s);
}
/** An update closes the app, so never during an online game, a call, a session or a game with a clock running. */
export const updateBlocked = () => onlineBusy(useOnlineStore.getState()) || goingOn() !== null;
export const UPDATE_BLOCKED = "Finish your game, call or session before updating.";

/** What an update must wait for now, if anything. */
function inTheWay(): Step | null {
  if (updateBlocked()) return { kind: "failed", reason: UPDATE_BLOCKED, busy: true };
  return unsavedGame() ? { kind: "unsaved" } : null;
}

/** The update that is watched, by its number: none once it is over, cancelled, or closed at Android's question. */
let run: number | null = null;
let lastRun = 0;
onTestReset(() => {
  run = null;
  lastRun = 0;
  usePhoneUpdate.setState({ step: null, hidden: false });
});
/** Update, from Settings, Online and Sessions. Managed builds open their store page. Direct builds get the APK from GitHub. */
export async function updatePhone() {
  // One that Android still installs, its window closed: only the new one is watched from here on.
  if (usePhoneUpdate.getState().hidden) cancel();
  usePhoneUpdate.setState({ hidden: false });
  // Never a number used before, also when the window was loaded again (Rust keeps the cancelled ones).
  const mine = Math.max(Date.now(), lastRun + 1);
  run = lastRun = mine;
  const show = (step: Step | null) => {
    if (mine === run) usePhoneUpdate.setState({ step });
  };
  // A game whose time ran out while the phone slept is saved as lost first.
  useGameStore.getState().checkFlag();
  const first = inTheWay();
  if (first) return show(first);
  show({ kind: "checking" });
  // A friend who joins a waiting code keeps the game, and a save that fails can be tried again. Also
  // while Android installs without a question, which takes a moment: Cancel takes the file back
  // (UpdatesPlugin.kt). Once Android asks, the answer to its question decides.
  const watch = () => {
    const at = usePhoneUpdate.getState().step;
    const canStop =
      at?.kind === "checking" || at?.kind === "downloading" || (at?.kind === "installing" && !at.asks);
    if (mine !== run || !canStop) return;
    const step = inTheWay();
    if (!step) return;
    cancel();
    usePhoneUpdate.setState({ step });
  };
  const unwatch = [
    useOnlineStore,
    useClassroom,
    useCallStore,
    useGameStore,
    useAutosaveStore,
    useOnlineSaves,
  ].map((store) => store.subscribe(watch));
  try {
    // An update closes the app: a save that is running ends first, and one that fails stops it (`watch`).
    await savesDone();
    const query = androidUpdate(
      (percent) =>
        show(percent < 100 ? { kind: "downloading", percent } : { kind: "installing", asks: percent > 100 }),
      mine,
    );
    if (mine === run) await requestUpdate(true, () => mine !== run, query);
    show(null);
  } catch (error) {
    // Rust's codes (android.rs), or its own sentence when it could not check.
    const code = String(error);
    show(
      code === "cancelled"
        ? null
        : { kind: "failed", reason: REASONS[code] ?? code, github: code in REASONS },
    );
  } finally {
    for (const off of unwatch) off();
    if (mine === run) run = null;
  }
}
function end() {
  run = null;
  usePhoneUpdate.setState({ step: null });
}
function close() {
  const { step } = usePhoneUpdate.getState();
  // Android installs without a question: what gets in the way must still stop it (`watch`).
  if (step?.kind === "installing" && !step.asks) usePhoneUpdate.setState({ hidden: true });
  else end();
}
function cancel() {
  const id = run;
  end();
  if (id !== null) cancelUpdate(id);
}

export function PhoneUpdate() {
  const step = usePhoneUpdate((s) => (s.hidden ? null : s.step));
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

/** Goes on to Update once the game is saved. */
function Unsaved() {
  // Nothing is saved before the last save has ended.
  const saving = useSaving();
  const unsaved = useUnsavedGame();
  return (
    <Stack>
      {saving || unsaved ? (
        <>
          <Alert color="yellow">{UNSAVED}</Alert>
          <RetrySave />
        </>
      ) : (
        <>
          <Text size="sm" role="status">
            Your game is saved.
          </Text>
          <Button onClick={() => void updatePhone()}>Update</Button>
        </>
      )}
      <Button data-back variant="default" onClick={close}>
        Close
      </Button>
    </Stack>
  );
}

function Steps({ step }: { step: Step }) {
  if (step.kind === "unsaved") return <Unsaved />;
  if (step.kind === "checking")
    return (
      <Stack>
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm">Looking for the newest version…</Text>
        </Group>
        <Button data-back variant="default" onClick={cancel}>
          Cancel
        </Button>
      </Stack>
    );
  if (step.kind === "downloading")
    return (
      <Stack>
        <Text size="sm" role="status">
          Downloading, {step.percent}%. It is about 200 MB, so{" "}
          <span style={{ whiteSpace: "nowrap" }}>Wi-Fi</span> is best. Keep 8th Rank open.
        </Text>
        <Progress value={step.percent} aria-label="Downloaded" />
        <Button data-back variant="default" onClick={cancel}>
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
        {step.asks && (
          <Button onClick={() => void invoke("android_update_ask").catch(() => {})}>
            Show Android's question
          </Button>
        )}
        <Button data-back variant="default" onClick={close}>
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
          {step.github && (
            <ExternalLink url={RELEASES_URL}>
              <IconBrandGithub size={16} /> Download it from GitHub instead
            </ExternalLink>
          )}
        </>
      )}
      <Button data-back variant="default" onClick={close}>
        Close
      </Button>
    </Stack>
  );
}
