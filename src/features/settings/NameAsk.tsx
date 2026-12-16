import { Button, Group, Modal, Stack, TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { create } from "zustand";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { savePlayerName, typedName } from "./PlayerNameSetting";
import { cleanName } from "./playerName";
import { useSettingsStore } from "./settingsStore";

/** Whether the name question is open (the voice offer and the start-up update dialogs wait for it). */
export const useNameAskStore = create<{ open: boolean }>()(() => ({ open: false }));

/**
 * At first start, once (and once at the first start after an update from a
 * version without names; owner, 2026-12-15): the name friends see online.
 * Save keeps it (Settings → Your name changes it later); Skip, or closing,
 * keeps none: friends see "Friend". Never asked again either way. Never over
 * an online game going on (one that went on by itself at start too): after it,
 * as the update dialogs.
 */
export function NameAsk() {
  const loaded = useSettingsStore((s) => s.loaded);
  const asked = useSettingsStore((s) => s.settings.playerNameAsked);
  const update = useSettingsStore((s) => s.update);
  const open = useNameAskStore((s) => s.open);
  const onlineGame = useOnlineStore(onlineGameInProgress);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loaded && !asked && !onlineGame) useNameAskStore.setState({ open: true });
  }, [loaded, asked, onlineGame]);

  const finish = async (keep: boolean) => {
    if (busy) return;
    setBusy(true);
    if (keep) await savePlayerName(draft);
    await update("playerNameAsked", true);
    setBusy(false);
    useNameAskStore.setState({ open: false });
  };

  return (
    <Modal opened={open} onClose={() => void finish(false)} title="Your name" centered>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (cleanName(draft) !== null) void finish(true);
        }}
      >
        <Stack gap="sm" data-testid="name-ask">
          <TextInput
            label="What should your friends see when you play online?"
            description="Everyone in a session can see this name. You can change it in Settings between sessions."
            placeholder="Your name"
            value={draft}
            onChange={(e) => setDraft(typedName(e.currentTarget.value))}
            data-autofocus
            data-testid="name-ask-input"
          />
          <Group justify="flex-end">
            <Button
              variant="default"
              onClick={() => void finish(false)}
              disabled={busy}
              data-testid="name-ask-skip"
            >
              Skip
            </Button>
            <Button
              type="submit"
              disabled={cleanName(draft) === null}
              loading={busy}
              data-testid="name-ask-save"
            >
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}
