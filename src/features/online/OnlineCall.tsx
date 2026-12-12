import { ActionIcon, Button, Group, Text, Tooltip } from "@mantine/core";
import { IconMicrophone, IconMicrophoneOff, IconPhone, IconPhoneOff, IconX } from "@tabler/icons-react";
import type { CSSProperties } from "react";
import { CallDeviceNotice, CallDevices } from "./CallDevices";
import type { Level } from "./callStore";
import { useCallStore } from "./callStore";
import { CALL_NOTICES, FRIEND_TOO_OLD } from "./messages";
import classes from "./Online.module.css";

/** One side's speaking light and meter: lit while that side speaks. */
function Speaker({ who, level, muted }: { who: "You" | "Friend"; level: Level; muted: boolean }) {
  const speaking = level.speaking && !muted;
  const state = muted ? "muted" : speaking ? "speaking" : "quiet";
  const label = who === "You" ? `You: ${state}` : `Your friend: ${state}`;
  return (
    <span className={classes.speaker} data-testid={`online-call-level-${who === "You" ? "me" : "friend"}`}>
      <span
        className={classes.speakingDot}
        data-state={state}
        role="img"
        aria-label={label}
        style={{ "--level": String(muted ? 0 : level.level / 100) } as CSSProperties}
      />
      {who}
      {muted && (
        <Text span size="xs" c="dimmed">
          (muted)
        </Text>
      )}
    </span>
  );
}

/**
 * The voice call of an online game (docs/voice-channel-plan.md, owner's
 * decisions 2026-12-12): **Talk** asks the friend; the friend sees "Your
 * friend wants to talk." with Accept and Decline; nothing opens a microphone
 * before that. In a call: who is speaking, **Mute** and **Hang up**. Rust
 * decides everything; this shows it and passes the presses on.
 */
export function OnlineCall({ ended }: { ended: boolean }) {
  const view = useCallStore((s) => s.view);
  const me = useCallStore((s) => s.me);
  const friend = useCallStore((s) => s.friend);
  const busy = useCallStore((s) => s.busy);
  const error = useCallStore((s) => s.error);
  const press = useCallStore((s) => s.press);
  if (!view) return null;
  const phase = view.phase;
  const notice = view.notice ? CALL_NOTICES[view.notice] : null;
  const live = phase === "connecting" || phase === "inCall" || phase === "reconnecting";

  const noticeLine = notice && (
    <div className={classes.callNotice} data-testid="online-call-notice" role="status">
      <Text size="xs">{notice}</Text>
      <ActionIcon
        size="sm"
        variant="subtle"
        color="gray"
        aria-label="Close this message"
        onClick={() => void press("dismiss")}
        data-testid="online-call-dismiss"
      >
        <IconX size={12} />
      </ActionIcon>
    </div>
  );
  const errorLine = (
    <>
      {error && (
        <Text size="xs" c="orange" role="alert" data-testid="online-call-error">
          {error}
        </Text>
      )}
      <CallDeviceNotice />
    </>
  );

  if (phase === "ringing") {
    return (
      <div className={classes.call} data-testid="online-call" data-phase={phase}>
        <div
          className={classes.question}
          data-testid="online-call-ringing"
          role="alertdialog"
          aria-live="assertive"
        >
          <Text size="sm" fw={600}>
            Your friend wants to talk.
          </Text>
          <Group gap={6} wrap="nowrap">
            <Button
              size="compact-sm"
              leftSection={<IconPhone size={14} />}
              onClick={() => void press("accept")}
              disabled={busy}
              data-testid="online-call-accept"
            >
              Accept
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => void press("decline")}
              disabled={busy}
              data-testid="online-call-decline"
            >
              Decline
            </Button>
          </Group>
        </div>
        {errorLine}
      </div>
    );
  }

  if (live) {
    return (
      <div className={classes.call} data-testid="online-call" data-phase={phase}>
        <div className={classes.callBar}>
          {phase === "connecting" ? (
            <Text size="xs" c="dimmed" data-testid="online-call-connecting">
              Connecting voice…
            </Text>
          ) : phase === "reconnecting" ? (
            <Text size="xs" c="dimmed" aria-live="polite" data-testid="online-call-reconnecting">
              Reconnecting voice…
            </Text>
          ) : (
            <Group gap="sm" wrap="nowrap" data-testid="online-call-on">
              <Speaker who="You" level={me} muted={view.muted} />
              <Speaker who="Friend" level={friend} muted={view.friendMuted} />
            </Group>
          )}
          <Group gap={6} wrap="nowrap">
            <CallDevices />
            <Button
              size="compact-sm"
              variant={view.muted ? "filled" : "default"}
              color={view.muted ? "orange" : undefined}
              leftSection={view.muted ? <IconMicrophoneOff size={14} /> : <IconMicrophone size={14} />}
              onClick={() => void press(view.muted ? "unmute" : "mute")}
              aria-pressed={view.muted}
              data-testid="online-call-mute"
            >
              {view.muted ? "Unmute" : "Mute"}
            </Button>
            <Button
              size="compact-sm"
              color="red"
              leftSection={<IconPhoneOff size={14} />}
              onClick={() => void press("hangUp")}
              data-testid="online-call-hang-up"
            >
              Hang up
            </Button>
          </Group>
        </div>
        {phase === "inCall" && view.notArriving && (
          <Text size="xs" c="dimmed" data-testid="online-call-not-hearing">
            Your friend's voice is not arriving.
          </Text>
        )}
        {errorLine}
      </div>
    );
  }

  if (phase === "checking" || phase === "calling") {
    return (
      <div className={classes.call} data-testid="online-call" data-phase={phase}>
        <div className={classes.callBar}>
          <Text size="xs" c="dimmed" aria-live="polite" data-testid="online-call-calling">
            {phase === "checking" ? "Getting voice ready…" : "Calling your friend…"}
          </Text>
          <Button
            size="compact-sm"
            variant="default"
            onClick={() => void press("hangUp")}
            data-testid="online-call-cancel"
          >
            Cancel
          </Button>
        </div>
        {errorLine}
      </div>
    );
  }

  // Not in a call: Talk when calls are possible, a word when the friend's app cannot.
  const talk =
    !ended && view.available === "yes" ? (
      <Tooltip label="Talk to your friend. Use headphones: there is no echo cancelling yet." openDelay={400}>
        <Button
          size="compact-sm"
          variant="default"
          leftSection={<IconMicrophone size={14} />}
          onClick={() => void press("talk")}
          disabled={busy}
          data-testid="online-call-talk"
        >
          Talk
        </Button>
      </Tooltip>
    ) : null;
  const tooOld =
    !ended && view.available === "friendTooOld" ? (
      <Text size="xs" c="dimmed" data-testid="online-call-too-old">
        {FRIEND_TOO_OLD}
      </Text>
    ) : null;
  if (!talk && !tooOld && !noticeLine && !error) return null;
  return (
    <div className={classes.call} data-testid="online-call" data-phase={phase}>
      {(talk || tooOld) && (
        <div className={classes.callBar}>
          {talk ?? tooOld}
          {talk && <CallDevices />}
        </div>
      )}
      {noticeLine}
      {errorLine}
    </div>
  );
}
