import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  Group,
  Indicator,
  Modal,
  Paper,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import {
  IconArrowBackUp,
  IconArrowForwardUp,
  IconArrowLeft,
  IconArrowsUpDown,
  IconChalkboard,
  IconDownload,
  IconEraser,
  IconLogout,
  IconPassword,
  IconPlayerStop,
  IconRestore,
  IconUsers,
} from "@tabler/icons-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { Board } from "@/features/board/Board";
import { useRoundEditor } from "@/features/customPuzzles/customPuzzlesStore";
import { EditorBoard } from "@/features/customPuzzles/EditorBoard";
import { PuzzleEditor } from "@/features/customPuzzles/PuzzleEditor";
import { formatClock } from "@/features/game/clock";
import type { SquareName } from "@/features/game/game";
import { PieceIcon } from "@/features/learn/vision/PositionMemoryPlay";
import { placementFen } from "@/features/learn/vision/positionMemory";
import { readCode, shownAsTyped } from "@/features/online/code";
import onlineClasses from "@/features/online/Online.module.css";
import { RoomCode } from "@/features/online/RoomCode";
import classes from "@/features/puzzles/PuzzlesPage.module.css";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { allowed, lockedMessage, useFamily } from "@/lib/family";
import { HOUR } from "../../../workers/online-relay/src/protocol";
import { MAX_ANNOTATIONS } from "./annotations";
import { leaveSession, openSession, sessionStudentName, useClassroom, usePuzzleRoom } from "./classroom";
import { ProperBoard, ProperInfo } from "./ProperBoard";
import styles from "./ProperBoard.module.css";
import { PuzzleScoreboard } from "./PuzzleScoreboard";
import { ChatButton, SessionChat } from "./SessionChat";
import { Departures, HintToggle, RoundBoard, RoundPanel, RoundProgress } from "./SessionPuzzles";
import { MAX_STUDENTS, type SessionTab, useSessionStore } from "./sessionStore";

const store = useSessionStore.getState;

type SessionProps = {
  studentOnly?: boolean;
  onBack?: () => void;
  /** Installs the newest version (a phone). */
  onUpdate?: () => void;
};

export function SessionsPage({ studentOnly = false, ...actions }: SessionProps) {
  const live = useClassroom((s) => s.phase === "live");
  return live ? <Session /> : <SessionsStart studentOnly={studentOnly} {...actions} />;
}

function SessionsStart({ studentOnly, onBack, onUpdate }: SessionProps) {
  const sharing = useFamily(allowed);
  const { phase, error, outdated } = useClassroom();
  const name = useSettingsStore((s) => s.settings.playerName);
  const [input, setInput] = useState("");
  const reading = readCode(input);
  const busy = phase === "opening";
  const hint =
    reading.kind === "ok" || reading.kind === "empty" || reading.kind === "incomplete"
      ? null
      : "Check the 12 characters with your teacher.";
  return (
    <Stack p="lg" gap="lg" maw={640} data-testid="sessions-start">
      {onBack ? (
        <Group gap={4}>
          <ActionIcon
            data-back
            aria-label="Back to Play"
            variant="subtle"
            color="gray"
            size={44}
            onClick={onBack}
            disabled={busy}
          >
            <IconArrowLeft size={19} />
          </ActionIcon>
          <Title order={2} size="lg">
            Sessions
          </Title>
        </Group>
      ) : (
        <Title order={2}>Sessions</Title>
      )}
      <Text size="sm" c="dimmed">
        {!sharing && <>{lockedMessage} </>}
        {name ? (
          <>
            Everyone in the session will see you as <bdi>{name}</bdi>.
          </>
        ) : studentOnly ? (
          "Set your name in Settings or join as a numbered student."
        ) : (
          "Without a name, you appear as Teacher or a numbered student."
        )}
      </Text>
      {error && (
        <Alert color="orange" data-testid="session-error">
          {error}
          {outdated && onUpdate && (
            <Button mt="sm" display="block" leftSection={<IconDownload size={16} />} onClick={onUpdate}>
              Update
            </Button>
          )}
        </Alert>
      )}
      {!studentOnly && (
        <Paper withBorder p="md">
          <Stack gap="sm" align="flex-start">
            <Title order={4}>Teach</Title>
            <Text size="sm" c="dimmed">
              Share a live board with up to {MAX_STUDENTS} students.
            </Text>
            <Button
              leftSection={<IconChalkboard size={16} />}
              disabled={busy}
              onClick={() => openSession(null)}
              data-testid="session-start"
            >
              Start session
            </Button>
          </Stack>
        </Paper>
      )}
      <Paper withBorder p="md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (reading.kind === "ok") openSession(reading.code, studentOnly);
          }}
        >
          <Stack gap="sm" align="flex-start">
            {!studentOnly && <Title order={4}>Join</Title>}
            <TextInput
              w={studentOnly ? "100%" : undefined}
              label="Session code"
              placeholder="XXXX-XXXX-XXXX"
              value={shownAsTyped(input)}
              onChange={(e) => setInput(e.currentTarget.value)}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              error={hint}
              className={onlineClasses.codeInput}
              data-testid="session-code-input"
            />
            <Button type="submit" disabled={busy || reading.kind !== "ok"} data-testid="session-join">
              Join session
            </Button>
          </Stack>
        </form>
      </Paper>
      {busy && (
        <Group>
          <Text size="sm" role="status">
            Connecting…
          </Text>
          <Button data-back variant="default" onClick={() => leaveSession()}>
            Cancel
          </Button>
        </Group>
      )}
    </Stack>
  );
}

function ColourAccess({ id, name, teacher }: { id: number; name: string; teacher: boolean }) {
  const control = useSessionStore((s) => (teacher ? s.control : s.studentProper?.control));
  return (
    <Group gap={4} ml="auto" wrap="nowrap" className={styles.access}>
      {(["white", "black"] as const).map((side) => {
        const active = control?.[side] === id;
        const colour = side === "white" ? "White" : "Black";
        const pawn = <PieceIcon code={side === "white" ? "P" : "p"} />;
        if (!teacher) {
          if (!active) return null;
          const label = `${name} plays ${colour}`;
          return (
            <Tooltip key={side} label={label}>
              <Box
                component="span"
                role="img"
                aria-label={label}
                data-testid={`session-owner-${id}-${side}`}
                display="flex"
              >
                {pawn}
              </Box>
            </Tooltip>
          );
        }
        return (
          <Tooltip
            key={side}
            label={active ? `Take back ${colour}` : `Let ${name} play ${colour}`}
            openDelay={250}
          >
            <ActionIcon
              aria-label={`Play ${colour} · ${name}`}
              aria-pressed={active}
              data-testid={`session-control-${id}-${side}`}
              color={active ? "green" : "gray"}
              variant={active ? "filled" : "light"}
              size={30}
              onClick={() => store().assign(side, active ? 0 : id)}
            >
              {pawn}
            </ActionIcon>
          </Tooltip>
        );
      })}
    </Group>
  );
}

// The relay still owns expiry. Schedule one wake-up for the last hour.
function SessionRemaining({ expiresAt }: { expiresAt: number }) {
  const [now, setNow] = useState(() => performance.now());
  const left = expiresAt - now;
  useEffect(() => {
    if (left <= 0) return;
    const id = setTimeout(() => setNow(performance.now()), left > HOUR ? left - HOUR : Math.min(1000, left));
    return () => clearTimeout(id);
  }, [left]);
  if (left > HOUR) return null;
  return (
    <Text
      size="xs"
      c="orange.8"
      fw={600}
      data-testid="session-remaining"
      style={{ fontVariantNumeric: "tabular-nums" }}
    >
      {left <= 0 ? "Session expired" : `${formatClock(Math.ceil(left / 1000) * 1000)} left`}
    </Text>
  );
}

function Roster() {
  const { me, people, expiresAt, mobile } = useClassroom();
  const puzzles = usePuzzleRoom((s) => s.visible);
  const proper = useSessionStore((s) => s.tab === "proper") && !puzzles;
  // Teacher first, then this student, then everyone else in join order.
  const order = (id: number) => (id === 0 ? -2 : id === me ? -1 : id);
  const ordered = people
    .map((p) => (p.id !== 0 ? { ...p, name: sessionStudentName(people, p.id) } : p))
    .sort((a, b) => order(a.id) - order(b.id));
  return (
    <>
      <Group justify="space-between" p="sm">
        {!mobile && (
          <Text size="sm" fw={600}>
            Participants
          </Text>
        )}
        {me === 0 && expiresAt !== null && <SessionRemaining key={expiresAt} expiresAt={expiresAt} />}
        <Text ml="auto" size="xs" c="dimmed" data-testid="session-count">
          {people.length - 1} of {MAX_STUDENTS} students
        </Text>
        {puzzles && me === 0 && <HintToggle />}
      </Group>
      <Stack gap={4} px="xs" pb="xs" data-testid="session-people">
        {ordered.map(({ id, name }) => (
          <Group
            key={id}
            wrap="nowrap"
            gap="xs"
            px="xs"
            py={mobile ? 0 : 8}
            mih={mobile ? 48 : undefined}
            bg={
              id === 0 && !mobile
                ? "var(--mantine-primary-color-light)"
                : id === me
                  ? "var(--mantine-color-yellow-light)"
                  : undefined
            }
            style={{ borderRadius: "var(--mantine-radius-sm)" }}
            data-testid="session-person"
          >
            <Text size="sm" truncate="end" title={name ?? undefined} dir="auto">
              {name ?? (id === 0 ? "Teacher" : `Student ${id}`)}
            </Text>
            {id === me && (
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                (Me)
              </Text>
            )}
            {id === 0 && (
              <Badge
                variant={mobile ? "transparent" : "light"}
                px={mobile ? 0 : undefined}
                ml="auto"
                style={{ flexShrink: 0 }}
              >
                Teacher
              </Badge>
            )}
            {puzzles && id !== 0 && (
              <RoundProgress teacher={me === 0} id={id} name={name ?? `Student ${id}`} />
            )}
            {proper && id !== 0 && <ColourAccess teacher={me === 0} id={id} name={name ?? `Student ${id}`} />}
            <ChatButton id={id} />
          </Group>
        ))}
      </Stack>
      {puzzles && me === 0 && <Departures />}
    </>
  );
}

function Participants() {
  const { me, mobile, code, showCode, unread, thread } = useClassroom();
  const [rosterOpen, setRosterOpen] = useState(false);
  const resultsOpen = usePuzzleRoom((s) => s.activeResults !== null);
  const privateUnread = unread.includes(0);
  const puzzles = usePuzzleRoom((s) => s.visible);
  const proper = useSessionStore((s) => s.tab === "proper") && !puzzles;
  const close = () => useClassroom.setState({ showCode: false });
  useEffect(() => {
    if (thread !== null || resultsOpen) setRosterOpen(false);
  }, [thread, resultsOpen]);
  const boardOverflow = useSessionStore((s) => s.annotationOverflow);
  const puzzleOverflow = usePuzzleRoom((s) => s.annotationOverflow);
  const endLabel = me === 0 ? "End session" : "Leave session";
  return (
    <Paper
      className={classes.panel}
      withBorder
      radius={0}
      data-testid="session-panel"
      style={{ display: "flex", flexDirection: "column" }}
    >
      {code && (
        <Modal opened={showCode} onClose={close} title="Session code" centered>
          <Stack gap="md">
            <Text size="sm">Send this code to your students. They can join while the session is open.</Text>
            <RoomCode code={code} prefix="session" />
            <Group justify="flex-end">
              <Button onClick={close} data-testid="session-done">
                Done
              </Button>
            </Group>
          </Stack>
        </Modal>
      )}
      <Box style={{ flex: 1, minHeight: 0, overflowY: "auto" }}>
        {puzzles ? (
          <>
            <RoundPanel teacher={me === 0} />
            {me === 0 && <ProperInfo teacher background />}
          </>
        ) : (
          (proper || me === 0) && <ProperInfo teacher={me === 0} />
        )}
        {me === 0 && (puzzles ? puzzleOverflow : boardOverflow) && (
          <Text role="alert" size="sm" c="orange.8" px="sm" pt="sm">
            Only {MAX_ANNOTATIONS} annotations at a time on the board.
          </Text>
        )}
        {!mobile && <Roster />}
      </Box>
      {mobile && (
        <Modal
          opened={rosterOpen}
          centered
          onClose={() => setRosterOpen(false)}
          title="Participants"
          closeButtonProps={{ "aria-label": "Close participants" }}
          padding="xs"
        >
          <Roster />
        </Modal>
      )}
      <Group
        className={classes.actions}
        justify="flex-end"
        gap="sm"
        px="sm"
        py={8}
        data-testid="session-actions"
      >
        <PuzzleScoreboard />
        {mobile && (
          <Indicator disabled={!privateUnread} color="teal" size={8} offset={10}>
            <ActionIcon
              variant="subtle"
              color="gray"
              aria-label="Participants"
              data-testid="session-participants"
              data-unread={privateUnread || undefined}
              onClick={() => setRosterOpen(true)}
            >
              <IconUsers size={17} />
            </ActionIcon>
          </Indicator>
        )}
        <ChatButton />
        <SessionChat />
        {code && (
          <Tooltip label="Show code" openDelay={250}>
            <ActionIcon
              aria-label="Show code"
              variant="default"
              size="lg"
              onClick={() => useClassroom.setState({ showCode: true })}
              data-testid="session-show-code"
            >
              <IconPassword size={19} />
            </ActionIcon>
          </Tooltip>
        )}
        <Tooltip label={endLabel} openDelay={250}>
          <ActionIcon
            aria-label={endLabel}
            variant={mobile ? "subtle" : "light"}
            size="lg"
            color="red"
            onClick={() => leaveSession()}
            data-testid="session-end"
          >
            {me === 0 ? <IconPlayerStop size={18} /> : <IconLogout size={18} />}
          </ActionIcon>
        </Tooltip>
      </Group>
    </Paper>
  );
}

function StudentBoard() {
  const { board, orientation, shapes } = useSessionStore();
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const [from, to] = board.lastMove ?? [];
  // Keep the position stable when only the teacher's annotations change.
  const dests = useMemo(() => new Map<SquareName, SquareName[]>(), []);
  const lastMove = useMemo<[SquareName, SquareName] | undefined>(
    () => (from ? [from, to ?? from] : undefined),
    [from, to],
  );
  const fen = placementFen(board.placement);
  return (
    <div style={{ height: "100%" }} data-testid="session-follow" data-fen={fen}>
      <Board
        fen={fen}
        orientation={orientation}
        turnColor="white"
        dests={dests}
        check={false}
        lastMove={lastMove}
        annotations={shapes}
        interactive={false}
        viewOnly
        coordinates={coordinates}
        syncToken={0}
        onMove={() => {}}
      />
    </div>
  );
}

function Session() {
  const mobile = useClassroom((s) => s.mobile);
  const teacher = useClassroom((s) => s.me === 0);
  const tab = useSessionStore((s) => s.tab);
  const setTab = useSessionStore((s) => s.setTab);
  const teacherTab = useSessionStore((s) => s.teacherTab);
  const puzzles = usePuzzleRoom((s) => s.visible);
  const teacherPuzzles = usePuzzleRoom((s) => s.teacherVisible);
  const editing = useRoundEditor((s) => s.draft?.stage);
  type Tab = SessionTab | "puzzles";
  const label = (value: Tab, name: string) => {
    if (teacher) return name;
    const active = (teacherPuzzles ? "puzzles" : teacherTab) === value;
    return (
      <Group
        component="span"
        display="inline-flex"
        pos="relative"
        wrap="nowrap"
        aria-current={active || undefined}
        data-testid={active ? "session-teacher-mode" : undefined}
        title={active ? "Teacher’s board" : undefined}
      >
        {active && (
          <Box
            component="span"
            data-mode-dot=""
            pos="absolute"
            right="calc(100% + 4px)"
            top="calc(50% - 3px)"
            w={6}
            h={6}
            bg="teal.7"
            style={{ borderRadius: "50%" }}
          />
        )}
        <span data-mode-name="">{name}</span>
      </Group>
    );
  };
  const modes = (
    <SegmentedControl<Tab>
      size="xs"
      mx="auto"
      styles={mobile ? undefined : { label: { paddingInline: 12 } }}
      aria-label="Session mode"
      value={puzzles ? "puzzles" : tab}
      onChange={(value) => {
        if (value !== "puzzles") setTab(value);
        usePuzzleRoom.getState().show(value === "puzzles");
      }}
      data={[
        { label: label("free", "Free mode"), value: "free" },
        { label: label("proper", "Proper mode"), value: "proper" },
        { label: label("puzzles", "Puzzles"), value: "puzzles" },
      ]}
    />
  );
  if (teacher && puzzles && editing)
    return (
      <>
        {editing === "position" && <ProperInfo teacher background />}
        <PuzzleEditor
          tabs={
            <Group justify="center" p="xs">
              {modes}
            </Group>
          }
          onUse={(fen, line) => usePuzzleRoom.getState().prepare({ fen, line, saved: false })}
        />
      </>
    );
  return (
    <div className={classes.page} data-board-page="session">
      <div className={classes.boardArea} data-board-area="">
        {modes}
        <div className={classes.boardFrame}>
          {puzzles ? (
            <RoundBoard teacher={teacher} />
          ) : tab === "proper" ? (
            <ProperBoard teacher={teacher} />
          ) : teacher ? (
            <FreeBoardView />
          ) : (
            <StudentBoard />
          )}
        </div>
      </div>
      <Participants />
    </div>
  );
}

function FreeBoardView() {
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const board = useSessionStore((s) => s.board);
  const orientation = useSessionStore((s) => s.orientation);
  const picked = useSessionStore((s) => s.picked);
  const shapes = useSessionStore((s) => s.shapes);
  const canUndo = useSessionStore((s) => s.past.length > 0);
  const canRedo = useSessionStore((s) => s.future.length > 0);
  const icon = (label: string, onClick: () => void, child: ReactNode, disabled = false) => (
    <Tooltip label={label} openDelay={400}>
      <ActionIcon variant="default" size={30} aria-label={label} disabled={disabled} onClick={onClick}>
        {child}
      </ActionIcon>
    </Tooltip>
  );
  return (
    <EditorBoard
      session
      placement={board.placement}
      lastMove={board.lastMove}
      orientation={orientation}
      coordinates={coordinates}
      picked={picked}
      shapes={shapes}
      onShapes={(drawn) => store().setShapes(drawn)}
      onChange={(placement, moved) => store().change(placement, moved)}
      onPlace={(square) => store().place(square)}
      onPick={(code) => store().pick(code)}
      // Icons, named by their tooltips: the five fit under the smallest board (the smallest window).
      tools={
        <>
          {icon("Undo", () => store().undo(), <IconArrowBackUp size={16} />, !canUndo)}
          {icon("Redo", () => store().redo(), <IconArrowForwardUp size={16} />, !canRedo)}
          {icon("Start position", () => store().startPosition(), <IconRestore size={16} />)}
          {icon("Clear board", () => store().clear(), <IconEraser size={16} />)}
          {icon("Flip board", () => store().flip(), <IconArrowsUpDown size={16} />)}
        </>
      }
    />
  );
}
