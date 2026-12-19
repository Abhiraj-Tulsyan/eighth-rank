import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  Modal,
  Popover,
  ScrollArea,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  UnstyledButton,
} from "@mantine/core";
import { useMediaQuery } from "@mantine/hooks";
import {
  IconCheck,
  IconChevronDown,
  IconHourglass,
  IconMessage,
  IconPencil,
  IconPhone,
  IconPhoneCall,
  IconPlayerPause,
  IconPlus,
  IconScale,
} from "@tabler/icons-react";
import { opposite } from "chessops/util";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { waitingListTransition } from "@/app/theme";
import { useBoardView } from "@/features/game/boardView";
import { formatClock, timeLeft } from "@/features/game/clock";
import { MiniBoard } from "@/features/myPuzzles/MiniBoard";
import { type OnlineView, useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import { copyText } from "@/lib/clipboard";
import { errorOf, type GameId } from "./backend";
import { CodeShown, useTick } from "./CreateGame";
import { type Call, callOf, useCallStore } from "./callStore";
import { FriendWords } from "./FriendWords";
import { friendIn, friendLabel } from "./friendName";
import { codeLife, endMessage } from "./messages";
import classes from "./Online.module.css";
import { OnlineDialog } from "./OnlineDialog";
import { OnlineGame, onlineOverText } from "./OnlineGame";
import { OnlineButton, ReturnToOnlineGame } from "./OnlineStart";
import {
  BOARDS_FULL,
  type Board,
  boardsShown,
  clockShown,
  isFinal,
  MAX_BOARDS,
  parallelShown,
  playing,
  type Session,
  shownState,
  stampedState,
  useOnlineStore,
  yourMove,
  yourTimeLeft,
} from "./onlineStore";

/** How the other boards are shown: a rail of thumbnails, a row of cards, or a drop-down (by the window's width). */
export type Layout = "rail" | "cards" | "menu";

/** The window's width decides: thumbnails above 1200 px, cards down to 800 px, then a drop-down. */
function useLayout(): Layout {
  const wide = useMediaQuery("(min-width: 1201px)", false, { getInitialValueInEffect: false });
  const medium = useMediaQuery("(min-width: 801px)", false, { getInitialValueInEffect: false });
  return wide ? "rail" : medium ? "cards" : "menu";
}

/** "9 minutes 10", "45 seconds": a clock as a screen reader says it. */
function spokenTime(ms: number): string {
  const s = Math.ceil(Math.max(0, ms) / 1000);
  const m = Math.floor(s / 60);
  const unit = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
  return m === 0 ? unit(s, "second") : s % 60 === 0 ? unit(m, "minute") : `${unit(m, "minute")} ${s % 60}`;
}

/** What a small board shows: its state in words, the clocks, the position and the small marks. */
export interface BoardSummary {
  state: "yourMove" | "friendsMove" | "waiting" | "reconnecting" | "friendAway" | "confirming" | "over";
  words: string;
  /** A second line: the code's time left, or why it ended. */
  detail: string | null;
  /** Your clock and your friend's, as shown (ms left); null before a game. */
  clocks: { you: number; friend: number } | null;
  /** The position from your side, with the last move. */
  fen: string | null;
  lastMove: string | null;
  orientation: "white" | "black";
  drawOffered: boolean;
  ringing: boolean;
  inCall: boolean;
  /** In a call that either side paused. */
  paused: boolean;
  unread: number;
  /** The friend's name, as their app sent it (null: none, or an older app). */
  friendName: string | null;
  /** "Board Rahul 2, your move, 9 minutes 10 left". */
  label: string;
}

/** A board, summed up at `now` (computer ms). */
export function summarize(board: Board, call: Call, now: number): BoardSummary {
  const s: Session | null = board.session;
  const phase = call.view?.phase;
  const base = {
    clocks: null,
    fen: null,
    lastMove: null,
    orientation: s?.you ?? "white",
    drawOffered: false,
    ringing: phase === "ringing",
    inCall: phase === "connecting" || phase === "inCall" || phase === "reconnecting",
    paused:
      (phase === "connecting" || phase === "inCall" || phase === "reconnecting") &&
      Boolean(call.view?.paused || call.view?.friendPaused),
    unread: s?.chat.unread ?? 0,
    friendName: board.friendName,
  } as const;
  // Words that begin with the friend's name keep it as it is ("Asha's move").
  const spoken = (words: string) =>
    board.friendName && words.startsWith(board.friendName) ? words : words.toLowerCase();
  const label = (words: string, extra?: string) =>
    [`Board ${board.name}`, spoken(words), extra].filter(Boolean).join(", ");
  if (!s) {
    const w = board.waiting;
    const words = w?.end ? "Code ended" : "Waiting for a friend";
    const detail = w
      ? w.end
        ? endMessage(w.end, false)
        : `Code works ${codeLife(w.expiresAt, now)} more`
      : null;
    return { ...base, state: "waiting", words, detail, label: label(words, detail ?? undefined) };
  }
  const state = shownState(s);
  const stamped = stampedState(s);
  const clock = clockShown(s);
  const clocks = { you: timeLeft(clock, s.you, now), friend: timeLeft(clock, opposite(s.you), now) };
  const position = {
    clocks,
    fen: state.game.moves.at(-1)?.fenAfter ?? state.game.startFen,
    lastMove: state.game.moves.at(-1)?.uci ?? null,
    drawOffered: state.drawOffer !== null && state.drawOffer.by !== s.role && !state.end,
  };
  const over = isFinal(s) ? onlineOverText(stamped, s, board.friendName) : null;
  const [kind, words]: [BoardSummary["state"], string] = over
    ? ["over", over.title.replace(/!$/, "")]
    : s.ended
      ? ["over", "Ended"]
      : stamped.end
        ? ["confirming", "Result being confirmed"]
        : board.connection.state !== "connected"
          ? ["reconnecting", "Reconnecting"]
          : !s.friendHere || s.friendLostSince !== null
            ? ["friendAway", `${friendLabel(board.friendName)} away`]
            : yourMove(board)
              ? ["yourMove", "Your move"]
              : ["friendsMove", `${friendLabel(board.friendName)}'s move`];
  const going = kind !== "over" && kind !== "confirming";
  return {
    ...base,
    ...position,
    state: kind,
    words,
    detail: null,
    label: label(words, going ? `${spokenTime(clocks.you)} left` : undefined),
  };
}

/** One board, small and read-only: a click anywhere makes it the main board. */
function BoardButton({
  board,
  call,
  now,
  compact,
  onShow,
}: {
  board: Board;
  call: Call;
  now: number;
  /** A card without the small board (small windows). */
  compact: boolean;
  onShow(id: GameId): void;
}) {
  const sum = summarize(board, call, now);
  return (
    <UnstyledButton
      className={classes.thumb}
      data-compact={compact || undefined}
      data-your-move={sum.state === "yourMove" || undefined}
      aria-label={sum.label}
      onClick={() => onShow(board.id)}
      data-testid="online-thumbnail"
    >
      {!compact && sum.fen && (
        <span className={classes.thumbBoard}>
          <MiniBoard fen={sum.fen} orientation={sum.orientation} lastMove={sum.lastMove} label="" size={84} />
        </span>
      )}
      <BoardText board={board} sum={sum} ringInCorner />
      {sum.ringing && <RingCorner label={ringingLabel(sum.friendName)} />}
    </UnstyledButton>
  );
}

/** A board's name, state, clocks and marks, as its thumbnail, card and menu item show them. */
function BoardText({
  board,
  sum,
  ringInCorner = false,
}: {
  board: Board;
  sum: BoardSummary;
  /** A ringing call is shown in the board's corner, not among the marks. */
  ringInCorner?: boolean;
}) {
  return (
    <span className={classes.thumbText}>
      <span className={classes.thumbName}>
        <span className={classes.boardDot} data-color={board.color} aria-hidden />
        <span className={classes.thumbNameText}>{board.name}</span>
      </span>
      <span className={classes.thumbState} data-testid="online-thumbnail-state">
        <FriendWords words={sum.words} name={board.friendName} />
      </span>
      {sum.detail && <span className={classes.thumbDetail}>{sum.detail}</span>}
      {sum.clocks && (
        <span className={classes.thumbClocks}>
          <span data-testid="online-thumbnail-clock">You {formatClock(sum.clocks.you)}</span>
          <span data-testid="online-thumbnail-clock">
            <FriendWords
              words={`${friendLabel(board.friendName)} ${formatClock(sum.clocks.friend)}`}
              name={board.friendName}
            />
          </span>
        </span>
      )}
      <Marks sum={sum} ringInCorner={ringInCorner} />
    </span>
  );
}

/**
 * The small marks: a draw offer, a ringing call, a call on or paused, unread chat. A ringing call
 * is red and flashes; a small board or card shows it in its own corner instead (`ringInCorner`).
 */
function Marks({ sum, ringInCorner = false }: { sum: BoardSummary; ringInCorner?: boolean }) {
  const marks: [string, ReactNode][] = [];
  if (sum.drawOffered) marks.push(["Draw offered", <IconScale key="draw" size={14} />]);
  if (sum.ringing) {
    if (!ringInCorner)
      marks.push([
        ringingLabel(sum.friendName),
        <IconPhoneCall key="ring" size={14} className={classes.ringingMark} data-testid="online-ringing" />,
      ]);
  } else if (sum.paused) marks.push(["Call paused", <IconPlayerPause key="call" size={14} />]);
  else if (sum.inCall) marks.push(["In a call", <IconPhone key="call" size={14} />]);
  if (sum.unread > 0)
    marks.push([
      `${sum.unread} unread chat ${sum.unread === 1 ? "message" : "messages"}`,
      <IconMessage key="chat" size={14} />,
    ]);
  if (marks.length === 0) return null;
  return (
    <span className={classes.thumbMarks}>
      {marks.map(([label, icon]) => (
        <span key={label} role="img" aria-label={label} title={label} data-testid="online-thumbnail-mark">
          {icon}
        </span>
      ))}
    </span>
  );
}

/** "Asha is calling", or "Your friend is calling". */
const ringingLabel = (friendName: string | null) => `${friendIn(friendName, true)} is calling`;

/** A ringing call on a small board or card: a red phone in its top right corner, flashing gently. */
function RingCorner({ label }: { label: string }) {
  return (
    <span
      className={classes.ringCorner}
      role="img"
      aria-label={label}
      title={label}
      data-testid="online-ringing"
    >
      <IconPhoneCall size={13} />
    </span>
  );
}

/** + Add board: Create or Join. Greyed out at ten boards, saying why. */
function NewBoard({ compact = false }: { compact?: boolean }) {
  const open = useOnlineStore((s) => s.openDialog);
  // As Rust counts them: every board, and the games kept to return to.
  const full = useOnlineStore((s) => s.order.length + s.kept.filter((k) => !k.running).length >= MAX_BOARDS);
  if (compact)
    return (
      <ActionIcon
        variant="subtle"
        size={48}
        aria-label="Add board"
        disabled={full}
        title={full ? BOARDS_FULL : "Add board"}
        onClick={open}
        data-testid="online-new-board"
      >
        <IconPlus size={21} />
      </ActionIcon>
    );
  return (
    <Stack gap={2}>
      <Button
        size="compact-sm"
        variant="default"
        leftSection={<IconPlus size={14} />}
        disabled={full}
        onClick={open}
        data-testid="online-new-board"
      >
        Add board
      </Button>
      {full && (
        <Text size="xs" c="dimmed" data-testid="online-boards-full">
          {BOARDS_FULL}
        </Text>
      )}
    </Stack>
  );
}

/**
 * A soft chime when the friend moves on a board that is not the main one (the
 * main board plays its own move sounds). One move at a time: a board catching
 * up on several (it reconnected) is quiet.
 */
function useChime(): void {
  useEffect(() => {
    const heard = new Map<GameId, { game: number; moves: number }>();
    const hear = (b: Board | undefined) => {
      const s = b?.session;
      if (!b || !s) return null;
      const before = heard.get(b.id);
      const now = {
        game: s.game,
        moves: s.log.filter((e) => e.sender !== s.role && e.body.type === "move").length,
      };
      heard.set(b.id, now);
      return before?.game === now.game && now.moves === before.moves + 1;
    };
    for (const b of Object.values(useOnlineStore.getState().boards)) hear(b);
    return useOnlineStore.subscribe((state) => {
      for (const id of state.order) {
        if (!hear(state.boards[id]) || id === state.main) continue;
        const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
        if (soundEnabled) void playSound("chime", soundVolume);
      }
    });
  }, []);
}

function phoneBoardStatus(summary: BoardSummary, invited: boolean) {
  if (summary.ringing) return "Incoming call";
  if (invited) return "Chat invitation";
  if (summary.unread) return "New message";
  if (summary.state === "friendsMove") return "Their move";
  if (summary.state === "friendAway") return "Away";
  if (summary.state === "over") return "Ended";
  return summary.words;
}

/** The transient alert can already be gone when a player looks up. Keep the
 * board numbers in menu order, including gaps for turns we don't own. */
function PhoneTurns() {
  const { boards, order, main, show } = useOnlineStore();
  const current = useRef<HTMLButtonElement>(null);
  useTick(1_000);
  const now = Date.now();
  const turns = order.filter((id) => {
    const board = boards[id];
    return board?.session && yourMove(board) && (yourTimeLeft(board.session, now) ?? 1) > 0;
  });
  const selected = turns.indexOf(main ?? "");
  function showTurn(id: GameId) {
    // Reselecting this board should also leave move history and allow play.
    if (id === main) useBoardView.getState().reset();
    else show(id);
  }
  useLayoutEffect(() => {
    if (selected >= 0) current.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [selected]);
  if (!turns.length) return null;
  return (
    <nav className={classes.turns} aria-label="Your move" data-board-turns="">
      <div>
        {turns.map((id) => {
          const n = order.indexOf(id) + 1;
          return (
            <button
              type="button"
              key={id}
              aria-label={`Board ${n}`}
              ref={id === main ? current : undefined}
              aria-current={id === main || undefined}
              onClick={() => showTurn(id)}
            >
              <span>B{n}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}

/** On a phone the board number identifies the game even if two names match. */
export function PhoneBoards({ children }: { children?: ReactNode }) {
  const [renaming, setRenaming] = useState(false);
  const { boards, main, order, show } = useOnlineStore();
  const calls = useCallStore((s) => s.calls);
  useChime();
  if (!main || !boards[main]) return null;
  const current = boards[main];
  const multiple = order.length > 1;
  return (
    <>
      {multiple && <PhoneTurns />}
      <div className={classes.phoneHeader} data-multiple-boards={multiple || undefined}>
        <Menu position="bottom-start" width={230} disabled={!multiple}>
          <Menu.Target>
            <UnstyledButton
              className={classes.boardSelector}
              disabled={!multiple}
              data-testid="phone-board-selector"
            >
              Board {order.indexOf(main) + 1}
              {multiple && <IconChevronDown size={16} aria-hidden />}
            </UnstyledButton>
          </Menu.Target>
          <Menu.Dropdown className={classes.boardMenu}>
            {order.map((id, index) => {
              const board = boards[id];
              if (!board) return null;
              const sum = summarize(board, callOf({ calls }, id), Date.now());
              const status = phoneBoardStatus(sum, board.chatConsent?.phase === "invited");
              return (
                <Menu.Item
                  key={id}
                  aria-current={main === id ? "true" : undefined}
                  leftSection={
                    main === id ? <IconCheck size={17} aria-hidden /> : <span style={{ width: 17 }} />
                  }
                  rightSection={
                    <Group gap={6} wrap="nowrap">
                      {sum.inCall &&
                        (sum.paused ? (
                          <IconPlayerPause size={15} aria-label="Call paused" />
                        ) : (
                          <IconPhone size={15} aria-label="In call" />
                        ))}
                      <Text size="xs" c={sum.state === "yourMove" ? "teal.9" : "dimmed"}>
                        {status}
                      </Text>
                    </Group>
                  }
                  onClick={() => show(id)}
                >
                  Board {index + 1}
                </Menu.Item>
              );
            })}
          </Menu.Dropdown>
        </Menu>
        <UnstyledButton
          data-testid="online-rename-board"
          className={classes.phoneName}
          aria-label="Rename this board"
          onClick={() => setRenaming(true)}
        >
          <span data-testid="online-board-name">{current.name}</span>
          {children}
          <IconPencil size={15} aria-hidden />
        </UnstyledButton>
        <NewBoard compact />
        {renaming && <RenameBoard key={current.id} board={current} onClose={() => setRenaming(false)} />}
      </div>
    </>
  );
}

/** The other boards on desktop, along with waiting codes and Add board. */
function Switcher({ layout }: { layout: Layout }) {
  const order = useOnlineStore((s) => s.order);
  const boards = useOnlineStore((s) => s.boards);
  const main = useOnlineStore((s) => s.main);
  const show = useOnlineStore((s) => s.show);
  const calls = useCallStore((s) => s.calls);
  // One timer for every clock on the screen (each drawing reads the time it is drawn at).
  useTick(1_000);
  const now = Date.now();
  useChime();
  const games = playing({ order, boards });
  const others = games.filter((id) => id !== main);
  const button = (id: GameId) => {
    const board = boards[id];
    return (
      board && (
        <BoardButton
          key={id}
          board={board}
          call={callOf({ calls }, id)}
          now={now}
          compact={layout !== "rail"}
          onShow={show}
        />
      )
    );
  };
  const tools = (
    <>
      {layout !== "rail" && <ViewSwitch />}
      {layout !== "rail" && <WaitingCodes />}
      <NewBoard />
    </>
  );
  if (layout === "rail") {
    return (
      <nav className={classes.rail} aria-label="Other boards" data-testid="online-rail">
        <ViewSwitch />
        <WaitingCodes className={classes.railPill} />
        <ScrollArea className={classes.railList} type="auto" offsetScrollbars="y">
          <Stack gap={8} p={8}>
            {others.map(button)}
          </Stack>
        </ScrollArea>
        <Stack gap={6} className={classes.railTools}>
          {tools}
        </Stack>
      </nav>
    );
  }
  if (layout === "cards") {
    return (
      <nav className={classes.cards} aria-label="Other boards" data-testid="online-cards">
        <ScrollArea type="auto" offsetScrollbars="x" className={classes.cardList}>
          <Group gap={8} p={8} wrap="nowrap">
            {others.map(button)}
          </Group>
        </ScrollArea>
        <Group gap={6} wrap="nowrap" align="flex-start" className={classes.cardTools}>
          {tools}
        </Group>
      </nav>
    );
  }
  const shown = main ? boards[main] : undefined;
  return (
    <nav className={classes.cards} aria-label="Other boards" data-testid="online-menu">
      <Menu position="bottom-start" shadow="md" withinPortal>
        <Menu.Target>
          <Button
            size="compact-sm"
            variant="default"
            rightSection={<IconChevronDown size={14} />}
            data-testid="online-boards-menu"
          >
            Boards ({games.length})
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          {games.map((id) => {
            const board = boards[id];
            if (!board) return null;
            const sum = summarize(board, callOf({ calls }, id), now);
            return (
              <Menu.Item
                key={id}
                onClick={() => show(id)}
                aria-label={sum.label}
                aria-current={id === main || undefined}
                data-your-move={sum.state === "yourMove" || undefined}
                className={classes.menuItem}
                data-testid="online-menu-board"
              >
                <BoardText board={board} sum={sum} />
              </Menu.Item>
            );
          })}
        </Menu.Dropdown>
      </Menu>
      {shown && (
        <Text size="sm" fw={600} truncate className={classes.menuShown}>
          {shown.name}
        </Text>
      )}
      <Group gap={6} wrap="nowrap" align="flex-start" className={classes.cardTools}>
        {tools}
      </Group>
    </nav>
  );
}

/** Renaming a board: only this computer knows its name; empty goes back to the code's first group. */
function RenameBoard({ board, onClose }: { board: Board; onClose(): void }) {
  const rename = useOnlineStore((s) => s.rename);
  const [name, setName] = useState(board.name);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    try {
      await rename(board.id, name);
      onClose();
    } catch (err) {
      setError(errorOf(err).message);
    }
  };
  return (
    <Modal opened onClose={onClose} title="Rename this board" centered data-testid="online-rename">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Stack gap="sm">
          <TextInput
            label="Game name (optional)"
            description="Leave it empty for the code's first four characters."
            value={name}
            maxLength={40}
            error={error}
            onChange={(e) => setName(e.currentTarget.value)}
            data-autofocus
            data-testid="online-rename-input"
          />
          <Group justify="flex-end">
            <Button variant="default" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" data-testid="online-rename-save">
              Save
            </Button>
          </Group>
        </Stack>
      </form>
    </Modal>
  );
}

/** The main board's name line: its colour dot and name, Rename, and (while it is the only board
 * with a game) the codes waiting and Add board. */
function BoardHeader({ board, alone }: { board: Board; alone: boolean }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <Group justify="space-between" wrap="nowrap" gap="xs" className={classes.boardHeader}>
      <Group gap={6} wrap="nowrap" miw={0}>
        <span className={classes.boardDot} data-color={board.color} aria-hidden />
        <Text size="sm" fw={600} truncate data-testid="online-board-name">
          {board.name}
        </Text>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label="Rename this board"
          onClick={() => setRenaming(true)}
          data-testid="online-rename-board"
        >
          <IconPencil size={14} />
        </ActionIcon>
      </Group>
      {alone && (
        <Group gap={6} wrap="nowrap" align="flex-start">
          <WaitingCodes />
          <NewBoard />
        </Group>
      )}
      {renaming && <RenameBoard board={board} onClose={() => setRenaming(false)} />}
    </Group>
  );
}

/**
 * The codes waiting for their friend (not the main board): a small pill at the top right, "2
 * waiting"; open, each code's name, the code, its time left, Copy and Cancel (or why it ended, and
 * Close). Nothing here covers the board being played; a friend who joins is said by a notice, and
 * the game joins the boards.
 */
function WaitingCodes({ className }: { className?: string }) {
  const order = useOnlineStore((s) => s.order);
  const boards = useOnlineStore((s) => s.boards);
  const main = useOnlineStore((s) => s.main);
  const leave = useOnlineStore((s) => s.leave);
  const [open, setOpen] = useState(false);
  // The code last copied (or not: the clipboard can refuse, and the code is then copied by hand).
  const [copied, setCopied] = useState<{ id: GameId; ok: boolean } | null>(null);
  // Redrawn every 5 s; the time is read when drawn (a tick from before a code was made would
  // show a new code with "31 min left").
  useTick(5_000);
  const now = Date.now();
  const codes = order.filter((id) => id !== main && boards[id]?.waiting && !boards[id]?.session);
  if (codes.length === 0) return null;
  // A code that ended (it ran out…) is not waiting any more: counted apart, in orange, until closed.
  const ended = codes.filter((id) => boards[id]?.waiting?.end).length;
  const live = codes.length - ended;
  const label = [live > 0 && `${live} waiting`, ended > 0 && `${ended} ended`].filter(Boolean).join(", ");
  return (
    <Popover
      opened={open}
      onChange={setOpen}
      position="bottom-end"
      shadow="md"
      width={340}
      trapFocus
      returnFocus
      transitionProps={waitingListTransition}
    >
      <Popover.Target>
        <Button
          size="compact-sm"
          variant="light"
          color={ended > 0 ? "orange" : "blue"}
          leftSection={<IconHourglass size={14} />}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={className}
          data-ended={ended > 0 || undefined}
          data-testid="online-waiting-codes"
        >
          {label}
        </Button>
      </Popover.Target>
      <Popover.Dropdown data-testid="online-waiting-list">
        <Stack gap="sm">
          <Text size="sm" fw={600}>
            Waiting for your friend
          </Text>
          {codes.map((id) => {
            const board = boards[id];
            const w = board?.waiting;
            if (!board || !w) return null;
            return (
              <Stack key={id} gap={2} data-testid="online-waiting-code">
                <Group justify="space-between" wrap="nowrap" gap="xs">
                  <Text size="sm" fw={600} truncate>
                    {board.name}
                  </Text>
                  <Text
                    size="xs"
                    c={w.friendJoining && !w.end ? "teal" : "dimmed"}
                    className={classes.noShrink}
                  >
                    {w.end
                      ? "Ended"
                      : w.friendJoining
                        ? "Your friend is entering it…"
                        : `${codeLife(w.expiresAt, now)} left`}
                  </Text>
                </Group>
                {w.end ? (
                  <Group justify="space-between" wrap="nowrap" gap="xs">
                    <Text size="xs" c="dimmed">
                      {endMessage(w.end, false)}
                    </Text>
                    <Button size="compact-xs" variant="default" onClick={() => void leave(id)}>
                      Close
                    </Button>
                  </Group>
                ) : (
                  <>
                    <Group justify="space-between" wrap="nowrap" gap="xs">
                      <span className={classes.listCode}>{w.code}</span>
                      <Group gap={6} wrap="nowrap">
                        <Button
                          size="compact-xs"
                          variant="default"
                          onClick={() =>
                            copyText(w.code).then(
                              () => setCopied({ id, ok: true }),
                              () => setCopied({ id, ok: false }),
                            )
                          }
                        >
                          {copied?.id === id && copied.ok ? "Copied" : "Copy"}
                        </Button>
                        <Button size="compact-xs" variant="default" onClick={() => void leave(id)}>
                          Cancel
                        </Button>
                      </Group>
                    </Group>
                    {copied?.id === id && !copied.ok && (
                      <Text size="xs" c="red">
                        The code could not be copied. Select it and copy it by hand.
                      </Text>
                    )}
                  </>
                )}
              </Stack>
            );
          })}
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

/** A code on the main board, waiting for its friend: the code to send, or why it ended. */
export function WaitingBoard({ board, header }: { board: Board; header: ReactNode }) {
  const leave = useOnlineStore((s) => s.leave);
  const w = board.waiting;
  return (
    <div className={classes.waitingBoard} data-testid="online-waiting-board">
      <Stack gap="md" className={classes.waitingCard}>
        {header}
        {w?.end ? (
          <>
            <Alert color="yellow" variant="light">
              {endMessage(w.end, false)}
            </Alert>
            <Group justify="flex-end">
              <Button onClick={() => void leave(board.id)}>Close</Button>
            </Group>
          </>
        ) : (
          w && <CodeShown {...w} onCancel={() => void leave(board.id)} />
        )}
      </Stack>
    </div>
  );
}

/** Main board or Parallel view (#32): shown with two games or more; the choice is kept. */
function ViewSwitch() {
  const view = useSettingsStore((s) => s.settings.onlineView);
  const setView = useOnlineStore((s) => s.setView);
  return (
    <SegmentedControl
      size="xs"
      value={view}
      onChange={(v) => setView(v as OnlineView)}
      data={[
        { label: "Main board", value: "main" },
        { label: "Parallel view", value: "parallel" },
      ]}
      aria-label="How the games are shown"
      className={classes.viewSwitch}
      data-testid="online-view-switch"
    />
  );
}

/** A tile's name: its colour, the name only you see, and the pencil to rename it. */
function TileName({ id }: { id: GameId }) {
  const board = useOnlineStore((s) => s.boards[id]);
  const [renaming, setRenaming] = useState(false);
  if (!board) return null;
  return (
    <>
      <span className={classes.boardDot} data-color={board.color} aria-hidden />
      <Text size="sm" fw={700} truncate className={classes.tileName} data-testid="online-tile-name">
        {board.name}
      </Text>
      <ActionIcon
        variant="subtle"
        color="gray"
        size="xs"
        aria-label="Rename this board"
        onClick={() => setRenaming(true)}
        data-testid="online-rename-board"
      >
        <IconPencil size={12} />
      </ActionIcon>
      {renaming && <RenameBoard board={board} onClose={() => setRenaming(false)} />}
    </>
  );
}

/** A tile around its board (Online.module.css): 11 px padding and a 1 px border on each side; its
 * name, the two clock bars, the tools and the padding above and below. */
const TILE_SIDES = 24;
const TILE_ROOM = 186;
/** The grid's gap and padding (Online.module.css, .parallelGrid). */
const TILE_GAP = 12;
const GRID_PAD_X = 32;
const GRID_PAD_Y = 28;
/** A board is never smaller than this (0.8.1's size) nor bigger than the largest. */
export const TILE_BOARD_MIN = 256;
const TILE_BOARD_MAX = 640;

/**
 * The boards fit the space (#32): the biggest square board with which every game shows at once,
 * and in how many columns. Below the smallest size the boards keep it, as many in a row as fit
 * (`columns` null), the others a scroll away. On a tie, more in a row.
 */
export function fitBoards(
  width: number,
  height: number,
  games: number,
): { board: number; columns: number | null } {
  let best: { board: number; columns: number | null } = { board: TILE_BOARD_MIN, columns: null };
  for (let columns = 1; columns <= games; columns++) {
    const rows = Math.ceil(games / columns);
    const side = Math.floor(
      Math.min(
        (width - GRID_PAD_X - (columns - 1) * TILE_GAP) / columns - TILE_SIDES,
        (height - GRID_PAD_Y - (rows - 1) * TILE_GAP) / rows - TILE_ROOM,
      ),
    );
    const board = Math.min(side, TILE_BOARD_MAX);
    if (board > best.board || (board === best.board && board > TILE_BOARD_MIN)) best = { board, columns };
  }
  return best;
}

/**
 * The size of the space the boards fit in: read before Parallel view is first drawn, then again
 * each time it changes. (Read only after a first drawing, the boards showed at the smallest size
 * first; a slow computer showed that for up to 2 s, and a click aimed at a board then landed on
 * another square once it grew.)
 */
function useSpace() {
  const ref = useRef<HTMLDivElement>(null);
  const [space, setSpace] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => {
      const { width, height } = element.getBoundingClientRect();
      setSpace((was) => (was.width === width && was.height === height ? was : { width, height }));
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { ref, ...space };
}

/**
 * Parallel view (#32): every game a playable board, side by side, as big as the space lets every
 * game show at once (fitBoards); with many games, as many in a row as fit, the rest a scroll away.
 * The same game as on the main board (OnlineGame), drawn as a tile; the arrow keys do nothing here
 * (no one game is the one looked at).
 */
function ParallelView() {
  const ids = useOnlineStore(useShallow(playing));
  const { ref, width, height } = useSpace();
  const fit = fitBoards(width, height, ids.length);
  const grid = {
    "--tile-board": `${fit.board}px`,
    ...(fit.columns && { gridTemplateColumns: `repeat(${fit.columns}, ${fit.board + TILE_SIDES}px)` }),
  } as CSSProperties;
  // A chat pop-up open when the view goes (another page, the main board, Leave) is closed with it.
  useEffect(() => () => useOnlineStore.getState().setChatPopup(null), []);
  return (
    <div className={classes.parallel} data-testid="online-parallel">
      <div className={classes.parallelBar}>
        <ViewSwitch />
        <Group gap={6} wrap="nowrap" ml="auto" align="flex-start">
          <WaitingCodes />
          <NewBoard />
        </Group>
      </div>
      <ScrollArea ref={ref} className={classes.parallelScroll} type="auto">
        <div className={classes.parallelGrid} style={grid} data-testid="online-parallel-grid">
          {ids.map((id) => (
            <OnlineGame key={id} id={id} tile header={<TileName id={id} />} />
          ))}
        </div>
      </ScrollArea>
    </div>
  );
}

/** The boards: the main one (where moves are made) and, from the second on, the others small; or,
 * in Parallel view, every game side by side. */
function Boards() {
  const layout = useLayout();
  const view = useSettingsStore((s) => s.settings.onlineView);
  const parallel = useOnlineStore((s) => parallelShown(s, view));
  const main = useOnlineStore((s) => s.boards[s.main ?? ""]);
  // The other boards with a game (codes waiting are listed apart, at the top right).
  const others = useOnlineStore((s) => playing(s).filter((id) => id !== s.main).length);
  if (parallel) return <ParallelView />;
  if (!main) return null;
  const header = <BoardHeader board={main} alone={others === 0} />;
  const switcher = others > 0 && <Switcher layout={layout} />;
  return (
    <div className={classes.screen} data-layout={layout} data-testid="online-boards">
      {layout !== "rail" && switcher}
      <div className={classes.mainBoard}>
        {main.session ? (
          // Drawn anew for each board: a picked piece, a drag or a promotion choice never carries over,
          // and a move released on this board keeps this board's id.
          <OnlineGame key={main.id} id={main.id} header={header} />
        ) : (
          <WaitingBoard key={main.id} board={main} header={header} />
        )}
      </div>
      {layout === "rail" && switcher}
    </div>
  );
}

/**
 * Online (the left menu): the boards, or, with none shown, the way back to
 * games going on and Play a friend online.
 */
export function OnlineScreen() {
  const shown = useOnlineStore(boardsShown);
  if (shown) {
    return (
      <>
        <Boards />
        <OnlineDialog />
      </>
    );
  }
  return (
    <div className={classes.home} data-testid="online-home">
      <Stack gap="md" maw={420}>
        <Text fw={700} size="lg">
          Play a friend online
        </Text>
        <Text size="sm" c="dimmed">
          Make a code and send it to your friend, or join with theirs. You can play up to ten boards at once.
        </Text>
        <ReturnToOnlineGame />
        <OnlineButton />
      </Stack>
    </div>
  );
}
