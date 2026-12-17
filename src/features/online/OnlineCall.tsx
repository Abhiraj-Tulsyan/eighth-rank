import { ActionIcon, Button, Group, Text, Tooltip } from "@mantine/core";
import {
  IconHeart,
  IconMicrophone,
  IconMicrophoneOff,
  IconPhone,
  IconPhoneOff,
  IconX,
} from "@tabler/icons-react";
import type { CSSProperties, ReactNode } from "react";
import { openLink, SUPPORT_URL } from "@/lib/links";
import type { CallAction, GameId } from "./backend";
import { CallDeviceNotice } from "./CallDevices";
import type { Level } from "./callStore";
import { callOf, useCallStore, voiceElsewhere } from "./callStore";
import { friendIn, friendLabel, friendsOf } from "./friendName";
import { callNotice, FRIEND_TOO_OLD } from "./messages";
import classes from "./Online.module.css";
import { useOnlineStore } from "./onlineStore";

/**
 * One side's speaking light and meter: lit while that side speaks; orange while that side paused.
 * The friend's side by their name when their app sent one.
 */
function Speaker({
  mine,
  friendName,
  level,
  paused,
}: {
  mine: boolean;
  friendName: string | null;
  level: Level;
  paused: boolean;
}) {
  const state = paused ? "paused" : level.speaking ? "speaking" : "quiet";
  const label = mine ? `You: ${state}` : `${friendIn(friendName, true)}: ${state}`;
  return (
    <span className={classes.speaker} data-testid={`online-call-level-${mine ? "me" : "friend"}`}>
      <span
        className={classes.speakingDot}
        data-state={state}
        role="img"
        aria-label={label}
        style={{ "--level": String(paused ? 0 : level.level / 100) } as CSSProperties}
      />
      {mine ? "You" : friendLabel(friendName)}
    </span>
  );
}

/**
 * The voice call of an online game (docs/voice-channel-plan.md, owner's
 * decisions 2026-12-12 and 2026-12-14), in its own section below the chat:
 * **Invite to talk** asks the friend; the friend sees "Your friend wants to
 * talk." with Accept and Decline; nothing opens a microphone before that. In
 * a call: who is speaking, **Voice off** (silent both ways, the call stays;
 * only you turn your side on again) and **Hang up**; "On hold" when the
 * friend paused it. One call at a time holds your voice: Talk, Accept and
 * Voice on are greyed out while another board's call does, saying which.
 * The microphone and speaker are chosen in Settings. Rust decides
 * everything; this shows it and passes the presses on.
 */
export function OnlineCall({ game, ended, back }: { game: GameId; ended: boolean; back?: ReactNode }) {
  const { view, me, friend, busy, error } = useCallStore((s) => callOf(s, game));
  // Plain values (a new object each time would redraw without end).
  const elsewhereGame = useCallStore((s) => voiceElsewhere(s.calls, game)?.game ?? null);
  const elsewhereHold = useCallStore((s) => voiceElsewhere(s.calls, game)?.hold ?? null);
  const elsewhereName = useOnlineStore((s) => (elsewhereGame ? (s.boards[elsewhereGame]?.name ?? "") : ""));
  const elsewhereNumber = useOnlineStore((s) => (elsewhereGame ? s.order.indexOf(elsewhereGame) + 1 : 0));
  const friendName = useOnlineStore((s) => s.boards[game]?.friendName ?? null);
  const pressFor = useCallStore((s) => s.press);
  // The game this bar was drawn for: a press goes to it, whatever is shown later.
  const press = (action: CallAction) => pressFor(action, game);
  if (!view)
    return back ? (
      <div className={classes.chatHeader}>
        {back}
        <Text size="sm">Voice is unavailable.</Text>
      </div>
    ) : null;
  const phase = view.phase;
  const notice = view.notice ? callNotice(view.notice, friendName) : null;
  const live = phase === "connecting" || phase === "inCall" || phase === "reconnecting";
  // Why this board cannot take your voice now (as Rust would answer a press).
  const where = back
    ? elsewhereNumber
      ? `on Board ${elsewhereNumber}`
      : "on the other board"
    : `in '${elsewhereName}'`;
  const blocked =
    elsewhereHold === "calling"
      ? `Cancel your call ${where} first.`
      : elsewhereHold === "on"
        ? `Turn off voice ${where} first.`
        : null;
  const blockedLine = (shown: boolean) =>
    shown &&
    blocked && (
      <Text size="xs" c="dimmed" px="sm" ta={back ? "center" : undefined} data-testid="online-call-blocked">
        {blocked}
      </Text>
    );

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
    idle && !ended && view.available === "yes" && !(back && view.notice === "notThisMonth") ? (
      <Tooltip label={`Talk to ${friendIn(friendName)}.`} openDelay={400}>
        <Button
          size="compact-sm"
          variant={back ? "filled" : "default"}
          leftSection={<IconMicrophone size={14} />}
          onClick={() => void press("talk")}
          disabled={busy || blocked !== null}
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
  const unavailable = idle && !talk && !tooOld && !noticeLine && !error;
  if (unavailable && !back) return null;

  // In a call that a side paused: why nobody is heard.
  const silence = view.paused
    ? view.friendPaused
      ? `You paused this call. ${friendIn(friendName, true)} paused it too.`
      : "You paused this call."
    : view.friendPaused
      ? `On hold: ${friendIn(friendName)} paused this call.`
      : null;

  const status: [string, string] | null =
    view.paused && blocked
      ? ["online-call-blocked", blocked]
      : silence
        ? ["online-call-paused", silence]
        : phase === "inCall" && view.notArriving
          ? ["online-call-not-hearing", `${friendsOf(friendName, true)} voice is not arriving.`]
          : null;

  return (
    <section className={classes.talk} data-testid="online-call" data-phase={phase} aria-label="Talk">
      <div className={classes.chatHeader}>
        {back}
        <span className={classes.sectionTitle}>{back ? "Voice call" : "Talk"}</span>
        {!back && talk}
      </div>
      {back && talk && <div className={classes.invite}>{talk}</div>}
      {unavailable && (
        <Text size="sm" px="sm">
          Voice is unavailable for this game.
        </Text>
      )}
      {blockedLine(talk !== null)}
      {tooOld}
      {phase === "ringing" && (
        <div
          className={`${classes.question} ${classes.sectionQuestion}`}
          data-testid="online-call-ringing"
          role="alertdialog"
          aria-live="assertive"
          aria-label={`${friendIn(friendName, true)} wants to talk.`}
        >
          <Text size="sm" fw={600}>
            {friendIn(friendName, true)} wants to talk.
          </Text>
          <Group gap={6} wrap="nowrap">
            {back ? (
              <>
                <ActionIcon
                  size={48}
                  radius="xl"
                  color="teal.8"
                  aria-label="Accept call"
                  onClick={() => void press("accept")}
                  disabled={busy || blocked !== null}
                  data-testid="online-call-accept"
                >
                  <IconPhone size={22} />
                </ActionIcon>
                <ActionIcon
                  size={48}
                  radius="xl"
                  color="red.7"
                  aria-label="Decline call"
                  onClick={() => void press("decline")}
                  disabled={busy}
                  data-testid="online-call-decline"
                >
                  <IconX size={22} />
                </ActionIcon>
              </>
            ) : (
              <>
                <Button
                  size="compact-sm"
                  leftSection={<IconPhone size={14} />}
                  onClick={() => void press("accept")}
                  disabled={busy || blocked !== null}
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
              </>
            )}
          </Group>
        </div>
      )}
      {blockedLine(phase === "ringing")}
      {(phase === "checking" || phase === "calling") && (
        <div className={classes.sectionRow}>
          <Text size="xs" c="dimmed" aria-live="polite" data-testid="online-call-calling">
            {phase === "checking" ? "Getting voice ready…" : `Calling ${friendIn(friendName)}…`}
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
              <Speaker mine friendName={friendName} level={me} paused={view.paused} />
              <Speaker mine={false} friendName={friendName} level={friend} paused={view.friendPaused} />
            </Group>
          )}
          <Group gap={6} wrap="nowrap" className={classes.callButtons}>
            <Button
              size="compact-sm"
              variant={view.paused ? "filled" : "default"}
              color={view.paused ? "orange" : undefined}
              className={classes.voiceButton}
              aria-label={back ? (view.paused ? "Voice on" : "Voice off") : undefined}
              leftSection={
                (back ? !view.paused : view.paused) ? (
                  <IconMicrophone size={14} />
                ) : (
                  <IconMicrophoneOff size={14} />
                )
              }
              onClick={() => void press(view.paused ? "voiceOn" : "voiceOff")}
              disabled={busy || (view.paused && blocked !== null)}
              data-testid="online-call-voice"
            >
              {!back && (view.paused ? "Voice on" : "Voice off")}
            </Button>
            <Button
              size="compact-sm"
              color="red"
              aria-label={back ? "Hang up" : undefined}
              leftSection={<IconPhoneOff size={14} />}
              onClick={() => void press("hangUp")}
              data-testid="online-call-hang-up"
            >
              {!back && "Hang up"}
            </Button>
          </Group>
        </div>
      )}
      {/* One line under the row for the whole call, so the row never moves: why Voice on
          waits, why nobody is heard, or that the friend's voice is not arriving. */}
      {live && (!back || status) && (
        <Text
          size="xs"
          px="sm"
          c={status?.[0] === "online-call-paused" ? undefined : "dimmed"}
          className={classes.callStatus}
          ta={back ? "center" : undefined}
          aria-live="polite"
          title={status?.[1]}
          data-testid={status?.[0] ?? "online-call-status"}
        >
          {status?.[1] ?? "\u00a0"}
        </Text>
      )}
      {noticeLine}
      {/* The month's voice hours are used up: a donation helps raise the limit for everyone
          (it never brings voice back for one person). */}
      {view.notice === "notThisMonth" && (
        <Group px="sm" gap={6} justify={back ? "center" : undefined}>
          <Button
            size="compact-sm"
            variant="light"
            leftSection={<IconHeart size={14} />}
            onClick={() => void openLink(SUPPORT_URL)}
            data-testid="online-call-support"
          >
            Support 8th Rank
          </Button>
        </Group>
      )}
      {errorLine}
    </section>
  );
}
