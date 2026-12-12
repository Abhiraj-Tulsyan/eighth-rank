import { ActionIcon, Popover, Select, Stack, Text, Tooltip } from "@mantine/core";
import { IconSettings, IconX } from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useSettingsStore } from "@/features/settings/settingsStore";
import type { DeviceKind } from "./backend";
import { DEVICE_NOTICES, listOf, SETTING_OF, savedIsMissing, useCallDevicesStore } from "./callDevicesStore";
import classes from "./Online.module.css";

/** How often the list is read again while the popover is open (a headset plugged in). */
const REFRESH_MS = 3_000;
const DEFAULT = "default";

function DeviceSelect({ kind, label }: { kind: DeviceKind; label: string }) {
  const devices = useCallDevicesStore((s) => s.devices);
  const loading = useCallDevicesStore((s) => s.loading);
  const choose = useCallDevicesStore((s) => s.choose);
  const saved = useSettingsStore((s) => s.settings[SETTING_OF[kind]]);
  const missing = savedIsMissing(devices, kind, saved);
  const list = devices ? listOf(devices, kind) : null;
  const data = list
    ? [
        {
          value: DEFAULT,
          label: list.fallback ? `Default (${list.fallback.name})` : "Default",
        },
        ...list.all.filter((d) => d.id !== list.fallback?.id).map((d) => ({ value: d.id, label: d.name })),
        // Kept, so it is used again when it is back (and can be changed here).
        ...(missing && saved !== null ? [{ value: saved, label: `Your saved ${kind} (not connected)` }] : []),
      ]
    : [{ value: DEFAULT, label: "Default" }];
  const value = saved !== null && list ? saved : DEFAULT;
  return (
    <Stack gap={2}>
      <Select
        label={label}
        size="xs"
        data={data}
        value={value}
        allowDeselect={false}
        disabled={loading}
        placeholder={loading ? "Looking for devices…" : undefined}
        comboboxProps={{ withinPortal: false }}
        onChange={(v) => void choose(kind, v === null || v === DEFAULT ? null : v)}
        data-testid={`call-device-${kind}`}
      />
      {missing && (
        <Text size="xs" c="dimmed" data-testid={`call-device-${kind}-missing`}>
          {DEVICE_NOTICES[kind].missing}
        </Text>
      )}
    </Stack>
  );
}

/**
 * The call's microphone and speaker (owner's choice, 2026-12-12): a small
 * settings button next to Talk (and Mute in a call) opens two lists, the
 * system's default first. A choice is saved for the next call and, during a
 * call, switches the device at once without dropping it.
 */
export function CallDevices() {
  const [open, setOpen] = useState(false);
  const refresh = useCallDevicesStore((s) => s.refresh);
  const error = useCallDevicesStore((s) => s.error);
  useEffect(() => {
    if (!open) return;
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, refresh]);
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      position="bottom-end"
      shadow="md"
      width={280}
      withinPortal={false}
    >
      <Popover.Target>
        <Tooltip label="Microphone and speaker" openDelay={300} disabled={open}>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="md"
            aria-label="Microphone and speaker"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
            data-testid="online-call-devices"
          >
            <IconSettings size={16} />
          </ActionIcon>
        </Tooltip>
      </Popover.Target>
      <Popover.Dropdown data-testid="online-call-devices-popover">
        <Stack gap="xs">
          <DeviceSelect kind="microphone" label="Microphone" />
          <DeviceSelect kind="speaker" label="Speaker" />
          {error && (
            <Text size="xs" c="orange" role="alert">
              The microphones and speakers could not be listed: {error}
            </Text>
          )}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** What Rust said about a device during the call (the default took its place), until closed. */
export function CallDeviceNotice() {
  const notice = useCallDevicesStore((s) => s.notice);
  const dismiss = useCallDevicesStore((s) => s.dismiss);
  if (!notice) return null;
  return (
    <div
      className={`${classes.callNotice} ${classes.sectionNotice}`}
      role="status"
      data-testid="call-device-notice"
    >
      <Text size="xs">{DEVICE_NOTICES[notice.kind][notice.why]}</Text>
      <ActionIcon size="sm" variant="subtle" color="gray" aria-label="Close this message" onClick={dismiss}>
        <IconX size={12} />
      </ActionIcon>
    </div>
  );
}
