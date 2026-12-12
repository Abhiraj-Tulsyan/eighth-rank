import { ActionIcon, Badge, Button, Text, TextInput, Tooltip, UnstyledButton } from "@mantine/core";
import { IconChevronDown, IconChevronRight, IconMessageOff } from "@tabler/icons-react";
import { type FormEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import { CHAT_MAX_CHARS, chatLeft, fitChat } from "./chat";
import classes from "./Online.module.css";
import { chatShown, type Session, useOnlineStore } from "./onlineStore";

/**
 * The chat beside the move list (owner, 2026-12-12): "You" and "Friend",
 * plain text only (never markup or links), one line each; the box takes 100
 * characters or 200 bytes, whichever comes first, with what is left counted;
 * Enter or Send sends, at most one message a second. It folds away (with a
 * count of what came meanwhile), and Mute hides your friend's messages (they
 * are not told). Nothing here is saved: it goes with the room.
 */
export function OnlineChat({ session }: { session: Session }) {
  const sendChat = useOnlineStore((s) => s.sendChat);
  const setMuted = useOnlineStore((s) => s.setChatMuted);
  const setOpen = useOnlineStore((s) => s.setChatOpen);
  const takeUnsent = useOnlineStore((s) => s.takeUnsentChat);
  const chat = session.chat;
  const [draft, setDraft] = useState("");
  const lines = chatShown(chat);
  const list = useRef<HTMLDivElement>(null);
  const closed = session.ended !== null;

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
  }, [lines.length, chat.open, chat.muted]);

  const send = (e?: FormEvent) => {
    e?.preventDefault();
    if (sendChat(draft)) setDraft("");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // Enter that ends an input method's composition (Hindi, Japanese…) is not a send.
    if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
  };
  const left = chatLeft(draft);

  return (
    <section
      className={classes.chat}
      data-testid="online-chat"
      data-open={chat.open || undefined}
      aria-label="Chat"
    >
      <div className={classes.chatHeader}>
        <UnstyledButton
          className={classes.chatToggle}
          onClick={() => setOpen(!chat.open)}
          aria-expanded={chat.open}
          aria-controls="online-chat-body"
          data-testid="online-chat-toggle"
        >
          {chat.open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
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
        <Tooltip
          label={
            chat.muted
              ? "Show your friend's messages again"
              : "Mute chat: your friend's messages are not shown"
          }
          openDelay={400}
        >
          <ActionIcon
            variant={chat.muted ? "filled" : "default"}
            size="md"
            aria-label="Mute chat"
            aria-pressed={chat.muted}
            onClick={() => setMuted(!chat.muted)}
            data-testid="online-chat-mute"
          >
            <IconMessageOff size={15} />
          </ActionIcon>
        </Tooltip>
      </div>
      {chat.open && (
        <div id="online-chat-body" className={classes.chatBody}>
          <div
            ref={list}
            className={classes.chatLines}
            role="log"
            aria-live="polite"
            aria-label="Chat messages"
            data-testid="online-chat-lines"
          >
            {chat.muted ? (
              <Text size="xs" c="dimmed" data-testid="online-chat-muted">
                Chat is muted: your friend's messages are not shown. Your friend is not told.
              </Text>
            ) : lines.length === 0 ? (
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
                  <span className={classes.chatWho}>{line.mine ? "You" : "Friend"}</span>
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
          {chat.error && (
            <Text size="xs" c="orange.8" px="sm" data-testid="online-chat-error" role="status">
              {chat.error}
            </Text>
          )}
          <form className={classes.chatForm} onSubmit={send}>
            <TextInput
              className={classes.chatInput}
              size="xs"
              value={draft}
              onChange={(e) => setDraft(fitChat(e.currentTarget.value))}
              onKeyDown={onKeyDown}
              disabled={chat.muted || closed}
              placeholder={chat.muted ? "Chat is muted" : "Message your friend"}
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
              disabled={chat.muted || closed || draft.trim() === ""}
              data-testid="online-chat-send"
            >
              Send
            </Button>
          </form>
        </div>
      )}
    </section>
  );
}
