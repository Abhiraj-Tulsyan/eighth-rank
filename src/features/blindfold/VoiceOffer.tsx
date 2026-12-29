import { Alert, Button, Group, List, Modal, Progress, Stack, Text } from "@mantine/core";
import { IconCheck } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useVoiceStore, voicePackInstalled, voicePackMissingMb } from "./listening";
import { PACK_PARTS } from "./VoiceSetup";

/** Whether the first-start voice offer is open (the start-up update dialog waits for it). */
export const useVoiceOfferStore = create<{ open: boolean }>()(() => ({ open: false }));
const setOpen = (open: boolean) => useVoiceOfferStore.setState({ open });

/**
 * At first start, once: blindfold play by voice needs two models, downloaded
 * once. The player downloads them now (it goes on in the background if the
 * dialog is closed) or later in Settings → Voice.
 */
export function VoiceOffer() {
  const loaded = useSettingsStore((s) => s.loaded);
  const offered = useSettingsStore((s) => s.settings.voiceOffered);
  // After the name question (settings/NameAsk.tsx), never at the same time.
  const nameAsked = useSettingsStore((s) => s.settings.playerNameAsked);
  const update = useSettingsStore((s) => s.update);
  const status = useVoiceStore((s) => s.status);
  const refresh = useVoiceStore((s) => s.refresh);
  const downloading = useVoiceStore((s) => s.downloading);
  const downloadError = useVoiceStore((s) => s.downloadError);
  const download = useVoiceStore((s) => s.download);
  const navigate = useNavigate();
  const open = useVoiceOfferStore((s) => s.open);
  const [missingMb, setMissingMb] = useState(0);

  useEffect(() => {
    void refresh();
  }, [refresh]);
  // Asked once, only when something is missing. When the answer cannot be saved: at the next start.
  const asked = useRef(false);
  useEffect(() => {
    if (loaded && nameAsked && !offered && !asked.current && status && !voicePackInstalled(status)) {
      asked.current = true;
      setMissingMb(voicePackMissingMb(status));
      setOpen(true);
    }
  }, [loaded, nameAsked, offered, status]);

  const answered = () => {
    if (!useSettingsStore.getState().settings.voiceOffered) void update("voiceOffered", true);
  };
  const close = () => {
    answered();
    setOpen(false);
  };
  const startDownload = () => {
    answered();
    void download();
  };
  const done = voicePackInstalled(status);

  return (
    <Modal opened={open} onClose={close} title="Blindfold play by voice" centered size="lg">
      <Stack gap="sm" data-testid="voice-offer">
        {done ? (
          <>
            <Text size="sm" c="teal" fw={600}>
              <IconCheck size={14} /> Downloaded. One last step: check your microphone once.
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={close}>
                Later
              </Button>
              <Button
                onClick={() => {
                  close();
                  void navigate({ to: "/settings", hash: "voice" });
                }}
              >
                Check the microphone
              </Button>
            </Group>
          </>
        ) : (
          <>
            <Text size="sm">
              In a blindfold game you can say your moves and hear the computer's. For that, 8th Rank needs two
              models, downloaded once ({missingMb} MB):
            </Text>
            <List size="sm">
              <List.Item>{PACK_PARTS.listening}</List.Item>
              {status?.speaking && <List.Item>{PACK_PARTS.speaking}</List.Item>}
            </List>
            <Text size="sm" c="dimmed">
              They run on this computer; your voice is never sent anywhere. Not now? Download them any time in
              Settings → Voice. Everything else works without them.
            </Text>
            {downloading !== null && <Progress value={downloading} animated aria-label="Download progress" />}
            {downloadError && (
              <Alert color="red" py={6}>
                {downloadError}
              </Alert>
            )}
            <Group justify="flex-end">
              {downloading !== null ? (
                <Button variant="default" onClick={close}>
                  Continue in the background
                </Button>
              ) : (
                <>
                  <Button variant="default" onClick={close}>
                    Not now
                  </Button>
                  <Button onClick={startDownload}>{downloadError ? "Try again" : "Download now"}</Button>
                </>
              )}
            </Group>
          </>
        )}
      </Stack>
    </Modal>
  );
}

/** The voice download's progress for the status bar, while it runs. */
export function VoiceDownloadStatus() {
  const downloading = useVoiceStore((s) => s.downloading);
  if (downloading === null) return null;
  return (
    <Text size="xs" c="dimmed" data-testid="voice-download-status">
      Downloading the voice pack: {Math.round(downloading)}%
    </Text>
  );
}
