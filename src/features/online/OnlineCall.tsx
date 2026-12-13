import { ActionIcon, Button, Group, Text, Tooltip } from "@mantine/core";
import { IconMicrophone, IconMicrophoneOff, IconPhone, IconPhoneOff, IconX } from "@tabler/icons-react";
import type { CSSProperties } from "react";
import type { CallAction } from "./backend";
import { CallDeviceNotice, CallDevices } from "./CallDevices";
import type { Level } from "./callStore";
import { useCallStore } from "./callStore";
import { CALL_NOTICES, FRIEND_TOO_OLD } from "./messages";
import classes from "./Online.module.css";
import { useOnlineStore } from "./onlineStore";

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
      {/* Always there, seen only when muted: the row never changes width. */}
      <IconMicrophoneOff size={12} className={classes.mutedMark} data-on={muted || undefined} aria-hidden />
    </span>
  );
}

/**
 * The voice call of an online game (docs/voice-channel-plan.md, owner's
 * decisions 2026-12-12), in its own section below the chat: **Invite to
 * talk** asks the friend; the friend sees "Your friend wants to talk." with
 * Accept and Decline; nothing opens a microphone before that. In a call: who
 * is speaking, the microphone and speaker button, **Mute** and **Hang up**,
 * on one row that keeps its layout muted or not; "Reconnecting voice…" while
 * the call connects again by itself. Rust decides everything; this shows it
 * and passes the presses on.
 */
export function OnlineCall({ ended }: { ended: boolean }) {
  const view = useCallStore((s) => s.view);
  const me = useCallStore((s) => s.me);
  const friend = useCallStore((s) => s.friend);
  const busy = useCallStore((s) => s.busy);
  const error = useCallStore((s) => s.error);
  const pressFor = useCallStore((s) => s.press);
  // The game this bar was drawn for: a press goes to it, whatever is shown later.
  const game = useOnlineStore((s) => s.gameId);
  const press = (action: CallAction) => pressFor(action, game);
  if (!view) return null;
  const phase = view.phase;
  const notice = view.notice ? CALL_NOTICES[view.notice] : null;
  const live = phase === "connecting" || phase === "inCall" || phase === "reconnecting";

  const noticeLine = notice && (
    <div
      className={`${classes.callNotice} ${classes.sectionNotice}`}
      data-testid="online-call-notice"
      role="status"
    >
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
        <Text size="xs" c="orange" px="sm" role="alert" data-testid="online-call-error">
          {error}
        </Text>
      )}
      <CallDeviceNotice />
    </>
  );

  // Not in a call: Invite to talk when calls are possible, a word when the friend's app cannot.
  const idle = phase === "idle";
  const talk =
    idle && !ended && view.available === "yes" ? (
      <Tooltip label="Talk to your friend." openDelay={400}>
        <Button
          size="compact-sm"
          variant="default"
          leftSection={<IconMicrophone size={14} />}
          onClick={() => void press("talk")}
          disabled={busy}
          data-testid="online-call-talk"
        >
          Invite to talk
        </Button>
      </Tooltip>
    ) : null;
  const tooOld =
    idle && !ended && view.available === "friendTooOld" ? (
      <Text size="xs" c="dimmed" px="sm" data-testid="online-call-too-old">
        {FRIEND_TOO_OLD}
      </Text>
    ) : null;
  if (idle && !talk && !tooOld && !noticeLine && !error) return null;

  return (
    <section className={classes.talk} data-testid="online-call" data-phase={phase} aria-label="Talk">
      <div className={classes.chatHeader}>
        <span className={classes.sectionTitle}>Talk</span>
        {talk && (
          <Group gap={6} wrap="nowrap">
            {talk}
            <CallDevices />
          </Group>
        )}
      </div>
      {tooOld}
      {phase === "ringing" && (
        <div
          className={`${classes.question} ${classes.sectionQuestion}`}
          data-testid="online-call-ringing"
          role="alertdialog"
          aria-live="assertive"
          aria-label="Your friend wants to talk."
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
      )}
      {(phase === "checking" || phase === "calling") && (
        <div className={classes.sectionRow}>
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
      )}
      {live && (
        <div className={classes.callRow} data-testid="online-call-row">
          {phase === "connecting" ? (
            <Text size="xs" c="dimmed" className={classes.callWho} data-testid="online-call-connecting">
              Connecting voice…
            </Text>
          ) : phase === "reconnecting" ? (
            <Text
              size="xs"
              c="dimmed"
              className={classes.callWho}
              aria-live="polite"
              data-testid="online-call-reconnecting"
            >
              Reconnecting voice…
            </Text>
          ) : (
            <Group gap="sm" wrap="nowrap" className={classes.callWho} data-testid="online-call-on">
              <Speaker who="You" level={me} muted={view.muted} />
              <Speaker who="Friend" level={friend} muted={view.friendMuted} />
            </Group>
          )}
          <Group gap={6} wrap="nowrap" className={classes.callButtons}>
            <CallDevices />
            <Button
              size="compact-sm"
              variant={view.muted ? "filled" : "default"}
              color={view.muted ? "orange" : undefined}
              className={classes.muteButton}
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
      )}
      {phase === "inCall" && view.notArriving && (
        <Text size="xs" c="dimmed" px="sm" data-testid="online-call-not-hearing">
          Your friend's voice is not arriving.
        </Text>
      )}
      {noticeLine}
      {errorLine}
    </section>
  );
}
