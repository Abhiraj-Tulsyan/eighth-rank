// The online screens in the whole app (the real routes, stores and components), with Rust's side
// stood in for by the browser tests' mock (src/test/e2e/onlineMock.ts). Moves are made through the
// store (jsdom cannot drag pieces); the browser tests (e2e/online.spec.ts) play them on the board.
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OnlineAlerts } from "@/android/OnlineAlerts";
import { resetAppStore } from "@/app/appStore";
import { resetTransportFactory, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { useBoardView } from "@/features/game/boardView";
import { useGameStore } from "@/features/game/gameStore";
import { openSavedGame } from "@/features/games/deleteGame";
import { useClassroom } from "@/features/sessions/classroom";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { setUpdaterBackend } from "@/features/updates/updater";
import { type RequiredState, useUpdateStore } from "@/features/updates/updateStore";
import { setClipboardWriter } from "@/lib/clipboard";
import { unanswered, useFamily } from "@/lib/family";
import { setLinkOpener } from "@/lib/links";
import { mockAppCommands } from "@/test/appCommands";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { oneBoard } from "@/test/onlineOneBoard";
import { renderApp, renderWithMantine } from "@/test/render";
import { nativeOnline, type OnlineBackend, setOnlineBackend } from "./backend";
import { boardOfFen } from "./board";
import { callOf, useCallStore } from "./callStore";
import { PhoneBoards, summarize } from "./OnlineBoards";
import { OnlineGameView } from "./OnlineGame";
import { type Board, setMonotonicClock, useOnlineStore, yourMove } from "./onlineStore";

let hooks: OnlineHooks;
let backend: OnlineBackend;
let copied: string[];
let opened: string[];
let installs: number;

function install(params = ""): void {
  const mock = installOnlineMock(new URLSearchParams(params));
  hooks = mock.hooks;
  backend = mock.backend;
  setOnlineBackend(backend);
}

beforeEach(async () => {
  resetAppStore();
  await useEngineStore.getState().stop();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  useGameStore.getState().newBoard();
  const stored = new Map<string, string>([
    ["blindfold.voiceOffered", "true"],
    ["updates.checkOnStart", "false"],
  ]);
  mockAppCommands({
    appInfo: () => ({
      version: "0.1.0",
      dataDir: "/data",
      database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
    }),
    settingsGetAll: () => [...stored].map(([key, valueJson]) => ({ key, valueJson })),
    settingsSet: ({ key, valueJson }) => {
      stored.set(key, valueJson);
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesSave: () => "row-1",
    gamesList: () => [],
    myPuzzlesDueCount: () => 0,
    errorReportsPending: () => [],
  });
  setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
  installs = 0;
  setUpdaterBackend({
    check: async () => ({ kind: "upToDate", current: "0.1.0" }),
    download: async () => undefined,
    backUp: async () => undefined,
    install: async () => {
      installs += 1;
      return { version: "0.3.1", previousVersion: "0.1.0", backupPath: null, previousReleaseUrl: "" };
    },
    restart: async () => undefined,
    prepare: async () => {
      throw new Error("no required update here");
    },
    quit: async () => undefined,
  });
  copied = [];
  setClipboardWriter(async (text) => void copied.push(text));
  opened = [];
  setLinkOpener(async (url) => void opened.push(url));
  install();
});

afterEach(() => {
  resetTransportFactory();
});

const NEWER = {
  currentVersion: "0.1.0",
  version: "0.7.1",
  notes: "### Required\n\n- Fixes a way to cheat in online games.",
  date: null,
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.7.1",
  install: { kind: "appImage" as const, canInstall: true, reason: null },
  critical: false,
  required: false,
};
const REQUIRED = { ...NEWER, critical: true, required: true };

const settle = (ms = 20) => act(() => new Promise((done) => setTimeout(done, ms)));
/** The store as one game sees it (the main board): only the calls are mapped (src/test/onlineOneBoard.ts). */
const store = oneBoard;

async function openApp(params = "") {
  if (params) install(params);
  const app = renderApp("/");
  await screen.findByText("Stockfish 19 ready", {}, { timeout: 3000 });
  return app;
}

async function openDialog() {
  fireEvent.click(await screen.findByRole("button", { name: /^Play a friend online/ }));
  const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
  return dialog;
}

async function startGame(color: "white" | "black" = "white") {
  const dialog = await openDialog();
  await within(dialog).findByText("Create a game");
  fireEvent.click(within(dialog).getByText(color === "white" ? "White" : "Black"));
  fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
  await within(dialog).findByTestId("online-code-text");
  await act(async () => hooks.friendJoins());
  await screen.findByTestId("online-game");
}

const move = async (from: string, to: string) => {
  await act(async () => void store().tryMove(from as never, to as never));
  await settle();
};
const friendDoes = async (action: () => void) => {
  await act(async () => action());
  await settle();
};

describe("the Play page", () => {
  it("offers Play a friend online only where this build can play online", async () => {
    // A build without the online commands does not offer it.
    setOnlineBackend({ ...nativeOnline, available: false });
    const first = renderApp("/");
    await screen.findByText("Stockfish 19 ready", {}, { timeout: 3000 });
    expect(screen.queryByRole("button", { name: /^Play a friend online/ })).toBeNull();
    first.unmount();
    // This build has them (the Rust commands are registered), so it does.
    setOnlineBackend(nativeOnline);
    renderApp("/");
    const button = await screen.findByRole("button", { name: /^Play a friend online/ }, { timeout: 3000 });
    expect(button).toHaveAccessibleName("Play a friend online");
  });

  it("opens the dialog: the gate, then Create and Join", async () => {
    await openApp();
    let answer: () => void = () => undefined;
    setOnlineBackend({
      ...backend,
      gate: () =>
        new Promise((done) => {
          answer = () => done({ kind: "ok", version: "0.1.0" });
        }),
    });
    const button = await screen.findByRole("button", { name: /^Play a friend online/ });
    expect(button).toHaveAccessibleName("Play a friend online");
    const dialog = await openDialog();
    expect(within(dialog).getByTestId("online-gate-checking")).toHaveTextContent(
      "Checking that this is the newest 8th Rank…",
    );
    expect(within(dialog).queryByText("Create a game")).toBeNull();
    await act(async () => answer());
    await within(dialog).findByText("Create a game");
    fireEvent.click(within(dialog).getByText("Join a game"));
    expect(within(dialog).getByRole("textbox", { name: /Game code/ })).toBeInTheDocument();
  });
});

describe("the version gate", () => {
  it("Update installs the newer version from Settings → Updates", async () => {
    const { router } = await openApp("onlineGate=update");
    const dialog = await openDialog();
    expect(await within(dialog).findByTestId("online-gate")).toHaveTextContent(
      "Online play needs the newest 8th Rank (0.3.1). You have 0.1.0.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Update" }));
    await waitFor(() => expect(router.state.location.hash).toBe("updates"));
    await waitFor(() => expect(installs).toBe(1));
    expect(store().dialogOpen).toBe(false);
  });

  it("a .deb install gets the release page; Close closes", async () => {
    await openApp("onlineGate=manual");
    const dialog = await openDialog();
    const link = await within(dialog).findByRole("link", { name: "Open the page of version 0.3.1" });
    fireEvent.click(link);
    await waitFor(() =>
      expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1"]),
    );
    expect(within(dialog).queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(store().dialogOpen).toBe(false));
  });

  it("GitHub unreachable, or the gate failing: Retry asks again", async () => {
    await openApp("onlineGate=unreachable");
    const dialog = await openDialog();
    expect(await within(dialog).findByTestId("online-gate")).toHaveTextContent(
      "Online play needs to check for the newest version first.",
    );
    setOnlineBackend({
      ...backend,
      gate: () => Promise.reject({ kind: "online", message: "online: broken" }),
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Retry" }));
    expect(await within(dialog).findByText("The check did not work: online: broken")).toBeInTheDocument();
  });
});

describe("the gate's answer, for a required update found before", () => {
  const found = (required: RequiredState) =>
    act(() => useUpdateStore.setState({ status: { kind: "idle" }, required }));

  it.each([
    ["another version", { kind: "updateNeeded", update: { ...NEWER, version: "0.7.2" } }],
    ["nothing newer", { kind: "ok", version: "0.1.0" }],
  ] as const)("%s: it blocks nobody any more, also when the window is only closed", async (_, answer) => {
    await openApp();
    await startGame();
    found({ kind: "ready", update: REQUIRED, confirmed: "downloaded", blocked: false });
    setOnlineBackend({ ...backend, gate: async () => answer });
    fireEvent.click(screen.getByTestId("online-new-board"));
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    await settle();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(store().dialogOpen).toBe(false));
    await friendDoes(() => hooks.friendResigns());
    expect(await screen.findByTestId("game-over")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Update required" })).toBeNull();
    if (answer.kind === "updateNeeded")
      expect(screen.getByTestId("update-notice")).toHaveTextContent("Version 0.7.2 is available");
  });

  it("an answer from before it was found says nothing about it", async () => {
    const { router } = await openApp();
    const dialog = await openDialog();
    await within(dialog).findByText("Create a game");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(store().dialogOpen).toBe(false));
    found({ kind: "confirming", update: REQUIRED });
    await act(() => router.navigate({ to: "/games" }));
    await act(() => router.navigate({ to: "/" }));
    await screen.findByRole("button", { name: /^Play a friend online/ });
    expect(useUpdateStore.getState().required.kind).toBe("confirming");
  });
});

describe("Create a game", () => {
  it("the tiles, a custom time, the colour; the code with Copy; the friend's arrival; a wrong code; leaving", async () => {
    await openApp();
    const dialog = await openDialog();
    await within(dialog).findByText("Create a game");
    expect(within(dialog).queryByRole("radio", { name: /^No clock/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("radio", { name: /^Custom/ }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Minutes" }), { target: { value: "" } });
    expect(within(dialog).getByRole("button", { name: "Create game" })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Minutes" }), { target: { value: "7" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Seconds per move" }), {
      target: { value: "2" },
    });
    fireEvent.click(within(dialog).getByText("Random"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
    const code = await within(dialog).findByTestId("online-code-text");
    expect(within(dialog).getByTestId("online-code-life")).toHaveTextContent(
      "7+2, you play a colour drawn at random. The code works for 30 min more.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy" }));
    await within(dialog).findByRole("button", { name: "Copied" });
    expect(copied).toEqual([code.textContent]);
    await friendDoes(() => hooks.friendEntering());
    expect(within(dialog).getByTestId("online-waiting")).toHaveTextContent(
      "Your friend is entering the code…",
    );
    await friendDoes(() => hooks.wrongCodeTried());
    expect(within(dialog).getByTestId("online-new-code")).toHaveTextContent(
      "Someone entered a wrong code. Here is a new one.",
    );
    await friendDoes(() => hooks.friendLeftBeforeStart());
    expect(within(dialog).getByText(/Your friend left before the game started/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(store().dialogOpen).toBe(false));
    expect(hooks.calls().leave).toBe(1);
  });

  it("a code that cannot be copied says so", async () => {
    setClipboardWriter(() => Promise.reject(new Error("denied")));
    await openApp();
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Copy" }));
    expect(
      await within(dialog).findByText("The code could not be copied. Select it and copy it by hand."),
    ).toBeInTheDocument();
  });

  it("the relay unreachable, then Retry gives a code; a code that ran out; one that could not be made", async () => {
    await openApp();
    hooks.nextCreate("unreachable");
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    expect(await within(dialog).findByTestId("online-create-ended")).toHaveTextContent(
      /^Cannot reach the online play server/,
    );
    // Back goes to the choices; Retry makes the same game again.
    fireEvent.click(within(dialog).getByRole("button", { name: "Back" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    await within(dialog).findByTestId("online-retry");
    hooks.nextCreate("waiting");
    fireEvent.click(within(dialog).getByTestId("online-retry"));
    await within(dialog).findByTestId("online-code-text");
    await friendDoes(() => hooks.end({ kind: "codeExpired" }));
    expect(within(dialog).getByTestId("online-create-ended")).toHaveTextContent(/30 minutes are over/);
    fireEvent.click(within(dialog).getByRole("button", { name: "Make a new code" }));
    setOnlineBackend({
      ...backend,
      create: () => Promise.reject({ kind: "online", message: "online: one game at a time" }),
    });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    expect(await within(dialog).findByTestId("online-create-ended")).toHaveTextContent(
      "The game could not be made: online: one game at a time",
    );
  });

  it("online play full for today, on Create and on Join: when it opens again, how a donation helps, and Support 8th Rank under it; no Support for other ends", async () => {
    // The relay's next opening is 3 h 12 min away (the mock's).
    const full =
      /^Online play is full for today\. It opens again at .+ \(in 3 h 12 min\)\. 8th Rank is free and open source, and online games have network costs\. Your donation helps us raise the limit for everyone\.$/;
    const support = "https://buymeacoffee.com/abhiraj_tulsyan";
    await openApp();
    hooks.nextCreate("full");
    let dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    expect(await within(dialog).findByTestId("online-create-ended")).toHaveTextContent(full);
    fireEvent.click(within(dialog).getByTestId("online-full-support"));
    await settle();
    expect(opened).toEqual([support]);

    expect(within(dialog).queryByText("Make a new code")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Play a friend online" })).toBeNull());
    dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    hooks.nextJoin("full");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(await within(dialog).findByTestId("online-join-ended")).toHaveTextContent(full);
    fireEvent.click(within(dialog).getByTestId("online-full-support"));
    await settle();
    expect(opened).toEqual([support, support]);

    // A code not in use: its own words, no Support button.
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Play a friend online" })).toBeNull());
    dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    hooks.nextJoin("notFound");
    fireEvent.change(await within(dialog).findByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(await within(dialog).findByTestId("online-join-ended")).toHaveTextContent(
      "This code is not in use. Ask your friend for a new one.",
    );
    expect(within(dialog).queryByTestId("online-full-support")).toBeNull();
  });
});

describe("Join a game", () => {
  it("catches typing mistakes, then shows the invitation; Join starts the game", async () => {
    await openApp();
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    const box = within(dialog).getByRole("textbox", { name: /Game code/ });
    fireEvent.change(box, { target: { value: "03rj0xdwt5hb" } });
    expect(box).toHaveValue("03RJ-0XDW-T5HB");
    expect(
      within(dialog).getByText("There is a typing mistake in this code. Check it with your friend."),
    ).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "03RJ-0XDW-T5HA-00" } });
    expect(within(dialog).getByText("That is too long: a code has 12 characters.")).toBeInTheDocument();
    fireEvent.change(box, { target: { value: "03RJ-0XDW-T5HA" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(await within(dialog).findByTestId("online-invitation")).toHaveTextContent("5+3, you play Black");
    fireEvent.click(within(dialog).getByRole("button", { name: "Join" }));
    await screen.findByTestId("online-game");
    expect(screen.getByTestId("game-status")).toHaveTextContent("Your friend's move");
  });

  it("Join asks for the board's name on the first game too: the code's first four characters once the code is typed, until another name is typed", async () => {
    await openApp();
    const dialog = await openDialog();
    const name = () => within(dialog).getByRole("textbox", { name: "Game name (optional)" });
    // The first game's Create has no name (the pencil renames it): its window fits the smallest windows.
    await within(dialog).findByText("Create a game");
    expect(within(dialog).queryByRole("textbox", { name: "Game name (optional)" })).toBeNull();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    expect(name()).toHaveValue("");
    expect(name()).toHaveAttribute("placeholder", "The code's first four characters");
    const code = within(dialog).getByRole("textbox", { name: /Game code/ });
    fireEvent.change(code, { target: { value: "03RJ-0XDW-T5H" } });
    expect(name()).toHaveValue("");
    fireEvent.change(code, { target: { value: "03RJ-0XDW-T5HA" } });
    expect(name()).toHaveValue("03RJ");
    fireEvent.change(name(), { target: { value: "Rahul" } });
    expect(name()).toHaveValue("Rahul");
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    await within(dialog).findByTestId("online-invitation");
    fireEvent.click(within(dialog).getByRole("button", { name: "Join" }));
    await screen.findByTestId("online-game");
    expect(screen.getByTestId("online-board-name")).toHaveTextContent("Rahul");
  });

  it("says why a code cannot be used, and goes back to the box", async () => {
    await openApp();
    hooks.nextJoin("notFound");
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.submit(
      within(dialog)
        .getByRole("textbox", { name: /Game code/ })
        .closest("form") as HTMLFormElement,
    );
    expect(await within(dialog).findByTestId("online-join-ended")).toHaveTextContent(
      "This code is not in use. Ask your friend for a new one.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Enter another code" }));
    hooks.nextJoin("creatorAway");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    await within(dialog).findByTestId("online-join-ended");
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    setOnlineBackend({
      ...backend,
      join: () => Promise.reject({ kind: "online", message: "online: one game at a time" }),
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(await within(dialog).findByTestId("online-join-ended")).toHaveTextContent(
      "Joining did not work: online: one game at a time",
    );
  });

  it("the relay unreachable: Retry tries the same code again; Cancel while finding goes back", async () => {
    await openApp();
    hooks.nextJoin("unreachable");
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(await within(dialog).findByTestId("online-join-ended")).toHaveTextContent(
      /^Cannot reach the online play server/,
    );
    hooks.nextJoin("invitation");
    fireEvent.click(within(dialog).getByTestId("online-retry"));
    expect(await within(dialog).findByTestId("online-invitation")).toHaveTextContent("5+3, you play Black");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    // While a code is being looked up, Cancel goes back to the box.
    let found: () => void = () => undefined;
    setOnlineBackend({ ...backend, join: () => new Promise((done) => (found = () => done("0".repeat(32)))) });
    fireEvent.change(await within(dialog).findByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    expect(
      await within(dialog).findByText("Finding your friend's game (03RJ-0XDW-T5HA)…"),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(await within(dialog).findByRole("textbox", { name: /Game code/ })).toBeInTheDocument();
    await act(async () => found());
    // Unreachable from Join, then Enter another code.
    setOnlineBackend(backend);
    hooks.nextJoin("unreachable");
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    await within(dialog).findByTestId("online-retry");
    fireEvent.click(within(dialog).getByRole("button", { name: "Enter another code" }));
    expect(await within(dialog).findByRole("textbox", { name: /Game code/ })).toBeInTheDocument();
  });
});

function PhoneGame({ id }: { id: string }) {
  const session = useOnlineStore((state) => state.boards[id]?.session);
  return session ? (
    <OnlineGameView id={id} openInAnalysis={() => {}} phoneHeader={() => null} tile={false} />
  ) : null;
}

describe("the online game", () => {
  it.each(["Chat", "Voice call"])(
    "lets a restricted phone player dismiss and decline %s without accepting",
    async (action) => {
      await openApp();
      await startGame();
      useFamily.setState({ ...unanswered, age: "child", safety: true }, true);
      const id = hooks.ids()[0] as string;
      const { container } = renderWithMantine(<PhoneGame id={id} />);
      const control = () => within(container).getByRole("button", { name: action });
      expect(control()).toBeDisabled();
      const chat = action === "Chat";
      const presses = () => (chat ? hooks.chatPresses() : hooks.callPresses());
      await friendDoes(() => (chat ? hooks.friendInvitesChat() : hooks.friendCalls()));
      if (chat) fireEvent.click(control());
      const dialog = () => screen.queryByRole("dialog", { name: chat ? "Game chat" : "Voice call" });
      for (const response of ["Close", "Decline"]) {
        if (response === "Decline") fireEvent.click(control());
        const notice = await screen.findByText(/Chat and Talk are off/);
        await waitFor(() => expect(notice).toBeVisible());
        const popup = within(dialog() as HTMLElement);
        expect(popup.queryByRole("button", { name: /Accept/ })).toBeNull();
        fireEvent.click(popup.getByText(response));
        await waitFor(() => expect(dialog()).toBeNull());
        expect(presses()).toEqual(response === "Close" ? [] : ["decline"]);
      }
      expect(control()).toBeDisabled();
    },
  );

  it("lets the phone user minimise a pending invitation, return to the same chat and close call controls", async () => {
    await openApp();
    await startGame();
    const id = hooks.ids()[0] as string;
    const { container } = renderWithMantine(
      <OnlineGameView id={id} openInAnalysis={() => {}} phoneHeader={() => null} tile={false} />,
    );
    const tap = (name: string) => fireEvent.click(within(container).getByRole("button", { name }));
    tap("Chat");
    const dialog = await screen.findByRole("dialog", { name: "Game chat" });
    fireEvent.click(within(dialog).getByTestId("online-chat-invite"));
    fireEvent.click(await within(dialog).findByText("Minimise"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Game chat" })).toBeNull());
    await move("e2", "e4");
    tap("Back");
    expect(within(container).getByRole("button", { name: "Forward" })).toBeEnabled();
    tap("Forward");
    tap("Chat");
    const reopened = await screen.findByRole("dialog", { name: "Game chat" });
    await waitFor(() => expect(within(reopened).getByTestId("online-chat-waiting")).toBeVisible());
    fireEvent.click(within(reopened).getByRole("button", { name: "Close chat" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Game chat" })).toBeNull());
    tap("Voice call");
    const call = await screen.findByRole("dialog", { name: "Voice call" });
    fireEvent.click(within(call).getByRole("button", { name: "Close call controls" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Voice call" })).toBeNull());
    expect(useOnlineStore.getState().boards[id]?.chatConsent?.phase).toBe("inviting");
    tap("Game menu");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Leave" }));
    // The desktop dialog can mount first. Wait for the phone's own instructions.
    const phone = await screen.findByRole("dialog", { description: /Tap Online in Play to return/ });
    fireEvent.click(within(phone).getByRole("button", { name: "Stay" }));
    expect(useOnlineStore.getState().confirmLeave).toBeNull();
  });

  it("lets a phone user abort from the menu and reopen the result before leaving", async () => {
    await openApp();
    await startGame();
    const id = hooks.ids()[0] as string;
    const { container } = renderWithMantine(<PhoneGame id={id} />);
    const phone = within(container);
    fireEvent.click(phone.getByRole("button", { name: "Game menu" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Abort" }));
    await settle();
    const card = await phone.findByTestId("game-over");
    expect(card).toHaveTextContent("You aborted the game");
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(phone.getByTestId("online-result")).toHaveTextContent("Game aborted");
    fireEvent.click(phone.getByRole("button", { name: "Game result" }));
    fireEvent.click(within(await phone.findByTestId("game-over")).getByTestId("online-card-leave"));
    await settle();
    expect(useOnlineStore.getState().boards[id]).toBeUndefined();
  });

  it("keeps the phone away timer with the friend after a flip and omits delivery receipts", async () => {
    await openApp();
    await startGame();
    const id = hooks.ids()[0] as string;
    await move("e2", "e4");
    await waitFor(() =>
      expect(useOnlineStore.getState().boards[id]?.session?.lastMove?.state).toBe("delivered"),
    );
    const { container } = renderWithMantine(
      <OnlineGameView id={id} openInAnalysis={() => {}} phoneHeader={() => null} tile={false} />,
    );
    const phone = within(container);
    const friend = phone.getByTestId("clock-black");
    await friendDoes(() => hooks.friendAway());
    expect(within(friend).getByText(/^Away · 0:0\d$/)).toBeVisible();
    expect(phone.queryByTestId("online-connection")).toBeNull();
    expect(phone.queryByTestId("online-sending")).toBeNull();
    expect(friend.closest("[data-board-top]")).not.toBeNull();
    fireEvent.click(phone.getByRole("button", { name: "Flip board" }));
    expect(within(phone.getByTestId("clock-black")).getByText(/^Away · /)).toBeVisible();
    expect(phone.getByTestId("clock-black").closest("[data-board-panel]")).not.toBeNull();
    await friendDoes(() => hooks.friendBack());
    expect(phone.queryByText(/^Away · /)).toBeNull();
    await friendDoes(() => hooks.drop());
    expect(phone.getByTestId("online-connection")).toHaveTextContent("Reconnecting");
  });

  it("shows whose move it is, the connection, how far your move got, and the friend away or lost", async () => {
    await openApp();
    await startGame();
    expect(screen.getByTestId("players")).toHaveTextContent("You");
    expect(screen.getByTestId("time-control")).toHaveTextContent("10+0"); // the remembered choice
    expect(screen.getByTestId("game-status")).toHaveTextContent("Your move");
    expect(screen.getByTestId("game-status")).toHaveTextContent("The clocks start after White's first move.");
    expect(screen.getByTestId("online-connection")).toHaveTextContent("Connected · 120 ms");
    await move("e2", "e4");
    await waitFor(() =>
      expect(screen.getByTestId("online-sending")).toHaveTextContent("Your friend's app has your move"),
    );
    expect(screen.getByTestId("game-status")).toHaveTextContent("Your friend's move");
    await friendDoes(() => hooks.friendAway());
    expect(screen.getByTestId("online-connection")).toHaveTextContent(/^Your friend is away \(0:0\d\)$/);
    await friendDoes(() => hooks.friendBack());
    await friendDoes(() => hooks.friendSilent());
    expect(screen.getByTestId("online-connection")).toHaveTextContent(/seems lost/);
    // A message from them: not lost after all.
    await friendDoes(() => hooks.friendMove("e7e5"));
    expect(screen.getByTestId("online-connection")).toHaveTextContent("Connected · 120 ms");
    await friendDoes(() => hooks.drop());
    expect(screen.getByTestId("online-connection")).toHaveTextContent("Reconnecting…");
    await friendDoes(() => hooks.reconnect());
    await friendDoes(() => hooks.latency(950));
    expect(screen.getByTestId("online-connection")).toHaveTextContent("Slow connection · 950 ms");
  });

  it("draw offers: yours, the friend's answered, accepted", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    fireEvent.click(screen.getByTestId("online-offer-draw"));
    await settle();
    expect(screen.getByTestId("online-your-offer")).toHaveTextContent("You offered a draw.");
    await friendDoes(() => hooks.friendAnswersDraw(false));
    expect(screen.getByTestId("online-offer-draw")).toBeDisabled();
    await move("g1", "f3");
    await friendDoes(() => hooks.friendOffersDraw());
    expect(screen.getByTestId("online-offer-draw")).toHaveTextContent("Accept draw");
    fireEvent.click(screen.getByTestId("online-draw-decline"));
    await settle();
    expect(screen.queryByTestId("online-draw-offer")).toBeNull();
    await friendDoes(() => hooks.friendMove("b8c6"));
    await move("f1", "b5");
    await friendDoes(() => hooks.friendOffersDraw());
    fireEvent.click(screen.getByTestId("online-draw-accept"));
    await settle();
    expect(await screen.findByTestId("game-over")).toHaveTextContent("Draw");
  });

  it("an end waits while a stamp of ours is unconfirmed: no result until the log is settled (§9)", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    // Our move's receipt is late: its stamp is not known yet, and the friend resigns meanwhile.
    hooks.holdReceipts();
    await move("g1", "f3");
    await friendDoes(() => hooks.friendResigns());
    expect(store().session?.settled).toBe(false);
    expect(screen.getByTestId("online-pending")).toHaveTextContent(
      "The game is over. Waiting for your friend's app to confirm the result.",
    );
    expect(screen.queryByTestId("online-result")).toBeNull();
    expect(screen.queryByTestId("game-over")).toBeNull();
    // Nothing is saved finished before it is final.
    expect(screen.queryByTestId("online-card-rematch")).toBeNull();
    await friendDoes(() => hooks.releaseReceipts());
    expect(screen.queryByTestId("online-pending")).toBeNull();
    expect(screen.getByTestId("online-result")).toHaveTextContent("You won!: Your friend resigned · 1-0");
    expect(await screen.findByTestId("game-over")).toHaveTextContent("You won!");
  });

  it("a required update confirmed during an online game waits until the game is over, then blocks", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    const update = REQUIRED;
    // The check (here: online play's) found it and it was confirmed genuine meanwhile.
    act(() =>
      useUpdateStore.setState({
        status: { kind: "available", update },
        notice: "0.7.1",
        required: { kind: "ready", update, confirmed: "downloaded", blocked: false },
      }),
    );
    await settle();
    // The game goes on undisturbed: the board and the panel are there, nothing blocks.
    expect(screen.queryByRole("dialog", { name: "Update required" })).toBeNull();
    expect(screen.getByTestId("online-game")).toBeInTheDocument();
    expect(screen.getByTestId("update-notice")).toHaveTextContent("Version 0.7.1 is required");
    await friendDoes(() => hooks.friendMove("e7e5"));
    expect(screen.queryByRole("dialog", { name: "Update required" })).toBeNull();
    // The game ends: now it blocks.
    await friendDoes(() => hooks.friendResigns());
    expect(await screen.findByRole("dialog", { name: "Update required" })).toHaveTextContent(
      "This version of 8th Rank has a problem that is fixed in 0.7.1.",
    );
    expect(screen.queryByTestId("online-game")).toBeNull();
  });

  it("a closed result stays closed when you leave the page; the rematch has its own, as many moves long", async () => {
    const { router } = await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendResigns());
    fireEvent.click(within(await screen.findByTestId("game-over")).getByRole("button", { name: "Close" }));
    await act(async () => router.navigate({ to: "/games" }));
    await waitFor(() => expect(screen.queryByTestId("online-game")).toBeNull());
    await act(async () => router.navigate({ to: "/online" }));
    await screen.findByTestId("online-game");
    expect(screen.queryByTestId("game-over")).toBeNull();
    await friendDoes(() => hooks.friendOffersRematch());
    fireEvent.click(await screen.findByTestId("online-rematch-accept"));
    await settle();
    await friendDoes(() => hooks.friendMove("e2e4"));
    await friendDoes(() => hooks.friendResigns());
    expect(await screen.findByTestId("game-over")).toHaveTextContent("You won!");
  });

  it("abort, then rematch from the card; the friend declines, then leaves", async () => {
    await openApp();
    await startGame();
    fireEvent.click(screen.getByTestId("online-abort"));
    await settle();
    const card = await screen.findByTestId("game-over");
    expect(card).toHaveTextContent("Game aborted");
    expect(card).toHaveTextContent("You aborted the game");
    fireEvent.click(within(card).getByTestId("online-card-rematch"));
    await settle();
    expect(card).toHaveTextContent("Rematch offered. Waiting for your friend…");
    await friendDoes(() => hooks.friendAnswersRematch(false));
    expect(card).toHaveTextContent("Your friend declined the rematch.");
    // Closed, the card's buttons are in the panel.
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    expect(screen.getByTestId("online-rematch")).toHaveTextContent("Rematch");
    await friendDoes(() => hooks.friendLeaves());
    expect(screen.getByTestId("online-ended")).toHaveTextContent("Your friend left.");
    expect(screen.queryByTestId("online-rematch")).toBeNull();
  });

  it("resign from the menu; the friend's rematch accepted from the panel; colours swap", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    fireEvent.click(screen.getByTestId("online-resign"));
    fireEvent.click(await screen.findByTestId("online-resign-confirm"));
    await settle();
    const card = await screen.findByTestId("game-over");
    expect(card).toHaveTextContent("Your friend won");
    expect(card).toHaveTextContent("You resigned · 0-1");
    await friendDoes(() => hooks.friendOffersRematch());
    expect(within(card).getByTestId("online-rematch-offer")).toHaveTextContent(
      "Your friend wants a rematch.",
    );
    fireEvent.click(within(card).getByRole("button", { name: "Close" }));
    fireEvent.click(screen.getByTestId("online-rematch"));
    await settle();
    expect(store().session?.you).toBe("black");
    expect(screen.queryByTestId("game-over")).toBeNull();
    await friendDoes(() => hooks.friendMove("e2e4"));
    await friendDoes(() => hooks.friendResigns());
    expect(await screen.findByTestId("game-over")).toHaveTextContent("You won!");
    await friendDoes(() => hooks.friendOffersRematch());
    fireEvent.click(screen.getByTestId("online-rematch-decline"));
    await settle();
    expect(hooks.sent().at(-1)).toEqual({ type: "rematchDecline" });
  });

  it("a flag waiting for confirmation, then cancelled; a move that is not legal; a message not sent", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    try {
      await openApp();
      await startGame();
      await move("e2", "e4");
      const e4 = store().session?.log.at(-1)?.stamp ?? 0;
      hooks.holdHorizon();
      vi.setSystemTime(e4 + 601_000); // 10+0: Black's deadline is 600.5 s after e4
      await act(async () => store().claimFlag());
      await settle();
      // The claim is not in the log; a draw offer stamped after the deadline is, and shows the flag.
      fireEvent.click(screen.getByTestId("online-offer-draw"));
      await settle();
      expect(screen.getByTestId("online-pending")).toHaveTextContent(
        "Your friend ran out of time. Waiting for their app to confirm.",
      );
      await friendDoes(() => hooks.friendMove("e7e5", 590_000, e4 + 600_000));
      expect(screen.getByTestId("online-flag-cancelled")).toHaveTextContent(/reached the server in time/);
      fireEvent.click(within(screen.getByTestId("online-flag-cancelled")).getByRole("button"));
      expect(screen.queryByTestId("online-flag-cancelled")).toBeNull();
      hooks.releaseHorizon();
      setOnlineBackend({
        ...backend,
        send: () => Promise.reject({ kind: "online", message: "online: 16 wait" }),
      });
      await move("g1", "f3");
      expect(screen.getByText("That could not be sent: online: 16 wait")).toBeInTheDocument();
      setOnlineBackend(backend);
      await move("g1", "f3");
      await friendDoes(() => hooks.friendMove("e8e6"));
      expect(await screen.findByTestId("game-over")).toHaveTextContent(
        "Your friend's app sent a move that is not legal",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for the piece of a promotion", async () => {
    await openApp();
    await startGame();
    for (const [mine, theirs] of [
      [["b2", "b4"], "a7a5"],
      [["b4", "a5"], "b7b6"],
      [["a5", "b6"], "a8a7"],
      [["b6", "a7"], "h7h6"],
    ] as const) {
      await move(mine[0], mine[1]);
      await friendDoes(() => hooks.friendMove(theirs));
    }
    await move("a7", "b8");
    const picker = await screen.findByRole("dialog", { name: /promot/i });
    fireEvent.click(within(picker).getByRole("button", { name: /queen/i }));
    await settle();
    expect(hooks.sent().at(-1)).toMatchObject({ type: "move", uci: "a7b8q" });
  });

  it("the choice of a promotion's piece closes when the game ends under it", async () => {
    await openApp();
    await startGame();
    for (const [mine, theirs] of [
      [["b2", "b4"], "a7a5"],
      [["b4", "a5"], "b7b6"],
      [["a5", "b6"], "a8a7"],
      [["b6", "a7"], "h7h6"],
    ] as const) {
      await move(mine[0], mine[1]);
      await friendDoes(() => hooks.friendMove(theirs));
    }
    await move("a7", "b8");
    const picker = () => screen.queryByRole("dialog", { name: /promot/i });
    await waitFor(() => expect(picker()).toBeInTheDocument());
    await friendDoes(() => hooks.friendResigns());
    expect(await screen.findByTestId("game-over")).toHaveTextContent("You won!");
    await waitFor(() => expect(picker()).not.toBeInTheDocument());
  });

  it("the boards differ: the game stops with why, diagnostics at hand, no rematch", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendWrongBoard());
    await friendDoes(() => hooks.friendMove("e7e5"));
    const alert = await screen.findByTestId("online-mismatch");
    expect(alert).toHaveTextContent("Your boards don't match: the game stops.");
    expect(alert).toHaveTextContent(
      "This app found a different position after 2 moves. The game is kept unfinished, with no winner.",
    );
    expect(within(alert).getByRole("button", { name: /Copy diagnostics/ })).toBeInTheDocument();
    const card = await screen.findByTestId("game-over");
    expect(card).toHaveTextContent("Your boards don't match: the game stops.");
    expect(within(card).queryByTestId("online-card-rematch")).toBeNull();
    expect(hooks.sent().at(-1)).toEqual({ type: "boardMismatch", ply: 2, on: "move" });
  });

  it("the friend's app found the boards differ: the same here", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendFindsMismatch("sync"));
    const alert = await screen.findByTestId("online-mismatch");
    expect(alert).toHaveTextContent(
      "Your friend's app found a different position when the two apps compared the whole board after 1 move.",
    );
  });

  it("Copy diagnostics from the menu and from a failure; flip the board", async () => {
    await openApp();
    await startGame();
    const menu = async () => {
      // Closed (it closes after a choice), then opened again.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Online game menu" })).toHaveAttribute(
          "aria-expanded",
          "false",
        ),
      );
      fireEvent.click(screen.getByRole("button", { name: "Online game menu" }));
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Online game menu" })).toHaveAttribute(
          "aria-expanded",
          "true",
        ),
      );
    };
    await menu();
    fireEvent.click(await screen.findByTestId("online-flip-board"));
    await waitFor(() => expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black"));
    await menu();
    fireEvent.click(await screen.findByTestId("online-copy-diagnostics"));
    expect(await screen.findByTestId("online-diagnostics-copied")).toHaveTextContent("Diagnostics copied.");
    expect(copied[0]).toContain("online protocol 2");
    setOnlineBackend({ ...backend, diagnostics: () => Promise.reject(new Error("no session")) });
    await menu();
    fireEvent.click(await screen.findByTestId("online-copy-diagnostics"));
    expect(await screen.findByText("The diagnostics could not be copied: no session")).toBeInTheDocument();
    setOnlineBackend(backend);
    await friendDoes(() => hooks.end({ kind: "relayError" }));
    const ended = screen.getByTestId("online-ended");
    expect(ended).toHaveTextContent(
      "The online play server had a problem. You can return to this game later.",
    );
    fireEvent.click(within(ended).getByTestId("online-copy-diagnostics"));
    expect(await within(ended).findByRole("status")).toHaveTextContent("Diagnostics copied.");
    setOnlineBackend({ ...backend, diagnostics: () => Promise.reject(new Error("gone")) });
    fireEvent.click(within(ended).getByTestId("online-copy-diagnostics"));
    expect(await within(ended).findByText("The diagnostics could not be copied: gone")).toBeInTheDocument();
  });

  it("Leave mid-game asks first; Return to your online game; after a server problem it can be returned to later", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    fireEvent.click(screen.getByTestId("online-leave"));
    const confirm = await screen.findByRole("dialog", { name: "Leave the game? Your clock keeps running." });
    fireEvent.click(within(confirm).getByRole("button", { name: "Stay" }));
    await waitFor(() => expect(store().confirmLeave).toBeNull());
    fireEvent.click(screen.getByTestId("online-leave"));
    fireEvent.click(await screen.findByTestId("online-leave-confirm-button"));
    await waitFor(() => expect(screen.queryByTestId("online-game")).toBeNull());
    const back = await screen.findByTestId("online-return");
    expect(within(back).queryByRole("button", { name: "Leave it" })).toBeNull(); // still open in this start
    fireEvent.click(screen.getByTestId("online-return-button"));
    await screen.findByTestId("online-game");
    await friendDoes(() => hooks.end({ kind: "relayError" }));
    fireEvent.click(screen.getByTestId("online-leave"));
    await waitFor(() => expect(screen.queryByTestId("online-game")).toBeNull());
    expect(await screen.findByTestId("online-return")).toHaveTextContent("Your online game is still going");
  });
});

describe("the chat", () => {
  const chat = () => screen.getByTestId("online-chat");
  const input = () => screen.getByTestId("online-chat-input") as HTMLInputElement;
  const messages = () =>
    screen.queryAllByTestId("online-chat-message").map((m) => `${m.dataset.from}: ${m.textContent}`);
  const type = (text: string) => fireEvent.change(input(), { target: { value: text } });
  /** Invite to chat, and the friend accepts: the box is there. */
  const openChat = async () => {
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    await friendDoes(() => hooks.friendAnswersChat(true));
    await screen.findByTestId("online-chat-input");
  };

  it("asks first: Invite to chat, waiting with Cancel, a decline, no answer; then accepted, and End chat", async () => {
    await openApp();
    await startGame();
    // Idle: only the header and its button; no box to type in.
    expect(chat().dataset.phase).toBe("idle");
    expect(screen.queryByTestId("online-chat-input")).toBeNull();
    expect(screen.getByTestId("online-chat-invite")).toHaveTextContent("Invite to chat");
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    expect(screen.getByTestId("online-chat-waiting")).toHaveTextContent("Waiting for your friend…");
    expect(screen.queryByTestId("online-chat-invite")).toBeNull();
    fireEvent.click(screen.getByTestId("online-chat-cancel"));
    await settle();
    expect(chat().dataset.phase).toBe("idle");
    // Declined, then no answer: each said, and closed with ×.
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    await friendDoes(() => hooks.friendAnswersChat(false));
    expect(screen.getByTestId("online-chat-notice")).toHaveTextContent("Your friend declined.");
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    await friendDoes(() => hooks.chatTimesOut());
    expect(screen.getByTestId("online-chat-notice")).toHaveTextContent("No answer.");
    fireEvent.click(screen.getByTestId("online-chat-dismiss"));
    await settle();
    expect(screen.queryByTestId("online-chat-notice")).toBeNull();
    // Accepted: the box; End chat ends it for both.
    await openChat();
    expect(within(chat()).getByText("Say hello. Chat is not saved: it goes when you leave.")).toBeVisible();
    fireEvent.click(screen.getByTestId("online-chat-end"));
    await settle();
    expect(screen.getByTestId("online-chat-notice")).toHaveTextContent("Chat ended.");
    expect(screen.queryByTestId("online-chat-input")).toBeNull();
    expect(screen.getByTestId("online-chat-invite")).toBeVisible();
    expect(hooks.chatPresses()).toEqual(["invite", "cancel", "invite", "invite", "dismiss", "invite", "end"]);
    expect(hooks.sent()).toEqual([]);
  });

  it("the friend invites: Accept opens chat, Decline does not; a missed invitation and an end are said", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.friendInvitesChat());
    const invited = screen.getByTestId("online-chat-invited");
    expect(invited).toHaveTextContent("Your friend wants to chat.");
    expect(invited).toHaveAttribute("role", "alertdialog");
    fireEvent.click(within(invited).getByTestId("online-chat-decline"));
    await settle();
    expect(screen.queryByTestId("online-chat-invited")).toBeNull();
    expect(screen.queryByTestId("online-chat-input")).toBeNull();
    // Shown even when folded: an invitation is never missed for that.
    fireEvent.click(screen.getByTestId("online-chat-toggle"));
    await friendDoes(() => hooks.friendInvitesChat());
    expect(screen.getByTestId("online-chat-invited")).toBeVisible();
    await friendDoes(() => hooks.friendEndsChat());
    expect(screen.getByTestId("online-chat-notice")).toHaveTextContent("You missed an invitation to chat.");
    await friendDoes(() => hooks.friendInvitesChat());
    fireEvent.click(screen.getByTestId("online-chat-accept"));
    await settle();
    // Open: unfolded for typing, the friend's messages shown, until the friend ends it.
    expect(screen.getByTestId("online-chat-toggle")).toHaveAttribute("aria-expanded", "true");
    await friendDoes(() => hooks.friendChats("hi!"));
    expect(messages()).toEqual(["friend: Friendhi!"]);
    await friendDoes(() => hooks.friendEndsChat());
    expect(screen.getByTestId("online-chat-notice")).toHaveTextContent("Chat ended.");
    // The conversation stays in view; nothing new comes while closed.
    expect(messages()).toEqual(["friend: Friendhi!"]);
    await friendDoes(() => hooks.friendChats("after the end"));
    expect(messages()).toEqual(["friend: Friendhi!"]);
    expect(hooks.chatPresses()).toEqual(["decline", "accept"]);
  });

  it("with an older friend's app chat is open without asking, with a line that says so", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.chatAvailable("friendOld"));
    expect(screen.getByTestId("online-chat-older")).toHaveTextContent(
      "Your friend's app is older, so chat is open without asking.",
    );
    expect(screen.getByTestId("online-chat-input")).toBeEnabled();
    expect(screen.queryByTestId("online-chat-invite")).toBeNull();
    expect(screen.queryByTestId("online-chat-end")).toBeNull();
    await friendDoes(() => hooks.friendChats("from 0.6.0"));
    expect(messages()).toEqual(["friend: Friendfrom 0.6.0"]);
  });

  it("a press Rust refuses is said; a room that ends takes chat's buttons away", async () => {
    await openApp();
    await startGame();
    setOnlineBackend({
      ...backend,
      chat: () => Promise.reject({ kind: "online", message: "Chat is not available now." }),
    });
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    expect(screen.getByTestId("online-chat-press-error")).toHaveTextContent("Chat is not available now.");
    setOnlineBackend(backend);
    await friendDoes(() => hooks.end({ kind: "friendLeft" }));
    expect(screen.queryByTestId("online-chat-invite")).toBeNull();
    expect(screen.queryByTestId("online-chat-input")).toBeNull();
  });

  it("sends with Enter or Send, shows You and Friend as plain text, and counts what is left", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    setMonotonicClock(() => Date.now());
    try {
      await openApp();
      await startGame();
      await openChat();
      expect(within(chat()).getByText("Say hello. Chat is not saved: it goes when you leave.")).toBeVisible();
      expect(screen.getByTestId("online-chat-counter")).toHaveTextContent("100");
      expect(screen.getByTestId("online-chat-send")).toBeDisabled();
      type("<b>hello</b> https://example.org");
      expect(screen.getByTestId("online-chat-counter")).toHaveTextContent("68");
      fireEvent.submit(input().closest("form") as HTMLFormElement);
      await settle();
      expect(input().value).toBe("");
      expect(hooks.sent()).toEqual([{ type: "chat", text: "<b>hello</b> https://example.org" }]);
      await friendDoes(() => hooks.friendChats("<i>नमस्ते</i> 👋"));
      expect(messages()).toEqual([
        "you: You<b>hello</b> https://example.org",
        "friend: Friend<i>नमस्ते</i> 👋",
      ]);
      // Markup stays words, and an address is not a link.
      expect(chat().querySelector("b, i, a")).toBeNull();
      // Too soon after the last: said, and the words stay in the box.
      type("again");
      fireEvent.submit(input().closest("form") as HTMLFormElement);
      expect(screen.getByTestId("online-chat-error")).toHaveTextContent(
        "Wait a second between chat messages.",
      );
      expect(input().value).toBe("again");
      vi.setSystemTime(Date.now() + 1_000);
      fireEvent.click(screen.getByTestId("online-chat-send"));
      await settle();
      expect(input().value).toBe("");
      expect(screen.queryByTestId("online-chat-error")).toBeNull();
      expect(hooks.sent().at(-1)).toEqual({ type: "chat", text: "again" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops the box at 100 characters or 200 bytes, whichever comes first", async () => {
    await openApp();
    await startGame();
    await openChat();
    type("a".repeat(130));
    expect(input().value).toBe("a".repeat(100));
    expect(screen.getByTestId("online-chat-counter")).toHaveTextContent("0");
    expect(screen.getByTestId("online-chat-counter")).toHaveAttribute("data-low");
    type("क".repeat(70));
    expect(input().value).toBe("क".repeat(66));
    expect(screen.getByTestId("online-chat-counter")).toHaveTextContent("1");
    // Enter that ends an input method's composition (typing Hindi, say) sends nothing.
    type("नमस्ते");
    const composing = new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 229,
      bubbles: true,
      cancelable: true,
    });
    input().dispatchEvent(composing);
    expect(composing.defaultPrevented).toBe(true);
    const plain = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    input().dispatchEvent(plain);
    expect(plain.defaultPrevented).toBe(false);
    // A pasted tab (a control character) becomes a space; the box is one line.
    type("line one\tline two");
    expect(input().value).toBe("line one line two");
  });

  it("folds away with a count of what came meanwhile", async () => {
    await openApp();
    await startGame();
    await openChat();
    const toggle = screen.getByTestId("online-chat-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("online-chat-input")).toBeNull();
    // Folded, End chat stays at hand.
    expect(screen.getByTestId("online-chat-end")).toBeVisible();
    await friendDoes(() => hooks.friendChats("one"));
    await friendDoes(() => hooks.friendChats("two"));
    expect(screen.getByTestId("online-chat-unread")).toHaveTextContent("2");
    expect(screen.getByTestId("online-chat-unread")).toHaveAccessibleName("2 new messages");
    fireEvent.click(toggle);
    expect(screen.queryByTestId("online-chat-unread")).toBeNull();
    expect(messages()).toEqual(["friend: Friendone", "friend: Friendtwo"]);
    // There is no Mute any more: End chat is the way out.
    expect(screen.queryByTestId("online-chat-mute")).toBeNull();
    expect(hooks.sent()).toEqual([]);
  });

  it("keeps a restored board hidden until age and the first safety reminder are settled", async () => {
    await openApp();
    await startGame();
    await openChat();
    await move("e2", "e4");
    fireEvent.click(screen.getByTestId("online-leave"));
    fireEvent.click(await screen.findByTestId("online-leave-confirm-button"));
    await screen.findByTestId("online-return");
    useFamily.setState(unanswered, true);
    renderWithMantine(<OnlineAlerts playing openPlay={() => {}} />);
    await friendDoes(() => hooks.friendChats("Your turn"));
    expect(screen.queryByTestId("phone-online-alert")).toBeNull();
    act(() => useFamily.setState({ age: "child" }));
    expect(screen.queryByTestId("phone-online-alert")).toBeNull();
    expect(oneBoard().session?.chat.unread).toBe(1);
    act(() => useFamily.setState({ safety: true }));
    expect(await screen.findByTestId("phone-online-alert")).toBeVisible();
  });

  it("phone alerts leave unread game messages alone during a live classroom", async () => {
    await openApp();
    await startGame();
    await openChat();
    await move("e2", "e4");
    fireEvent.click(screen.getByTestId("online-leave"));
    fireEvent.click(await screen.findByTestId("online-leave-confirm-button"));
    await screen.findByTestId("online-return");
    const open = vi.fn();
    renderWithMantine(<OnlineAlerts playing openPlay={open} />);
    act(() => useClassroom.setState({ phase: "live" }));
    await friendDoes(() => hooks.friendChats("Your turn"));
    expect(screen.queryByTestId("phone-online-alert")).toBeNull();
    expect(oneBoard().session?.chat.unread).toBe(1);
    expect(open).not.toHaveBeenCalled();
    act(() => useClassroom.setState({ phase: "idle" }));
    fireEvent.click(await screen.findByTestId("phone-online-alert"));
    expect(open).toHaveBeenCalledOnce();
    expect(oneBoard().session?.chat.unread).toBe(0);
  });

  it("a tap on a phone alert during a class closes the alert and stays in the class", async () => {
    await openApp();
    fireEvent.click(screen.getByTestId("online-open"));
    fireEvent.click(await screen.findByRole("button", { name: "Create game" }));
    await screen.findByTestId("online-code-text");
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    const open = vi.fn();
    renderWithMantine(<OnlineAlerts playing openPlay={open} />);
    act(() => useClassroom.setState({ phase: "live" }));
    await act(async () => hooks.friendJoins());
    const alert = await screen.findByTestId("phone-online-alert");
    expect(alert).toHaveTextContent("Your friend joined");
    fireEvent.click(alert);
    expect(screen.queryByTestId("phone-online-alert")).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it("tells you on the way back to the game that your friend wrote while you were away from it", async () => {
    await openApp();
    await startGame();
    await openChat();
    await move("e2", "e4");
    fireEvent.click(screen.getByTestId("online-leave"));
    fireEvent.click(await screen.findByTestId("online-leave-confirm-button"));
    await screen.findByTestId("online-return");
    await friendDoes(() => hooks.friendChats("where did you go?"));
    expect(screen.getByTestId("online-return-unread")).toHaveTextContent("Your friend sent a chat message.");
    await friendDoes(() => hooks.friendChats("hello?"));
    expect(screen.getByTestId("online-return-unread")).toHaveTextContent("Your friend sent 2 chat messages.");
    fireEvent.click(screen.getByTestId("online-return-button"));
    await screen.findByTestId("online-game");
    expect(screen.queryByTestId("online-chat-unread")).toBeNull();
    expect(messages()).toEqual(["friend: Friendwhere did you go?", "friend: Friendhello?"]);
  });

  it("puts the words of a message that could not go back in the box, and says why", async () => {
    await openApp();
    await startGame();
    await openChat();
    setOnlineBackend({
      ...backend,
      send: () => Promise.reject({ kind: "online", message: "No online game is running." }),
    });
    type("lost words");
    fireEvent.submit(input().closest("form") as HTMLFormElement);
    await settle();
    expect(screen.getByTestId("online-chat-error")).toHaveTextContent("Not sent: No online game is running.");
    expect(input().value).toBe("lost words");
  });
});

describe("the voice call", () => {
  const callBar = () => screen.getByTestId("online-call");
  const notice = () => screen.getByTestId("online-call-notice").textContent;

  it("Talk is its own section directly below Chat, above the game's buttons", async () => {
    await openApp();
    await startGame();
    const talk = callBar();
    expect(talk.tagName).toBe("SECTION");
    expect(talk).toHaveAccessibleName("Talk");
    expect(within(talk).getByText("Talk")).toBeVisible();
    expect(screen.getByTestId("online-call-talk")).toHaveTextContent("Invite to talk");
    const chatSection = screen.getByTestId("online-chat");
    // In the document: the move list (no moves yet), Chat, Talk, then the buttons (Offer draw…).
    expect(chatSection.nextElementSibling).toBe(talk);
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(screen.getByTestId("no-moves"), chatSection)).toBe(true);
    expect(follows(talk, screen.getByTestId("online-offer-draw"))).toBe(true);
    // Not in the status area at the top any more.
    expect(within(screen.getByTestId("game-status")).queryByTestId("online-call")).toBeNull();
  });

  it("Talk rings the friend; the friend accepts; who speaks, Voice off, Hang up", async () => {
    await openApp();
    await startGame();
    expect(callBar().dataset.phase).toBe("idle");
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    expect(hooks.callPresses()).toEqual(["talk"]);
    expect(screen.getByTestId("online-call-calling")).toHaveTextContent("Calling your friend…");
    // The friend answers: connecting, then in the call.
    await friendDoes(() => hooks.holdVoice());
    await friendDoes(() => hooks.friendAnswersCall(true));
    expect(screen.getByTestId("online-call-connecting")).toHaveTextContent("Connecting voice…");
    await friendDoes(() => hooks.releaseVoice());
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    // Speaking lights: the friend speaks, you are quiet.
    await friendDoes(() => hooks.callLevel(false, 60, true));
    await friendDoes(() => hooks.callLevel(true, 3, false));
    expect(screen.getByRole("img", { name: "Your friend: speaking" })).toBeVisible();
    expect(screen.getByRole("img", { name: "You: quiet" })).toBeVisible();
    // Voice off, and the friend pauses too.
    fireEvent.click(screen.getByTestId("online-call-voice"));
    await settle();
    expect(screen.getByTestId("online-call-voice")).toHaveTextContent("Voice on");
    expect(screen.getByTestId("online-call-paused")).toHaveTextContent("You paused this call.");
    await friendDoes(() => hooks.friendPauses(true));
    expect(screen.getByTestId("online-call-paused")).toHaveTextContent(
      "You paused this call. Your friend paused it too.",
    );
    fireEvent.click(screen.getByTestId("online-call-voice"));
    await settle();
    // Hang up.
    fireEvent.click(screen.getByTestId("online-call-hang-up"));
    await settle();
    expect(hooks.callPresses()).toEqual(["talk", "voiceOff", "voiceOn", "hangUp"]);
    expect(notice()).toBe("Call ended.");
    // The notice closes; Talk is back.
    fireEvent.click(screen.getByTestId("online-call-dismiss"));
    await settle();
    expect(screen.queryByTestId("online-call-notice")).toBeNull();
    expect(screen.getByTestId("online-call-talk")).toBeVisible();
  });

  it("the friend wants to talk: Accept joins, Decline does not; a missed call is said", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.friendCalls());
    const ringing = screen.getByTestId("online-call-ringing");
    expect(within(ringing).getByText("Your friend wants to talk.")).toBeVisible();
    fireEvent.click(within(ringing).getByTestId("online-call-decline"));
    await settle();
    expect(screen.queryByTestId("online-call-ringing")).toBeNull();
    await friendDoes(() => hooks.friendCalls());
    await friendDoes(() => hooks.friendHangsUp());
    expect(notice()).toBe("You missed a call from your friend.");
    await friendDoes(() => hooks.friendCalls());
    fireEvent.click(screen.getByTestId("online-call-accept"));
    await settle();
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    expect(hooks.callPresses()).toEqual(["decline", "accept"]);
    // The friend hangs up.
    await friendDoes(() => hooks.friendHangsUp());
    expect(notice()).toBe("Call ended.");
  });

  it("says each reason a call did not happen or ended, in plain words", async () => {
    await openApp();
    await startGame();
    const cases: [Parameters<OnlineHooks["callFails"]>[0], string][] = [
      [
        "notThisMonth",
        "Voice hours are finished for this month. 8th Rank is free and open source, and calls have network costs, so we can't offer unlimited voice yet. Your donation helps us raise the limit for everyone.",
      ],
      ["notNow", "Voice is not available right now."],
      [
        "network",
        "Voice could not connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes on.",
      ],
      ["noMicrophone", "No microphone found."],
      ["noSpeaker", "No speaker found."],
      ["lost", "Voice was lost. Call again?"],
      ["friendFailed", "Your friend's network blocked the call. The game goes on."],
      ["dropped", "Call ended: your connection to the server dropped."],
      ["tooLong", "Call ended: it reached the longest a call can last."],
      ["noAnswer", "No answer."],
    ];
    for (const [reason, text] of cases) {
      await friendDoes(() => hooks.callFails(reason));
      expect(notice()).toBe(text);
    }
    // Refused by the server when Talk is pressed: the friend is never asked.
    await friendDoes(() => hooks.refuseNextCall("notThisMonth"));
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    expect(notice()).toBe(
      "Voice hours are finished for this month. 8th Rank is free and open source, and calls have network costs, so we can't offer unlimited voice yet. Your donation helps us raise the limit for everyone.",
    );
    expect(screen.queryByTestId("online-call-calling")).toBeNull();
    // The friend declines.
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(false));
    expect(notice()).toBe("Your friend declined.");
  });

  it("lost voice: Reconnecting voice…, back in the call by itself, or Voice was lost and Talk again", async () => {
    await openApp();
    await startGame();
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(true));
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    await friendDoes(() => hooks.voiceLost());
    expect(callBar().dataset.phase).toBe("reconnecting");
    expect(screen.getByTestId("online-call-reconnecting")).toHaveTextContent("Reconnecting voice…");
    // Voice off and Hang up stay; nobody is asked to accept again.
    expect(screen.getByTestId("online-call-voice")).toBeVisible();
    expect(screen.getByTestId("online-call-hang-up")).toBeVisible();
    expect(screen.queryByTestId("online-call-accept")).toBeNull();
    await friendDoes(() => hooks.voiceBack());
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    // The friend's voice not arriving (said after 10 s by Rust), then arriving again.
    await friendDoes(() => hooks.friendNotArriving(true));
    expect(screen.getByTestId("online-call-not-hearing")).toHaveTextContent(
      "Your friend's voice is not arriving.",
    );
    await friendDoes(() => hooks.friendNotArriving(false));
    expect(screen.queryByTestId("online-call-not-hearing")).toBeNull();
    // Lost again, for good this time.
    await friendDoes(() => hooks.voiceLost());
    await friendDoes(() => hooks.voiceGone());
    expect(notice()).toBe("Voice was lost. Call again?");
    expect(screen.getByTestId("online-call-talk")).toBeVisible();
    expect(hooks.callPresses()).toEqual(["talk"]);
  });

  it("Microphone and speaker: the default first, a choice saved and passed on; a saved one not there says so", async () => {
    await openApp();
    await startGame();
    // Chosen in Settings, Voice (the call row has no button for them any more).
    const voiceSettings = async () => {
      fireEvent.click(screen.getByRole("link", { name: "Settings" }));
      fireEvent.click(await screen.findByRole("tab", { name: "Voice" }));
      await settle();
    };
    await voiceSettings();
    const microphone = screen.getByTestId("call-device-microphone");
    expect(microphone).toHaveAccessibleName("Microphone");
    expect(microphone).toHaveValue("Default (Laptop microphone)");
    expect(screen.getByTestId("call-device-speaker")).toHaveValue("Default (Laptop speakers)");
    fireEvent.click(microphone);
    await settle();
    // Both lists: the default first, then the others (the default once).
    const options = screen.getAllByRole("option", { hidden: true }).map((o) => o.textContent);
    expect(options).toEqual([
      "Default (Laptop microphone)",
      "USB headset microphone",
      "Default (Laptop speakers)",
      "USB headset",
    ]);
    fireEvent.click(screen.getByRole("option", { name: "USB headset microphone", hidden: true }));
    await settle();
    expect(useSettingsStore.getState().settings.callMicrophone).toBe("mock:usb-headset-mic");
    expect(hooks.deviceChoices()).toEqual([["microphone", "mock:usb-headset-mic"]]);
    // The headset is unplugged: the saved one is not there; the default is shown, and why.
    await friendDoes(() =>
      hooks.setDevices({
        microphones: [{ id: "mock:laptop-mic", name: "Laptop microphone" }],
        speakers: [{ id: "mock:laptop-speakers", name: "Laptop speakers" }],
        defaultMicrophone: { id: "mock:laptop-mic", name: "Laptop microphone" },
        defaultSpeaker: { id: "mock:laptop-speakers", name: "Laptop speakers" },
      }),
    );
    // Settings shown again reads the list again (as the popover did when opened again).
    fireEvent.click(screen.getByRole("link", { name: /^Online/ }));
    await settle();
    await voiceSettings();
    expect(await screen.findByTestId("call-device-microphone-missing")).toHaveTextContent(
      "Your saved microphone is not connected: using the default one.",
    );
    expect(screen.getByTestId("call-device-microphone")).toHaveValue("Your saved microphone (not connected)");
    // Back to the default.
    fireEvent.click(screen.getByTestId("call-device-microphone"));
    await settle();
    fireEvent.click(screen.getByRole("option", { name: "Default (Laptop microphone)", hidden: true }));
    await settle();
    expect(useSettingsStore.getState().settings.callMicrophone).toBeNull();
    expect(hooks.deviceChoices()).toEqual([
      ["microphone", "mock:usb-headset-mic"],
      ["microphone", null],
    ]);
    // During a call, Rust says the default took the place of an unplugged speaker.
    fireEvent.click(screen.getByRole("link", { name: /^Online/ }));
    await settle();
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(true));
    await friendDoes(() => hooks.deviceNotice("speaker", "lost"));
    expect(screen.getByTestId("call-device-notice")).toHaveTextContent(
      "Your speaker stopped working: using the default one.",
    );
    fireEvent.click(within(screen.getByTestId("call-device-notice")).getByRole("button"));
    await settle();
    expect(screen.queryByTestId("call-device-notice")).toBeNull();
  });

  it("the month's voice hours used up: Support 8th Rank under the note opens the support page; no other notice has it", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.refuseNextCall("notThisMonth"));
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    expect(notice()).toMatch(/^Voice hours are finished for this month\./);
    fireEvent.click(screen.getByTestId("online-call-support"));
    await settle();
    expect(opened).toEqual(["https://buymeacoffee.com/abhiraj_tulsyan"]);
    // Closed with the note.
    fireEvent.click(screen.getByTestId("online-call-dismiss"));
    await settle();
    expect(screen.queryByTestId("online-call-support")).toBeNull();
    // Any other reason: no Support button.
    for (const reason of ["notNow", "network", "lost"] as const) {
      await friendDoes(() => hooks.callFails(reason));
      expect(screen.getByTestId("online-call-notice")).toBeVisible();
      expect(screen.queryByTestId("online-call-support")).toBeNull();
    }
  });

  it("offers no Talk with an old friend's app (and says so) or when calls are off", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.callAvailable("friendTooOld"));
    expect(screen.queryByTestId("online-call-talk")).toBeNull();
    expect(screen.getByTestId("online-call-too-old")).toHaveTextContent(
      "Your friend's app is too old for calls.",
    );
    await friendDoes(() => hooks.callAvailable("no"));
    expect(screen.queryByTestId("online-call")).toBeNull();
    await friendDoes(() => hooks.callAvailable("yes"));
    expect(screen.getByTestId("online-call-talk")).toBeVisible();
  });

  it("a press Rust refuses is shown; a room that ends takes the call away", async () => {
    await openApp();
    await startGame();
    await act(async () => {
      // Two Talks at once: the second is refused by Rust.
      fireEvent.click(screen.getByTestId("online-call-talk"));
    });
    await settle();
    await act(async () => {
      await useCallStore.getState().press("talk", store().gameId);
    });
    expect(screen.getByTestId("online-call-error")).toHaveTextContent("A call is already on.");
    await friendDoes(() => hooks.friendLeaves());
    await settle(30);
    expect(screen.queryByTestId("online-call-talk")).toBeNull();
    expect(screen.queryByTestId("online-call-calling")).toBeNull();
  });
});

describe("the friend's name (0.8.4; owner, 2026-12-15)", () => {
  it("until the friend's app sends a name, Friend as before; then their name by the board, on the turn, a draw offer, chat and a call; taken back: Friend again", async () => {
    await openApp();
    await startGame("white");
    const theirClock = () => screen.getByTestId("clock-black");
    expect(within(theirClock()).getByText("Friend")).toBeInTheDocument();
    await move("e2", "e4");
    expect(screen.getByText("Your friend's move")).toBeInTheDocument();
    await friendDoes(() => hooks.friendNamed("Asha"));
    expect(within(theirClock()).getByText("Asha")).toBeInTheDocument();
    expect(screen.getByRole("timer", { name: "Asha's clock" })).toBeInTheDocument();
    expect(screen.getByText("Asha's move")).toBeInTheDocument();
    await friendDoes(() => hooks.friendOffersDraw());
    expect(screen.getByTestId("online-draw-offer")).toHaveTextContent("Asha offers a draw.");
    await friendDoes(() => hooks.chatOpens());
    await friendDoes(() => hooks.friendChats("hi"));
    const line = (await screen.findAllByTestId("online-chat-message")).find(
      (l) => l.getAttribute("data-from") === "friend",
    ) as HTMLElement;
    expect(line).toHaveTextContent(/^Ashahi$/);
    expect(screen.getByRole("textbox", { name: "Chat message" })).toHaveAttribute(
      "placeholder",
      "Message Asha",
    );
    await friendDoes(() => hooks.friendCalls());
    expect(screen.getByTestId("online-call-ringing")).toHaveTextContent("Asha wants to talk.");
    // Taken back (their player emptied it): the words before names.
    await friendDoes(() => hooks.friendNamed(null));
    expect(within(theirClock()).getByText("Friend")).toBeInTheDocument();
    expect(screen.getByTestId("online-call-ringing")).toHaveTextContent("Your friend wants to talk.");
    expect(screen.getByTestId("online-draw-offer")).toHaveTextContent("Your friend offers a draw.");
  });

  it("the end of the game names the friend: who resigned, and the friend's win", async () => {
    await openApp();
    await startGame();
    await friendDoes(() => hooks.friendNamed("Asha"));
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    // Waiting for the result to be confirmed: Asha's app.
    hooks.holdReceipts();
    await move("g1", "f3");
    await friendDoes(() => hooks.friendResigns());
    expect(screen.getByTestId("online-pending")).toHaveTextContent(
      "The game is over. Waiting for Asha's app to confirm the result.",
    );
    await friendDoes(() => hooks.releaseReceipts());
    expect(screen.getByTestId("online-result")).toHaveTextContent("You won!: Asha resigned · 1-0");
  });

  it("the invitation names the friend's game once their app sent the name", async () => {
    await openApp();
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByText("Join a game"));
    fireEvent.change(within(dialog).getByRole("textbox", { name: /Game code/ }), {
      target: { value: "03RJ-0XDW-T5HA" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Find the game" }));
    const invitation = await within(dialog).findByTestId("online-invitation");
    expect(invitation).not.toHaveTextContent("Asha");
    await friendDoes(() => hooks.friendNamed("Asha"));
    expect(invitation).toHaveTextContent(/^Asha's game: .+, you play Black/);
  });

  it("a game returned to from its file shows its friend's name again (Rust tells it at the start)", async () => {
    await openApp("online=saved");
    const back = await screen.findByTestId("online-return");
    // Known before the app closed: Rust has it in the game's file.
    hooks.select(1);
    hooks.friendNamed("Asha");
    fireEvent.click(within(back).getByTestId("online-return-button"));
    await screen.findByTestId("online-game");
    expect(await screen.findByRole("timer", { name: "Asha's clock" })).toBeInTheDocument();
  });
});

describe("more of the game screen", () => {
  it("steps back through the moves, analyses the finished game, cancels a promotion", async () => {
    const { router } = await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Forward" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Last move" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled());
    fireEvent.click(within(screen.getByRole("list", { name: "Moves" })).getByText("e4"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Forward" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "First move" }));
    // A new move brings the board back to the game.
    for (const [mine, theirs] of [
      [["b2", "b4"], "a7a6"],
      [["b4", "b5"], "h7h6"],
      [["b5", "a6"], "h6h5"],
      [["a6", "b7"], "h5h4"],
    ] as const) {
      await move(mine[0], mine[1]);
      await friendDoes(() => hooks.friendMove(theirs));
    }
    await waitFor(() => expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled());
    await move("b7", "a8");
    const picker = await screen.findByRole("dialog", { name: /promot/i });
    fireEvent.keyDown(picker, { key: "Escape" });
    await waitFor(() => expect(store().session?.promotion).toBeNull());
    await friendDoes(() => hooks.friendResigns());
    const card = await screen.findByTestId("game-over");
    fireEvent.click(within(card).getByRole("button", { name: "Analyse" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/analysis"));
  });

  it("Left, Right, Home and End step through the moves as the buttons do; not while typing in the chat (#29)", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.friendMove("e7e5"));
    await move("g1", "f3");
    await friendDoes(() => hooks.friendMove("b8c6"));
    const ply = () => useBoardView.getState().ply;
    expect(ply()).toBeNull(); // the live position
    await userEvent.keyboard("{ArrowLeft}");
    expect(ply()).toBe(3);
    expect(screen.getByRole("button", { name: "Forward" })).toBeEnabled();
    await userEvent.keyboard("{Home}");
    expect(ply()).toBe(0);
    expect(screen.getByRole("button", { name: "First move" })).toBeDisabled();
    await userEvent.keyboard("{ArrowRight}");
    expect(ply()).toBe(1);
    await userEvent.keyboard("x"); // other keys do nothing
    expect(ply()).toBe(1);
    await userEvent.keyboard("{End}");
    expect(ply()).toBeNull();
    expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();
    // In the chat box the arrows move the cursor, never the board.
    fireEvent.click(screen.getByTestId("online-chat-invite"));
    await settle();
    await friendDoes(() => hooks.friendAnswersChat(true));
    const input = await screen.findByTestId("online-chat-input");
    input.focus();
    await userEvent.keyboard("{ArrowLeft}{Home}");
    expect(ply()).toBeNull();
    // In an open menu Home and End go to its first and last item, never the board.
    fireEvent.click(screen.getByRole("button", { name: "Online game menu" }));
    const menuItem = await screen.findByTestId("online-copy-diagnostics");
    menuItem.focus();
    fireEvent.keyDown(menuItem, { key: "Home" });
    fireEvent.keyDown(menuItem, { key: "ArrowLeft" });
    expect(ply()).toBeNull();
  });

  it("your own flag waiting for confirmation, and your time up on this computer", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000_000);
    try {
      await openApp();
      await startGame();
      await move("e2", "e4");
      await friendDoes(() => hooks.friendMove("e7e5", 1_000));
      // Past your 10:00 on this computer: your move would not count.
      vi.setSystemTime(Date.now() + 601_000);
      await friendDoes(() => hooks.friendAway());
      expect(screen.getByTestId("game-status")).toHaveTextContent("Your time is up.");
      // Your friend's app claims it while a message of yours waits unstamped: not settled yet.
      hooks.holdReceipts();
      fireEvent.click(screen.getByTestId("online-offer-draw"));
      await settle();
      await friendDoes(() => hooks.friendSends({ type: "flagClaim" }));
      expect(screen.getByTestId("online-pending")).toHaveTextContent(
        "You ran out of time. Waiting for the server to confirm.",
      );
      await friendDoes(() => hooks.releaseReceipts());
      expect(await screen.findByTestId("game-over")).toHaveTextContent("Your friend won");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("closing the window during a game", () => {
  it("asks first: Stay keeps the window, Close 8th Rank closes it and keeps the game saved", async () => {
    await openApp();
    await startGame();
    await move("e2", "e4");
    await friendDoes(() => hooks.requestClose());
    const confirm = await screen.findByRole("dialog", { name: "Leave the game? Your clock keeps running." });
    expect(confirm).toHaveTextContent("your friend sees you away, and your clock runs as in any game");
    fireEvent.click(within(confirm).getByTestId("online-close-stay"));
    await waitFor(() => expect(store().confirmClose).toBe(false));
    expect(hooks.windowsClosed()).toBe(0);
    await friendDoes(() => hooks.requestClose());
    fireEvent.click(await screen.findByTestId("online-close-confirm-button"));
    await waitFor(() => expect(hooks.windowsClosed()).toBe(1));
    expect(hooks.calls().leave).toBeUndefined();
  });

  it("after the game, on another page too, it asks without the clock", async () => {
    const { router } = await openApp();
    await startGame();
    await friendDoes(() => hooks.friendResigns());
    await act(async () => void router.navigate({ to: "/games" }));
    await friendDoes(() => hooks.requestClose());
    expect(await screen.findByRole("dialog", { name: "Close 8th Rank?" })).toHaveTextContent(
      "Your friend sees you away.",
    );
  });

  it("promises no way back to a game you left, or to a code nobody entered yet (#179)", async () => {
    await openApp();
    const dialog = await openDialog();
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    await within(dialog).findByTestId("online-code-text");
    await friendDoes(() => hooks.requestClose());
    const confirm = await screen.findByRole("dialog", { name: "Close 8th Rank?" });
    expect(confirm).toHaveTextContent(
      "Your game has not started yet. If you close 8th Rank, its code stops working.",
    );
    fireEvent.click(within(confirm).getByTestId("online-close-stay"));
    await friendDoes(() => hooks.friendJoins());
    await friendDoes(() => hooks.friendResigns());
    fireEvent.click(await screen.findByTestId("online-leave"));
    await waitFor(() => expect(useOnlineStore.getState().order).toEqual([]));
    // Rust still tells the friend (no internet, say), and holds the close.
    act(() => useOnlineStore.getState().askClose());
    expect(await screen.findByRole("dialog", { name: "Close 8th Rank?" })).toHaveTextContent(
      "8th Rank is still telling your friend that you left. If you close it now, it tells them the next time you open it.",
    );
  });
});

describe("Games", () => {
  it("marks the rows Rust says are online games, and opens them only in Analysis", async () => {
    const row = (id: string, online: boolean) => ({
      id,
      status: "finished",
      mode: "two_player",
      white: "You",
      black: "Friend",
      result: "1-0",
      termination: null,
      plyCount: 20,
      createdAt: 1,
      updatedAt: 1,
      online,
      onlineGameId: online ? "9f86d081884c7d659a2feaa0c55ad015" : null,
      name: online ? "Rahul" : null,
    });
    mockAppCommands({
      appInfo: () => ({
        version: "0.1.0",
        dataDir: "/data",
        database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
      }),
      settingsGetAll: () => [{ key: "updates.checkOnStart", valueJson: "false" }],
      enginesList: () => [],
      gamesLatestUnfinished: () => null,
      gamesList: () => [row("a", true), row("b", false)],
      myPuzzlesDueCount: () => 0,
      errorReportsPending: () => [],
    });
    renderApp("/games");
    const rows = await screen.findAllByRole("row");
    const [online, local] = [rows[1] as HTMLElement, rows[2] as HTMLElement];
    expect(within(online).getByTestId("games-online")).toHaveTextContent("Online");
    expect(within(online).queryByRole("button", { name: /^(Open|Continue)$/ })).toBeNull();
    // The same names, but not an online game (Rust says): nothing marked, Open offered.
    expect(within(local).queryByTestId("games-online")).toBeNull();
    expect(within(local).getByRole("button", { name: "Open" })).toBeInTheDocument();
  });

  /** A game of this computer opened with Continue, and Play. */
  async function continueLocal({ router }: Awaited<ReturnType<typeof openApp>>) {
    act(() => {
      useGameStore.getState().startFriendGame({ timeControl: null, turnBoard: false });
      useGameStore.getState().tryMove("d2", "d4");
      useGameStore.getState().setSavedId("local");
    });
    await act(async () => void router.navigate({ to: "/games" }));
    await screen.findByRole("heading", { name: "Games" });
    expect(await openSavedGame("local")).toBe(true);
    await act(async () => void router.navigate({ to: "/" }));
    expect(await screen.findByTestId("online-return")).toBeInTheDocument();
    expect(screen.queryByTestId("online-game")).toBeNull();
    expect(screen.getByText("d4")).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/");
  }

  it.each([
    ["goes on", false, "Your online game is still going, and your clock keeps running."],
    ["is over", true, "Your online board is still open."],
  ])("Continue on a game of this computer shows it at once; the online game %s", async (_, over, says) => {
    const app = await openApp();
    await startGame();
    if (over) await friendDoes(() => hooks.friendResigns());
    await continueLocal(app);
    expect(screen.getByTestId("online-return")).toHaveTextContent(says);
  });

  it("a friend who enters the last waiting code while a game of this computer is shown is announced", async () => {
    const app = await openApp();
    await startGame();
    const [first] = hooks.ids();
    fireEvent.click(screen.getByTestId("online-new-board"));
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Copy" }));
    await settle();
    hooks.select(1);
    await friendDoes(() => hooks.friendResigns());
    await act(async () => useOnlineStore.getState().leave(first as string));
    await continueLocal(app);
    expect(screen.getByTestId("online-return")).toHaveTextContent("Your online board is still open.");
    hooks.select(2);
    await friendDoes(() => hooks.friendJoins());
    expect(await screen.findByText(/^Your friend joined /)).toBeInTheDocument();
    expect(screen.getByTestId("online-return")).toHaveTextContent("Your online game is still going");
  });
});

describe("a game saved to return to", () => {
  it("Return resumes it; Leave it asks, then gives it up; an error is shown", async () => {
    await openApp("online=saved");
    const back = await screen.findByTestId("online-return");
    expect(screen.getByRole("button", { name: /^Play a friend online/ })).toBeDisabled();
    fireEvent.click(within(back).getByRole("button", { name: "Leave it" }));
    const confirm = await screen.findByRole("dialog", { name: "Leave your online game?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Keep it" }));
    setOnlineBackend({ ...backend, leave: () => Promise.reject({ kind: "online", message: "online: no" }) });
    fireEvent.click(within(back).getByRole("button", { name: "Leave it" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "Leave your online game?" })).getByRole("button", {
        name: "Leave it",
      }),
    );
    expect(await screen.findByText("The online game could not be left: online: no")).toBeInTheDocument();
    setOnlineBackend(backend);
    fireEvent.click(screen.getByTestId("online-return-button"));
    await screen.findByTestId("online-game");
    await waitFor(() => expect(screen.getByTestId("game-status")).toHaveTextContent("Your move"));
  });
});

describe("the small boards (docs/online-multi-game-plan.md §15)", () => {
  /** A wide window: the other boards in the rail, as thumbnails. */
  beforeEach(() => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string) =>
        ({
          matches: Number(/min-width: (\d+)px/.exec(query)?.[1] ?? 99_999) <= 1440,
          media: query,
          onchange: null,
          addListener: () => undefined,
          removeListener: () => undefined,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          dispatchEvent: () => false,
        }) as MediaQueryList,
    );
  });

  /** A second board (Add board, you `color`), which the friend joins: it is the main board then. */
  async function anotherBoard(color: "white" | "black") {
    fireEvent.click(await screen.findByTestId("online-new-board"));
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    await within(dialog).findByText("Create a game");
    fireEvent.click(within(dialog).getByText(color === "white" ? "White" : "Black"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
    await within(dialog).findByTestId("online-code-text");
    await act(async () => hooks.friendJoins());
    await settle();
  }
  const thumbnail = () => screen.getByTestId("online-thumbnail");
  const state = () => within(thumbnail()).getByTestId("online-thumbnail-state");

  it("the phone selector opens a numbered board and edits only that board's name", async () => {
    await openApp();
    await startGame();
    await anotherBoard("black");
    const { container } = renderWithMantine(<PhoneBoards />);
    const selector = within(container).getByTestId("phone-board-selector");
    expect(selector).toHaveTextContent("Board 2");
    fireEvent.click(selector);
    fireEvent.click(await screen.findByRole("menuitem", { name: /Board 1/ }));
    expect(selector).toHaveTextContent("Board 1");
    fireEvent.click(within(container).getByRole("button", { name: "Rename this board" }));
    const modal = await screen.findByRole("dialog", { name: "Rename this board" });
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "Study" } });
    fireEvent.click(within(modal).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(within(container).getByTestId("online-board-name")).toHaveTextContent("Study"),
    );
    expect(selector).toHaveTextContent("Board 1");
  });

  it("phone alerts show a turn immediately after a chat invitation is withdrawn", async () => {
    await openApp();
    await startGame("black");
    await anotherBoard("white");
    renderWithMantine(<OnlineAlerts playing openPlay={() => {}} />);
    hooks.select(1);
    await friendDoes(() => hooks.friendInvitesChat());
    expect(screen.getByTestId("phone-online-alert")).toHaveTextContent("wants to chat");
    await friendDoes(() => hooks.friendEndsChat());
    expect(screen.queryByTestId("phone-online-alert")).toBeNull();
    await friendDoes(() => hooks.friendMove("e2e4"));
    expect(screen.getByTestId("phone-online-alert")).toHaveTextContent("Your move on Board 1");
  });

  it("phone alerts: in a class only a friend who joined is told, and nothing before the age question", async () => {
    await openApp();
    await startGame("black");
    await anotherBoard("white");
    const alert = () => screen.queryByTestId("phone-online-alert");
    renderWithMantine(<OnlineAlerts playing={false} openPlay={() => {}} />);
    act(() => useClassroom.setState({ phase: "live" }));
    hooks.select(1);
    await friendDoes(() => hooks.friendMove("e2e4"));
    expect(alert()).toBeNull();
    fireEvent.click(screen.getByTestId("online-new-board"));
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    fireEvent.click(await within(dialog).findByRole("button", { name: "Create game" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Done" }));
    await settle();
    await friendDoes(() => hooks.friendJoins());
    expect(alert()).toHaveTextContent(/^Your friend joined [0-9A-Z]{4}\.$/);
    act(() => useClassroom.setState({ phase: "idle" }));
    act(() => useFamily.setState(unanswered, true));
    expect(alert()).toBeNull();
    await friendDoes(() => hooks.friendResigns());
    act(() => useFamily.setState({ age: "older" }));
    // Said while the question was open: it does not come later.
    expect(alert()).not.toHaveTextContent("resigned");
  });

  it("on another page: a call is told as long as it rings, and the notice opens the board that was left", async () => {
    const { router } = await openApp();
    await startGame();
    await move("e2", "e4");
    fireEvent.click(screen.getByTestId("online-leave"));
    fireEvent.click(await screen.findByTestId("online-leave-confirm-button"));
    await screen.findByTestId("online-return");
    await act(async () => router.navigate({ to: "/games" }));
    await friendDoes(() => hooks.friendCalls());
    expect(await screen.findByText("Friend is calling")).toBeInTheDocument();
    // A move while it rings has its own notice.
    await friendDoes(() => hooks.friendMove("e7e5"));
    const moved = await screen.findByRole("button", { name: "Your move against your friend" });
    expect(screen.getByText("Friend is calling")).toBeInTheDocument();
    await friendDoes(() => hooks.friendHangsUp());
    await waitFor(() => expect(screen.queryByText("Friend is calling")).toBeNull());
    fireEvent.click(moved);
    await screen.findByTestId("online-game");
    expect(router.state.location.pathname).toBe("/online");
    await waitFor(() => expect(screen.queryByText("Your move against your friend")).toBeNull());
  });

  it("on another page: the notice of a rematch goes when the friend leaves", async () => {
    const { router } = await openApp();
    await startGame();
    await move("e2", "e4");
    await act(async () => router.navigate({ to: "/games" }));
    await friendDoes(() => hooks.friendResigns());
    await friendDoes(() => hooks.friendOffersRematch());
    expect(await screen.findByText("Your friend wants a rematch")).toBeInTheDocument();
    await friendDoes(() => hooks.friendLeaves());
    // Long before its four seconds are over.
    await waitFor(() => expect(screen.queryByText("Your friend wants a rematch")).toBeNull(), {
      timeout: 2_000,
    });
  });

  it("phone turn shortcuts stay until played, open the right board and skip finished games", async () => {
    await openApp();
    await startGame("white");
    const phone = renderWithMantine(<PhoneBoards />);
    const row = () => screen.queryByRole("navigation", { name: "Your move" });
    expect(row()).toBeNull();
    phone.unmount();
    await anotherBoard("black");
    await anotherBoard("white");
    renderWithMantine(<PhoneBoards />);
    const turns = () => within(screen.getByRole("navigation", { name: "Your move" }));
    expect(row()?.textContent).toBe("B1B3");
    expect(
      turns()
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["B1", "B3"]);
    expect(turns().getByText("B3").closest("button")).toHaveAttribute("aria-current", "true");
    fireEvent.click(turns().getByText("B1"));
    expect(useOnlineStore.getState().main).toBe(hooks.ids()[0]);
    expect(turns().getByText("B1").closest("button")).toHaveAttribute("aria-current", "true");
    hooks.select(1);
    await move("e2", "e4");
    expect(turns().queryByText("B1")).toBeNull();
    hooks.select(3);
    await friendDoes(() => hooks.friendSends({ type: "resign" }));
    expect(row()).toBeNull();
    hooks.select(2);
    await friendDoes(() => hooks.friendMove("e2e4"));
    expect(turns().getByText("B2")).toBeVisible();
    expect(useOnlineStore.getState().main).toBe(hooks.ids()[0]);
    fireEvent.click(turns().getByText("B2"));
    act(() => useBoardView.getState().showPly(0));
    expect(useBoardView.getState().ply).toBe(0);
    fireEvent.click(turns().getByText("B2"));
    expect(useBoardView.getState().ply).toBeNull();
    await move("e7", "e5");
    expect(row()).toBeNull();
  });

  it("phone board menu shows which board has a live or paused call", async () => {
    await openApp();
    await startGame("white");
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(true));
    await anotherBoard("white");
    renderWithMantine(<PhoneBoards />);
    fireEvent.click(screen.getByTestId("phone-board-selector"));
    const menu = within(await screen.findByRole("menu"));
    const first = menu.getByText("Board 1").closest("button");
    expect(first).toContainElement(menu.getByLabelText("In call"));
    await act(async () => {
      await useCallStore.getState().press("voiceOff", hooks.ids()[0] ?? null);
    });
    expect(first).toContainElement(await menu.findByLabelText("Call paused"));
    expect(menu.queryByLabelText("In call")).toBeNull();
  });

  it("each small board names its own friend: its state, its clock and a ringing call; the other's friend stays Friend", async () => {
    await openApp();
    await startGame("white");
    await anotherBoard("black");
    // The second board is the main one; the first is the small board on the right. Its friend has a name.
    hooks.select(1);
    await friendDoes(() => hooks.friendNamed("Asha"));
    expect(state()).toHaveTextContent("Your move");
    expect(thumbnail()).toHaveTextContent(/Asha \d+:\d\d/);
    await act(async () => useOnlineStore.getState().show(hooks.ids()[0] as string));
    await move("e2", "e4");
    await act(async () => useOnlineStore.getState().show(hooks.ids()[1] as string));
    expect(state()).toHaveTextContent("Asha's move");
    expect(thumbnail()).toHaveAttribute("aria-label", expect.stringMatching(/, Asha's move,/));
    await friendDoes(() => hooks.friendCalls());
    expect(within(thumbnail()).getByRole("img", { name: "Asha is calling" })).toBeInTheDocument();
    // The main board's friend sent no name: Friend, as before.
    expect(within(screen.getByTestId("clock-white")).getByText("Friend")).toBeInTheDocument();
  });

  it("one call at a time: another board's call greys out Talk and Accept, saying which; Voice off frees them; On hold; a paused mark", async () => {
    await openApp();
    await startGame("white");
    await anotherBoard("white");
    const [first, second] = hooks.ids() as [string, string];
    const nameOf = (id: string) => useOnlineStore.getState().boards[id]?.name;
    const show = (id: string) => act(async () => useOnlineStore.getState().show(id));
    const button = (id: string) => screen.getByTestId(id);
    // A call on the first board.
    await show(first);
    hooks.select(1);
    fireEvent.click(button("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(true));
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    // The second board: Talk greyed out, saying which board has your voice.
    await show(second);
    expect(button("online-call-talk")).toBeDisabled();
    expect(screen.getByTestId("online-call-blocked")).toHaveTextContent(
      `Turn off voice in '${nameOf(first)}' first.`,
    );
    // The second board's friend calls: it rings; Accept is greyed out, Decline is not.
    hooks.select(2);
    await friendDoes(() => hooks.friendCalls());
    expect(button("online-call-accept")).toBeDisabled();
    expect(button("online-call-decline")).toBeEnabled();
    // Voice off on the first board: it shows paused, and its small board a paused mark…
    await show(first);
    fireEvent.click(button("online-call-voice"));
    await settle();
    expect(screen.getByTestId("online-call-paused")).toHaveTextContent("You paused this call.");
    await show(second);
    const marks = within(thumbnail())
      .getAllByTestId("online-thumbnail-mark")
      .map((m) => m.getAttribute("aria-label"));
    expect(marks).toEqual(["Call paused"]);
    // …and the second board's call can be accepted now.
    expect(button("online-call-accept")).toBeEnabled();
    fireEvent.click(button("online-call-accept"));
    await settle();
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    // The first board cannot come back on now: Voice on greyed out, saying which.
    await show(first);
    expect(button("online-call-voice")).toHaveTextContent("Voice on");
    expect(button("online-call-voice")).toBeDisabled();
    expect(screen.getByTestId("online-call-blocked")).toHaveTextContent(
      `Turn off voice in '${nameOf(second)}' first.`,
    );
    // The second board's friend pauses their side: On hold there; your switch is still on.
    await show(second);
    await friendDoes(() => hooks.friendPauses(true));
    expect(screen.getByTestId("online-call-paused")).toHaveTextContent(
      "On hold: your friend paused this call.",
    );
    expect(button("online-call-voice")).toHaveTextContent("Voice off");
    expect(hooks.callPresses()).toEqual(["talk", "voiceOff", "accept"]);
  });

  it("says what it is to a screen reader: 'Board Rahul 2, your move, 9 minutes 10 left'", async () => {
    await openApp();
    await startGame("black");
    await anotherBoard("white");
    const [first] = hooks.ids();
    await act(() => useOnlineStore.getState().rename(first as string, "Rahul 2"));
    hooks.select(1);
    await friendDoes(() => hooks.friendMove("e2e4"));
    const board = useOnlineStore.getState().boards[first as string] as Board;
    const session = board.session as NonNullable<Board["session"]>;
    // 10+0: your clock started when it became your move here; 50 s later 9:10 is left.
    expect(
      summarize(board, callOf(useCallStore.getState(), first as string), session.turnSince + 50_000).label,
    ).toBe("Board Rahul 2, your move, 9 minutes 10 left");
    expect(thumbnail()).toHaveAttribute(
      "aria-label",
      expect.stringMatching(/^Board Rahul 2, your move, (9|10) minutes/),
    );
  });

  it("a small board where it is your move is marked to glow until it is opened, also when drawn already waiting; never on the friend's move (#30)", async () => {
    await openApp();
    await startGame("black");
    await anotherBoard("black");
    const glowing = () =>
      document.querySelectorAll('[data-testid="online-thumbnail"][data-your-move]').length;
    expect(state()).toHaveTextContent("Friend's move");
    expect(glowing()).toBe(0);
    // The friend moves on the main board: no small board glows.
    hooks.select(2);
    await act(async () => hooks.friendMove("e2e4"));
    expect(glowing()).toBe(0);
    // The friend moves on the small board: it turns to Your move and glows (the glow is the
    // stylesheet's, on data-your-move: the browser tests check it keeps going).
    hooks.select(1);
    await act(async () => hooks.friendMove("d2d4"));
    expect(state()).toHaveTextContent("Your move");
    expect(thumbnail()).toHaveAttribute("data-your-move");
    // Opened, it is the main board; the board it replaced waits for you too, and glows from the start.
    fireEvent.click(thumbnail());
    expect(thumbnail()).toHaveAttribute("data-your-move");
    expect(glowing()).toBe(1);
  });

  it("shows its state in words; only Your move gets the ring", async () => {
    await openApp();
    await startGame("black");
    await anotherBoard("white");
    hooks.select(1);
    const ring = () => thumbnail().hasAttribute("data-your-move");
    expect(state()).toHaveTextContent("Friend's move");
    expect(ring()).toBe(false);
    await friendDoes(() => hooks.friendMove("e2e4"));
    expect(state()).toHaveTextContent("Your move");
    expect(ring()).toBe(true);
    await friendDoes(() => hooks.friendAway());
    expect(state()).toHaveTextContent("Friend away");
    expect(ring()).toBe(false);
    await friendDoes(() => hooks.friendBack());
    await friendDoes(() => hooks.drop());
    expect(state()).toHaveTextContent("Reconnecting");
    await friendDoes(() => hooks.reconnect());
    expect(state()).toHaveTextContent("Your move");
    // The friend offers a draw, calls, and chats: small marks, named for screen readers.
    await friendDoes(() => hooks.chatOpens());
    await friendDoes(() => hooks.friendOffersDraw());
    await friendDoes(() => hooks.friendCalls());
    await friendDoes(() => hooks.friendChats("hi"));
    const marks = within(thumbnail())
      .getAllByTestId("online-thumbnail-mark")
      .map((m) => m.getAttribute("aria-label"));
    // The call is not among the marks: a red phone in the small board's own corner says it.
    expect(marks).toEqual(["Draw offered", "1 unread chat message"]);
    expect(within(thumbnail()).getByTestId("online-ringing")).toHaveAttribute(
      "aria-label",
      "Your friend is calling",
    );
    // The friend stops calling: the phone goes.
    await friendDoes(() => hooks.friendHangsUp());
    expect(within(thumbnail()).queryByTestId("online-ringing")).toBeNull();
    await friendDoes(() => hooks.friendResigns());
    expect(state()).toHaveTextContent("You won");
    expect(ring()).toBe(false);
    // A code kept waiting is not a small board: it waits in the list at the top right.
    await anotherBoard("white");
    fireEvent.click(await screen.findByTestId("online-new-board"));
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    await within(dialog).findByText("Create a game");
    fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
    fireEvent.click(await within(dialog).findByRole("button", { name: "Done" }));
    await settle();
    expect(screen.getByTestId("online-waiting-codes")).toHaveTextContent("1 waiting");
    // The game of the second board stops at the relay's problem.
    hooks.select(2);
    await friendDoes(() => hooks.end({ kind: "relayError" }));
    expect(screen.getAllByTestId("online-thumbnail-state").map((s) => s.textContent)).toEqual([
      "You won",
      "Ended",
    ]);
  });
});

describe("the boards (docs/online-multi-game-plan.md §15)", () => {
  /** A board made with Add board (or Play a friend online for the first), you `color`, which the friend joins. */
  async function board(color: "white" | "black") {
    const button = screen.queryByTestId("online-new-board") ?? (await screen.findByTestId("online-open"));
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
    await within(dialog).findByText("Create a game");
    fireEvent.click(within(dialog).getByText(color === "white" ? "White" : "Black"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
    await within(dialog).findByTestId("online-code-text");
    await act(async () => hooks.friendJoins());
    await settle();
  }
  const mainName = () => screen.getByTestId("online-board-name").textContent;
  const nameOf = (n: number) => useOnlineStore.getState().boards[hooks.ids()[n - 1] as string]?.name;

  it("Online with no board: Play a friend online and the way back; one board looks as before, with Add board by its name", async () => {
    await openApp();
    fireEvent.click(screen.getByRole("link", { name: /^Online/ }));
    expect(await screen.findByTestId("online-home")).toHaveTextContent(
      "You can play up to ten boards at once.",
    );
    await board("white");
    expect(screen.queryByTestId("online-menu")).toBeNull();
    expect(screen.queryByTestId("online-thumbnail")).toBeNull();
    expect(screen.getByTestId("online-new-board")).toBeEnabled();
  });

  it("a narrow window: the Boards drop-down lists every board, the main one marked; no Next: your move button (#30)", async () => {
    await openApp();
    await board("black");
    await board("black");
    await board("white");
    expect(screen.queryByTestId("online-next-your-move")).toBeNull();
    fireEvent.click(screen.getByTestId("online-boards-menu"));
    const items = await screen.findAllByTestId("online-menu-board");
    const marked = items.map((i) => i.getAttribute("aria-current"));
    expect(marked.filter((m) => m === "true")).toHaveLength(1);
    expect(mainName()).toBe(nameOf(marked.indexOf("true") + 1));
    const other = marked.indexOf("true") === 2 ? 0 : 2;
    fireEvent.click(items[other] as HTMLElement);
    await settle();
    expect(mainName()).toBe(nameOf(other + 1));
  });

  it("a code made while a board is played waits in the list at the top right (Copy or Done closes the window): Cancel gives it up, one that ran out says so and Close takes it away; a friend who joins is said, and the game joins the boards", async () => {
    await openApp();
    await board("white");
    const first = hooks.ids()[0] as string;
    const newCode = async (close: "Copy" | "Done") => {
      fireEvent.click(screen.getByTestId("online-new-board"));
      const dialog = await screen.findByRole("dialog", { name: /^Play a friend online/ });
      await within(dialog).findByText("Create a game");
      fireEvent.click(within(dialog).getByRole("button", { name: "Create game" }));
      fireEvent.click(await within(dialog).findByRole("button", { name: close }));
      await settle();
      // The window got out of the way; the board played stays the main one.
      expect(useOnlineStore.getState().dialogOpen).toBe(false);
      expect(useOnlineStore.getState().main).toBe(first);
      return hooks.ids().at(-1) as string;
    };
    const rows = async () => {
      fireEvent.click(screen.getByTestId("online-waiting-codes"));
      const list = await screen.findByTestId("online-waiting-list");
      return within(list).getAllByTestId("online-waiting-code");
    };
    // Copy copies the code and closes the window.
    const a = await newCode("Copy");
    expect(copied).toEqual([expect.stringMatching(/^[0-9A-Z]{4}-/)]);
    expect(screen.getByTestId("online-waiting-codes")).toHaveTextContent("1 waiting");
    // Done closes it too; a second code waits.
    const b = await newCode("Done");
    expect(screen.getByTestId("online-waiting-codes")).toHaveTextContent("2 waiting");
    // The second runs out before a friend comes: not waiting any more, counted apart (orange) until closed.
    await friendDoes(() => hooks.end({ kind: "codeExpired" }));
    const pill = () => screen.getByTestId("online-waiting-codes");
    expect(pill()).toHaveTextContent("1 waiting, 1 ended");
    expect(pill()).toHaveAttribute("data-ended");
    let [rowA, rowB] = (await rows()) as [HTMLElement, HTMLElement];
    expect(rowA).toHaveTextContent(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/);
    expect(rowA).toHaveTextContent("30 min left");
    expect(rowB).toHaveTextContent("Ended");
    expect(rowB).toHaveTextContent("This code is no longer in use");
    expect(rowB).not.toHaveTextContent(/[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}/);
    // The clipboard refuses: the row says to copy the code by hand (nothing else breaks).
    setClipboardWriter(() => Promise.reject(new Error("refused")));
    fireEvent.click(within(rowA).getByRole("button", { name: "Copy", hidden: true }));
    expect(
      await within(rowA).findByText("The code could not be copied. Select it and copy it by hand."),
    ).toBeInTheDocument();
    setClipboardWriter(async (text) => void copied.push(text));
    fireEvent.click(within(rowA).getByRole("button", { name: "Copy", hidden: true }));
    expect(await within(rowA).findByRole("button", { name: "Copied", hidden: true })).toBeInTheDocument();
    expect(within(rowA).queryByText(/could not be copied/)).toBeNull();
    expect(copied).toHaveLength(2);
    // Someone enters the first code: its row says so.
    hooks.select(2);
    await friendDoes(() => hooks.friendEntering());
    expect(rowA).toHaveTextContent("Your friend is entering it…");
    // Close takes the ended one away (Rust was not waiting on it any more)…
    // (The list slides in: in this test browser it counts as hidden meanwhile, as other drop-downs do.)
    fireEvent.click(within(rowB).getByRole("button", { name: "Close", hidden: true }));
    await settle();
    expect(useOnlineStore.getState().boards[b]).toBeUndefined();
    expect(pill()).toHaveTextContent(/^1 waiting$/);
    expect(pill()).not.toHaveAttribute("data-ended");
    // …and Cancel gives the other up (Rust is told).
    [rowA] = (await rows()) as [HTMLElement];
    fireEvent.click(within(rowA).getByRole("button", { name: "Cancel", hidden: true }));
    await settle();
    expect(useOnlineStore.getState().boards[a]).toBeUndefined();
    expect(hooks.calls().leave).toBe(1);
    expect(screen.queryByTestId("online-waiting-codes")).toBeNull();
    // A friend joins a code that waited: said for a moment; the game joins the boards, the main stays.
    const c = await newCode("Copy");
    await friendDoes(() => hooks.friendJoins());
    const name = useOnlineStore.getState().boards[c]?.name;
    expect(name).toMatch(/^[0-9A-Z]{4}$/);
    expect(await screen.findByText(`Your friend joined ${name}.`)).toBeInTheDocument();
    expect(useOnlineStore.getState().boards[c]?.session).not.toBeNull();
    expect(useOnlineStore.getState().main).toBe(first);
    expect(screen.queryByTestId("online-waiting-codes")).toBeNull();
  });

  it("the pencil renames the main board; a name Rust refuses says why and keeps the old one", async () => {
    await openApp();
    await board("white");
    fireEvent.click(screen.getByRole("button", { name: "Rename this board" }));
    const modal = await screen.findByRole("dialog", { name: "Rename this board" });
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "x".repeat(41) } });
    fireEvent.click(within(modal).getByRole("button", { name: "Save" }));
    expect(await within(modal).findByText("A name is at most 40 characters.")).toBeInTheDocument();
    fireEvent.change(within(modal).getByRole("textbox"), { target: { value: "Tuesday blitz" } });
    fireEvent.click(within(modal).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(mainName()).toBe("Tuesday blitz"));
    expect(screen.queryByRole("dialog", { name: "Rename this board" })).toBeNull();
  });

  it("a soft chime when the friend moves on a board not shown, once a move; never for the main board's own moves", async () => {
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    await openApp();
    await board("black");
    await board("black");
    const chimes = () => played.filter((k) => k === "chime").length;
    hooks.select(1);
    await friendDoes(() => hooks.friendMove("e2e4"));
    expect(chimes()).toBe(1);
    // On the main board: its move sound, no chime.
    hooks.select(2);
    await friendDoes(() => hooks.friendMove("d2d4"));
    expect(chimes()).toBe(1);
    expect(played).toContain("move");
  });

  it("no chime for what a game brings that Rust started again from its file", async () => {
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    await openApp();
    await board("black");
    await board("black");
    const game = hooks.ids()[0] as string;
    const message = {
      type: "move",
      ply: 0,
      uci: "e2e4",
      thinkMs: 0,
      board: boardOfFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
    } as const;
    const entries = [{ mine: false, seq: 1, stamp: Date.now(), delivered: true, message }];
    const event = { type: "log", game: 1, entries, settled: true, horizon: null, friendBoard: null } as const;
    const { take, boards } = useOnlineStore.getState();
    await friendDoes(() => take({ game, life: 2, event }, boards[game]?.flow as number));
    expect(yourMove(useOnlineStore.getState().boards[game])).toBe(true);
    expect(played).not.toContain("chime");
  });

  it("no microphone and speaker button in the call row: they are chosen in Settings, Voice", async () => {
    await openApp();
    await board("white");
    fireEvent.click(screen.getByTestId("online-call-talk"));
    await settle();
    await friendDoes(() => hooks.friendAnswersCall(true));
    expect(screen.getByTestId("online-call-on")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Microphone and speaker" })).toBeNull();
    expect(screen.queryByTestId("online-call-devices")).toBeNull();
  });

  it("ten boards: Add board is greyed out, saying why", async () => {
    await openApp();
    for (let i = 0; i < 10; i++) await board("white");
    expect(screen.getByTestId("online-new-board")).toBeDisabled();
    expect(screen.getByTestId("online-boards-full")).toHaveTextContent(
      "You have 10 online boards. Finish or leave one first.",
    );
    renderWithMantine(<PhoneBoards />);
    const turns = within(screen.getByRole("navigation", { name: "Your move" }));
    expect(turns.getAllByRole("button")).toHaveLength(10);
    fireEvent.click(turns.getByText("B1"));
    fireEvent.click(turns.getByText("B10"));
    expect(useOnlineStore.getState().main).toBe(hooks.ids()[9]);
  });

  describe("Parallel view (#32)", () => {
    const tiles = () => screen.getAllByTestId("online-tile");
    const tileOf = (id: string) => tiles().find((t) => t.dataset.board === id) as HTMLElement;
    const inTile = (id: string) => within(tileOf(id));
    const stateOf = (id: string) => inTile(id).getByTestId("online-tile-state");
    const parallel = async () => {
      fireEvent.click(within(screen.getByTestId("online-view-switch")).getByText("Parallel view"));
      await settle();
    };
    /**
     * Opens a tile's ⋯ menu and clicks one of its items, in that tile's own menu (a menu just
     * closed elsewhere stays on the page while it fades out).
     */
    const fromMenu = async (id: string, item: string) => {
      const button = inTile(id).getByTestId("online-tile-menu");
      fireEvent.click(button);
      const menu = await waitFor(() => {
        const m = document.getElementById(button.getAttribute("aria-controls") ?? "");
        if (!m) throw new Error("the menu is not open");
        return m;
      });
      fireEvent.click(within(menu).getByTestId(item));
      await settle();
    };
    const lastSent = () => hooks.sends().at(-1);

    it("with two games or more: every game a tile with its state; moves, draws and a resignation each on its own game; Flip, the end of a room, and back to the main board; the choice is kept", async () => {
      await openApp();
      await board("white");
      // One game: nothing to put side by side.
      expect(screen.queryByTestId("online-view-switch")).toBeNull();
      await board("black");
      const [first, second] = hooks.ids() as [string, string];
      await parallel();
      expect(useSettingsStore.getState().settings.onlineView).toBe("parallel");
      expect(screen.queryByTestId("online-game")).toBeNull();
      expect(tiles().map((t) => t.dataset.board)).toEqual([first, second]);
      // Whose move it is on each; the one waiting for you is marked to glow.
      expect(stateOf(first)).toHaveTextContent("Your move");
      expect(tileOf(first)).toHaveAttribute("data-your-move");
      expect(stateOf(second)).toHaveTextContent("Friend's move");
      expect(tileOf(second)).not.toHaveAttribute("data-your-move");
      // A move on the first; the second's friend moves and offers a draw: asked on the second only.
      await act(async () => void useOnlineStore.getState().tryMove(first, "e2", "e4"));
      await settle();
      expect(stateOf(first)).toHaveTextContent("Friend's move");
      hooks.select(2);
      await friendDoes(() => hooks.friendMove("e2e4"));
      await friendDoes(() => hooks.friendOffersDraw());
      expect(inTile(second).getByTestId("online-draw-offer")).toHaveTextContent("Draw offered");
      expect(inTile(first).queryByTestId("online-draw-offer")).toBeNull();
      // Its menu says Accept draw meanwhile; Decline answers it.
      const menuButton = inTile(second).getByTestId("online-tile-menu");
      fireEvent.click(menuButton);
      const menu = await waitFor(
        () => document.getElementById(menuButton.getAttribute("aria-controls") ?? "") ?? Promise.reject(),
      );
      expect(within(menu).getByTestId("online-offer-draw")).toHaveTextContent("Accept draw");
      fireEvent.click(menuButton);
      fireEvent.click(inTile(second).getByTestId("online-draw-decline"));
      await settle();
      expect(lastSent()).toMatchObject({ game: second, message: { type: "drawDecline" } });
      // Before your first move a game can be aborted; then a draw offered from the menu, said.
      await act(async () => void useOnlineStore.getState().tryMove(second, "e7", "e5"));
      await settle();
      hooks.select(1);
      await friendDoes(() => hooks.friendMove("e7e5"));
      await fromMenu(first, "online-offer-draw");
      expect(lastSent()).toMatchObject({ game: first, message: { type: "drawOffer" } });
      expect(inTile(first).getByTestId("online-your-offer")).toHaveTextContent("You offered a draw.");
      // Resign is asked first: Keep playing keeps the game; Resign ends it, with the result.
      await fromMenu(first, "online-resign");
      fireEvent.click(await screen.findByRole("button", { name: "Keep playing" }));
      await settle();
      expect(hooks.sends().filter((s) => s.message.type === "resign")).toEqual([]);
      await fromMenu(first, "online-resign");
      fireEvent.click(await screen.findByTestId("online-resign-confirm"));
      await settle();
      expect(lastSent()).toMatchObject({ game: first, message: { type: "resign" } });
      expect(inTile(first).getByTestId("online-result")).toHaveTextContent(
        "Your friend won: You resigned · 0-1",
      );
      expect(stateOf(first)).toHaveTextContent("Your friend won");
      fireEvent.click(inTile(first).getByTestId("online-rematch"));
      await settle();
      expect(lastSent()).toMatchObject({ game: first, message: { type: "rematchOffer" } });
      // Flip turns that board only.
      const orientation = (id: string) => inTile(id).getByTestId("board").getAttribute("data-orientation");
      expect(orientation(second)).toBe("black");
      await fromMenu(second, "online-flip-board");
      expect(orientation(second)).toBe("white");
      expect(orientation(first)).toBe("white");
      // The second room ends (a problem at the relay): said on its tile.
      hooks.select(2);
      await friendDoes(() => hooks.end({ kind: "relayError" }));
      expect(stateOf(second)).toHaveTextContent("Stopped");
      expect(inTile(second).getByTestId("online-ended")).toBeInTheDocument();
      // Open as the main board: the main board view, with that board; the choice is saved.
      await fromMenu(second, "online-tile-open");
      expect(screen.queryByTestId("online-parallel")).toBeNull();
      expect(useOnlineStore.getState().main).toBe(second);
      expect(useSettingsStore.getState().settings.onlineView).toBe("main");
    });

    it("a tile says, short, what the main board says in its panel: Reconnecting…, a message not sent, a result waiting (Game over, no glow); Calling… while your call rings out", async () => {
      await openApp();
      await board("white");
      await board("white");
      const [first, second] = hooks.ids() as [string, string];
      await parallel();
      // All well: no connection line on a tile.
      expect(inTile(first).queryByTestId("online-connection")).toBeNull();
      // The first's connection drops: Reconnecting… on its tile only, gone once it is back.
      hooks.select(1);
      await friendDoes(() => hooks.drop());
      expect(inTile(first).getByTestId("online-connection")).toHaveTextContent("Reconnecting…");
      expect(inTile(second).queryByTestId("online-connection")).toBeNull();
      await friendDoes(() => hooks.reconnect());
      expect(inTile(first).queryByTestId("online-connection")).toBeNull();
      // A move that could not be sent: the tile says why.
      setOnlineBackend({
        ...backend,
        send: () => Promise.reject({ kind: "online", message: "online: 16 wait" }),
      });
      await act(async () => void useOnlineStore.getState().tryMove(first, "e2", "e4"));
      await settle();
      expect(inTile(first).getByTestId("online-send-error")).toHaveTextContent(
        "That could not be sent: online: 16 wait",
      );
      setOnlineBackend(backend);
      // The second: our move's receipt is late and the friend resigns meanwhile: Game over, waiting
      // for the result, and no glow. (A move that reached the friend's app adds no line: a tile keeps
      // its height as the game goes, so the boards in the next row stay where they are.)
      await act(async () => void useOnlineStore.getState().tryMove(second, "e2", "e4"));
      await settle();
      expect(useOnlineStore.getState().boards[second]?.session?.lastMove?.state).toBe("delivered");
      expect(inTile(second).queryByTestId("online-connection")).toBeNull();
      expect(inTile(second).queryByTestId("online-sending")).toBeNull();
      hooks.select(2);
      await friendDoes(() => hooks.friendMove("e7e5"));
      hooks.holdReceipts();
      await act(async () => void useOnlineStore.getState().tryMove(second, "g1", "f3"));
      await settle();
      await friendDoes(() => hooks.friendResigns());
      expect(stateOf(second)).toHaveTextContent("Game over");
      expect(tileOf(second)).not.toHaveAttribute("data-your-move");
      expect(inTile(second).getByTestId("online-pending")).toHaveTextContent(
        "The game is over. Waiting for your friend's app to confirm the result.",
      );
      await friendDoes(() => hooks.releaseReceipts());
      expect(inTile(second).queryByTestId("online-pending")).toBeNull();
      expect(stateOf(second)).toHaveTextContent("You won!");
      // Talk on the first: Calling… while it rings at the friend.
      fireEvent.click(inTile(first).getByTestId("online-tile-talk"));
      fireEvent.click(await screen.findByTestId("online-call-talk"));
      await settle();
      expect(inTile(first).getByTestId("online-tile-talk")).toHaveTextContent("Calling…");
    });

    it("your time up on your move: Time is up, no glow, the board takes no move", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(1_000_000);
      try {
        await openApp();
        await board("white");
        await board("white");
        const [first] = hooks.ids() as [string, string];
        await parallel();
        // White's clock starts with Black's first reply; then ten minutes pass on White's move.
        await act(async () => void useOnlineStore.getState().tryMove(first, "e2", "e4"));
        await settle();
        hooks.select(1);
        await friendDoes(() => hooks.friendMove("e7e5"));
        hooks.holdHorizon();
        vi.setSystemTime(Date.now() + 601_000);
        await act(async () => useOnlineStore.setState({}));
        await settle(1_100);
        expect(stateOf(first)).toHaveTextContent("Time is up");
        expect(tileOf(first)).not.toHaveAttribute("data-your-move");
        expect(await act(async () => useOnlineStore.getState().tryMove(first, "d2", "d4"))).toBe("illegal");
      } finally {
        vi.useRealTimers();
      }
    });

    it("the main board's chat is in view again when Parallel view ends by itself (a board left): its count goes", async () => {
      await openApp();
      await board("white");
      await board("white");
      const [first, second] = hooks.ids() as [string, string];
      await parallel();
      // The main board (the second) gets a message in Parallel view: counted.
      hooks.select(2);
      await friendDoes(() => hooks.chatOpens());
      await friendDoes(() => hooks.friendChats("hello"));
      expect(useOnlineStore.getState().boards[second]?.session?.chat.unread).toBe(1);
      // The first game ends and is left: one game, the main board, its chat in view: seen.
      await act(async () => useOnlineStore.getState().resign(first));
      await settle();
      await act(async () => useOnlineStore.getState().leave(first));
      await settle();
      expect(screen.queryByTestId("online-parallel")).toBeNull();
      expect(useOnlineStore.getState().boards[second]?.session?.chat.unread).toBe(0);
    });

    it("each tile's chat (a red dot for new words) and call (Call, In call, On hold); its name renamed there; the arrow keys step through nothing", async () => {
      await openApp();
      await board("white");
      await board("white");
      const [first, second] = hooks.ids() as [string, string];
      await parallel();
      // The second's friend writes: a red dot on its Chat, none on the first's; opened, the dot goes.
      hooks.select(2);
      await friendDoes(() => hooks.chatOpens());
      await friendDoes(() => hooks.friendChats("good luck"));
      expect(inTile(second).getByTestId("online-tile-chat")).toHaveAttribute("data-unread");
      expect(inTile(first).getByTestId("online-tile-chat")).not.toHaveAttribute("data-unread");
      fireEvent.click(inTile(second).getByTestId("online-tile-chat"));
      await settle();
      expect(useOnlineStore.getState().chatPopup).toBe(second);
      expect(await screen.findByText("good luck")).toBeInTheDocument();
      expect(inTile(second).getByTestId("online-tile-chat")).not.toHaveAttribute("data-unread");
      fireEvent.click(inTile(second).getByTestId("online-tile-chat"));
      await settle();
      expect(useOnlineStore.getState().chatPopup).toBeNull();
      // A pop-up open when the view goes does not stay "in view": words then are new.
      fireEvent.click(inTile(second).getByTestId("online-tile-chat"));
      await settle();
      fireEvent.click(within(screen.getByTestId("online-view-switch")).getByText("Main board"));
      await settle();
      await act(async () => useOnlineStore.getState().show(first));
      await friendDoes(() => hooks.friendChats("are you there?"));
      expect(useOnlineStore.getState().boards[second]?.session?.chat.unread).toBe(1);
      await parallel();
      // The first's friend calls: a red phone on its board, Call on its button; accepted there: In call.
      const talk = (id: string) => inTile(id).getByTestId("online-tile-talk");
      expect(talk(first)).toHaveTextContent("Talk");
      hooks.select(1);
      await friendDoes(() => hooks.friendCalls());
      expect(inTile(first).getByTestId("online-ringing")).toBeInTheDocument();
      expect(talk(first)).toHaveTextContent("Call");
      fireEvent.click(talk(first));
      fireEvent.click(await screen.findByTestId("online-call-accept"));
      await settle();
      expect(talk(first)).toHaveTextContent("In call");
      expect(inTile(first).queryByTestId("online-ringing")).toBeNull();
      // Voice off: On hold.
      fireEvent.click(await screen.findByTestId("online-call-voice"));
      await settle();
      expect(talk(first)).toHaveTextContent("On hold");
      // A name only you see, renamed from the tile.
      fireEvent.click(inTile(second).getByTestId("online-rename-board"));
      const rename = await screen.findByRole("dialog", { name: "Rename this board" });
      fireEvent.change(within(rename).getByRole("textbox"), { target: { value: "Club night" } });
      fireEvent.click(within(rename).getByRole("button", { name: "Save" }));
      await settle();
      expect(inTile(second).getByTestId("online-tile-name")).toHaveTextContent("Club night");
      // Left, Right, Home and End: nothing takes them, nothing steps back.
      for (const key of ["ArrowLeft", "Home", "ArrowRight", "End"]) {
        const press = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true });
        document.body.dispatchEvent(press);
        expect(press.defaultPrevented, key).toBe(false);
      }
      expect(useBoardView.getState().ply).toBeNull();
    });
  });
});
