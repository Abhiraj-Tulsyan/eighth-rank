import { ActionIcon, Badge, Button, Group, Text, TextInput, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconMessage, IconMinus, IconX } from "@tabler/icons-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { ChatAction, GameId } from "./backend";
import { CHAT_MAX_CHARS, chatLeft, fitChat } from "./chat";
import { friendIn, friendLabel } from "./friendName";
import { chatNotice, FRIEND_OLD_CHAT } from "./messages";
import classes from "./Online.module.css";
import {
  chatIsOpen,
  chatPressOf,
  chatShown,
  type Session,
  useFriendName,
  useOnlineStore,
} from "./onlineStore";

/**
 * The chat below the move list (owner, 2026-12-12). Chat asks first, as Talk
 * does: **Invite to chat** asks the friend, who sees "Your friend wants to
 * chat." with Accept and Decline; only then is it open: "You" and "Friend",
 * plain text only (never markup or links), one line each; the box takes 100
 * characters or 200 bytes, whichever comes first, with what is left counted;
 * Enter or Send sends, at most one message a second. **End chat** ends it for
 * both; either can invite again. With a friend's older app (0.6.0) chat is
 * open without asking, as it was. It folds away (with a count of what came
 * meanwhile). Nothing here is saved: it goes with the room. Rust decides
 * whether chat is open; this shows it and passes the presses on.
 */
export function OnlineChat({ id, session, back }: { id: GameId; session: Session; back?: ReactNode }) {
  const store = useOnlineStore.getState;
  const sendChat = (text: string) => store().sendChat(id, text);
  const setExpanded = (expanded: boolean) => store().setChatExpanded(id, expanded);
  const takeUnsent = useCallback(() => useOnlineStore.getState().takeUnsentChat(id), [id]);
  const consent = useOnlineStore((s) => s.boards[id]?.chatConsent ?? null);
  const friendName = useFriendName(id);
  const press = (action: ChatAction) => store().pressChat(id, action);
  const busy = useOnlineStore((s) => chatPressOf(s, id).busy);
  const pressError = useOnlineStore((s) => chatPressOf(s, id).error);
  const chat = session.chat;
  const [draft, setDraft] = useState("");
  const lines = chatShown(chat);
  const list = useRef<HTMLDivElement>(null);
  const ended = session.ended !== null;
  const phase = ended ? "idle" : (consent?.phase ?? "idle");
  const open = !ended && chatIsOpen(consent);
  const older = consent?.available === "friendOld";
  const canInvite = !ended && consent?.available === "yes" && phase === "idle";
  const notice = !ended && consent?.notice ? chatNotice(consent.notice, friendName) : null;

  // A message that did not go: its words come back to the box (if it is empty).
  useEffect(() => {
    if (chat.unsent === null) return;
    setDraft((d) => (d === "" ? (chat.unsent ?? "") : d));
    takeUnsent();
  }, [chat.unsent, takeUnsent]);

  // The newest message in view.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll whenever a line comes
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines.length, chat.expanded, open]);

  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (sendChat(draft)) setDraft("");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter that ends an input method's composition (Hindi, Japanese…) is not a send.
    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
  };
  const left = chatLeft(draft);

  // The header's own button: ask, or end what is open (never with an older app: it cannot be told).
  const headerAction = canInvite ? (
    <Button
      size="compact-sm"
      variant={back ? "filled" : "default"}
      leftSection={<IconMessage size={14} />}
      onClick={() => void press("invite")}
      disabled={busy}
      data-testid="online-chat-invite"
    >
      Invite to chat
    </Button>
  ) : open && !older ? (
    <Button
      size="compact-sm"
      variant={back ? "subtle" : "default"}
      color={back ? "red" : undefined}
      onClick={() => void press("end")}
      disabled={busy}
      data-testid="online-chat-end"
    >
      {back ? "End" : "End chat"}
    </Button>
  ) : null;

  return (
    <section
      className={classes.chat}
      data-testid="online-chat"
      data-expanded={chat.expanded || undefined}
      data-phase={phase}
      aria-label="Chat"
    >
      <div className={classes.chatHeader}>
        {back ? (
          <>
            {back}
            <span className={classes.sectionTitle}>Game chat</span>
          </>
        ) : (
          <UnstyledButton
            className={classes.chatToggle}
            onClick={() => setExpanded(!chat.expanded)}
            aria-expanded={chat.expanded}
            aria-controls="online-chat-body"
            data-testid="online-chat-toggle"
          >
            {chat.expanded ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
            <span>Chat</span>
            {chat.unread > 0 && (
              <Badge
                size="sm"
                color="teal"
                aria-label={`${chat.unread} new ${chat.unread === 1 ? "message" : "messages"}`}
                data-testid="online-chat-unread"
              >
                {chat.unread}
              </Badge>
            )}
          </UnstyledButton>
        )}
        {(!back || !canInvite) && headerAction}
      </div>
      {back && canInvite && <div className={classes.invite}>{headerAction}</div>}
      {/* Asking and answering show even when folded: an invitation is never missed for that. */}
      {phase === "inviting" && (
        <div className={`${classes.sectionRow} ${classes.chatPending}`}>
          <Text size="xs" c="dimmed" aria-live="polite" data-testid="online-chat-waiting">
            Waiting for {friendIn(friendName)}…
          </Text>
          <Group gap={8} wrap="nowrap">
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => void press("cancel")}
              disabled={busy}
              data-testid="online-chat-cancel"
            >
              Cancel
            </Button>
            {back && (
              <Button
                variant="light"
                size="compact-sm"
                leftSection={<IconMinus size={14} />}
                onClick={() => store().setChatPopup(null)}
              >
                Minimise
              </Button>
            )}
          </Group>
        </div>
      )}
      {phase === "invited" && (
        <div
          className={`${classes.question} ${classes.sectionQuestion}`}
          data-testid="online-chat-invited"
          role="alertdialog"
          aria-live="assertive"
          aria-label={`${friendIn(friendName, true)} wants to chat.`}
        >
          <Text size="sm" fw={600}>
            {friendIn(friendName, true)} wants to chat.
          </Text>
          <Group gap={6} wrap="nowrap">
            <Button
              size="compact-sm"
              onClick={() => void press("accept")}
              disabled={busy}
              data-testid="online-chat-accept"
            >
              Accept
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => void press("decline")}
              disabled={busy}
              data-testid="online-chat-decline"
            >
              Decline
            </Button>
          </Group>
        </div>
      )}
      {notice && (
        <div
          className={`${classes.callNotice} ${classes.sectionNotice}`}
          data-testid="online-chat-notice"
          role="status"
        >
          <Text size="xs">{notice}</Text>
          <ActionIcon
            size="sm"
            variant="subtle"
            color="gray"
            aria-label="Close this message"
            onClick={() => void press("dismiss")}
            data-testid="online-chat-dismiss"
          >
            <IconX size={12} />
          </ActionIcon>
        </div>
      )}
      {pressError && (
        <Text size="xs" c="orange.8" px="sm" role="alert" data-testid="online-chat-press-error">
          {pressError}
        </Text>
      )}
      {chat.expanded && (open || lines.length > 0) && (
        <div id="online-chat-body" className={classes.chatBody}>
          {older && open && (
            <Text size="xs" c="dimmed" px="sm" data-testid="online-chat-older">
              {FRIEND_OLD_CHAT}
            </Text>
          )}
          <div
            ref={list}
            className={classes.chatLines}
            role="log"
            aria-live="polite"
            aria-label="Chat messages"
            data-testid="online-chat-lines"
          >
            {lines.length === 0 ? (
              <Text size="xs" c="dimmed">
                Say hello. Chat is not saved: it goes when you leave.
              </Text>
            ) : (
              lines.map((line) => (
                <p
                  key={line.id}
                  className={classes.chatLine}
                  data-testid="online-chat-message"
                  data-from={line.mine ? "you" : "friend"}
                  data-state={line.state}
                >
                  <span className={classes.chatWho}>{line.mine ? "You" : friendLabel(friendName)}</span>
                  {/* Plain text: React writes it as text, so markup and links stay words. */}
                  <span className={classes.chatText} dir="auto">
                    {line.text}
                  </span>
                  {line.mine && line.state === "sending" && (
                    <span className={classes.chatSending}>sending…</span>
                  )}
                </p>
              ))
            )}
          </div>
          {chat.error && open && (
            <Text size="xs" c="orange.8" px="sm" data-testid="online-chat-error" role="status">
              {chat.error}
            </Text>
          )}
          {open && (
            <form className={classes.chatForm} onSubmit={send}>
              <TextInput
                className={classes.chatInput}
                size="xs"
                value={draft}
                onChange={(e) => setDraft(fitChat(e.currentTarget.value))}
                onKeyDown={onKeyDown}
                placeholder={`Message ${friendIn(friendName)}`}
                aria-label="Chat message"
                autoComplete="off"
                spellCheck
                data-testid="online-chat-input"
                rightSectionWidth="auto"
                rightSection={
                  <span
                    className={classes.chatCounter}
                    data-low={left <= 10 || undefined}
                    title={`Room left in this message (up to ${CHAT_MAX_CHARS} characters)`}
                    data-testid="online-chat-counter"
                  >
                    {left}
                  </span>
                }
              />
              <Button
                type="submit"
                size="xs"
                variant="default"
                disabled={draft.trim() === ""}
                data-testid="online-chat-send"
              >
                Send
              </Button>
            </form>
          )}
        </div>
      )}
    </section>
  );
}
