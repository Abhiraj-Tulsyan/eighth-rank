import { Alert, Button, Group, Loader, Modal, SegmentedControl, Stack, Text } from "@mantine/core";
import { IconDownload, IconRefresh } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { ExternalLink } from "@/app/ExternalLink";
import { useUpdateStore } from "@/features/updates/updateStore";
import { allowed, lockedMessage, useFamily } from "@/lib/family";
import { CreateGame } from "./CreateGame";
import { JoinGame } from "./JoinGame";
import { gateMessage } from "./messages";
import { useOnlineStore } from "./onlineStore";

/** The version gate's refusal (§11): Update (or the release page), or Retry. */
function Refused() {
  const gate = useOnlineStore((s) => s.gate);
  const retry = useOnlineStore((s) => s.checkGate);
  const close = useOnlineStore((s) => s.closeDialog);
  const navigate = useNavigate();
  if (gate.kind !== "refused" && gate.kind !== "error") return null;
  const text = gate.kind === "refused" ? gateMessage(gate.gate) : `The check did not work: ${gate.message}`;
  const update = gate.kind === "refused" && gate.gate.kind === "updateNeeded" ? gate.gate.update : null;
  return (
    <Stack gap="sm" data-testid="online-gate">
      <Alert color={update ? "blue" : "yellow"} variant="light">
        <Text size="sm">{text}</Text>
      </Alert>
      {update && !update.install.canInstall && (
        <Stack gap={4}>
          <Text size="sm">{update.install.reason}</Text>
          <div>
            <ExternalLink url={update.releaseUrl}>Open the page of version {update.version}</ExternalLink>
          </div>
        </Stack>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={close}>
          Close
        </Button>
        {update ? (
          update.install.canInstall && (
            <Button
              leftSection={<IconDownload size={16} />}
              onClick={() => {
                // Installed as from Settings → Updates, which shows the progress and the restart.
                const updates = useUpdateStore.getState();
                updates.offerFound(update);
                close();
                void navigate({ to: "/settings", hash: "updates" });
                void updates.install();
              }}
            >
              Update
            </Button>
          )
        ) : (
          <Button leftSection={<IconRefresh size={16} />} onClick={() => void retry()}>
            Retry
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/**
 * Play → "Play a friend online": first the version gate, then Create a game
 * (the time, your colour, the code to send) or Join a game (the code, then
 * "5+3, you play Black" and Join). The dialog closes when the game starts.
 */
export function OnlineDialog({ phone = false, onUpdate }: { phone?: boolean; onUpdate?: () => void }) {
  const sharing = useFamily(allowed);
  const opened = useOnlineStore((s) => s.dialogOpen);
  const close = useOnlineStore((s) => s.closeDialog);
  const gate = useOnlineStore((s) => s.gate);
  const tab = useOnlineStore((s) => s.tab);
  const setTab = useOnlineStore((s) => s.setTab);
  const starting = useOnlineStore((s) => s.join.step === "starting");
  const busy = useOnlineStore((s) => s.create.step !== "form" || s.join.step !== "form");
  // The gate's answer is the newest one about updates when it comes, whatever is pressed then (a phone
  // has its own). Only then: the page may be opened again much later, with the old answer still there.
  useEffect(() => {
    if (phone) return;
    return useOnlineStore.subscribe(({ gate }, before) => {
      if (gate === before.gate) return;
      const { offerFound } = useUpdateStore.getState();
      if (gate.kind === "open") offerFound(null);
      if (gate.kind === "refused" && gate.gate.kind === "updateNeeded") offerFound(gate.gate.update);
    });
  }, [phone]);
  return (
    <Modal
      opened={opened}
      onClose={close}
      closeOnClickOutside={false}
      withCloseButton={!starting}
      centered
      size="md"
      title={<Text fw={600}>Play a friend online</Text>}
      data-testid="online-dialog"
    >
      {gate.kind === "checking" && (
        <Group gap="xs" data-testid="online-gate-checking">
          <Loader size="xs" />
          <Text size="sm">Checking that this is the newest 8th Rank…</Text>
        </Group>
      )}
      {(gate.kind === "error" || gate.kind === "refused") &&
        (phone ? (
          <Stack>
            <Alert color="yellow">
              {gate.kind === "error"
                ? gate.message
                : gate.gate.kind === "checkFailed"
                  ? gate.gate.reason
                  : gateMessage(gate.gate)}
            </Alert>
            {gate.kind === "refused" && gate.gate.kind === "updateNeeded" ? (
              <Button
                leftSection={<IconDownload size={16} />}
                onClick={() => {
                  close(); // an open dialog counts as playing, which an update never interrupts
                  onUpdate?.();
                }}
              >
                Update
              </Button>
            ) : (
              <Button onClick={() => void useOnlineStore.getState().checkGate()}>Retry</Button>
            )}
          </Stack>
        ) : (
          <Refused />
        ))}
      {gate.kind === "open" && (
        <Stack gap="md">
          {phone && !sharing && !busy && (
            <Text c="dimmed" size="sm">
              {lockedMessage}
            </Text>
          )}
          <SegmentedControl
            fullWidth
            aria-label="Create or join"
            value={tab}
            onChange={(v) => setTab(v as "create" | "join")}
            disabled={busy}
            data={[
              { value: "create", label: "Create a game" },
              { value: "join", label: "Join a game" },
            ]}
          />
          {tab === "create" ? <CreateGame /> : <JoinGame />}
        </Stack>
      )}
    </Modal>
  );
}
