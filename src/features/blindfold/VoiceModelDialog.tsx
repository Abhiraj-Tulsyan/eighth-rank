import { Button, Group, Modal, Progress, Stack, Text } from "@mantine/core";
import { useState } from "react";
import { listening, listeningError } from "./listening";

interface VoiceModelDialogProps {
  opened: boolean;
  downloadMb: number;
  onClose: () => void;
  onInstalled: () => void;
}

/** Asks before the one-time download of the speech model, and shows its progress. */
export function VoiceModelDialog({ opened, downloadMb, onClose, onInstalled }: VoiceModelDialogProps) {
  const [percent, setPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const start = async () => {
    setError(null);
    setPercent(0);
    try {
      await listening().downloadModel(setPercent);
      setPercent(null);
      onInstalled();
    } catch (err) {
      setPercent(null);
      setError(listeningError(err).replace("Listening failed", "The download failed"));
    }
  };

  const downloading = percent !== null;
  return (
    <Modal
      opened={opened}
      onClose={() => {
        if (downloading) void listening().cancel();
        onClose();
      }}
      title="Listen to your moves"
      centered
    >
      <Stack gap="sm">
        <Text size="sm">
          Listening uses Whisper, a speech model that runs on this computer. It needs a one-time download of{" "}
          {downloadMb} MB from Hugging Face (the whisper.cpp project, MIT licence).
        </Text>
        <Text size="sm">After that it works offline, and your voice never leaves this computer.</Text>
        {downloading && <Progress value={percent} animated aria-label="Download progress" />}
        {error && (
          <Text size="sm" c="red" data-testid="voice-download-error">
            {error}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose} disabled={downloading}>
            Not now
          </Button>
          <Button onClick={() => void start()} loading={downloading}>
            Download
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
