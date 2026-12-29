import {
  ActionIcon,
  Badge,
  Button,
  Drawer,
  Indicator,
  Stack,
  Switch,
  Text,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { IconMessage, IconMessages } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { CHAT_GAP_MS, chatLeft, fitChat } from "@/features/online/chat";
import classes from "@/features/online/Online.module.css";
import { allowed, useFamily } from "@/lib/family";
import { muteGroup, openChat, sendChat, sessionStudentName, useClassroom } from "./classroom";

export function ChatButton({ id }: { id?: number }) {
  const sharing = useFamily(allowed);
  const { me, people, unread, mobile } = useClassroom();
  if (id !== undefined && (id === me || (id !== 0 && me !== 0))) return null;
  const thread = id ?? "group";
  const label =
    id === undefined
      ? "Group chat"
      : id === 0
        ? "Private chat with teacher"
        : `Private chat with ${sessionStudentName(people, id)}`;
  return (
    <Tooltip label={label} openDelay={250}>
      <Indicator disabled={!unread.includes(thread)} color="teal" size={9} offset={mobile ? 10 : 3}>
        <ActionIcon
          size={mobile ? 48 : id === undefined ? "lg" : "sm"}
          variant={id === undefined && !mobile ? "default" : "subtle"}
          color={id === undefined && !mobile ? undefined : "gray"}
          aria-label={label}
          disabled={!sharing}
          data-testid={`chat-open-${thread}`}
          data-unread={unread.includes(thread) || undefined}
          onClick={() => openChat(thread)}
        >
          {id === undefined ? <IconMessages size={18} /> : <IconMessage size={16} />}
        </ActionIcon>
      </Indicator>
    </Tooltip>
  );
}

function Conversation({ thread }: { thread: "group" | number }) {
  const { me, people, muted, lines, lastChat } = useClassroom();
  const [draft, setDraft] = useState("");
  const [waiting, setWaiting] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const group = thread === "group";
  const blocked = group && muted && me !== 0;
  const messages = lines[thread] ?? [];
  // The names of the list of students. Group messages outlive a writer's seat: those who left keep
  // theirs, numbered too when a student of the same name is here.
  const names = [...people];
  for (const { from, name } of messages)
    if (!names.some((p) => p.id === from)) names.push({ id: from, name });
  const nameOf = (id: number) => (id === 0 ? "Teacher" : sessionStudentName(names, id));
  const latest = messages.at(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll when a new message arrives
  useEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [latest]);
  useEffect(() => {
    const remaining = lastChat + CHAT_GAP_MS - performance.now();
    setWaiting(remaining > 0);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setWaiting(false), Math.ceil(remaining));
    return () => clearTimeout(timer);
  }, [lastChat]);
  const left = chatLeft(draft);
  return (
    <Stack gap="sm" h="calc(100dvh - 80px)">
      <Text size="sm" c="dimmed">
        {group
          ? "Everyone in this session can read group messages."
          : "Only you and the other person can read this chat."}{" "}
        Messages clear when you leave.
      </Text>
      {group && me === 0 && (
        <Switch
          label="Mute group chat"
          checked={muted}
          onChange={(event) => muteGroup(event.currentTarget.checked)}
        />
      )}
      {group && muted && (
        <Text size="sm" role="status" c="orange.8">
          Only the teacher can post to the group.
        </Text>
      )}
      <div
        role="log"
        ref={list}
        aria-live="polite"
        aria-label="Chat messages"
        data-testid="session-messages"
        className={classes.chatLines}
        style={{ maxHeight: "none", padding: 0 }}
      >
        {messages.map((line) => (
          <p key={line.key} className={classes.chatLine} data-from={line.mine ? "you" : "friend"}>
            {group && (line.from === 0 || (!line.mine && /^(teacher|you)$/i.test(nameOf(line.from)))) && (
              <Badge
                component="span"
                size="xs"
                variant="light"
                mr={6}
                color={line.from === 0 ? "teal" : "gray"}
              >
                {line.from === 0 ? "Teacher" : `Student ${line.from}`}
              </Badge>
            )}
            {(line.from !== 0 || line.mine || !group) && (
              <bdi className={classes.chatWho}>{line.mine ? "You" : nameOf(line.from)}</bdi>
            )}
            <span dir="auto" className={classes.chatText}>
              {line.text}
            </span>
          </p>
        ))}
      </div>
      <form
        className={classes.chatForm}
        style={{ padding: 0 }}
        onSubmit={(e) => {
          e.preventDefault();
          if (sendChat(draft)) setDraft("");
        }}
      >
        <TextInput
          className={classes.chatInput}
          autoComplete="off"
          data-autofocus
          disabled={blocked}
          size="sm"
          value={draft}
          onChange={(e) => setDraft(fitChat(e.currentTarget.value))}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.nativeEvent.isComposing || e.keyCode === 229)) e.preventDefault();
          }}
          placeholder={group ? "Message the group" : "Private message"}
          aria-label="Chat message"
          data-testid="session-chat-input"
          rightSectionWidth="auto"
          rightSection={
            <span className={classes.chatCounter} data-low={left <= 10 || undefined}>
              {left}
            </span>
          }
        />
        <Button type="submit" disabled={blocked || waiting || !draft.trim()} data-testid="session-chat-send">
          Send
        </Button>
      </form>
    </Stack>
  );
}

export function SessionChat() {
  const { thread, people } = useClassroom();
  useEffect(() => () => openChat(null), []);
  const title =
    thread === "group"
      ? "Group chat"
      : thread === null
        ? ""
        : `Private chat · ${thread === 0 ? "Teacher" : sessionStudentName(people, thread)}`;
  return (
    <Drawer
      opened={thread !== null}
      onClose={() => openChat(null)}
      position="right"
      size="380px"
      title={title}
      padding="sm"
      overlayProps={{ backgroundOpacity: 0.08 }}
      closeButtonProps={{ "aria-label": "Close chat" }}
    >
      {thread !== null && <Conversation key={thread} thread={thread} />}
    </Drawer>
  );
}
