import { Button, Group, Kbd, Text } from "@mantine/core";
import { useEffect, useState } from "react";
import {
  DEFAULT_LISTEN_KEY,
  isAllowedListenKey,
  keyLabel,
  normaliseKey,
  RESERVED_KEYS,
} from "@/features/blindfold/listenKey";
import { MicCheckDialog } from "@/features/blindfold/MicCheckDialog";
import { useSettingsStore } from "./settingsStore";

/** Blindfold's listening key: press "Change", then the key you want. */
export function ListenKeySetting() {
  const listenKey = useSettingsStore((s) => s.settings.listenKey);
  const update = useSettingsStore((s) => s.update);
  const [waiting, setWaiting] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    if (!waiting) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setWaiting(false);
        return;
      }
      const key = normaliseKey(e.key);
      if (!isAllowedListenKey(key) || RESERVED_KEYS.has(e.key)) {
        setRefused(`${keyLabel(e.key === " " ? "Space" : e.key)} is used by the app. Choose another key.`);
        return;
      }
      setRefused(null);
      setWaiting(false);
      void update("listenKey", key);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [waiting, update]);

  return (
    <div>
      <Group gap="sm">
        <Text size="sm">Key that starts listening</Text>
        <Kbd data-testid="listen-key">{keyLabel(listenKey)}</Kbd>
        <Button
          size="xs"
          variant={waiting ? "filled" : "default"}
          onClick={() => {
            setRefused(null);
            setWaiting(!waiting);
          }}
        >
          {waiting ? "Press a key… (Esc to stop)" : "Change"}
        </Button>
        {listenKey !== DEFAULT_LISTEN_KEY && (
          <Button size="xs" variant="subtle" onClick={() => void update("listenKey", DEFAULT_LISTEN_KEY)}>
            Back to {keyLabel(DEFAULT_LISTEN_KEY)}
          </Button>
        )}
      </Group>
      {refused && (
        <Text size="sm" c="red" mt={6} data-testid="listen-key-refused">
          {refused}
        </Text>
      )}
      <Button mt="sm" size="xs" variant="default" onClick={() => setChecking(true)}>
        Check microphone and voice
      </Button>
      <MicCheckDialog opened={checking} onClose={() => setChecking(false)} />
      <Text size="xs" c="dimmed" mt={6}>
        The arrow keys, Home, End, Escape, Enter, Tab, Space and Backspace are taken. In the move box a key
        that can start a move (like E or N) types instead; I, J, M, V, Y, Z and the F keys work there too.
      </Text>
    </div>
  );
}
