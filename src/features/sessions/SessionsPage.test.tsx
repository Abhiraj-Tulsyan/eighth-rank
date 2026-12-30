import { notificationsStore } from "@mantine/notifications";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { makeSquare } from "chessops/util";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import type { EngineTransport, TransportHandlers } from "@/engine/transport";
import { STOP_GRACE_MS, startAnalysis, TIME_LIMIT_MS, useAnalysisStore } from "@/features/analysis/analysis";
import { JUDGE_DEPTH, moveKey, positionKey } from "@/features/analysis/moveQuality";
import { boardOfFen } from "@/features/online/board";
import { PlayerNameSetting } from "@/features/settings/PlayerNameSetting";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import {
  type ClassroomEvent_Serialize,
  type MockCommandHandlers,
  mockCommands,
  type PuzzleData_Serialize as PuzzleData,
  type SessionPosition,
  type SessionPosition_Serialize,
} from "@/lib/bindings";
import { unanswered, useFamily } from "@/lib/family";
import { BACK_RANK_FEN, madePuzzle, SCHOLAR_FEN } from "@/test/madePuzzleFixtures";
import { renderWithMantine } from "@/test/render";
import { leaveSession, openSession, proposeMove, useClassroom, usePuzzleRoom } from "./classroom";
import { ProperInfo } from "./ProperBoard";
import { SessionsPage } from "./SessionsPage";
import { useSessionStore } from "./sessionStore";

const code = "7KQ2-M9XA-3FD8";
const empty = "8/8/8/8/8/8/8/8";
const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
const people = [
  { id: 0, name: "Asha" },
  { id: 1, name: null },
  { id: 2, name: "Meera" },
];
const position = (fen: string): SessionPosition_Serialize => ({
  fen,
  fingerprint: boardOfFen(fen),
  last: "",
  line: "",
  flipped: false,
  proper: false,
  fivefold: false,
  bar: false,
  score: null,
  quality: null,
  control: null,
});
function backend(extra: Partial<MockCommandHandlers> = {}) {
  const updates: SessionPosition[] = [];
  const sent: unknown[] = [];
  const closed: number[] = [];
  const opened: (string | null)[] = [];
  const channels: ((event: ClassroomEvent_Serialize) => void)[] = [];
  mockCommands({
    ...extra,
    classroomOpen: ({ start, onEvent }) => {
      channels.push(onEvent.onmessage);
      opened.push(start.code ?? null);
      if (!start.code) onEvent.onmessage({ type: "created", code });
      onEvent.onmessage({
        type: "view",
        annotations: [],
        me: start.code ? 2 : 0,
        people,
        position: { score: null, quality: null, control: null, ...start.position },
      });
      return null;
    },
    classroomUpdate: ({ update }) => {
      sent.push(update);
      if (update.board) updates.push(update.board);
      return null;
    },
    classroomLeave: ({ id }) => {
      closed.push(id);
      return null;
    },
  });
  return { updates, closed, opened, channels, sent };
}
async function teacher(extra: Partial<MockCommandHandlers> = {}) {
  const api = backend(extra);
  renderWithMantine(<SessionsPage />);
  fireEvent.click(screen.getByTestId("session-start"));
  expect(await screen.findByTestId("session-code-text")).toHaveTextContent(code);
  fireEvent.click(screen.getByTestId("session-done"));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  return api;
}
describe("Sessions", () => {
  it("keeps a restricted student's boards active and announces incoming messages without exposing chat", async () => {
    useFamily.setState({ ...unanswered, age: "child", safety: true }, true);
    useSettingsStore.setState((s) => ({ settings: { ...s.settings, playerName: "Mira" } }));
    const { channels } = backend();
    renderWithMantine(<SessionsPage studentOnly />);
    expect(screen.getByText(/Chat and Talk are off/)).toHaveTextContent(
      "Everyone in the session will see you as Mira",
    );
    fireEvent.change(screen.getByTestId("session-code-input"), { target: { value: code } });
    fireEvent.click(screen.getByTestId("session-join"));
    await screen.findByTestId("session-follow");
    expect(screen.getByTestId("chat-open-group")).toBeDisabled();
    for (const muted of [true, false]) act(() => channels[0]?.({ type: "muted", muted }));
    expect(
      notificationsStore.getState().notifications.some((n) => String(n.message).includes("Group chat")),
    ).toBe(false);
    for (const to of [null, 2])
      act(() => channels[0]?.({ type: "chat", line: { from: 0, to, text: "Private text" } }));
    expect(useClassroom.getState().lines).toEqual({});
    expect(
      notificationsStore.getState().notifications.some((n) => String(n.message).includes("Chat is off")),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Participants" }));
    expect(await screen.findByTestId("chat-open-0")).toBeDisabled();
    expect(screen.queryByText("Private text")).toBeNull();
  });
  it("opens the Android roster on demand and keeps private chat reachable", async () => {
    const { channels } = backend();
    renderWithMantine(<SessionsPage studentOnly />);
    fireEvent.change(screen.getByTestId("session-code-input"), { target: { value: code } });
    fireEvent.click(screen.getByTestId("session-join"));
    await screen.findByTestId("session-follow");
    expect(screen.queryByTestId("session-people")).toBeNull();
    act(() => channels[0]?.({ type: "chat", line: { from: 0, to: 2, text: "Ready?" } }));
    const roster = screen.getByRole("button", { name: "Participants" });
    expect(roster).toHaveAttribute("data-unread", "true");
    expect(notificationsStore.getState().notifications[0]?.position).toBe("bottom-right");
    fireEvent.click(roster);
    expect(await screen.findByTestId("session-people")).toHaveTextContent("Asha");
    fireEvent.click(screen.getByTestId("chat-open-0"));
    expect(await screen.findByRole("log")).toHaveTextContent("Ready?");
    await waitFor(() => expect(screen.queryByTestId("session-people")).toBeNull());
    expect(roster).not.toHaveAttribute("data-unread");
  });
  it("labels a student once in group chat, even when their name looks like a seat number", async () => {
    const { channels } = await teacher();
    fireEvent.click(screen.getByTestId("chat-open-group"));
    const log = await screen.findByRole("log");
    act(() => {
      channels[0]?.({
        type: "view",
        me: 0,
        people: [
          { id: 0, name: "Asha" },
          { id: 1, name: "student_1" },
        ],
        position: position(start),
        annotations: [],
      });
      channels[0]?.({ type: "chat", line: { from: 1, to: null, text: "Hello" } });
    });
    expect(log).toHaveTextContent(/^student_1Hello$/);
  });
  it("distinguishes retained group messages from different students who reused a name", async () => {
    const { channels } = await teacher();
    fireEvent.click(screen.getByTestId("chat-open-group"));
    const log = await screen.findByRole("log");
    act(() => {
      for (const id of [1, 2]) {
        channels[0]?.({
          type: "view",
          me: 0,
          people: [
            { id: 0, name: "Asha" },
            { id, name: "Ravi" },
          ],
          position: position(start),
          annotations: [],
        });
        channels[0]?.({ type: "chat", line: { from: id, to: null, text: "Hello" } });
      }
    });
    expect(log).toHaveTextContent(/^Ravi \(1\)HelloRavi \(2\)Hello$/);
  });
  it("group chat names its writers as the list of students does, and keeps the name of one who left", async () => {
    const { channels } = await teacher();
    fireEvent.click(screen.getByTestId("chat-open-group"));
    const log = await screen.findByRole("log");
    // The first student typed a name that looks like the number 8th Rank adds.
    const typed = ["Asha", "Ravi (2)", "Ravi", "Ravi"];
    const here = (...ids: number[]) =>
      act(() => {
        const people = ids.map((id) => ({ id, name: typed[id] ?? null }));
        channels[0]?.({ type: "view", position: position(start), people, me: 0, annotations: [] });
      });
    const says = (from: number, text: string) =>
      act(() => channels[0]?.({ type: "chat", line: { from, to: null, text } }));
    const writers = () =>
      within(log)
        .getAllByText(/^Ravi/)
        .map((el) => el.textContent);
    here(0, 1);
    says(1, "Hello");
    expect(writers()).toEqual(["Ravi (2)"]);
    here(0, 1, 2, 3);
    says(2, "Hi");
    const listed = screen.getAllByTestId("session-person").map((row) => row.textContent);
    expect(listed.slice(1)).toEqual(["Ravi (2) (1)", "Ravi (2)", "Ravi (3)"]);
    expect(writers()).toEqual(["Ravi (2) (1)", "Ravi (2)"]);
    here(0, 2, 3);
    expect(writers()).toEqual(["Ravi (2) (1)", "Ravi (2)"]);
  });
  it("shows the teacher the remaining time only in the last hour of a session", async () => {
    await teacher();
    expect(screen.queryByTestId("session-remaining")).toBeNull();
    act(() => useClassroom.setState({ expiresAt: performance.now() + 30 * 60_000 }));
    expect(await screen.findByTestId("session-remaining")).toHaveTextContent("30:00 left");
    act(() => leaveSession());
    expect(useClassroom.getState().expiresAt).toBeNull();
  });
  it("keeps class messages separate from a private chat, including while muted and after a seat leaves", async () => {
    const { channels, sent } = await teacher();
    const receive = (event: ClassroomEvent_Serialize) => act(() => channels[0]?.(event));
    const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
    receive({ type: "chat", line: { from: 2, to: 0, text: "My private question" } });
    expect(screen.getByTestId("chat-open-2")).toHaveAttribute("data-unread", "true");
    expect(JSON.stringify(notificationsStore.getState().notifications)).not.toContain("My private question");
    click("chat-open-group");
    expect(await screen.findByRole("log")).not.toHaveTextContent("My private question");
    fireEvent.click(screen.getByLabelText("Mute group chat"));
    await waitFor(() => expect(sent).toEqual([{ mute: true }]));
    receive({ type: "muted", muted: true });
    expect(screen.getByTestId("session-chat-input")).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    await waitFor(() => expect(screen.queryByRole("log")).toBeNull());
    click("chat-open-2");
    expect(await screen.findByRole("log")).toHaveTextContent("My private question");
    fireEvent.change(screen.getByTestId("session-chat-input"), { target: { value: "  Private reply  " } });
    click("session-chat-send");
    await waitFor(() => expect(sent.at(-1)).toEqual({ chat: { to: 2, text: "Private reply" } }));
    receive({ type: "view", me: 0, people: people.slice(0, 2), position: position(start), annotations: [] });
    expect(useClassroom.getState().thread).toBeNull();
    expect(useClassroom.getState().lines).toEqual({});
    act(() => leaveSession());
    expect(useClassroom.getState().muted).toBe(false);
  });
  it("lets a muted student write only to the teacher and ignores private messages for other seats", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const receive = (event: ClassroomEvent_Serialize) => act(() => channels[0]?.(event));
    receive({ type: "muted", muted: true });
    receive({ type: "chat", line: { from: 0, to: 1, text: "Not for this student" } });
    expect(useClassroom.getState().lines).toEqual({});
    expect(screen.queryByTestId("chat-open-1")).toBeNull();
    fireEvent.click(screen.getByTestId("chat-open-group"));
    expect(await screen.findByTestId("session-chat-input")).toBeDisabled();
    expect(screen.queryByLabelText("Mute group chat")).toBeNull();
    receive({ type: "chat", line: { from: 0, to: null, text: "Welcome" } });
    expect(screen.getByRole("log")).toHaveTextContent("Welcome");
    fireEvent.click(screen.getByRole("button", { name: "Close chat" }));
    await waitFor(() => expect(screen.queryByRole("log")).toBeNull());
    fireEvent.click(screen.getByTestId("chat-open-0"));
    const input = await screen.findByTestId("session-chat-input");
    expect(input).toBeEnabled();
    fireEvent.change(input, { target: { value: "🙂".repeat(60) } });
    fireEvent.click(screen.getByTestId("session-chat-send"));
    await waitFor(() => expect(sent).toEqual([{ chat: { to: 0, text: "🙂".repeat(50) } }]));
    act(() => leaveSession());
    receive({ type: "chat", line: { from: 0, to: null, text: "Late" } });
    expect(useClassroom.getState().lines).toEqual({});
  });
  it("keeps unread questions separate from a full group log and identifies a student named Teacher", async () => {
    const { channels } = await teacher();
    fireEvent.click(screen.getByTestId("chat-open-group"));
    await screen.findByRole("log");
    act(() => {
      const receive = channels[0];
      receive?.({
        type: "view",
        me: 0,
        people: [...people, { id: 3, name: "Teacher" }],
        position: position(start),
        annotations: [],
      });
      receive?.({ type: "chat", line: { from: 3, to: 0, text: "Unanswered question" } });
      for (let i = 0; i < 201; i++)
        receive?.({ type: "chat", line: { from: 3, to: null, text: `Group post ${i}` } });
    });
    expect(screen.getByRole("log")).toHaveTextContent("Student 3TeacherGroup post 200");
    expect(screen.getByRole("log")).not.toHaveTextContent("Unanswered question");
    expect(useClassroom.getState().lines.group).toHaveLength(200);
    expect(useClassroom.getState().lines[3]?.[0]?.text).toBe("Unanswered question");
    expect(screen.getByTestId("chat-open-3")).toHaveAttribute("data-unread", "true");
  });
  it("opens a private puzzle tab in the session without touching the live boards", async () => {
    const { sent } = await teacher();
    fireEvent.click(screen.getByRole("radio", { name: "Puzzles" }));
    expect(screen.getByRole("button", { name: "Create puzzle" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Made by you" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Create puzzle" }));
    expect(screen.getByTestId("editor-step")).toBeVisible();
    expect(screen.queryByRole("button", { name: "From the Analysis board" })).toBeNull();
    fireEvent.change(screen.getByLabelText("FEN"), { target: { value: BACK_RANK_FEN } });
    fireEvent.click(screen.getByRole("button", { name: "Load" }));
    expect(screen.getByTestId("editor-fen")).toHaveTextContent(BACK_RANK_FEN);
    expect(sent).toEqual([]);
    act(() => leaveSession());
    expect(screen.getByTestId("session-start")).toBeVisible();
  });
  it("keeps the unsaved round after a failed save and retries without exposing the name", async () => {
    let writes = 0;
    const { sent } = await teacher({
      customPuzzlesCreate: ({ puzzle }) => {
        if (++writes === 1) throw Error("Disk full");
        return madePuzzle({ name: puzzle.name });
      },
      customPuzzlesList: () => [madePuzzle()],
    });
    act(() => {
      usePuzzleRoom.getState().prepare({ fen: SCHOLAR_FEN, line: ["h5f7"], saved: false });
    });
    fireEvent.click(screen.getByRole("button", { name: "Save in your puzzle" }));
    const confirm = await screen.findByTestId("round-confirm-save");
    // The modal mounts before its opening transition makes the form visible.
    await waitFor(() => expect(confirm).toBeVisible());
    const name = screen.getByLabelText("Puzzle name");
    fireEvent.change(name, { target: { value: "   " } });
    expect(confirm).toBeDisabled();
    fireEvent.change(name, { target: { value: "Private title" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.getByText("Disk full")).toBeVisible());
    expect(name).toHaveValue("Private title");
    expect(usePuzzleRoom.getState().source?.saved).toBe(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(screen.queryByTestId("round-save")).toBeNull());
    expect(writes).toBe(2);
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByTestId("round-start"));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(JSON.stringify(sent)).not.toContain("Private title");
    expect(JSON.stringify(sent)).not.toContain("h5f7");
  });
  it("routes only one hint through the teacher window and keeps a departed student's result until publication", async () => {
    const { sent, channels } = await teacher({ customPuzzlesList: () => [madePuzzle()] });
    const click = (id: string) => fireEvent.click(screen.getByTestId(id));
    fireEvent.click(screen.getByRole("radio", { name: "Puzzles" }));
    fireEvent.click(screen.getByRole("button", { name: "Made by you" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mate on f7" }));
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Motif at review"), { target: { value: "1" } });
    click("round-start");
    click("round-allow-2");
    expect(screen.getByTestId("round-allow-all")).toHaveAttribute("aria-pressed", "mixed");
    act(() =>
      channels[0]?.({
        type: "attempt",
        id: 2,
        attempt: { round: 1, seq: 1, step: 0, action: { kind: "hint", grant: 1 } },
      }),
    );
    await waitFor(() => expect(sent).toHaveLength(4));
    expect(sent.at(-1)).toEqual({
      puzzle: { to: 2, notice: { round: 1, data: { kind: "hint", grant: 1, seq: 1, step: 0, mark: "h5" } } },
    });
    expect(screen.getByTestId("round-progress-2")).toHaveTextContent("1 hint");
    expect(screen.getByTestId("round-progress-1")).toHaveTextContent("0 hints");
    click("round-allow-all");
    expect(screen.getByTestId("round-allow-all")).toHaveAttribute("aria-pressed", "true");
    act(() =>
      channels[0]?.({
        type: "view",
        people: people.slice(0, 2),
        me: 0,
        annotations: [],
        position: position(start),
      }),
    );
    expect(screen.getByText(/Left · Unfinished/)).toBeVisible();
    click("round-end");
    expect(screen.queryByTestId("round-results")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View results" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: /^Puzzle results/ })).toBeVisible());
    expect(screen.getByTestId("round-results")).toHaveTextContent("Student 1");
    expect(screen.getByTestId("round-results")).toHaveTextContent("Meera");
    expect(screen.getByTestId("round-score-2")).toHaveTextContent("-1");
    expect(screen.getByTestId("session-people")).not.toHaveTextContent("Meera");
    click("score-details");
    expect(usePuzzleRoom.getState().rounds[1]?.published).toBe(false);
    expect(screen.getByTestId("publish-selected")).toHaveAccessibleName("Publish scores");
    expect(screen.getByTestId("share-solution")).toHaveAccessibleName("Share solution");
    expect(screen.getByRole("columnheader", { name: "Attempts" })).toBeVisible();
    click("share-solution");
    expect(usePuzzleRoom.getState().rounds[1]).toMatchObject({ published: false, revealed: true });
    expect(screen.queryByTestId("share-solution")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close results" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Publish scores" }));
    expect(usePuzzleRoom.getState().rounds[1]?.scores).toEqual([
      [1, 0],
      [2, -1],
    ]);
    expect(screen.getByText("Results published")).toBeVisible();
    click("round-reveal");
    expect(screen.getByText("Fork")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "New puzzle" }));
    expect(screen.getByRole("button", { name: "Create puzzle" })).toBeVisible();
    expect(screen.getByRole("button", { name: "Made by you" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Back to puzzle" }));
    expect(screen.getByTestId("round-line")).toHaveTextContent("Starting position");
  });
  it("ranks published results by session total, ties included, and lets students close and reopen them", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const players = [...people, { id: 3, name: "Aman" }, { id: 4, name: "Sara" }];
    act(() =>
      channels[0]?.({ type: "view", position: position(start), people: players, me: 2, annotations: [] }),
    );
    const notice = (
      data: Extract<ClassroomEvent_Serialize, { type: "puzzle" }>["notice"]["data"],
      round = 3,
    ) => act(() => channels[0]?.({ type: "puzzle", notice: { round, data } }));
    const begin = {
      kind: "start",
      fen: SCHOLAR_FEN,
      active: true,
      total: 1,
      goal: 0,
      closed: false,
      allowed: false,
      remaining: 60000,
    } as const;
    notice(begin);
    notice(
      {
        kind: "recap",
        scores: [
          [1, -2],
          [2, 10],
          [3, -1],
          [4, 10],
        ],
      },
      1,
    );
    notice(
      {
        kind: "recap",
        scores: [
          [2, 10],
          [4, 0],
        ],
      },
      2,
    );
    notice({ kind: "stop" });
    expect(screen.queryByRole("button", { name: "View results" })).toBeNull();
    const publish = () =>
      notice({
        kind: "results",
        scores: [
          [1, 10],
          [2, 0],
          [3, -1],
          [4, 10],
        ],
      });
    publish();
    const table = await screen.findByRole("table", { name: /^Puzzle results/ });
    expect(screen.queryByTestId("score-details")).toBeNull();
    expect(screen.queryByText("All puzzles")).toBeNull();
    expect(screen.queryByText("Scores")).toBeNull();
    expect([...table.querySelectorAll("th")].map((th) => th.textContent)).toEqual([
      "Rank",
      "Student",
      "Puzzle 1",
      "Puzzle 2",
      "Puzzle 3",
      "Session total",
    ]);
    expect(
      [...table.querySelectorAll("tbody tr")].map((row) =>
        [...row.querySelectorAll("td")].map((td) => td.textContent),
      ),
    ).toEqual([
      ["1", "Meera", "10", "10", "0", "20"],
      ["1", "Sara", "10", "0", "10", "20"],
      ["3", "Student 1", "-2", "0", "10", "8"],
      ["4", "Aman", "-1", "0", "-1", "-2"],
    ]);
    expect(screen.queryByRole("button", { name: "New puzzle" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Close results" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    publish();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View results" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: /^Puzzle results/ })).toBeVisible());
    notice({ kind: "tab", active: false });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    notice({ kind: "tab", active: true });
    expect(screen.getByRole("button", { name: "View results" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View results" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: /^Puzzle results/ })).toBeVisible());
    notice(begin, 4);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "View results" })).toBeNull();
    expect(sent).toEqual([]);
  });
  it("distinguishes students with the same name in both Participants and ranked results", async () => {
    const { channels } = await teacher();
    const pair = [
      { id: 0, name: "Asha" },
      { id: 1, name: "Ravi" },
      { id: 2, name: "Ravi" },
    ];
    act(() => {
      channels[0]?.({ type: "view", position: position(start), people: pair, me: 0, annotations: [] });
      usePuzzleRoom.getState().prepare({ fen: SCHOLAR_FEN, line: ["h5f7"], saved: false });
    });
    fireEvent.click(screen.getByTestId("round-start"));
    fireEvent.click(screen.getByTestId("round-end"));
    expect(screen.getByTestId("session-people")).toHaveTextContent("Ravi (1)");
    expect(screen.getByTestId("session-people")).toHaveTextContent("Ravi (2)");
    fireEvent.click(screen.getByTestId("round-view"));
    expect(await screen.findByTestId("round-score-1")).toHaveTextContent("Ravi (1)");
    expect(screen.getByTestId("round-score-2")).toHaveTextContent("Ravi (2)");
  });
  it("distinguishes students with the same name where the teacher watches and hands out the colours", async () => {
    const { channels } = await teacher();
    const pair = [
      { id: 0, name: "Asha" },
      { id: 1, name: "Ravi" },
      { id: 2, name: "Ravi" },
    ];
    act(() =>
      channels[0]?.({ type: "view", position: position(start), people: pair, me: 0, annotations: [] }),
    );
    const [, ...students] = screen.getAllByTestId("session-person");
    expect(students.map((row) => row.textContent)).toEqual(["Ravi (1)", "Ravi (2)"]);
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    for (const id of [1, 2])
      expect(screen.getByTestId(`session-control-${id}-white`)).toHaveAccessibleName(
        `Play White · Ravi (${id})`,
      );
  });
  it("a student who typed another's name with its number still looks different", async () => {
    const { channels } = await teacher();
    const names = ["Asha", "Ravi", "Ravi", "Ravi (1)", "Mina"];
    const people = names.map((name, id) => ({ id, name }));
    act(() => channels[0]?.({ type: "view", position: position(start), people, me: 0, annotations: [] }));
    const [, ...students] = screen.getAllByTestId("session-person");
    expect(students.map((row) => row.textContent)).toEqual(["Ravi (1)", "Ravi (2)", "Ravi (1) (3)", "Mina"]);
  });
  it("offers just four puzzle timers and starts the selected countdown", async () => {
    await teacher();
    act(() => {
      usePuzzleRoom.getState().prepare({ fen: SCHOLAR_FEN, line: ["h5f7"], saved: true });
    });
    const time = screen.getByLabelText("Time") as HTMLSelectElement;
    expect(Array.from(time.options, (option) => option.text)).toEqual([
      "1 minute",
      "3 minutes",
      "5 minutes",
      "10 minutes",
    ]);
    expect(time).toHaveValue("60");
    fireEvent.change(time, { target: { value: "600" } });
    fireEvent.click(screen.getByTestId("round-start"));
    expect(screen.getByTestId("round-clock")).toHaveTextContent("10:00");
    fireEvent.click(screen.getByTestId("round-end"));
    expect(screen.getByRole("button", { name: "New puzzle" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Play again" })).toBeNull();
  });

  it("assigns just two colours, transfers one at a time, and revokes both on leave or reset", async () => {
    const { channels, updates } = await teacher();
    const white = () => screen.getByTestId("session-control-1-white");
    expect(screen.queryByTestId("session-control-1-white")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(white()).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByTestId("session-person")[0]?.querySelector("piece")).toBeNull();
    expect(screen.queryByTestId("session-access")).toBeNull();
    fireEvent.click(white());
    fireEvent.click(screen.getByTestId("session-control-2-black"));
    await waitFor(() => expect(updates.at(-1)?.control).toMatchObject({ white: 1, black: 2 }));
    fireEvent.click(screen.getByTestId("session-control-2-white"));
    expect(white()).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(updates.at(-1)?.control).toMatchObject({ white: 2, black: 2 }));
    act(() =>
      channels[0]?.({
        type: "view",
        me: 0,
        people: people.slice(0, 2),
        position: position(start),
        annotations: [],
      }),
    );
    await waitFor(() => expect(updates.at(-1)?.control).toBeNull());
    fireEvent.click(white());
    fireEvent.click(screen.getByRole("button", { name: "Reset board" }));
    expect(white()).toHaveAttribute("aria-pressed", "false");
    await waitFor(() => expect(updates.at(-1)?.control).toBeNull());
  });
  it("applies proposals once and publishes only background Proper moves while the teacher stays on Free", async () => {
    const { channels, sent, updates } = await teacher();
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    fireEvent.click(screen.getByTestId("session-control-1-white"));
    await waitFor(() => expect(updates.at(-1)?.control?.white).toBe(1));
    const origin = updates.at(-1);
    if (!origin?.control) throw Error("missing permissions");
    const proposal = { uci: "e2e4", revision: origin.control.revision, fingerprint: origin.fingerprint };
    fireEvent.click(screen.getByRole("radio", { name: "Free mode" }));
    await waitFor(() => expect(updates.at(-1)?.proper).toBe(false));
    const count = sent.length;
    act(() => {
      channels[0]?.({ type: "proposed", id: 2, proposal });
      channels[0]?.({ type: "proposed", id: 1, proposal });
      channels[0]?.({ type: "proposed", id: 1, proposal });
    });
    await waitFor(() =>
      expect(sent.slice(count)).toEqual([
        { background: expect.objectContaining({ proper: true, last: "e2e4", line: "e2e4" }) },
      ]),
    );
    expect(useSessionStore.getState().tab).toBe("free");
    expect(useSessionStore.getState().proper.game.moves).toHaveLength(1);
  });
  it("only keeps a local move when queued for the current assigned turn", async () => {
    const { channels, sent } = backend();
    openSession(code);
    await waitFor(() => expect(useClassroom.getState().me).toBe(2));
    const proper = {
      ...position(`${start} w KQkq - 0 1`),
      proper: true,
      control: { white: 2, black: 2, revision: 3 },
    };
    const view = { type: "view" as const, me: 2, people, position: proper, annotations: [] };
    channels[0]?.(view);
    const student = useSessionStore.getState().studentProper;
    if (!student) throw Error("No student position");
    expect(proposeMove("e2e5", student)).toBe(false);
    expect(proposeMove("e2e4", student)).toBe(true);
    expect(proposeMove("d2d4", student)).toBe(false);
    await waitFor(() =>
      expect(sent).toEqual([{ propose: { uci: "e2e4", fingerprint: proper.fingerprint, revision: 3 } }]),
    );
    expect(useSessionStore.getState().studentProper).toBe(student);
    channels[0]?.({ ...view, position: { ...proper, flipped: true } });
    expect(useSessionStore.getState().pendingMove?.uci).toBe("e2e4");
    channels[0]?.({ ...view, position: { ...proper, control: null } });
    expect(useSessionStore.getState().pendingMove).toBeNull();
    expect(proposeMove("d2d4", student)).toBe(false);
    expect(proposeMove("d2d4", { ...proper, control: null })).toBe(false);
    act(() => leaveSession());
    expect(sent).toHaveLength(1);
  });

  it("chimes only for new student puzzle events, including hint changes and published scores", async () => {
    const { channels } = backend();
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const notice = (data: PuzzleData, round = 1) =>
      act(() => channels[0]?.({ type: "puzzle", notice: { round, data } }));
    const alert = () => notificationsStore.getState().notifications.map((n) => n.message);
    const start = {
      kind: "start",
      fen: SCHOLAR_FEN,
      active: true,
      total: 1,
      goal: 0,
      closed: false,
      allowed: false,
      remaining: 60000,
    } as const;
    notice(start);
    notice(start);
    expect(alert()).toEqual(["New puzzle. Find the best move."]);
    expect(played).toEqual(["chime"]);
    notice({ kind: "allow", allowed: true, grant: 1 });
    expect(alert()).toEqual(["Hints are available below your board."]);
    notice({ kind: "allow", allowed: true, grant: 1 });
    notice({ kind: "allow", allowed: false, grant: 0 });
    expect(played).toHaveLength(2);
    notice({ kind: "allow", allowed: false, grant: 2 });
    expect(alert()).toEqual(["Hints are off."]);
    expect(played).toHaveLength(3);
    act(() => usePuzzleRoom.getState().request("h5f7"));
    const answer = { kind: "answer", seq: 1, step: 0, correct: true, reply: "" } as const;
    notice(answer);
    notice(answer);
    expect(alert()).toEqual(["Puzzle solved!"]);
    notice({ kind: "stop" });
    notice({ kind: "stop" });
    expect(alert()).toEqual(["Round complete."]);
    notice({ kind: "solution", fen: SCHOLAR_FEN, line: "h5f7", notify: true });
    notice({ kind: "review", line: "", motif: 0 });
    expect(alert()).toEqual(["The teacher revealed the solution."]);
    notice({ kind: "review", line: "h5f7", motif: 0 });
    const scores = { kind: "results", scores: [[2, 10]] } satisfies PuzzleData;
    notice(scores);
    notice(scores);
    expect(alert()).toEqual(["Results published."]);
    expect(played.filter((x) => x === "chime")).toHaveLength(7);
    expect(usePuzzleRoom.getState().activeResults).toBe(1);
    act(() => {
      const { settings } = useSettingsStore.getState();
      useSettingsStore.setState({ settings: { ...settings, soundEnabled: false } });
    });
    notice({ ...start, allowed: true }, 2);
    expect(alert()).toEqual(["New puzzle. Find the best move. Hints are available below your board."]);
    notice(scores);
    expect(played.filter((x) => x === "chime")).toHaveLength(7);
    act(() => leaveSession());
    notice(start, 3);
    expect(alert()).toEqual([]);
  });
  it("announces only changes to my colours, with a persistent reminder under Proper", async () => {
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const notice = () => notificationsStore.getState().notifications;
    const access = () => screen.getByTestId("session-access");
    const grant = (white: number, black: number, revision: number) => {
      const proper = {
        ...position(`${start} w KQkq - 0 1`),
        proper: true,
        control: { white, black, revision },
      };
      act(() => channels[0]?.({ type: "view", me: 2, people, position: proper, annotations: [] }));
    };
    grant(1, 0, 1);
    expect(played).toEqual([]);
    expect(notice()).toHaveLength(0);
    expect(access()).toHaveTextContent("View only");
    expect(screen.getAllByTestId("session-person")[0]?.querySelector("piece")).toBeNull();
    grant(2, 0, 2);
    expect(screen.getByTestId("board-below")).toContainElement(access());
    expect(access()).toHaveTextContent("You play White");
    expect(notice()).toMatchObject([{ message: "You can now play White.", autoClose: 3000 }]);
    const first = notice()[0]?.id;
    grant(2, 1, 3);
    fireEvent.click(screen.getByRole("radio", { name: "Free mode" }));
    expect(screen.queryByTestId("session-access")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(notice()[0]?.id).toBe(first);
    expect(played).toEqual(["chime"]);
    expect(access()).toHaveTextContent("You play White");
    grant(2, 2, 4);
    expect(access()).toHaveTextContent("You play both colours");
    expect(notice()).toMatchObject([{ message: "You can now play both colours.", autoClose: 3000 }]);
    expect(notice()[0]?.id).not.toBe(first);
    grant(1, 2, 5);
    expect(access()).toHaveTextContent("You play Black");
    expect(notice()).toMatchObject([{ message: "You can now play Black." }]);
    expect(screen.getByTestId("session-follow")).toHaveAttribute("data-can-move", "false");
    grant(0, 0, 6);
    expect(access()).toHaveTextContent("View only");
    expect(notice()).toMatchObject([{ message: "You now have view-only access." }]);
    expect(played).toEqual(["chime", "chime", "chime", "chime"]);
    act(() => leaveSession());
    expect(notice()).toHaveLength(0);
    expect(sent).toEqual([]);
  });

  it("shows each student's turn permission without controls and keeps background updates off Free", async () => {
    const { channels } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const proper = {
      ...position(`${start} w KQkq - 0 1`),
      proper: true,
      control: { white: 2, black: 1, revision: 3 },
    };
    const event = { type: "previous" as const, position: proper, annotations: [] };
    act(() => channels[0]?.(event));
    expect(screen.getByTestId("session-teacher-mode")).toHaveTextContent("Free mode");
    expect(screen.getByRole("radio", { name: "Free mode" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(screen.getByTestId("session-owner-2-white")).toBeVisible();
    expect(screen.getByTestId("session-owner-1-black")).toBeVisible();
    expect(screen.queryByTestId("session-control-2-white")).toBeNull();
    expect(screen.getByTestId("session-follow")).toHaveAttribute("data-can-move", "true");
    act(() => channels[0]?.({ ...event, position: { ...proper, control: null } }));
    expect(screen.getByTestId("session-follow")).toHaveAttribute("data-can-move", "false");
    expect(screen.getByRole("radio", { name: "Proper mode" })).toBeChecked();
    expect(screen.getByTestId("session-teacher-mode")).toHaveTextContent("Free mode");
  });

  it("follows the correct board after a puzzle and respects looking back at a different board", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const fen = `${start} w KQkq - 0 1`;
    const view = (proper: boolean) =>
      act(() =>
        channels[0]?.({
          type: "view",
          me: 2,
          people,
          annotations: [],
          position: proper ? { ...position(fen), proper: true } : position(empty),
        }),
      );
    const tab = (active: boolean) =>
      act(() => channels[0]?.({ type: "puzzle", notice: { round: 1, data: { kind: "tab", active } } }));
    const mode = (name: string) => screen.getByRole("radio", { name });
    view(true);
    fireEvent.click(mode("Free mode"));
    act(() =>
      channels[0]?.({
        type: "puzzle",
        notice: {
          round: 1,
          data: {
            kind: "start",
            total: 1,
            goal: 0,
            fen,
            allowed: false,
            active: true,
            closed: false,
            remaining: 60000,
          },
        },
      }),
    );
    expect(mode("Puzzles")).toBeChecked();
    tab(false);
    expect(mode("Proper mode")).toBeChecked();
    view(false);
    fireEvent.click(mode("Proper mode"));
    tab(true);
    expect(mode("Proper mode")).toBeChecked();
    expect(screen.getByTestId("session-teacher-mode")).toHaveTextContent("Puzzles");
    fireEvent.click(mode("Puzzles"));
    tab(false);
    expect(mode("Free mode")).toBeChecked();
    view(true);
    tab(true);
    fireEvent.click(mode("Proper mode"));
    // A new snapshot precedes the teacher's return from Puzzles.
    view(false);
    tab(false);
    expect(mode("Proper mode")).toBeChecked();
    expect(screen.getByTestId("session-teacher-mode")).toHaveTextContent("Free mode");
    expect(sent).toEqual([]);
  });

  it.each(["Free mode", "Puzzles"])(
    "keeps analysis available on %s only when sharing feedback on the Proper board",
    async (tab) => {
      await teacher();
      const show = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
      expect(useAnalysisStore.getState().board).toBeNull();
      show("Proper mode");
      fireEvent.click(screen.getByRole("button", { name: "Top 3 moves" }));
      show(tab);
      expect(useAnalysisStore.getState().board).toBeNull();
      show("Proper mode");
      fireEvent.click(screen.getByRole("button", { name: "Share move feedback" }));
      show(tab);
      expect(useAnalysisStore.getState().board?.fen).toBe(`${start} w KQkq - 0 1`);
      expect(screen.queryByTestId("session-top-moves")).toBeNull();
      expect(screen.queryByTestId("eval-bar")).toBeNull();
      expect(screen.queryByTestId("session-status")).toBeNull();
      act(() => leaveSession());
      expect(useAnalysisStore.getState().board).toBeNull();
      expect(useAnalysisStore.getState().viewers).toBe(0);
    },
  );

  it("clears a shared drawing when resetting the starting position with a shared score", async () => {
    const { sent } = backend();
    openSession(null);
    await waitFor(() => expect(useClassroom.getState().me).toBe(0));
    const store = useSessionStore.getState();
    store.setTab("proper");
    useSessionStore.setState((s) => ({
      shareEval: true,
      proper: { ...s.proper, score: { kind: "cp", value: 34 } },
    }));
    store.setShapes([{ orig: "a1" }]);
    store.resetProper();
    await waitFor(() =>
      expect(sent.slice(-3)).toEqual([
        { annotations: [0] },
        { board: expect.objectContaining({ bar: true, score: null, last: "" }) },
        { annotations: [] },
      ]),
    );
  });

  it("judges the displayed first choice even when Top 3 and another game disagree", async () => {
    await teacher();
    const fen = `${start} w KQkq - 0 1`;
    const settle = (fen: string, best: string) =>
      act(() => {
        useAnalysisStore.setState({
          status: "running",
          fen,
          finished: true,
          reached: true,
          lines: [
            { score: { kind: "cp", value: 0 }, pv: [best], multipv: 1, bound: null, nodes: 1, depth: 14 },
          ],
        });
      });
    const old = { [moveKey(fen, "e2e4")]: "mistake" as const };
    useAnalysisStore.setState({ judgements: old });
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    settle(fen, "d2d4");
    fireEvent.click(screen.getByRole("button", { name: "Top 3 moves" }));
    settle(fen, "e2e4");
    const choices = screen.getByTestId("session-top-moves");
    expect(choices).toHaveTextContent("e4");
    expect(screen.getByTestId("board-below")).toContainElement(choices);
    act(() => {
      useSessionStore.getState().playProper("e2e4");
    });
    settle("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "e7e5");
    expect(useSessionStore.getState().proper.quality).toBe("best");
    fireEvent.click(screen.getByRole("radio", { name: "Free mode" }));
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    // The original search is still available. Do not re-grade the move
    // using a different engine choice after opening the tab again.
    expect(useAnalysisStore.getState().board?.moves).toEqual(["e2e4"]);
    expect(useSessionStore.getState().proper.quality).toBe("best");
    expect(useAnalysisStore.getState().judgements).toEqual(old);
    fireEvent.click(screen.getByRole("button", { name: "Reset board" }));
    expect(useSessionStore.getState().proper.quality).toBeNull();
  });

  it("keeps a search the time limit cut short, but never as final: it marks no move below the judging depth", async () => {
    await teacher();
    const fen = `${start} w KQkq - 0 1`;
    const afterE4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    /** The search of `fen` ended: at `depth`, which `reached` says was its chosen one (14) or not. */
    const searched = (fen: string, best: string, depth: number, reached: boolean) =>
      act(() => {
        useAnalysisStore.setState({
          status: "running",
          fen,
          finished: true,
          reached,
          lines: [{ score: { kind: "cp", value: 30 }, pv: [best], multipv: 1, bound: null, nodes: 1, depth }],
        });
      });
    const saved = (fen: string) => useSessionStore.getState().properEvals[positionKey(fen)];
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    searched(fen, "e2e4", 9, false); // stopped by the time limit, depth 9 of 14
    expect(saved(fen)).toMatchObject({ depth: 9, best: "e2e4" });
    expect(saved(fen)?.final).toBeUndefined();
    act(() => {
      useSessionStore.getState().playProper("e2e4");
    });
    searched(afterE4, "e7e5", 9, false);
    expect(saved(afterE4)?.final).toBeUndefined();
    // Neither position is settled (depth 9, not final): e4 gets no mark.
    expect(useSessionStore.getState().proper.quality).toBeNull();
    // After e4, a search that reached depth 14 is final, and one cut short later does not replace it.
    searched(afterE4, "e7e5", JUDGE_DEPTH, true);
    expect(saved(afterE4)).toMatchObject({ depth: JUDGE_DEPTH, final: true });
    searched(afterE4, "c7c5", 10, false);
    expect(saved(afterE4)).toMatchObject({ depth: JUDGE_DEPTH, best: "e7e5", final: true });
    // The position before e4 is still unsettled: still no mark.
    expect(useSessionStore.getState().proper.quality).toBeNull();
  });

  it("Top 3 says Thinking while the search has no line, and time's up when the time limit ended it before its first", async () => {
    await teacher();
    const fen = `${start} w KQkq - 0 1`;
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    fireEvent.click(screen.getByRole("button", { name: "Top 3 moves" }));
    const choices = screen.getByTestId("session-top-moves");
    const search = (patch: Partial<ReturnType<typeof useAnalysisStore.getState>>) =>
      act(() =>
        useAnalysisStore.setState({
          status: "running",
          fen,
          lines: [],
          finished: false,
          reached: false,
          timeUp: null,
          ...patch,
        }),
      );
    search({});
    expect(choices).toHaveTextContent(/^Thinking…$/);
    search({ finished: true, timeUp: { limitMs: 60_000, depth: JUDGE_DEPTH } });
    expect(choices).toHaveTextContent(/^Time's up: no move found\.$/);
    // Lines found before the limit are shown as they are.
    search({
      finished: true,
      timeUp: { limitMs: 60_000, depth: JUDGE_DEPTH },
      lines: [
        { score: { kind: "cp", value: 20 }, pv: ["e2e4"], multipv: 1, bound: null, nodes: 1, depth: 9 },
      ],
    });
    expect(choices).toHaveTextContent("e4");
    expect(choices).not.toHaveTextContent("Time's up");
    // The time limit of another position says nothing about this one.
    search({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", finished: true, timeUp: { limitMs: 60_000, depth: 14 } });
    expect(choices).toHaveTextContent(/^Thinking…$/);
  });

  it("steps through the revealed puzzle with the teacher's keys only, without resending the endpoints", async () => {
    const { sent } = await teacher();
    act(() => {
      usePuzzleRoom.getState().prepare({ fen: BACK_RANK_FEN, line: ["d8d1", "e3e1", "d1e1"], saved: true });
    });
    const press = (key: string) => fireEvent.keyDown(document.body, { key });
    const click = (id: string) => fireEvent.click(screen.getByTestId(id));
    click("round-start");
    press("ArrowRight");
    expect(usePuzzleRoom.getState().review).toBeNull();
    click("round-end");
    press("End");
    expect(usePuzzleRoom.getState().review).toBeNull();
    click("round-reveal");
    press("ArrowLeft");
    press("ArrowRight");
    expect(screen.getByTestId("round-line")).toHaveTextContent(/^Rd1\+$/);
    press("End");
    expect(screen.getByTestId("round-line")).toHaveTextContent("Rxe1#");
    press("ArrowRight");
    press("ArrowLeft");
    expect(screen.getByTestId("round-line")).toHaveTextContent(/^Rd1\+ Re1$/);
    press("Home");
    expect(screen.getByTestId("round-line")).toHaveTextContent("Starting position");
    // Five distinct reviewed positions, two private channels.
    await waitFor(() =>
      expect(sent.filter((u) => JSON.stringify(u).includes('"kind":"review"'))).toHaveLength(10),
    );
    act(() => {
      usePuzzleRoom.getState().prepare({ fen: SCHOLAR_FEN, line: ["h5f7"], saved: true });
    });
    click("round-start");
    press("ArrowRight");
    expect(usePuzzleRoom.getState().review).toBeNull();
  });

  it("holds the last finished evaluation on the teacher bar while the next move is analysed", async () => {
    const { updates } = await teacher();
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    fireEvent.click(screen.getByRole("button", { name: "Share evaluation bar" }));
    const bar = screen.getByTestId("eval-bar");
    const analyse = (fen: string, value: number, finished: boolean, best: string) =>
      act(() => {
        useAnalysisStore.setState({
          status: "running",
          fen,
          finished,
          reached: finished,
          lines: [
            { score: { kind: "cp", value }, pv: [best], multipv: 1, bound: null, nodes: 42, depth: 14 },
          ],
        });
      });
    analyse(`${start} w KQkq - 0 1`, -1100, true, "e2e4");
    expect(bar).toHaveAttribute("aria-valuetext", "-11.0");
    const height = bar.getAttribute("aria-valuenow");
    act(() => {
      useSessionStore.getState().playProper("e2e4");
    });
    await waitFor(() =>
      expect(updates.at(-1)).toMatchObject({ last: "e2e4", bar: true, score: null, quality: null }),
    );
    const next = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    analyse(next, 0, false, "e7e5");
    expect(bar).toHaveAttribute("aria-valuetext", "-11.0");
    expect(bar).toHaveAttribute("aria-valuenow", height);
    expect(bar).toHaveAttribute("title", "Last completed evaluation");
    expect(bar).toHaveAccessibleDescription("Last completed evaluation");
    expect(updates.at(-1)?.score).toBeNull();
    analyse(next, 1050, true, "e7e5");
    expect(bar).toHaveAttribute("aria-valuetext", "-10.5");
    expect(bar).not.toHaveAttribute("title");
    await waitFor(() => expect(updates.at(-1)?.score).toEqual({ kind: "cp", value: 1050 }));
  });
  it("holds the last finished evaluation on a student's bar until the teacher sends the new score", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const view = (p: SessionPosition_Serialize) =>
      act(() => channels[0]?.({ type: "view", position: p, people, me: 2, annotations: [] }));
    view({
      ...position(`${start} w KQkq - 0 1`),
      proper: true,
      bar: true,
      score: { kind: "cp", value: -1100 },
    });
    const bar = () => screen.getByTestId("eval-bar");
    const height = bar().getAttribute("aria-valuenow");
    expect(bar()).toHaveAttribute("aria-valuetext", "-11.0");
    const next = {
      ...position("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
      proper: true,
      bar: true,
      last: "e2e4",
      line: "e2e4",
    };
    view(next);
    expect(screen.getByTestId("session-status")).toHaveTextContent("Black to move");
    expect(bar()).toHaveAttribute("aria-valuetext", "-11.0");
    expect(bar()).toHaveAttribute("aria-valuenow", height);
    expect(bar()).toHaveAccessibleDescription("Last completed evaluation");
    view({ ...next, score: { kind: "cp", value: 1050 } });
    expect(bar()).toHaveAttribute("aria-valuetext", "-10.5");
    expect(bar()).not.toHaveAttribute("title");
    view({ ...next, bar: false });
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    view(next);
    expect(bar()).toHaveAttribute("aria-valuetext", "…");
    expect(sent).toEqual([]);
  });

  it("keeps engine help private and never publishes an old evaluation for a new position", async () => {
    const { updates, sent } = await teacher();
    const store = useSessionStore.getState();
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(screen.getByTestId("eval-bar")).toBeVisible();
    const bar = button("Share evaluation bar");
    const marks = button("Share move feedback");
    const suggestions = button("Top 3 moves");
    for (const toggle of [bar, marks, suggestions]) expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("board-footer")).toContainElement(button("Reset board"));
    const startFen = `${start} w KQkq - 0 1`;
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    const score = { kind: "cp" as const, value: -42 };
    const lines = [{ score, pv: ["e7e5", "g1f3"], multipv: 1, bound: null, nodes: 5, depth: 14 }];
    act(() => {
      // A fast first move requires finishing the previous position first.
      store.playProper("e2e4");
    });
    act(() => {
      useAnalysisStore.setState({
        status: "running",
        fen: startFen,
        finished: true,
        reached: true,
        lines: lines.map((line) => ({ ...line, score: { kind: "cp", value: 75 }, pv: ["d2d4"] })),
      });
    });
    act(() => {
      useAnalysisStore.setState({
        status: "running",
        fen,
        lines,
        finished: true,
        reached: true,
      });
    });
    expect(screen.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+0.4");
    fireEvent.click(suggestions);
    expect(screen.getByTestId("session-top-moves")).toHaveTextContent("e5");
    expect(screen.getByTestId("session-top-moves")).not.toHaveTextContent("Nf3");
    await waitFor(() => expect(sent).toHaveLength(2));
    const after = { ...position(fen), proper: true, last: "e2e4", line: "e2e4" };
    expect(updates.at(-1)).toEqual(after);
    fireEvent.click(marks);
    await waitFor(() => expect(updates.at(-1)).toEqual({ ...after, quality: "good" }));
    fireEvent.click(bar);
    await waitFor(() => expect(updates.at(-1)).toEqual({ ...after, bar: true, score, quality: "good" }));
    fireEvent.click(marks);
    await waitFor(() => expect(updates.at(-1)).toEqual({ ...after, bar: true, score }));
    act(() => {
      store.playProper("c7c5");
    });
    await waitFor(() =>
      expect(updates.at(-1)).toMatchObject({ bar: true, score: null, quality: null, last: "c7c5" }),
    );
    expect(screen.getByTestId("session-top-moves")).not.toHaveTextContent("e5");
    act(() =>
      useAnalysisStore.setState({
        fen,
        lines: lines.map((line) => ({ ...line, score: { kind: "mate", value: 2 } })),
        finished: true,
        reached: true,
      }),
    );
    // A late mate score for e4 must not replace the last displayed value.
    expect(screen.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "+0.4");
    fireEvent.click(bar);
    await waitFor(() =>
      expect(updates.at(-1)).toMatchObject({ bar: false, score: null, quality: null, last: "c7c5" }),
    );
    expect(JSON.stringify(sent)).not.toMatch(/e7e5|g1f3|multipv/);
    act(() => leaveSession());
    expect(useAnalysisStore.getState().viewers).toBe(0);
    expect(useAnalysisStore.getState().board).toBeNull();
  });

  it("a student only sees the shared bar on Proper, even after looking back, without running analysis", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const view = (p: SessionPosition_Serialize) =>
      act(() => channels[0]?.({ type: "view", position: p, people, me: 2, annotations: [] }));
    const proper = { ...position(`${start} w KQkq - 0 1`), proper: true };
    view(proper);
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    view({ ...proper, bar: true, score: { kind: "mate", value: 3 } });
    expect(screen.getByTestId("eval-bar")).toHaveAttribute("aria-valuetext", "#3");
    fireEvent.click(screen.getByRole("radio", { name: "Free mode" }));
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    view(proper);
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    expect(screen.queryByTestId("session-top-moves")).toBeNull();
    expect(useAnalysisStore.getState().viewers).toBe(0);
    expect(useAnalysisStore.getState().board).toBeNull();
    expect(sent).toEqual([]);
  });
  it("shows the teacher a warning on the thirteenth drawing without sending another update", async () => {
    const { sent } = await teacher();
    const circles = Array.from({ length: 12 }, (_, i) => ({ orig: makeSquare(i) }));
    const warning = "Only 12 annotations at a time on the board.";
    const store = useSessionStore.getState();
    act(() => store.setShapes(circles));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(screen.queryByText(warning)).toBeNull();
    act(() => store.setShapes([...circles, { orig: "g7", dest: "g8" }]));
    expect(screen.getByText(warning)).toBeVisible();
    act(() => store.setShapes(circles.slice(1)));
    expect(screen.queryByText(warning)).toBeNull();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({ annotations: circles.slice(1).map((_, i) => (i + 1) * 65) });
  });
  it("publishes completed teacher drawings, including erasure, and never echoes student drawings", async () => {
    const { channels, sent } = backend();
    openSession(null);
    await waitFor(() => expect(useClassroom.getState().me).toBe(0));
    const store = useSessionStore.getState();
    store.setShapes([
      { orig: "e2", dest: "e4", brush: "green" },
      { orig: "d5", brush: "red" },
    ]);
    store.setShapes([]);
    // e2=12, e4=28 and d5=35. A circle repeats its square.
    await waitFor(() =>
      expect(sent).toEqual([{ annotations: [12 * 64 + 28, 4096 + 35 * 64 + 35] }, { annotations: [] }]),
    );
    leaveSession();
    openSession(code);
    await waitFor(() => expect(useClassroom.getState().me).toBe(2));
    channels[1]?.({
      type: "view",
      me: 2,
      people,
      position: position(start),
      annotations: [0, 4096 + 1, 8192 + 63, 12288 + 4095],
    });
    expect(useSessionStore.getState().shapes).toEqual([
      { orig: "a1", brush: "green" },
      { orig: "a1", dest: "b1", brush: "red" },
      { orig: "a1", dest: "h8", brush: "blue" },
      { orig: "h8", brush: "yellow" },
    ]);
    store.setShapes([]);
    await Promise.resolve();
    expect(sent).toHaveLength(2);
  });
  it("offers a class of up to 25 students and counts the students against 25", async () => {
    backend();
    renderWithMantine(<SessionsPage />);
    expect(screen.getByText("Share a live board with up to 25 students.")).toBeVisible();
    fireEvent.click(screen.getByTestId("session-start"));
    expect(await screen.findByTestId("session-count")).toHaveTextContent("2 of 25 students");
  });
  it("keeps the invitation private until the teacher asks to show it again", async () => {
    const { opened } = await teacher();
    expect(screen.queryByText(code)).toBeNull();
    const actions = screen.getByTestId("session-actions");
    for (const name of ["Show code", "End session"]) {
      const action = screen.getByRole("button", { name });
      expect(actions).toContainElement(action);
      expect(action.querySelector("svg")).toBeTruthy();
      expect(action.textContent).toBe("");
    }
    fireEvent.click(screen.getByTestId("session-show-code"));
    expect(await screen.findByTestId("session-code-text")).toHaveTextContent(code);
    expect(opened).toEqual([null]);
  });

  it("keeps the roster clear when picking a piece", async () => {
    const { updates } = await teacher();
    const knight = screen.getByRole("button", { name: "Black knight" });
    const panel = screen.getByTestId("session-panel");
    const before = panel.textContent;
    fireEvent.click(knight);
    expect(knight).toHaveAttribute("aria-pressed", "true");
    expect(panel.textContent).toBe(before);
    fireEvent.click(knight);
    expect(knight).toHaveAttribute("aria-pressed", "false");
    expect(updates).toEqual([]);
  });
  it("starts in Free mode, switches modes and ends the room", async () => {
    const { closed, updates } = await teacher();
    expect(screen.getByRole("radio", { name: "Free mode" })).toBeChecked();
    expect(screen.getByTestId("board")).toHaveAttribute("data-fen", start);
    fireEvent.click(screen.getByRole("radio", { name: "Proper mode" }));
    expect(screen.getByTestId("session-status")).toHaveTextContent("White to move");
    expect(screen.queryByTestId("editor-tools")).toBeNull();
    await waitFor(() => expect(updates).toEqual([{ ...position(`${start} w KQkq - 0 1`), proper: true }]));
    fireEvent.click(screen.getByRole("button", { name: "End session" }));
    expect(screen.getByTestId("session-start")).toBeEnabled();
    await waitFor(() => expect(closed).toHaveLength(1));
  });
  it("publishes complete legal positions and restores the right drawings on each switch", async () => {
    const { sent } = backend();
    openSession(null);
    await waitFor(() => expect(useClassroom.getState().me).toBe(0));
    const store = useSessionStore.getState();
    store.setShapes([{ orig: "a1" }]);
    store.setTab("proper");
    store.playProper("e2e4");
    store.playProper("e4e5"); // illegal, no update
    store.setShapes([{ orig: "b1" }]);
    store.setTab("free");
    store.setTab("proper");
    const root = { ...position(`${start} w KQkq - 0 1`), proper: true };
    const after = {
      ...position("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
      last: "e2e4",
      line: "e2e4",
      proper: true,
    };
    await waitFor(() =>
      expect(sent).toEqual([
        { annotations: [0] },
        { board: root },
        { board: after },
        { annotations: [65] },
        { board: position(start) },
        { annotations: [0] },
        { board: after },
        { annotations: [65] },
      ]),
    );
  });
  it("clears shared marks when returning to a previous occurrence of the same position", async () => {
    const { sent } = backend();
    openSession(null);
    await waitFor(() => expect(useClassroom.getState().me).toBe(0));
    const store = useSessionStore.getState();
    store.setTab("proper");
    const first = "g1f3 g8f6 f3g1 f6g8";
    for (const move of `${first} ${first}`.split(" ")) expect(store.playProper(move)).toBe(true);
    store.setShapes([{ orig: "b1" }]);
    store.selectProper(first);
    expect(useSessionStore.getState().shapes).toEqual([]);
    await waitFor(() =>
      expect(sent.slice(-2)).toEqual([
        { annotations: [65] },
        { board: expect.objectContaining({ last: "f6g8", proper: true, line: first }) },
      ]),
    );
  });
  it("shows only the displayed line to a late student, follows Back and clears it on reset", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const view = (fen: string, line: string) =>
      act(() =>
        channels[0]?.({
          type: "view",
          me: 2,
          people,
          annotations: [],
          position: { ...position(fen), proper: true, last: line.split(" ").at(-1) ?? "", line },
        }),
      );
    const moves = () => screen.getByRole("region", { name: "Moves" });
    const e4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    view("rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "e2e4 e7e5");
    expect(moves().textContent?.replace(/\s/g, "")).toBe("1.e4e5");
    expect(moves().querySelector("[data-current]")).toHaveTextContent("e5");
    expect(moves().querySelector("button")).toBeNull();
    fireEvent.click(screen.getByText("e4"));
    expect(screen.getByTestId("session-status")).toHaveTextContent("White to move");
    view(e4, "e2e4");
    expect(moves()).not.toHaveTextContent("e5");
    view("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2", "e2e4 c7c5");
    expect(moves().textContent?.replace(/\s/g, "")).toBe("1.e4c5");
    expect(moves().querySelector("[data-current]")).toHaveTextContent("c5");
    view(`${start} w KQkq - 0 1`, "");
    expect(screen.queryByRole("region", { name: "Moves" })).toBeNull();
    expect(sent).toEqual([]);
  });
  it("plays each live move once and shows draws to students following the current line", async () => {
    const { channels, sent } = backend();
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const view = (fen: string, line: string, fivefold = false) =>
      act(() =>
        channels[0]?.({
          type: "view",
          me: 2,
          people,
          annotations: [],
          position: { ...position(fen), proper: true, last: line.split(" ").at(-1) ?? "", line, fivefold },
        }),
      );
    view("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1", "e2e4");
    expect(played).toEqual([]);
    expect(screen.getByTestId("session-status")).toHaveTextContent("Black to move");
    const reply = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    view(reply, "e2e4 e7e5");
    view(reply, "e2e4 e7e5");
    expect(played).toEqual(["move"]);
    expect(useSessionStore.getState().playProper("g1f3")).toBe(false);
    view(`${start} w KQkq - 16 9`, "g1f3 g8f6 f3g1 f6g8 ".repeat(4).trim(), true);
    expect(screen.getByTestId("session-status")).toHaveTextContent("Fivefold repetition — draw");
    // A stalemate from the normal starting position, reached in ten moves.
    view(
      "5bnr/4p1pq/4Qpkr/7p/7P/4P3/PPPP1PP1/RNB1KBNR b KQ - 2 10",
      "e2e3 a7a5 d1h5 a8a6 h5a5 h7h5 a5c7 a6h6 h2h4 f7f6 c7d7 e8f7 d7b7 d8d3 b7b8 d3h7 b8c8 f7g6 c8e6",
    );
    expect(screen.getByTestId("session-status")).toHaveTextContent("Stalemate — draw");
    expect(played).toEqual(["move"]);
    expect(sent).toEqual([]);
  });
  it("lets a student look back while the other tab updates, then follow again without publishing", async () => {
    const { channels, sent } = backend();
    renderWithMantine(<SessionsPage />);
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    const view = (board: SessionPosition_Serialize, annotations: number[]) =>
      act(() => channels[0]?.({ type: "view", me: 2, people, position: board, annotations }));
    const free = () => screen.getByRole("radio", { name: "Free mode" });
    const proper = () => screen.getByRole("radio", { name: "Proper mode" });
    view({ ...position(empty), flipped: true }, [0]);
    expect(free()).toBeChecked();
    const initial = { ...position(`${start} w KQkq - 0 1`), proper: true };
    view(initial, []);
    expect(proper()).toBeChecked();
    fireEvent.click(free());
    const board = () => screen.getByTestId("session-follow");
    expect(board()).toHaveAttribute("data-fen", empty);
    const after = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR";
    view({ ...position(`${after} b KQkq - 0 1`), proper: true, last: "e2e4", line: "e2e4" }, [65]);
    expect(free()).toBeChecked();
    expect(board()).toHaveAttribute("data-fen", empty);
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(useSessionStore.getState().shapes).toEqual([{ orig: "a1", brush: "green" }]);
    expect(screen.getByTestId("session-teacher-mode")).toHaveTextContent("Proper mode");
    fireEvent.click(proper());
    expect(board()).toHaveAttribute("data-fen", after);
    expect(screen.getByTestId("session-status")).toHaveTextContent("Black to move");
    expect(useSessionStore.getState().shapes).toEqual([{ orig: "b1", brush: "green" }]);
    view(position(empty), []);
    expect(free()).toBeChecked();
    fireEvent.click(proper());
    view(position(start), [0]);
    expect(proper()).toBeChecked();
    expect(board()).toHaveAttribute("data-fen", after);
    view(initial, []);
    expect(board()).toHaveAttribute("data-fen", start);
    view(position(empty), []);
    expect(free()).toBeChecked();
    expect(sent).toEqual([]);
    act(() => leaveSession());
    act(() => openSession(code));
    await screen.findByTestId("session-follow");
    fireEvent.click(proper());
    expect(board()).toHaveAttribute("data-fen", start);
    expect(useSessionStore.getState().playProper("e2e4")).toBe(false);
    expect(useSessionStore.getState().shapes).toEqual([]);
  });
  it("checks the code before joining, follows the teacher read-only, and lists the teacher before you", async () => {
    const { opened, updates, channels } = backend();
    renderWithMantine(<SessionsPage />);
    const input = screen.getByLabelText("Session code");
    fireEvent.change(input, { target: { value: "7KQ2-M9XA-3FD0" } });
    expect(screen.getByTestId("session-join")).toBeDisabled();
    expect(opened).toEqual([]);
    fireEvent.change(input, { target: { value: "7kq2m9xa3fd8" } });
    fireEvent.click(screen.getByTestId("session-join"));
    await screen.findByTestId("session-follow");
    expect(opened).toEqual([code]);
    expect(screen.getAllByTestId("session-person").map((p) => p.textContent)).toEqual([
      "AshaTeacher",
      "Meera(Me)",
      "Student 1",
    ]);
    expect(screen.queryByTestId("session-show-code")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear board" })).toBeNull();
    expect(screen.getByRole("radio", { name: "Free mode" })).toBeChecked();
    expect(screen.queryByTestId("editor-tools")).toBeNull();
    act(() =>
      channels[0]?.({
        type: "view",
        annotations: [],
        me: 2,
        people,
        position: { ...position("8/8/8/8/3N4/8/8/8"), last: "d4", flipped: true },
      }),
    );
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(useSessionStore.getState().board.lastMove).toEqual(["d4"]);
    fireEvent.click(screen.getByRole("button", { name: "Leave session" }));
    expect(screen.queryByTestId("board")).toBeNull();
    expect(updates).toEqual([]);
  });
  it("publishes in order, ignores an older board on a roster event, and ignores an ended room", async () => {
    const { updates, channels } = backend();
    openSession(null);
    await waitFor(() => expect(useClassroom.getState().me).toBe(0));
    const store = useSessionStore.getState();
    store.clear();
    store.flip();
    channels[0]?.({ type: "view", annotations: [], me: 0, people, position: position(start) });
    await waitFor(() => expect(updates).toEqual([position(empty), { ...position(empty), flipped: true }]));
    expect(useSessionStore.getState().board.placement).toEqual({});
    leaveSession();
    openSession(code);
    await waitFor(() => expect(useClassroom.getState().me).toBe(2));
    channels[0]?.({ type: "ended", message: "stale" });
    expect(useClassroom.getState().phase).toBe("live");
    channels[1]?.({ type: "ended", message: "Disconnected" });
    expect(useClassroom.getState().error).toBe("Disconnected");
  });
  it.each([
    { ...position(start), bar: true },
    { ...position(start), line: "e2e4" },
    { ...position(`${start} w KQkq - 0 1`), proper: true, last: "e2e4", line: "e2e4" },
    { ...position(`${start} w KQkq - 0 1`), proper: true, last: "e2e5", line: "e2e5" },
    { ...position(`${start} w KQkq - 0 1`), proper: true, last: "e2e4", line: "" },
    { ...position(`${start} w KQkq - 0 1`), proper: true, quality: "best" as const },
    { ...position(`${start} w KQkq - 0 1`), proper: true, score: { kind: "cp" as const, value: 100 } },
    { ...position(start), fingerprint: boardOfFen(empty) },
    position("broken"),
    { ...position(empty), last: "z4" },
    { ...position(empty), proper: true },
    { ...position(`${empty} w - - 0 1`), proper: true },
    { ...position(`${start} w KQkq - 0 1`), proper: true, last: "a1" },
    { ...position(`${start} b KQkq - 0 1`), proper: true, fingerprint: boardOfFen(`${start} w KQkq - 0 1`) },
  ])("rejects a bad snapshot %j", async (bad) => {
    const { channels, closed } = backend();
    openSession(code);
    await waitFor(() => expect(channels).toHaveLength(1));
    channels[0]?.({ type: "view", annotations: [], me: 2, people, position: bad });
    expect(useClassroom.getState().error).toMatch(/board check failed/);
    await waitFor(() => expect(closed).toHaveLength(1));
  });
  it("returns to the join screen on a failed start", async () => {
    mockCommands({
      classroomOpen: () => {
        throw new Error("Cannot connect");
      },
      classroomLeave: () => null,
    });
    renderWithMantine(<SessionsPage />);
    fireEvent.click(screen.getByTestId("session-start"));
    expect(await screen.findByTestId("session-error")).toHaveTextContent("Cannot connect");
    expect(screen.getByTestId("session-start")).toBeEnabled();
  });
});

it.each([null, code])(
  "locks the name through connecting and joining and releases on session end (%s)",
  async (invitation) => {
    const { channels } = backend();
    renderWithMantine(<PlayerNameSetting />);
    const name = screen.getByTestId("settings-player-name");
    expect(name).toBeEnabled();
    act(() => openSession(invitation));
    expect(name).toBeDisabled();
    await waitFor(() => expect(channels).toHaveLength(1));
    expect(name).toBeDisabled();
    act(() => channels[0]?.({ type: "ended", message: "Disconnected" }));
    expect(name).toBeEnabled();
  },
);

describe("the teacher's engine help, when a search ends with no line", () => {
  /** Answers every search at once with a move and no line (an engine with its own book, or no PV). */
  class NoLines implements EngineTransport {
    readonly sent: string[] = [];
    stopped = false;
    #handlers: TransportHandlers | null = null;
    async start(handlers: TransportHandlers) {
      this.#handlers = handlers;
    }
    #answer(...lines: string[]) {
      setTimeout(() => {
        for (const line of lines) this.#handlers?.onLine(line);
      }, 0);
    }
    async send(line: string) {
      this.sent.push(line);
      const command = line.split(" ")[0];
      if (command === "uci") this.#answer("id name No lines", "uciok");
      else if (command === "isready") this.#answer("readyok");
      else if (command === "go") this.#answer("bestmove a2a3");
      else if (command === "quit") await this.stop();
    }
    async stop() {
      if (this.stopped) return;
      this.stopped = true;
      setTimeout(() => this.#handlers?.onExit(0), 0);
    }
  }

  let stopAnalysis: (() => void) | null = null;
  afterEach(() => {
    stopAnalysis?.();
    stopAnalysis = null;
  });

  /** The analysis (a new engine process per start) and the teacher's Proper tab with shared marks. */
  function teach(engine: () => EngineTransport & { sent: string[]; stopped: boolean }) {
    vi.useFakeTimers();
    const engines: ReturnType<typeof engine>[] = [];
    stopAnalysis = startAnalysis({
      engine: () => ({ id: 1 }),
      createTransport: () => {
        const t = engine();
        engines.push(t);
        return t;
      },
      subscribeEngine: () => () => undefined,
      sizes: async () => ({ threads: 1, hashMb: 64 }),
      timeLimitMs: TIME_LIMIT_MS.desktop,
    });
    useSessionStore.setState({ started: true, tab: "proper", shareMarks: true });
    renderWithMantine(<ProperInfo teacher />);
    return {
      engines,
      positions: () => engines.flatMap((e) => e.sent).filter((line) => line.startsWith("position ")),
    };
  }
  /** Lets `ms` pass in steps, the page answering what each step changed. */
  async function pass(ms: number, step = 10) {
    for (let t = 0; t < ms; t += step) await act(() => vi.advanceTimersByTimeAsync(step));
  }
  const play = (...moves: string[]) =>
    act(() => {
      for (const uci of moves) expect(useSessionStore.getState().playProper(uci)).toBe(true);
    });

  it("an engine that gives no line: after 1.e4 each of the two positions is searched once", async () => {
    const { positions } = teach(() => new NoLines());
    await pass(50);
    play("e2e4");
    await pass(500);
    expect(positions()).toEqual(["position startpos", "position startpos moves e2e4"]);
  });

  it("an engine that never answers: each position's search ends at the time limit once, and then they stop", async () => {
    const { positions, engines } = teach(() => new FakeEngineTransport({ silentSearch: true }));
    await pass(50);
    play("e2e4");
    // Each search ends at the minute, its engine closed 5 s later for ignoring the stop.
    await pass(8 * (TIME_LIMIT_MS.desktop + STOP_GRACE_MS), 65_000);
    expect(positions()).toEqual(["position startpos", "position startpos moves e2e4"]);
    expect(engines.map((e) => e.stopped)).toEqual([true, true]);
  });

  it("Reset board: a position with no line in the last game is searched again in the new one", async () => {
    const { positions } = teach(() => new NoLines());
    await pass(50);
    play("e2e4");
    await pass(50);
    act(() => useSessionStore.getState().resetProper());
    await pass(50);
    // A quick reply: the position after 1.e4 is skipped, and searched before the one after 1...e5.
    play("e2e4", "e7e5");
    await pass(100);
    expect(positions()).toEqual([
      "position startpos",
      "position startpos moves e2e4",
      "position startpos", // the new game
      "position startpos moves e2e4",
      "position startpos moves e2e4 e7e5",
    ]);
  });

  it("a position with no line among positions with lines is searched once, not in turns", async () => {
    /** Lines (depth 14) for every position but the one after 1.e4, which gets none. */
    class Mixed extends NoLines {
      #handlers: TransportHandlers | null = null;
      #position = "";
      override async start(handlers: TransportHandlers) {
        this.#handlers = handlers;
        return super.start(handlers);
      }
      override async send(line: string) {
        if (line.startsWith("position ")) this.#position = line;
        if (line.startsWith("go ") && this.#position !== "position startpos moves e2e4") {
          this.sent.push(line);
          setTimeout(() => {
            this.#handlers?.onLine("info depth 14 seldepth 14 multipv 1 score cp 20 nodes 1 pv a2a3");
            this.#handlers?.onLine("bestmove a2a3");
          }, 0);
          return;
        }
        return super.send(line);
      }
    }
    const { positions } = teach(() => new Mixed());
    await pass(50);
    play("e2e4", "e7e5"); // a quick reply: the position after 1.e4 is searched first
    await pass(500);
    expect(positions()).toEqual([
      "position startpos",
      "position startpos moves e2e4",
      "position startpos moves e2e4 e7e5",
    ]);
  });

  it("Reset board on the starting position: the new game starts there, and that search stands", async () => {
    const { positions } = teach(() => new NoLines());
    await pass(50);
    act(() => useSessionStore.getState().resetProper());
    await pass(50);
    play("e2e4", "e7e5");
    await pass(100);
    expect(positions()).toEqual([
      "position startpos",
      "position startpos moves e2e4", // skipped by the quick reply, searched first
      "position startpos moves e2e4 e7e5",
    ]);
  });
});
