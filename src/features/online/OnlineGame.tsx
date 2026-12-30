import {
  ActionIcon,
  Alert,
  Button,
  Group,
  Menu,
  Modal,
  Paper,
  Popover,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
} from "@mantine/core";
import {
  IconArrowLeft,
  IconArrowsUpDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronsLeft,
  IconChevronsRight,
  IconDoorExit,
  IconDots,
  IconFlag,
  IconHandFinger,
  IconList,
  IconMessage,
  IconMicrophone,
  IconPhoneCall,
  IconStethoscope,
  IconX,
} from "@tabler/icons-react";
import { opposite } from "chessops/util";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useOpenInAnalysis } from "@/features/analysis/openInAnalysis";
import { Board } from "@/features/board/Board";
import { PromotionDialog } from "@/features/board/PromotionDialog";
import {
  keyIsForOthers,
  type Step,
  shownPosition,
  stepOfKey,
  stepsAvailable,
  stepView,
  useBoardView,
} from "@/features/game/boardView";
import { ClockBar } from "@/features/game/ClockBar";
import { timeControlName } from "@/features/game/clock";
import { GameOverCard, type GameOverText } from "@/features/game/GameOverCard";
import {
  type Color,
  checkedColor,
  currentFen,
  legalDests,
  outcomeReason,
  positionFromFen,
  resultOf,
  type SquareName,
  winnerOf,
} from "@/features/game/game";
import { MoveList } from "@/features/game/MoveList";
import { PhoneBoard } from "@/features/game/PhoneBoard";
import playClasses from "@/features/game/PlayPage.module.css";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { useGameEndSound } from "@/features/sound/useGameEndSound";
import { useMoveSounds } from "@/features/sound/useMoveSounds";
import { copyText } from "@/lib/clipboard";
import { allowed, lockedMessage, useFamily } from "@/lib/family";
import { type CallView, type GameId, online } from "./backend";
import { useTick } from "./CreateGame";
import { callOf, useCallStore } from "./callStore";
import { FriendWords } from "./FriendWords";
import { friendIn, friendLabel, friendsOf } from "./friendName";
import { canAbort, type OnlineGameState } from "./log";
import {
  connectionLine,
  endMessage,
  formatAway,
  MISMATCH_TITLE,
  mismatchReason,
  SENDING_AFTER_MS,
  SLOW_SEND_MS,
  sendingLine,
} from "./messages";
import classes from "./Online.module.css";
import { OnlineCall } from "./OnlineCall";
import { OnlineChat } from "./OnlineChat";
import {
  CONNECTING,
  clockShown,
  isFinal,
  type Session,
  shownState,
  stampedState,
  useFriendName,
  useOnlineStore,
  yourTimeLeft,
} from "./onlineStore";

const NO_DESTS = new Map<SquareName, SquareName[]>();
const side = (c: Color) => (c === "white" ? "White" : "Black");

/** The live position: a tile never steps back through the moves. */
const LIVE = { ply: null, line: null } as const;

/** A tile's Talk button (Parallel view): what its call is doing, in one word. */
type TalkState = "idle" | "calling" | "ringing" | "live" | "held";
const TALK: Record<TalkState, { label: string; color: string; variant: "default" | "light" | "filled" }> = {
  idle: { label: "Talk", color: "gray", variant: "default" },
  calling: { label: "Calling…", color: "teal", variant: "light" },
  ringing: { label: "Call", color: "red", variant: "filled" },
  live: { label: "In call", color: "teal", variant: "light" },
  held: { label: "On hold", color: "orange", variant: "light" },
};
export function talkState(view: CallView | null | undefined): TalkState {
  switch (view?.phase) {
    case "checking":
    case "calling":
      return "calling";
    case "ringing":
      return "ringing";
    case "connecting":
    case "inCall":
    case "reconnecting":
      return view.paused || view.friendPaused ? "held" : "live";
    default:
      return "idle";
  }
}

/** Who won and why, as you read it (only once the end is final); the friend by name if known. */
export function onlineOverText(
  state: OnlineGameState,
  session: Session,
  friendName: string | null = null,
): GameOverText | null {
  const end = state.end;
  if (!end) return null;
  if (end.kind === "aborted") {
    return {
      title: "Game aborted",
      reason:
        end.by === session.role ? "You aborted the game" : `${friendIn(friendName, true)} aborted the game`,
      tone: "neutral",
    };
  }
  if (end.kind === "mismatch") {
    return {
      title: MISMATCH_TITLE,
      reason: mismatchReason(end, session.role),
      tone: "neutral",
    };
  }
  if (end.kind === "illegal") {
    return {
      title: "Game stopped",
      reason:
        end.by === session.role
          ? "This app sent a move that is not legal"
          : "Your friend's app sent a move that is not legal",
      tone: "neutral",
    };
  }
  const outcome = end.outcome;
  const you = session.you;
  const winner = winnerOf(outcome);
  const result = resultOf(outcome).replace("1/2-1/2", "½-½");
  const who = (c: Color, start = true) => (c === you ? (start ? "You" : "you") : friendIn(friendName, start));
  const reason =
    outcome.kind === "resignation"
      ? `${who(opposite(outcome.winner))} resigned`
      : outcome.kind === "timeout"
        ? `${who(opposite(outcome.winner))} ran out of time`
        : outcome.kind === "timeoutDraw"
          ? `${who(outcome.flagged)} ran out of time, but ${who(opposite(outcome.flagged), false)} cannot checkmate`
          : outcomeReason(outcome);
  if (winner === null) return { title: "Draw", reason: `${reason} · ${result}`, tone: "neutral" };
  return winner === you
    ? { title: "You won!", reason: `${reason} · ${result}`, tone: "win" }
    : { title: `${friendIn(friendName, true)} won`, reason: `${reason} · ${result}`, tone: "loss" };
}

/**
 * What waits for a confirmation: a flag or an abort (decided from a message not
 * coming), or any other end while a stamp still waits for the friend's app to
 * confirm it (docs/online-play.md §9: no end is final before the log is settled).
 */
function pendingText(state: OnlineGameState, session: Session, friendName: string | null): string | null {
  const end = state.end;
  if (!end || isFinal(session)) return null;
  if (end.kind === "aborted")
    return `The game is being aborted. Waiting for ${friendsOf(friendName)} app to confirm.`;
  if (end.kind === "over" && (end.outcome.kind === "timeout" || end.outcome.kind === "timeoutDraw")) {
    const flagged = end.outcome.kind === "timeout" ? opposite(end.outcome.winner) : end.outcome.flagged;
    return flagged === session.you
      ? "You ran out of time. Waiting for the server to confirm."
      : `${friendIn(friendName, true)} ran out of time. Waiting for their app to confirm.`;
  }
  return `The game is over. Waiting for ${friendsOf(friendName)} app to confirm the result.`;
}

/** "Copy diagnostics" of a game: what Rust knows about its connection (never moves, the code or keys). */
export function CopyDiagnostics({ game }: { game: GameId }) {
  const [done, setDone] = useState<string | null>(null);
  const copy = async () => {
    try {
      await copyText(await online().diagnostics(game));
      setDone("Diagnostics copied. Paste them into a message or an issue.");
    } catch (err) {
      const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
      setDone(`The diagnostics could not be copied: ${message}`);
    }
  };
  return (
    <Stack gap={4}>
      <div>
        <Button
          size="compact-sm"
          variant="default"
          leftSection={<IconStethoscope size={14} />}
          onClick={() => void copy()}
          data-testid="online-copy-diagnostics"
        >
          Copy diagnostics
        </Button>
      </div>
      {done && (
        <Text size="xs" c="dimmed" role="status">
          {done}
        </Text>
      )}
    </Stack>
  );
}

/** The game's menu: diagnostics (with its confirmation below the status) and flipping the board. */
function GameMenu({ game, onFlip }: { game: GameId; onFlip(): void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async () => {
    try {
      await copyText(await online().diagnostics(game));
      setCopied("Diagnostics copied.");
    } catch (err) {
      const message = typeof err === "object" && err && "message" in err ? String(err.message) : String(err);
      setCopied(`The diagnostics could not be copied: ${message}`);
    }
  };
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(null), 4_000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Group gap={6} wrap="nowrap">
      {copied && (
        <Text size="xs" c="dimmed" role="status" data-testid="online-diagnostics-copied">
          {copied}
        </Text>
      )}
      <Menu position="bottom-end" shadow="md" withArrow>
        <Menu.Target>
          <ActionIcon variant="subtle" color="gray" aria-label="Online game menu">
            <IconDots size={18} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconStethoscope size={14} />}
            onClick={() => void copy()}
            data-testid="online-copy-diagnostics"
          >
            Copy diagnostics
          </Menu.Item>
          <Menu.Item
            leftSection={<IconArrowsUpDown size={14} />}
            onClick={onFlip}
            data-testid="online-flip-board"
          >
            Flip board
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </Group>
  );
}

function AwayTime({ since }: { since: number }) {
  const now = useTick(1000);
  return (
    <span className={classes.awayTime} data-testid="online-away">
      Away · {formatAway(now - since)}
    </span>
  );
}

/**
 * The connection line: connected (and how fast), reconnecting, how long your
 * friend has been away, or that their connection seems lost; and under it how
 * far your latest move got (only while it is the last move).
 */
function ConnectionLine({
  id,
  session,
  lastPly,
  quiet = false,
  phone = false,
}: {
  id: GameId;
  session: Session;
  lastPly: number;
  /** A tile: nothing while the connection is fine and no move of yours is still being sent. */
  quiet?: boolean;
  phone?: boolean;
}) {
  const connection = useOnlineStore((s) => s.boards[id]?.connection ?? CONNECTING);
  const friendName = useFriendName(id);
  const now = useTick(1_000);
  const [, redraw] = useState(0);
  const move = session.lastMove;
  // A move being sent: its line changes 0.3 s and 5 s after it was made.
  useEffect(() => {
    if (move?.state !== "sending") return;
    const timers = [SENDING_AFTER_MS, SLOW_SEND_MS].map((after) =>
      setTimeout(() => redraw((n) => n + 1), Math.max(0, move.since + after - Date.now())),
    );
    return () => {
      for (const t of timers) clearTimeout(t);
    };
  }, [move?.state, move?.since]);
  if (session.ended) return null;
  const away = !session.friendHere && session.friendSince !== null ? now - session.friendSince : null;
  const lost = session.friendLostSince !== null ? now - session.friendLostSince : null;
  const line = connectionLine(connection.state, connection.latencyMs, away, lost, friendName);
  const sending =
    move && move.ply === lastPly && (!phone || move.state === "sending")
      ? sendingLine(
          move,
          connection.state === "connected",
          session.friendHere,
          Math.max(now, Date.now()),
          friendName,
        )
      : null;
  // A tile says only what is off, so it keeps its height as the game goes (a tile that grew would
  // move every board in the next row): not Sent, nor that your friend's app has your move.
  if (quiet && line.tone === "ok" && (move?.state !== "sending" || !sending)) return null;
  return (
    <>
      <div
        className={classes.connection}
        data-tone={line.tone}
        data-move={move && move.ply === lastPly ? move.state : undefined}
        data-testid="online-connection"
        aria-live="polite"
      >
        {line.text}
      </div>
      {sending && (
        <Text size="xs" c="dimmed" data-testid="online-sending" data-state={move?.state} aria-live="polite">
          {sending}
        </Text>
      )}
    </>
  );
}

/**
 * An online game, the main board: the board with both clocks, the move list,
 * a line about the connection, the chat, Talk, and what can be done (offer a
 * draw, resign or abort, answer the friend, rematch, leave). Everything shown
 * comes from the log (`log.ts`); the chat is beside the game, never part of
 * it. Drawn for one board (`id`): every press goes to that game, so a move
 * keeps the id of the board it was made on.
 */
export function OnlineGame({ id, header, tile = false }: { id: GameId; header?: ReactNode; tile?: boolean }) {
  const openInAnalysis = useOpenInAnalysis();
  return <OnlineGameView id={id} header={header} tile={tile} openInAnalysis={openInAnalysis} />;
}

export function OnlineGameView({
  id,
  header,
  tile,
  openInAnalysis,
  phoneHeader,
}: {
  id: GameId;
  header?: ReactNode;
  tile: boolean;
  openInAnalysis: ReturnType<typeof useOpenInAnalysis>;
  phoneHeader?: (center: ReactNode) => ReactNode;
}) {
  const phone = !!phoneHeader;
  const sharing = useFamily(allowed);
  const session = useOnlineStore((s) => s.boards[id]?.session) as Session;
  const friendName = useFriendName(id);
  const store = useOnlineStore();
  const coordinates = useSettingsStore((s) => s.settings.boardCoordinates);
  const view = useBoardView();
  const [orientation, setOrientation] = useState<Color>(session.you);
  const [closedCardFor, setClosedCardFor] = useState<number | null>(null);
  // A tile (Parallel view): its call in one word, its chat pop-up, and Resign asked from its menu.
  const talk = TALK[useCallStore((c) => (tile || phone ? talkState(callOf(c, id).view) : "idle"))];
  const chatPopup = useOnlineStore((s) => s.chatPopup === id);
  const [calling, setCalling] = useState(false);
  const ringing = phone && talk === TALK.ringing;
  useEffect(() => {
    if (ringing) setCalling(true);
  }, [ringing]);
  const [resigning, setResigning] = useState(false);
  // A clock reached zero: drawn again once for it (the clock bar reports it after every drawing,
  // and the same value set twice draws nothing), so "Your time is up." shows.
  const [, setZeroSeen] = useState("");
  useEffect(() => setOrientation(session.you), [session.you]);

  const state = useMemo(() => shownState(session), [session]);
  const stamped = useMemo(() => stampedState(session), [session]);
  const final = isFinal(session);
  const game = state.game;
  // Any new move brings the board back to the live position (a tile always shows it).
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset whenever the game changes
  useEffect(() => {
    if (!tile) useBoardView.getState().reset();
  }, [game.moves.length, session.game, tile]);
  useMoveSounds(game);
  useGameEndSound(game, final && state.end?.kind === "over" ? state.end.outcome : null, session.game);

  const pos = useMemo(() => positionFromFen(currentFen(game)), [game]);
  const shown = useMemo(() => shownPosition(game, tile ? LIVE : view), [game, view, tile]);
  const shownPos = useMemo(() => positionFromFen(shown.fen), [shown.fen]);
  const steps = stepsAvailable(game, view);
  // Left, Right, Home and End step through the moves, as the buttons under the board do.
  // Not on a tile: in Parallel view no one board is the one looked at, so the keys step none.
  useEffect(() => {
    if (tile) return;
    const onKey = (e: KeyboardEvent) => {
      const step = keyIsForOthers(e) ? null : stepOfKey(e.key);
      if (!step) return;
      e.preventDefault();
      stepView(game, step);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [game, tile]);
  const you = session.you;
  const friend = opposite(you);
  const clock = clockShown(session);
  const yourTimeUp = (yourTimeLeft(session, Date.now()) ?? 1) <= 0;
  const yourTurn = !state.end && !session.ended && pos.turn === you;
  const canMove = yourTurn && !yourTimeUp && shown.live && !session.promotion;
  const pending = pendingText(stamped, session, friendName);
  const over = final ? onlineOverText(stamped, session, friendName) : null;
  const offer = state.drawOffer;
  const friendOffers = offer !== null && offer.by !== session.role;
  const youOffered = offer !== null && offer.by === session.role;
  const rematch = state.rematch;

  const awaySince =
    phone &&
    !state.end &&
    !session.ended &&
    !session.friendHere &&
    store.boards[id]?.connection.state === "connected"
      ? session.friendSince
      : null;
  const clockBar = (color: Color) => (
    <ClockBar
      color={color}
      clock={clock}
      toMove={!state.end && !session.ended && pos.turn === color}
      onFlag={() => setZeroSeen(`${session.game}:${game.moves.length}:${color}`)}
      name={color === you ? "You" : friendLabel(friendName)}
      status={color === friend && awaySince !== null ? <AwayTime since={awaySince} /> : null}
      timerLabel={color === you ? "Your clock" : `${friendsOf(friendName, true)} clock`}
    />
  );

  const stepButton = (step: Step, label: string, icon: ReactNode) => (
    <Tooltip label={label} openDelay={400}>
      <ActionIcon
        variant="default"
        size="lg"
        aria-label={label}
        disabled={!steps[step]}
        onClick={() => stepView(game, step)}
      >
        {icon}
      </ActionIcon>
    </Tooltip>
  );

  const rematchLine = (() => {
    if (!final || !state.end || state.end.kind === "illegal" || state.end.kind === "mismatch") return null;
    if (rematch.left === session.role) return null;
    if (rematch.mismatch) return <Text size="sm">{MISMATCH_TITLE} No rematch.</Text>;
    if (rematch.left) return <Text size="sm">{friendIn(friendName, true)} left.</Text>;
    if (rematch.offer?.by === session.role)
      return <Text size="sm">Rematch offered. Waiting for {friendIn(friendName)}…</Text>;
    if (rematch.offer) {
      return (
        <div className={classes.question} data-testid="online-rematch-offer">
          <Text size="sm" fw={600}>
            {friendIn(friendName, true)} wants a rematch.
          </Text>
          <Group gap={6} wrap="nowrap">
            <Button
              size="compact-sm"
              onClick={() => store.answerRematch(id, true)}
              data-testid="online-rematch-accept"
            >
              Accept
            </Button>
            <Button
              size="compact-sm"
              variant="default"
              onClick={() => store.answerRematch(id, false)}
              data-testid="online-rematch-decline"
            >
              Decline
            </Button>
          </Group>
        </div>
      );
    }
    if (rematch.declinedBy && rematch.declinedBy !== session.role) {
      return <Text size="sm">{friendIn(friendName, true)} declined the rematch.</Text>;
    }
    return null;
  })();
  const canRematch =
    final &&
    state.end !== null &&
    state.end.kind !== "illegal" &&
    state.end.kind !== "mismatch" &&
    !session.ended &&
    !rematch.left &&
    !rematch.mismatch &&
    !rematch.agreed &&
    rematch.offer?.by !== session.role;

  useEffect(
    () => () => {
      if (phone && useOnlineStore.getState().chatPopup === id) useOnlineStore.getState().setChatPopup(null);
    },
    [phone, id],
  );
  const invited = !!rematch.offer && rematch.offer.by !== session.role;
  // A same-length rematch has a different game number. Reopen for a new offer, too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each new game has its own result
  useEffect(() => {
    if (phone) setClosedCardFor(null);
  }, [phone, session.game, invited]);
  const card =
    over && shown.live && closedCardFor !== game.moves.length ? (
      <GameOverCard
        text={over}
        onPlayAgain={canRematch && !(phone && invited) ? () => store.offerRematch(id) : undefined}
        playAgainLabel={rematch.offer && rematch.offer.by !== session.role ? "Accept rematch" : "Rematch"}
        onAnalyse={() => openInAnalysis(stamped.game, stamped.game.moves.length, orientation)}
        onLeave={() => store.askLeave(id)}
        onClose={() => setClosedCardFor(game.moves.length)}
        testIds={{ playAgain: "online-card-rematch", leave: "online-card-leave" }}
      >
        {rematchLine && (
          <Stack gap={4} mt="sm" align="center">
            {rematchLine}
          </Stack>
        )}
      </GameOverCard>
    ) : undefined;

  const statusText = over ? (
    <Text size="sm" fw={600} data-testid="online-result">
      {over.title}: {over.reason}
    </Text>
  ) : pending ? (
    <Text size="sm" fw={600} data-testid="online-pending">
      {pending}
    </Text>
  ) : session.ended ? null : yourTimeUp ? (
    <Text size="sm" fw={600}>
      Your time is up.
    </Text>
  ) : (
    <Text size="sm" c="dimmed">
      {pos.turn === you ? "Your move" : `${friendsOf(friendName, true)} move`}
      {checkedColor(pos) ? " — check!" : ""}
    </Text>
  );

  const promotion = (
    <PromotionDialog
      opened={session.promotion !== null && !state.end}
      color={you}
      onChoose={(role) => store.promote(id, role)}
      onCancel={() => store.cancelPromotion(id)}
    />
  );
  const leaveQuestion = (
    <Modal
      opened={store.confirmLeave === id}
      onClose={store.cancelLeave}
      title="Leave the game? Your clock keeps running."
      centered
      data-testid="online-leave-confirm"
    >
      <Text size="sm" mb="md">
        The game goes on while you are away: {friendIn(friendName)} can still move, and your clock runs as in
        any game.{" "}
        {phone
          ? "Tap Online in Play to return."
          : "You can come back to it from Play with Return to your online game."}
      </Text>
      {phone && talk === TALK.live && (
        <Text size="sm" fw={600} mb="md">
          Your voice call will stay connected. Mute or hang up before leaving if needed.
        </Text>
      )}
      <Group justify="flex-end">
        <Button variant="default" onClick={store.cancelLeave}>
          Stay
        </Button>
        <Button color="red" onClick={() => void store.leave(id)} data-testid="online-leave-confirm-button">
          Leave
        </Button>
      </Group>
    </Modal>
  );

  const gameMenu = (
    <Menu position="bottom-end" shadow="md" withArrow>
      <Menu.Target>
        {phone ? (
          <button type="button" aria-label="Game menu">
            <IconDots />
          </button>
        ) : (
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            aria-label="Game menu"
            data-testid="online-tile-menu"
          >
            <IconDots size={16} />
          </ActionIcon>
        )}
      </Menu.Target>
      <Menu.Dropdown>
        {!state.end && !session.ended && (
          <>
            <Menu.Item
              disabled={youOffered || state.drawBlocked[session.role]}
              onClick={() => store.offerDraw(id)}
              data-testid="online-offer-draw"
            >
              {friendOffers ? "Accept draw" : "Offer draw"}
            </Menu.Item>
            {canAbort(state) ? (
              <Menu.Item
                leftSection={<IconX size={14} />}
                onClick={() => store.abort(id)}
                data-testid="online-abort"
              >
                Abort
              </Menu.Item>
            ) : (
              <Menu.Item
                color="red"
                leftSection={<IconFlag size={14} />}
                onClick={() => setResigning(true)}
                data-testid="online-resign"
              >
                Resign…
              </Menu.Item>
            )}
          </>
        )}
        {!phone && (
          <>
            <Menu.Item
              leftSection={<IconArrowsUpDown size={14} />}
              onClick={() => setOrientation((o) => opposite(o))}
              data-testid="online-flip-board"
            >
              Flip board
            </Menu.Item>

            <Menu.Item
              onClick={() => {
                store.show(id);
                store.setView("main");
              }}
              data-testid="online-tile-open"
            >
              Open as the main board
            </Menu.Item>
          </>
        )}
        <Menu.Item
          leftSection={<IconDoorExit size={14} />}
          onClick={() => store.askLeave(id)}
          data-testid="online-leave"
        >
          Leave
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
  const resignQuestion = (
    <Modal
      opened={resigning}
      onClose={() => setResigning(false)}
      title="Resign this game?"
      centered
      size="sm"
      data-testid="online-resign-question"
    >
      <Group justify="flex-end">
        <Button variant="default" onClick={() => setResigning(false)}>
          Keep playing
        </Button>
        <Button
          color="red"
          onClick={() => {
            setResigning(false);
            store.resign(id);
          }}
          data-testid="online-resign-confirm"
        >
          Resign
        </Button>
      </Group>
    </Modal>
  );
  const drawNotice = (
    <>
      {" "}
      {friendOffers && !state.end && (
        <Group gap={6} wrap="nowrap" className={classes.tileLine} data-testid="online-draw-offer">
          <Text size="xs" fw={600}>
            Draw offered
          </Text>
          <Button
            size="compact-xs"
            onClick={() => store.answerDraw(id, true)}
            data-testid="online-draw-accept"
          >
            Accept
          </Button>
          <Button
            size="compact-xs"
            variant="default"
            onClick={() => store.answerDraw(id, false)}
            data-testid="online-draw-decline"
          >
            Decline
          </Button>
        </Group>
      )}
      {youOffered && !state.end && (
        <Text size="xs" c="dimmed" className={classes.tileLine} data-testid="online-your-offer">
          You offered a draw.
        </Text>
      )}
    </>
  );
  const notices = (
    <>
      {" "}
      {session.ended && !over && (
        <Stack gap={4} align="flex-start" className={classes.tileLine}>
          <Text size="xs" c="dimmed" data-testid="online-ended">
            {endMessage(session.ended, !final, friendName)}
          </Text>
          {session.ended.kind !== "left" && session.ended.kind !== "friendLeft" && (
            <CopyDiagnostics game={id} />
          )}
        </Stack>
      )}
      {/* What the main board says in its panel, short: the result waiting, the boards that
            differ, a message not sent, a flag cancelled, the connection when it is not fine. */}
      {pending && !(phone && session.ended) && (
        <Text size="xs" c="dimmed" className={classes.tileLine} data-testid="online-pending">
          {pending}
        </Text>
      )}
      {state.end?.kind === "mismatch" && (
        <Stack gap={4} align="flex-start" className={classes.tileLine} data-testid="online-mismatch">
          <Text size="xs" fw={600} c="red.8">
            {MISMATCH_TITLE}
          </Text>
          <CopyDiagnostics game={id} />
        </Stack>
      )}
      {session.sendError && (
        <Text size="xs" c="orange.8" className={classes.tileLine} data-testid="online-send-error">
          {session.sendError}
        </Text>
      )}
      {session.flagCancelled && (
        <Group gap={6} wrap="nowrap" className={classes.tileLine} data-testid="online-flag-cancelled">
          <Text size="xs">
            {friendsOf(friendName, true)} move reached the server in time: the game goes on.
          </Text>
          <Button size="compact-xs" variant="default" onClick={() => store.dismissFlagCancelled(id)}>
            OK
          </Button>
        </Group>
      )}
      {!state.end && awaySince === null && (
        <div className={classes.tileLine}>
          <ConnectionLine id={id} session={session} lastPly={game.moves.length - 1} quiet phone={phone} />
        </div>
      )}
    </>
  );
  /** One game of the Parallel view: its board to play on, and small buttons for the rest (#32). */
  const tileLayout = () => {
    // Waiting for your move: a move can be made (your clock has not run out).
    const waiting = yourTurn && !yourTimeUp;
    const ringing = talk === TALK.ringing;
    const said = over
      ? over.title
      : session.ended
        ? "Stopped"
        : state.end
          ? "Game over"
          : yourTurn
            ? yourTimeUp
              ? "Time is up"
              : "Your move"
            : `${friendLabel(friendName)}'s move`;
    return (
      <div
        className={classes.tile}
        data-testid="online-tile"
        data-ply-count={game.moves.length}
        data-board={id}
        data-your-move={waiting || undefined}
      >
        <div className={classes.tileHead}>
          {header}
          <span
            className={classes.tileState}
            data-your-move={waiting || undefined}
            data-testid="online-tile-state"
            title={said}
          >
            {waiting ? (
              <>
                <IconHandFinger size={14} stroke={2.4} aria-hidden />
                <VisuallyHidden>{said}</VisuallyHidden>
              </>
            ) : (
              <FriendWords words={said} name={friendName} />
            )}
          </span>
          {gameMenu}
        </div>
        <div className={classes.tileBoard}>
          <Board
            fen={shown.fen}
            orientation={orientation}
            turnColor={shownPos.turn}
            dests={canMove ? legalDests(pos) : NO_DESTS}
            lastMove={shown.lastMove}
            check={checkedColor(shownPos)}
            coordinates={false}
            interactive={canMove}
            syncToken={session.boardSync}
            onMove={(from, to) => store.tryMove(id, from, to)}
            above={clockBar(opposite(orientation))}
            below={clockBar(orientation)}
          />
          {ringing && (
            <span
              className={classes.ringCorner}
              role="img"
              aria-label={`${friendIn(friendName, true)} is calling`}
              title={`${friendIn(friendName, true)} is calling`}
              data-testid="online-ringing"
            >
              <IconPhoneCall size={13} />
            </span>
          )}
        </div>
        {drawNotice}
        {over && (
          <Stack gap={4} className={classes.tileLine}>
            <Text size="xs" fw={600} data-testid="online-result">
              {over.title}: {over.reason}
            </Text>
            {rematchLine}
            <Group gap={6}>
              {canRematch && (
                <Button size="compact-xs" onClick={() => store.offerRematch(id)} data-testid="online-rematch">
                  {rematch.offer ? "Accept rematch" : "Rematch"}
                </Button>
              )}
              <Button size="compact-xs" variant="default" onClick={() => store.askLeave(id)}>
                Leave
              </Button>
            </Group>
          </Stack>
        )}
        {notices}
        {/* Each opens with the focus inside it, so Escape closes it again (and the focus comes back). */}
        <Group gap={6} wrap="nowrap" className={classes.tileTools}>
          <Popover position="bottom-start" shadow="md" withArrow trapFocus>
            <Popover.Target>
              <Button
                size="compact-xs"
                variant="default"
                leftSection={<IconList size={14} />}
                data-testid="online-tile-moves"
              >
                Moves
              </Button>
            </Popover.Target>
            <Popover.Dropdown className={classes.tileMoves}>
              <MoveList game={game} shownPly={game.moves.length - 1} onSelect={() => undefined} />
            </Popover.Dropdown>
          </Popover>
          <Popover
            position="bottom"
            shadow="md"
            withArrow
            trapFocus
            width={300}
            opened={chatPopup}
            onChange={(opened) => store.setChatPopup(opened ? id : null)}
          >
            <Popover.Target>
              <Button
                size="compact-xs"
                variant="default"
                leftSection={<IconMessage size={14} />}
                onClick={() => store.setChatPopup(chatPopup ? null : id)}
                className={classes.tileButton}
                data-unread={session.chat.unread > 0 || undefined}
                data-testid="online-tile-chat"
              >
                Chat
              </Button>
            </Popover.Target>
            <Popover.Dropdown p={0}>
              <OnlineChat id={id} session={session} />
            </Popover.Dropdown>
          </Popover>
          {
            <Popover position="bottom-end" shadow="md" withArrow trapFocus width={320}>
              <Popover.Target>
                <Button
                  size="compact-xs"
                  color={talk.color}
                  variant={talk.variant}
                  leftSection={<IconMicrophone size={14} />}
                  data-testid="online-tile-talk"
                >
                  {talk.label}
                </Button>
              </Popover.Target>
              <Popover.Dropdown p={0}>
                <OnlineCall game={id} ended={session.ended !== null} />
              </Popover.Dropdown>
            </Popover>
          }
        </Group>
        {resignQuestion}
        {promotion}
        {leaveQuestion}
      </div>
    );
  };

  if (tile) return tileLayout();

  if (phoneHeader) {
    const invite = store.boards[id]?.chatConsent?.phase === "invited";
    return (
      <div
        data-testid="online-game"
        data-ply-count={game.moves.length}
        data-your-move={(yourTurn && !yourTimeUp) || undefined}
        style={{ height: "100%" }}
      >
        <PhoneBoard
          movesAbove
          game={game}
          ply={shown.ply}
          onSelect={(n) => view.showPly(n === game.moves.length ? null : n)}
          onFlip={() => setOrientation(opposite(orientation))}
          above={clockBar(opposite(orientation))}
          below={clockBar(orientation)}
          header={phoneHeader(<span>({timeControlName(session.setup.timeControl)})</span>)}
          status={
            <>
              {over && !card && (
                <Group gap="xs" justify="space-between">
                  {statusText}
                  <Button variant="subtle" size="compact-sm" onClick={() => setClosedCardFor(null)}>
                    Game result
                  </Button>
                </Group>
              )}
              {drawNotice}
              {notices}
            </>
          }
          actions={
            <>
              <button
                type="button"
                aria-label="Chat"
                disabled={!sharing && !invite}
                data-unread={invite || session.chat.unread > 0 || undefined}
                onClick={() => store.setChatPopup(id)}
              >
                <IconMessage />
              </button>
              {!session.ended && (
                <button
                  type="button"
                  aria-label="Voice call"
                  disabled={!sharing && !ringing}
                  aria-pressed={talk === TALK.live || talk === TALK.held}
                  data-unread={ringing || undefined}
                  onClick={() => setCalling(true)}
                >
                  <IconPhoneCall />
                </button>
              )}
              {gameMenu}
            </>
          }
        >
          <Board
            fen={shown.fen}
            orientation={orientation}
            turnColor={shownPos.turn}
            dests={canMove ? legalDests(pos) : NO_DESTS}
            lastMove={shown.lastMove}
            check={checkedColor(shownPos)}
            coordinates={coordinates}
            interactive={canMove}
            syncToken={session.boardSync}
            onMove={(from, to) => store.tryMove(id, from, to)}
            overlay={card}
          />
        </PhoneBoard>
        <PhoneDialog title="Voice call" opened={calling && !session.ended} onClose={() => setCalling(false)}>
          {!sharing ? (
            <LockedInvitation
              incoming={ringing ? "Incoming call" : null}
              decline={() => void useCallStore.getState().press("decline", id)}
              close={() => setCalling(false)}
            />
          ) : (
            <OnlineCall
              game={id}
              ended={session.ended !== null}
              back={<BackButton label="Close call controls" close={() => setCalling(false)} />}
            />
          )}
        </PhoneDialog>
        <PhoneDialog title="Game chat" opened={chatPopup} onClose={() => store.setChatPopup(null)}>
          {!sharing ? (
            <LockedInvitation
              incoming={invite ? "Chat invitation" : null}
              decline={() => void store.pressChat(id, "decline")}
              close={() => store.setChatPopup(null)}
            />
          ) : (
            <OnlineChat
              id={id}
              session={session}
              back={<BackButton label="Close chat" close={() => store.setChatPopup(null)} />}
            />
          )}
        </PhoneDialog>
        {resignQuestion}
        {promotion}
        {leaveQuestion}
      </div>
    );
  }

  return (
    <div className={playClasses.page} data-testid="online-game">
      <div className={playClasses.boardArea}>
        <div className={playClasses.boardFrame}>
          <Board
            fen={shown.fen}
            orientation={orientation}
            turnColor={shownPos.turn}
            dests={canMove ? legalDests(pos) : NO_DESTS}
            lastMove={shown.lastMove}
            check={checkedColor(shownPos)}
            coordinates={coordinates}
            interactive={canMove}
            syncToken={session.boardSync}
            onMove={(from, to) => store.tryMove(id, from, to)}
            above={clockBar(opposite(orientation))}
            below={clockBar(orientation)}
            overlay={card}
            footer={
              <div className={playClasses.controls}>
                <Group gap={6} wrap="nowrap" className={playClasses.steps}>
                  {stepButton("first", "First move", <IconChevronsLeft size={18} />)}
                  {stepButton("back", "Back", <IconChevronLeft size={18} />)}
                  {stepButton("forward", "Forward", <IconChevronRight size={18} />)}
                  {stepButton("last", "Last move", <IconChevronsRight size={18} />)}
                </Group>
              </div>
            }
          />
        </div>
      </div>

      <Paper className={playClasses.panel} withBorder radius={0} data-testid="play-panel">
        <Stack gap={0} h="100%">
          <Group justify="space-between" wrap="nowrap" className={playClasses.header}>
            <div className={classes.players} data-testid="players">
              <span className={playClasses.side}>
                <span className={playClasses.dot} data-color={you} role="img" aria-label={side(you)} />
                You
              </span>
              <span className={playClasses.vs}>vs</span>
              <span className={playClasses.side}>
                <span className={playClasses.dot} data-color={friend} role="img" aria-label={side(friend)} />
                Friend
              </span>
              <span className={playClasses.timeControl} data-testid="time-control">
                {timeControlName(session.setup.timeControl)}
              </span>
            </div>
            <GameMenu game={id} onFlip={() => setOrientation((o) => opposite(o))} />
          </Group>
          {header}

          <div className={playClasses.status} data-testid="game-status">
            {statusText}
            {!state.end && !session.ended && game.moves.length === 0 && (
              <Text size="xs" c="dimmed" mt={2}>
                The clocks start after White's first move.
              </Text>
            )}
            {!state.end && <ConnectionLine id={id} session={session} lastPly={game.moves.length - 1} />}
            {friendOffers && !state.end && (
              <div className={classes.question} data-testid="online-draw-offer">
                <Text size="sm" fw={600}>
                  {friendIn(friendName, true)} offers a draw.
                </Text>
                <Group gap={6} wrap="nowrap">
                  <Button
                    size="compact-sm"
                    onClick={() => store.answerDraw(id, true)}
                    data-testid="online-draw-accept"
                  >
                    Accept draw
                  </Button>
                  <Button
                    size="compact-sm"
                    variant="default"
                    onClick={() => store.answerDraw(id, false)}
                    data-testid="online-draw-decline"
                  >
                    Decline
                  </Button>
                </Group>
              </div>
            )}
            {youOffered && !state.end && (
              <Text size="sm" c="dimmed" mt={4} data-testid="online-your-offer">
                You offered a draw. It stands until {friendIn(friendName)} answers or moves.
              </Text>
            )}
            {!card && rematchLine && <div style={{ marginTop: 4 }}>{rematchLine}</div>}
            {session.flagCancelled && (
              <Alert
                mt="xs"
                py="xs"
                color="gray"
                variant="light"
                withCloseButton
                onClose={() => store.dismissFlagCancelled(id)}
                data-testid="online-flag-cancelled"
              >
                {friendsOf(friendName, true)} move had reached the server in time, so the game goes on.
              </Alert>
            )}
            {session.sendError && (
              <Alert mt="xs" py="xs" color="orange" variant="light">
                {session.sendError}
              </Alert>
            )}
            {state.end?.kind === "mismatch" && (
              <Alert mt="xs" py="xs" color="red" variant="light" data-testid="online-mismatch">
                <Stack gap="xs">
                  <Text size="sm" fw={600}>
                    {MISMATCH_TITLE}
                  </Text>
                  <Text size="sm">{mismatchReason(state.end, session.role)}</Text>
                  <Text size="xs" c="dimmed">
                    The two apps no longer play the same game, so neither result would be right. Copy the
                    diagnostics and send them with a report, please: this should never happen.
                  </Text>
                  <CopyDiagnostics game={id} />
                </Stack>
              </Alert>
            )}
            {session.ended && (
              <Alert mt="xs" py="xs" color="yellow" variant="light" data-testid="online-ended">
                <Stack gap="xs">
                  <Text size="sm">{endMessage(session.ended, !final, friendName)}</Text>
                  {session.ended.kind !== "left" && session.ended.kind !== "friendLeft" && (
                    <CopyDiagnostics game={id} />
                  )}
                </Stack>
              </Alert>
            )}
          </div>

          <MoveList game={game} shownPly={shown.ply - 1} onSelect={(i) => view.showPly(i + 1)} />

          <OnlineChat id={id} session={session} />

          {/* Talk goes under the chat (owner, 2026-12-12), above the game's buttons. */}
          <OnlineCall game={id} ended={session.ended !== null} />

          <Group gap="xs" p="sm" justify="space-between" className={playClasses.actions}>
            <Group gap="xs" wrap="nowrap">
              {!state.end && !session.ended && (
                <>
                  <Button
                    size="xs"
                    variant="default"
                    disabled={youOffered || state.drawBlocked[session.role]}
                    onClick={() => store.offerDraw(id)}
                    data-testid="online-offer-draw"
                  >
                    {friendOffers ? "Accept draw" : "Offer draw"}
                  </Button>
                  {canAbort(state) ? (
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<IconX size={14} />}
                      onClick={() => store.abort(id)}
                      data-testid="online-abort"
                    >
                      Abort
                    </Button>
                  ) : (
                    <Menu position="top-start" shadow="md" withArrow>
                      <Menu.Target>
                        <Button
                          size="xs"
                          variant="default"
                          leftSection={<IconFlag size={14} />}
                          data-testid="online-resign"
                        >
                          Resign
                        </Button>
                      </Menu.Target>
                      <Menu.Dropdown>
                        <Menu.Label>Resign this game?</Menu.Label>
                        <Menu.Item
                          color="red"
                          onClick={() => store.resign(id)}
                          data-testid="online-resign-confirm"
                        >
                          Resign
                        </Menu.Item>
                      </Menu.Dropdown>
                    </Menu>
                  )}
                </>
              )}
              {canRematch && !card && (
                <Button size="xs" onClick={() => store.offerRematch(id)} data-testid="online-rematch">
                  {rematch.offer ? "Accept rematch" : "Rematch"}
                </Button>
              )}
            </Group>
            <Button
              size="xs"
              variant="default"
              leftSection={<IconDoorExit size={14} />}
              onClick={() => store.askLeave(id)}
              data-testid="online-leave"
            >
              Leave
            </Button>
          </Group>
        </Stack>
      </Paper>

      {promotion}
      {leaveQuestion}
    </div>
  );
}

function LockedInvitation({
  incoming,
  decline,
  close,
}: {
  incoming: string | null;
  decline: () => void;
  close: () => void;
}) {
  return (
    <Stack p="md" gap="xs">
      {incoming && <Text fw={600}>{incoming}</Text>}
      <Text size="sm">{lockedMessage}</Text>
      <Group justify="flex-end">
        <Button data-back variant="subtle" color="gray" onClick={close}>
          Close
        </Button>
        {incoming && (
          <Button
            variant="light"
            color="red"
            onClick={() => {
              decline();
              close();
            }}
          >
            Decline
          </Button>
        )}
      </Group>
    </Stack>
  );
}
function PhoneDialog({
  title,
  opened,
  onClose,
  children,
}: {
  title: string;
  opened: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Modal.Root
      centered
      size={352}
      classNames={{ content: classes.phoneDialog }}
      opened={opened}
      onClose={onClose}
    >
      <Modal.Overlay />
      <Modal.Content aria-label={title}>
        <Modal.Body p={0}>{children}</Modal.Body>
      </Modal.Content>
    </Modal.Root>
  );
}

function BackButton({ label, close }: { label: string; close: () => void }) {
  return (
    <ActionIcon data-back aria-label={label} onClick={close} variant="subtle" color="gray" size={48}>
      <IconArrowLeft size={18} />
    </ActionIcon>
  );
}
