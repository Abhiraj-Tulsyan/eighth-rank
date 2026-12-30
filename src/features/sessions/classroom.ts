import { canCommunicate } from "@/lib/family";
/** A session lives across page changes and ends when we leave or lose the connection. */

import { notifications } from "@mantine/notifications";
import { Channel } from "@tauri-apps/api/core";
import { create } from "zustand";
import { useRoundEditor } from "@/features/customPuzzles/customPuzzlesStore";
import { playableLine } from "@/features/game/boardView";
import {
  currentFen,
  INITIAL_FEN,
  newGame,
  playUci,
  positionFromFen,
  type SquareName,
} from "@/features/game/game";
import { placementFen, placementFromFen } from "@/features/learn/vision/positionMemory";
import { errorOf } from "@/features/online/backend";
import { boardOfFen } from "@/features/online/board";
import { CHAT_GAP_MS, CHAT_KEEP, chatToSend } from "@/features/online/chat";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { playSound } from "@/features/sound/player";
import {
  type ClassroomEvent_Serialize,
  type ClassroomUpdate_Deserialize,
  commands,
  type Participant_Serialize,
  type SessionPosition,
} from "@/lib/bindings";
import { onTestReset } from "@/lib/resettable";
import { ROOM_LIFE_MS } from "../../../workers/online-relay/src/protocol";
import { MAX_ANNOTATIONS, pack, unpack } from "./annotations";
import type { FreeBoard } from "./freeBoard";
import { createPuzzleRoom, GOALS } from "./puzzleRoom";
import { assignedColours, switchTab, useSessionStore } from "./sessionStore";

type Thread = "group" | number;
interface Session {
  mobile: boolean;
  phase: "idle" | "opening" | "live";
  code: string | null;
  me: number | null;
  people: Participant_Serialize[];
  error: string | null;
  /** The error is that this copy of 8th Rank is too old. */
  outdated: boolean;
  showCode: boolean;
  expiresAt: number | null;
  muted: boolean;
  thread: Thread | null;
  unread: Thread[];
  /** `name` as the writer typed it: SessionChat numbers equal names, as the list of students does. */
  lines: Record<string, { key: number; from: number; name: string | null; mine: boolean; text: string }[]>;
  lastChat: number;
}
const initial: Session = {
  mobile: false,
  phase: "idle",
  code: null,
  me: null,
  people: [],
  error: null,
  outdated: false,
  showCode: false,
  expiresAt: null,
  muted: false,
  thread: null,
  unread: [],
  lines: {},
  lastChat: -Infinity,
};
export const useClassroom = create<Session>()(() => initial);

/**
 * Keep identical student names distinguishable when results reorder the roster: "Ravi (1)" and
 * "Ravi (2)", and "Ravi (1) (3)" for a student who typed the first one's name on screen.
 */
export function sessionStudentName(people: Session["people"], id: number) {
  const typed = (of: number) => people.find((p) => p.id === of)?.name ?? `Student ${of}`;
  const name = typed(id);
  return people.some(
    (p) => p.id !== 0 && p.id !== id && [typed(p.id), `${typed(p.id)} (${p.id})`].includes(name),
  )
    ? `${name} (${id})`
    : name;
}

/** The session owns the name and must not be interrupted by an install, even while connecting. */
export function useSessionInProgress() {
  return useClassroom((s) => s.phase !== "idle");
}

let generation = 0;
// Serialize commands, including a leave during the version check of a pending open.
let pending = Promise.resolve();
function enqueue(id: number, run: () => Promise<unknown>) {
  pending = pending
    .then(async () => {
      await run();
    })
    .catch((e) => {
      const { kind, message } = errorOf(e);
      if (generation === id) leaveSession(message, kind === "update");
    });
}

function sendUpdate(update: ClassroomUpdate_Deserialize) {
  const id = generation;
  enqueue(id, async () => {
    if (generation === id) await commands.classroomUpdate(id, update);
  });
}

export const usePuzzleRoom = createPuzzleRoom({
  send: (to, notice) => sendUpdate({ puzzle: { to, notice } }),
  attempt: (attempt) => sendUpdate({ attempt }),
});

export function openChat(thread: Thread | null) {
  if (thread !== null && !canCommunicate()) return;
  const { me, people, unread } = useClassroom.getState();
  if (
    typeof thread === "number" &&
    (thread === me || (me !== 0 && thread !== 0) || !people.some((p) => p.id === thread))
  )
    return;
  useClassroom.setState({ thread, unread: unread.filter((t) => t !== thread) });
}

export function muteGroup(mute: boolean) {
  if (useClassroom.getState().me === 0) sendUpdate({ mute });
}

export function sendChat(draft: string) {
  if (!canCommunicate()) return false;
  const { thread, phase, me, muted, lastChat } = useClassroom.getState();
  const text = chatToSend(draft);
  const now = performance.now();
  if (
    !text ||
    thread === null ||
    phase !== "live" ||
    (thread === "group" && me !== 0 && muted) ||
    now - lastChat < CHAT_GAP_MS
  )
    return false;
  useClassroom.setState({ lastChat: now });
  sendUpdate({ chat: { to: thread === "group" ? null : thread, text } });
  return true;
}

function snapshot(tab = useSessionStore.getState().tab): SessionPosition {
  const state = useSessionStore.getState();
  const { board, proper, shareEval, shareMarks, control } = state;
  const { orientation } = state.tab === tab ? state : state.inactive;
  const legal = tab === "proper";
  const fen = legal ? currentFen(proper.game) : placementFen(board.placement);
  return {
    fen,
    fingerprint: boardOfFen(fen),
    last: (legal ? proper.game.moves.at(-1)?.uci : board.lastMove?.join("")) ?? "",
    line: legal ? proper.current : "",
    flipped: orientation === "black",
    proper: legal,
    control: legal && (control.white || control.black) ? control : null,
    fivefold: legal && proper.outcome?.kind === "fivefoldRepetition",
    bar: legal && shareEval,
    score: legal && shareEval ? proper.score : null,
    quality: legal && shareMarks ? proper.quality : null,
  };
}

function follow(position: SessionPosition, annotations: number[], previous: boolean) {
  const { fen, fingerprint, last, flipped, proper, line } = position;
  try {
    if (annotations.length > MAX_ANNOTATIONS || fingerprint !== boardOfFen(fen)) return false;
    if (
      (!proper && (line || position.bar || position.quality || position.control)) ||
      (!position.bar && position.score) ||
      (!last && position.quality)
    )
      return false;
    const state = useSessionStore.getState();
    let board: FreeBoard | undefined;
    let studentMoves = state.studentMoves;
    if (proper) {
      // A transposition can have the same FEN and last move but a different
      // path. Never infer history from the board or a pending student move.
      const old = state.studentProper;
      if (!old || old.line !== line || old.fen !== fen || old.last !== last) {
        const moves = line ? line.split(" ") : [];
        if ((moves.at(-1) ?? "") !== last) return false;
        const played = playableLine(INITIAL_FEN, moves);
        if (played.moves.length !== moves.length || played.fen !== fen) return false;
        studentMoves = played.sans;
      }
    } else {
      const placement = placementFromFen(fen);
      if (position.fivefold || placementFen(placement) !== fen || !/^(?:[a-h][1-8]){0,2}$/.test(last))
        return false;
      board = { placement, lastMove: last.match(/../g) as SquareName[] | null };
    }
    const teacherTab = proper ? "proper" : "free";
    // Stay on a student's chosen board while the other one updates. Once
    // both people are on the same tab, future switches follow the teacher.
    const following = !state.teacherTab || state.tab === state.teacherTab || state.tab === teacherTab;
    const view = {
      shapes: annotations.map(unpack),
      orientation: flipped ? ("black" as const) : ("white" as const),
      annotationOverflow: false,
    };
    // A late join or a student move in the background updates just that
    // board. Only a live view can change which tab the teacher is showing.
    const background = previous || usePuzzleRoom.getState().teacherVisible;
    const display = background ? state.tab === teacherTab : following;
    // A flip, drawing or settled evaluation may arrive before the reply.
    // A new turn supersedes the preview, even on an identical position.
    const sameTurn =
      position.control &&
      position.control.revision === state.studentProper?.control?.revision &&
      position.fingerprint === state.studentProper.fingerprint;
    useSessionStore.setState({
      ...(!previous && { teacherTab }),
      ...(board
        ? { board }
        : { studentProper: position, studentMoves, pendingMove: sameTurn ? state.pendingMove : null }),
      ...(display ? { ...switchTab(state, teacherTab), ...view } : { inactive: view }),
    });
    return true;
  } catch {
    return false;
  }
}

/** Students send just the proposed move. Only a teacher snapshot advances the board. */
export function proposeMove(uci: string, position: SessionPosition): boolean {
  const { me } = useClassroom.getState();
  const { control, fingerprint, fen } = position;
  const { studentProper: latest, pendingMove } = useSessionStore.getState();
  if (
    !me ||
    pendingMove ||
    !control ||
    control[positionFromFen(fen).turn] !== me ||
    latest?.control?.revision !== control.revision ||
    latest.fingerprint !== fingerprint
  )
    return false;
  const move = playUci(newGame(fen), uci, "fide")?.moves[0];
  if (!move) return false;
  useSessionStore.setState({ pendingMove: move });
  const id = generation;
  const propose = { uci, fingerprint, revision: control.revision };
  enqueue(id, async () => {
    if (generation === id) await commands.classroomUpdate(id, { propose });
  });
  return true;
}

type Topic = "Proper mode" | "Puzzles" | "Session chat";
const notices = new Map<Topic, string>();
function clearNotice(topic: Topic) {
  const id = notices.get(topic);
  if (id) notifications.hide(id);
  notices.delete(topic);
}

function notifySession(title: Topic, message: string, color = "teal") {
  clearNotice(title);
  const { mobile, thread } = useClassroom.getState();
  // On a phone over the bar at the bottom, which can still be pressed: at the top it hid the board.
  // The chat fills the phone's screen and has its message box at the bottom: there it comes at the top.
  const top = mobile && thread !== null;
  const id = notifications.show({
    position: top ? "top-center" : "bottom-right",
    title,
    message,
    color,
    autoClose: 3000,
    withCloseButton: false,
    style: {
      width: top ? "100%" : mobile ? 280 : 300,
      marginBottom: top ? 0 : mobile ? "env(safe-area-inset-bottom)" : 64,
      marginInline: top ? "auto" : "auto 0",
      pointerEvents: "none",
    },
  });
  notices.set(title, id);
  const { soundEnabled, soundVolume } = useSettingsStore.getState().settings;
  if (soundEnabled) void playSound("chime", soundVolume);
}

// Compare accepted changes only. A stale packet, duplicate answer, tab
// change or another step of the same solution must not ring again.
function announcePuzzle(
  before: ReturnType<typeof usePuzzleRoom.getState>,
  notice: Extract<ClassroomEvent_Serialize, { type: "puzzle" }>["notice"],
) {
  const after = usePuzzleRoom.getState();
  if (after === before) return;
  if (["recap", "drawings", "scoreName", "scorePart"].includes(notice.data.kind)) return;
  if (notice.data.kind === "solution") {
    if (notice.data.notify)
      notifySession(
        "Puzzles",
        notice.round === after.round && after.phase === "ended"
          ? "The teacher revealed the solution."
          : `Puzzle ${notice.round} solution revealed.`,
      );
    return;
  }
  if (notice.data.kind === "results") {
    // Keep the student's current conversation, replay or live puzzle in front.
    if (
      after.visible &&
      notice.round === after.round &&
      after.phase === "ended" &&
      after.activeResults === null &&
      useClassroom.getState().thread === null
    )
      usePuzzleRoom.setState({ activeResults: notice.round });
    notifySession(
      "Puzzles",
      notice.round === after.round && after.phase === "ended"
        ? "Results published."
        : `Puzzle ${notice.round} results published.`,
    );
    return;
  }
  if (!after.local) return clearNotice("Puzzles");
  const hints = "Hints are available below your board.";
  if (after.round !== before.round) {
    if (after.phase === "playing") {
      const goal = GOALS[after.goal] ?? GOALS[0];
      notifySession("Puzzles", `New puzzle. ${goal}.${after.local.allowed ? ` ${hints}` : ""}`);
    }
  } else if (before.phase === "playing" && after.phase === "ended") {
    notifySession("Puzzles", "Round complete.");
  } else if (before.local?.feedback !== "solved" && after.local.feedback === "solved") {
    notifySession("Puzzles", "Puzzle solved!");
  } else if (before.local?.allowed !== after.local.allowed) {
    notifySession("Puzzles", after.local.allowed ? hints : "Hints are off.");
  }
}

export function openSession(code: string | null, mobile = false) {
  if (useClassroom.getState().phase !== "idle") return;
  const id = ++generation;
  useClassroom.setState({ ...initial, mobile, phase: "opening" });
  useSessionStore.getState().start();
  const position = snapshot();
  enqueue(id, async () => {
    if (id !== generation) return;
    let lastColours: string | null = null;
    const events = new Channel<ClassroomEvent_Serialize>((event) => {
      if (id !== generation) return;
      if (event.type === "ended") return leaveSession(event.message);
      if (event.type === "muted") {
        const { me, muted } = useClassroom.getState();
        if (me !== 0 && muted !== event.muted && canCommunicate())
          notifySession("Session chat", event.muted ? "Group chat muted." : "Group chat open.");
        useClassroom.setState({ muted: event.muted });
        return;
      }
      if (event.type === "chatFailed") {
        notifySession("Session chat", event.message, "orange");
        return;
      }
      if (event.type === "chat") {
        const { me, people, lines, thread: open, unread } = useClassroom.getState();
        const { from, to, text } = event.line;
        const writer = people.find((p) => p.id === from);
        if (
          me === null ||
          !writer ||
          (to !== null && ((from !== me && to !== me) || (from !== 0 && to !== 0)))
        )
          return;
        if (!canCommunicate()) {
          if (from !== me) notifySession("Session chat", "New message. Chat is off in Parent controls.");
          return;
        }
        const mine = from === me;
        const thread: Thread = to === null ? "group" : mine ? to : from;
        const incoming = !mine && open !== thread;
        const conversation = lines[thread] ?? [];
        useClassroom.setState({
          lines: {
            ...lines,
            [thread]: [
              ...conversation,
              { key: (conversation.at(-1)?.key ?? 0) + 1, from, name: writer.name, mine, text },
            ].slice(-CHAT_KEEP),
          },
          unread: incoming && !unread.includes(thread) ? [...unread, thread] : unread,
        });
        // A screen shared with the class must never show private message text.
        if (incoming)
          notifySession(
            "Session chat",
            thread === "group"
              ? "New group message."
              : `Private message from ${from === 0 ? "Teacher" : sessionStudentName(people, from)}.`,
          );
        return;
      }
      if (event.type === "created") {
        useClassroom.setState({
          code: event.code,
          showCode: true,
          expiresAt: performance.now() + ROOM_LIFE_MS,
        });
        return;
      }
      if (event.type === "attempt") {
        if (useClassroom.getState().me === 0) usePuzzleRoom.getState().handle(event.id, event.attempt);
        return;
      }
      if (event.type === "puzzle") {
        if (useClassroom.getState().me) {
          const { tab, teacherTab, setTab } = useSessionStore.getState();
          const before = usePuzzleRoom.getState();
          before.receive(event.notice, tab === teacherTab);
          announcePuzzle(before, event.notice);
          // The teacher may return to exactly the same board. In that case
          // no new board snapshot will arrive to restore its selection.
          if (teacherTab && before.visible && before.teacherVisible && !usePuzzleRoom.getState().visible)
            setTab(teacherTab);
        }
        return;
      }
      if (event.type === "proposed") {
        const { me, people } = useClassroom.getState();
        if (me === 0 && people.some((p) => p.id === event.id))
          useSessionStore.getState().studentMove(event.id, event.proposal);
        return;
      }
      // A roster update may cross a newer local edit. Only students apply snapshots.
      if (
        (event.type === "previous" || event.me !== 0) &&
        !follow(event.position, event.annotations, event.type === "previous")
      )
        return leaveSession("The board check failed. Join the session again.");
      // Notify once per assignment, including while the student looks at
      // the other tab. Moves and engine snapshots carry the same colours.
      const me = event.type === "previous" ? useClassroom.getState().me : event.me;
      const colours = assignedColours(me, useSessionStore.getState().studentProper?.control);
      if (colours !== lastColours) {
        lastColours = colours;
        notifySession(
          "Proper mode",
          colours ? `You can now play ${colours}.` : "You now have view-only access.",
          colours ? "teal" : "gray",
        );
      }
      if (event.type === "previous") return;
      const { thread, people } = useClassroom.getState();
      if (people.some((p) => !event.people.some((next) => p.id === next.id))) {
        const present = (t: Thread) => t === "group" || event.people.some((p) => p.id === t);
        useClassroom.setState((s) => ({
          thread: thread !== null && present(thread) ? thread : null,
          lines: Object.fromEntries(
            Object.entries(s.lines).filter(([id]) => id === "group" || present(Number(id))),
          ),
          unread: s.unread.filter(present),
        }));
      }
      useClassroom.setState({ phase: "live", people: event.people, me: event.me });
      usePuzzleRoom.getState().roster(event.people, event.me === 0);
      if (event.me === 0) {
        const { control, assign } = useSessionStore.getState();
        for (const side of ["white", "black"] as const) {
          if (control[side] && !event.people.some((p) => p.id === control[side])) assign(side, 0);
        }
      }
    });
    await commands.classroomOpen({ id, code, position }, events);
  });
}

export function leaveSession(error: string | null = null, outdated = false) {
  resetPuzzles();
  const id = generation++;
  useClassroom.setState({ ...initial, error, outdated });
  useSessionStore.getState().end();
  enqueue(id, () => commands.classroomLeave(id));
}

useSessionStore.subscribe((state, before) => {
  if (useClassroom.getState().me !== 0 || !state.started) return;
  const id = generation;
  // Only shared, settled feedback can republish a board. Private engine
  // lines never enter a session message.
  const properChanged =
    state.control !== before.control ||
    state.proper.current !== before.proper.current ||
    state.shareEval !== before.shareEval ||
    (state.shareEval && state.proper.score !== before.proper.score) ||
    (state.shareMarks ? state.proper.quality : null) !== (before.shareMarks ? before.proper.quality : null);
  if (properChanged && state.tab === "free" && before.tab === "free") {
    const background = snapshot("proper");
    enqueue(id, async () => {
      if (generation === id) await commands.classroomUpdate(id, { background });
    });
    return;
  }
  const boardChanged =
    state.board !== before.board ||
    properChanged ||
    state.orientation !== before.orientation ||
    state.tab !== before.tab;
  if (!boardChanged && (state.annotationOverflow || state.shapes === before.shapes)) return;
  const board = boardChanged ? snapshot() : null;
  // A changed position clears drawings automatically. A reset at the root
  // or a transposition may clear them without changing the position.
  const clearSamePosition =
    state.tab === before.tab &&
    state.shapes.length === 0 &&
    before.shapes.length > 0 &&
    board?.fen === currentFen(before.proper.game);
  const restore = state.tab !== before.tab && state.shapes.length > 0;
  const annotations = !boardChanged || restore || clearSamePosition ? state.shapes.map(pack) : null;
  enqueue(id, async () => {
    if (generation === id && board) await commands.classroomUpdate(id, { board });
    if (generation === id && annotations) await commands.classroomUpdate(id, { annotations });
  });
});

function resetPuzzles() {
  clearNotice("Session chat");
  clearNotice("Puzzles");
  clearNotice("Proper mode");
  usePuzzleRoom.getState().reset();
  useRoundEditor.getState().close();
}

onTestReset(() => {
  resetPuzzles();
  generation++;
  pending = Promise.resolve();
  useClassroom.setState(initial);
});
