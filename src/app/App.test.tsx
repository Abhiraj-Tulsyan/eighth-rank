/**
 * Whole-app tests: the real routes, stores and components, with the Rust
 * backend mocked through the generated bindings and the engine replaying a
 * real Stockfish 19 handshake.
 */
import { clearMocks } from "@tauri-apps/api/mocks";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { resetTransportFactory, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import { useAnalysisStore } from "@/features/analysis/analysis";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { newTree } from "@/features/analysis/tree";
import { INITIAL_FEN, newGame } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { startSession } from "@/features/learn/endgameSession";
import { resetLearnStore, useLearnStore } from "@/features/learn/learnStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { SOUND_GAIN } from "@/features/sound/sounds";
import { type AppInfo_Serialize, type MockCommandHandlers, mockCommands } from "@/lib/bindings";
import { renderApp } from "@/test/render";
import { resetAppStore } from "./appStore";

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
};

function backend(overrides: Partial<MockCommandHandlers> = {}) {
  const stored = new Map<string, string>();
  return mockCommands({
    appInfo: () => HEALTHY,
    settingsGetAll: () => [...stored].map(([key, valueJson]) => ({ key, valueJson })),
    settingsSet: ({ key, valueJson }) => {
      stored.set(key, valueJson);
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
    ],
    gamesLatestUnfinished: () => null,
    gamesSave: () => "01938a6b-0000-7000-8000-0000000000aa",
    gamesList: () => [],
    ...overrides,
  });
}

beforeEach(async () => {
  resetAppStore();
  await useEngineStore.getState().stop();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  useGameStore.getState().newBoard();
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
});

afterEach(() => {
  resetTransportFactory();
  setAudioBackend(undefined);
  clearMocks();
});

describe("app start-up", () => {
  it("opens on the Play page with a board and a ready engine", async () => {
    backend();
    renderApp("/");

    expect(await screen.findByTestId("board")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("engine-status")).toHaveTextContent("Stockfish 19 ready"));
    expect(screen.getByTestId("app-version")).toHaveTextContent("Data schema v1 · v0.1.0");
    expect(screen.getByTestId("game-status")).toHaveTextContent("White to move");
    expect(screen.getByText(/No moves yet/)).toBeInTheDocument();
  });

  it("explains a database from a newer version and starts nothing else", async () => {
    const calls = backend({
      appInfo: () => ({
        ...HEALTHY,
        database: {
          ok: false,
          schemaVersion: null,
          migratedFrom: null,
          backupPath: null,
          error: { kind: "databaseTooNew", message: "schema 3, this version understands up to 1" },
        },
      }),
    });
    renderApp("/");

    expect(await screen.findByText("Your data could not be opened safely")).toBeInTheDocument();
    expect(screen.getByText(/saved by a newer version of 8th Rank/)).toBeInTheDocument();
    expect(screen.getByText("/data/org.eighthrank.chess")).toBeInTheDocument();
    expect(calls.calls.map((c) => c.command)).toEqual(["appInfo"]);
    expect(screen.queryByTestId("board")).not.toBeInTheDocument();
  });

  it("explains a corrupt database", async () => {
    backend({
      appInfo: () => ({
        ...HEALTHY,
        database: {
          ok: false,
          schemaVersion: null,
          migratedFrom: null,
          backupPath: null,
          error: { kind: "databaseCorrupt", message: "page 3 is never used" },
        },
      }),
    });
    renderApp("/");
    expect(await screen.findByText(/failed its safety check/)).toBeInTheDocument();
    expect(screen.getByText(/page 3 is never used/)).toBeInTheDocument();
  });

  it("shows a clear error if the backend cannot be reached", async () => {
    backend({
      appInfo: () => {
        throw new Error("IPC unavailable");
      },
    });
    renderApp("/");
    expect(await screen.findByText("8th Rank could not start")).toBeInTheDocument();
    expect(screen.getByText(/IPC unavailable/)).toBeInTheDocument();
  });

  it("shows a clear error if data cannot be loaded", async () => {
    backend({
      enginesList: () => {
        throw { kind: "database", message: "database error: locked" };
      },
    });
    renderApp("/");
    expect(await screen.findByText(/could not load its data: database error: locked/)).toBeInTheDocument();
  });

  it("starts normally with no engines registered", async () => {
    backend({ enginesList: () => [] });
    renderApp("/");
    expect(await screen.findByTestId("board")).toBeInTheDocument();
    expect(screen.getByTestId("engine-status")).toHaveTextContent("No engine running");
  });

  it("shows an engine that fails to start in the status bar", async () => {
    backend();
    setTransportFactory(
      () => new ScriptedTransport(scriptFromHandshake(handshake), { failStart: "engine program not found" }),
    );
    renderApp("/");
    await waitFor(() =>
      expect(screen.getByTestId("engine-status")).toHaveTextContent(
        "Stockfish 19: could not start the engine: engine program not found",
      ),
    );
  });
});

describe("navigation", () => {
  it("has Play, Analysis, Learn, Engines and Settings, with Puzzles coming soon", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");

    const main = screen.getByRole("navigation", { name: "Main" });
    expect(within(main).getByText("Play")).toBeInTheDocument();
    expect(within(main).getByText("Puzzles").closest("[data-disabled]")).toBeInTheDocument();
    expect(within(main).getByText("Learn").closest("[data-disabled]")).toBeNull();

    await userEvent.click(within(main).getByText("Analysis"));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    expect(screen.getByText(/Move any piece to start/)).toBeInTheDocument();
  });

  it("Engines page lists the engine's real options and the log", async () => {
    backend();
    renderApp("/engines");
    expect(await screen.findByRole("table", { name: "Engine options" })).toBeInTheDocument();

    const options = screen.getByRole("table", { name: "Engine options" });
    const skill = within(options).getByText("Skill Level").closest("tr");
    expect(skill).toHaveTextContent("Skill Levelnumber20 (0–20)");
    expect(within(options).getByText("UCI_LimitStrength").closest("tr")).toHaveTextContent("on/offoff");
    expect(within(options).getByText("Clear Hash").closest("tr")).toHaveTextContent("action");
    expect(within(options).getByText("SyzygyPath").closest("tr")).toHaveTextContent("(empty)");
    expect(screen.getByText("by the Stockfish developers (see AUTHORS file)")).toBeInTheDocument();
    expect(screen.getByTestId("engine-log")).toHaveTextContent("→ uci");
    expect(screen.getByTestId("engine-log")).toHaveTextContent("← uciok");
  });

  it("Engines page restarts the engine", async () => {
    backend();
    renderApp("/engines");
    await screen.findByRole("table", { name: "Engine options" });
    await userEvent.click(screen.getByRole("button", { name: "Restart" }));
    await waitFor(() => expect(screen.getByTestId("engines-status")).toHaveTextContent("Stockfish 19 ready"));
  });

  it("Engines page explains an engine error", async () => {
    backend();
    setTransportFactory(
      () => new ScriptedTransport(scriptFromHandshake(handshake), { exitOn: { command: "uci", code: 1 } }),
    );
    renderApp("/engines");
    expect(await screen.findByText("The engine is not running")).toBeInTheDocument();
    expect(screen.getAllByText(/exited during startup/).length).toBeGreaterThan(0);
  });
});

describe("settings", () => {
  it("changes the colour scheme and stores it", async () => {
    const calls = backend();
    renderApp("/settings");
    await userEvent.click(await screen.findByText("Dark"));

    await waitFor(() =>
      expect(document.documentElement).toHaveAttribute("data-mantine-color-scheme", "dark"),
    );
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "appearance.colorScheme", valueJson: '"dark"' },
    });
  });

  it("hides board coordinates", async () => {
    backend();
    renderApp("/settings");
    await userEvent.click(await screen.findByLabelText("Show coordinates (a–h, 1–8)"));
    expect(useSettingsStore.getState().settings.boardCoordinates).toBe(false);
  });

  it("shows where data is stored", async () => {
    backend();
    renderApp("/settings");
    expect(await screen.findByText("/data/org.eighthrank.chess")).toBeInTheDocument();
    expect(screen.getByText(/Database schema version 1/)).toBeInTheDocument();
  });

  it("shows a save failure", async () => {
    backend({
      settingsSet: () => {
        throw { kind: "database", message: "database error: read-only file system" };
      },
    });
    renderApp("/settings");
    await userEvent.click(await screen.findByText("Light"));
    expect(await screen.findByText("The setting could not be saved")).toBeInTheDocument();
    expect(screen.getByText("database error: read-only file system")).toBeInTheDocument();
  });

  it("applies stored settings at start-up", async () => {
    backend({ settingsGetAll: () => [{ key: "board.coordinates", valueJson: "false" }] });
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().settings.boardCoordinates).toBe(false));
    await waitFor(() => expect(screen.getByTestId("board").querySelectorAll("coords")).toHaveLength(0));
  });
});

describe("play page", () => {
  it("starts on a free board: any move, no game buttons, one way to play the computer", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    expect(screen.getByRole("button", { name: "Play the computer" })).toBeInTheDocument();
    for (const name of ["Take back", "Resign", "New game", "Hint"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    // Board controls are always there; nothing to step through yet.
    expect(screen.getByRole("button", { name: "Flip board" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();

    useGameStore.getState().tryMove("e2", "e4");
    useGameStore.getState().tryMove("e7", "e5");
    expect(await screen.findByText("e5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "New game" }));
    expect(await screen.findByText(/No moves yet/)).toBeInTheDocument();
  });

  it("plays the computer from the dialog, flips the board, and goes back to the free board", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    await userEvent.click(screen.getByRole("button", { name: "Play the computer" }));
    const dialog = await screen.findByRole("dialog", { name: "Play the computer" });
    await userEvent.click(within(dialog).getByText("Black"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Start game" }));

    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    const players = screen.getByTestId("players");
    expect(players).toHaveTextContent(/^You\s*vs\s*Stockfish 19 · Level \d$/);
    expect(
      within(players)
        .getAllByRole("img")
        .map((dot) => dot.getAttribute("aria-label")),
    ).toEqual(["Black", "White"]);
    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "white");

    await userEvent.click(screen.getByRole("button", { name: "New game" }));
    expect(await screen.findByRole("button", { name: "Play the computer" })).toBeInTheDocument();
    expect(useGameStore.getState().mode).toBe("two_player");
  });

  it("announces check and checkmate", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    const { tryMove } = useGameStore.getState();

    for (const [from, to] of [
      ["e2", "e4"],
      ["e7", "e5"],
      ["f1", "c4"],
      ["b8", "c6"],
      ["d1", "h5"],
      ["g8", "f6"],
    ] as const) {
      tryMove(from, to);
    }
    tryMove("h5", "f7");
    expect(await screen.findByText("Checkmate — White wins (1-0)")).toBeInTheDocument();
    expect(screen.getByText("Qxf7#")).toBeInTheDocument();
  });

  it("asks which piece to promote to", async () => {
    backend();
    useGameStore.setState({ game: newGame("8/P7/8/8/8/8/7P/k6K w - - 0 1") });
    renderApp("/");
    await screen.findByTestId("board");

    useGameStore.getState().tryMove("a7", "a8");
    await userEvent.click(await screen.findByRole("button", { name: "Promote to queen" }));
    expect(await screen.findByText("a8=Q+")).toBeInTheDocument();
    expect(screen.getByTestId("game-status")).toHaveTextContent("Black to move — check!");
  });

  it("continues the last unfinished game at start-up", async () => {
    backend({
      gamesLatestUnfinished: () => ({
        id: "01938a6b-0000-7000-8000-0000000000bb",
        status: "in_progress",
        mode: "vs_engine",
        white: "You",
        black: "Stockfish 19 · Level 5",
        engineSetupJson: '{"engine":"Stockfish 19","level":5,"playerColor":"white"}',
        startFen: null,
        pgn: "1. d4 d5 2. c4 *",
        result: "*",
        termination: null,
        plyCount: 3,
        createdAt: 1,
        updatedAt: 2,
      }),
    });
    renderApp("/");
    expect(await screen.findByText("c4")).toBeInTheDocument();
    expect(screen.getByTestId("players")).toHaveTextContent("Stockfish 19 · Level 5");
    expect(useGameStore.getState()).toMatchObject({
      mode: "vs_engine",
      level: 5,
      savedId: "01938a6b-0000-7000-8000-0000000000bb",
    });
  });
});

describe("move sounds", () => {
  function listen() {
    const played: string[] = [];
    setAudioBackend({
      play: async (sound, volume) => {
        played.push(`${sound.kind}@${volume}`);
      },
    });
    return played;
  }

  it("play each move's sound at the chosen volume (a capture has its own)", async () => {
    backend();
    const played = listen();
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().loaded).toBe(true));
    const { tryMove } = useGameStore.getState();

    // One move at a time, the way people play.
    tryMove("e2", "e4");
    await waitFor(() => expect(played).toEqual(["move@0.7"]));
    tryMove("d7", "d5");
    await waitFor(() => expect(played).toHaveLength(2));
    tryMove("e4", "d5");
    await waitFor(() =>
      expect(played).toEqual(["move@0.7", "move@0.7", `capture@${0.7 * SOUND_GAIN.capture}`]),
    );
  });

  it("plays only the latest sound when a move and an instant reply arrive together", async () => {
    backend();
    const played = listen();
    renderApp("/");
    await screen.findByTestId("board");
    const { tryMove } = useGameStore.getState();
    tryMove("e2", "e4");
    tryMove("f7", "f6");
    tryMove("d1", "h5"); // three moves in one render: treated as loading, silent
    await new Promise((r) => setTimeout(r, 20));
    expect(played).toEqual([]);
    tryMove("g7", "g6");
    tryMove("h5", "g6"); // two at once: one sound, the latest move's (Qxg6+ is check)
    await waitFor(() => expect(played).toEqual([`check@${0.7 * SOUND_GAIN.check}`]));
  });

  it("are silent for a new game and when switched off", async () => {
    backend({ settingsGetAll: () => [{ key: "sound.enabled", valueJson: "false" }] });
    const played = listen();
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().settings.soundEnabled).toBe(false));

    useGameStore.getState().tryMove("e2", "e4");
    await userEvent.click(await screen.findByRole("button", { name: "New game" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(played).toEqual([]);
  });

  it("can be previewed and adjusted in Settings", async () => {
    const calls = backend();
    const played = listen();
    renderApp("/settings");
    await userEvent.click(await screen.findByRole("button", { name: "Play the move sound" }));
    await waitFor(() => expect(played).toEqual(["move@0.7"]));

    await userEvent.click(screen.getByLabelText("Play sounds for moves"));
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "sound.enabled", valueJson: "false" },
    });
    expect(screen.getByRole("button", { name: "Play the move sound" })).toBeDisabled();
  });
});

describe("analysis page", () => {
  beforeEach(() => useAnalysisBoard.getState().load(newTree()));

  /** The move list as text, e.g. "1.e4e5(1...c5)2.Nf3". */
  const moveText = () => screen.getByRole("region", { name: "Moves" }).textContent;

  async function load(text: string) {
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Load" }));
    const dialog = await screen.findByRole("dialog", { name: "Load a position or game" });
    await userEvent.clear(within(dialog).getByLabelText("FEN or PGN"));
    if (text)
      await userEvent.type(within(dialog).getByLabelText("FEN or PGN"), text.replace(/[[{]/g, "$&$&"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Load" }));
    return dialog;
  }

  /** Loads text that is valid and waits for the dialog to close. */
  async function loadOk(text: string) {
    const dialog = await load(text);
    await waitFor(() => expect(dialog).not.toBeInTheDocument());
  }

  it("loads a game, explains bad text, and steps through the moves with buttons and keys", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    const dialog = await load("not a position");
    expect(within(dialog).getByRole("alert")).toHaveTextContent("That is neither a FEN nor a PGN.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await loadOk("1. e4 e5 2. Nf3");
    await waitFor(() => expect(moveText()).toBe("1.e4e52.Nf3"));
    const shown = () => useAnalysisBoard.getState().current;
    expect(shown()).toBe(""); // a loaded game opens at the start
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Last move" }));
    expect(shown()).toBe("e2e4 e7e5 g1f3");
    expect(screen.getByRole("button", { name: "Forward" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(shown()).toBe("e2e4 e7e5");
    await userEvent.click(screen.getByRole("button", { name: "First move" }));
    expect(shown()).toBe("");
    await userEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(shown()).toBe("e2e4");
    await userEvent.keyboard("{End}");
    expect(shown()).toBe("e2e4 e7e5 g1f3");
    await userEvent.keyboard("{ArrowLeft}");
    expect(shown()).toBe("e2e4 e7e5");
    await userEvent.keyboard("{Home}");
    expect(shown()).toBe("");
    await userEvent.keyboard("{ArrowRight}");
    expect(shown()).toBe("e2e4");
    await userEvent.keyboard("x"); // other keys do nothing
    expect(shown()).toBe("e2e4");
    await userEvent.click(screen.getByRole("button", { name: "Nf3" }));
    expect(shown()).toBe("e2e4 e7e5 g1f3");

    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  });

  it("a FEN with Black to move turns the board to Black", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    await loadOk("4k3/8/8/8/8/8/4P3/4K3 b - - 0 1");
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
  });

  it("side lines can become the main line or be deleted; New board starts over", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    const b = useAnalysisBoard.getState();
    act(() => {
      b.play("e2e4");
      b.play("e7e5");
      b.select("e2e4");
      b.play("c7c5");
    });
    expect(moveText()).toBe("1.e4e5(1...c5)");
    await userEvent.click(screen.getByRole("button", { name: "Main line" }));
    expect(moveText()).toBe("1.e4c5(1...e5)");
    expect(screen.getByRole("button", { name: "Main line" })).toBeDisabled(); // already on the main line
    await userEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(moveText()).toBe("1.e4e5");
    await userEvent.click(screen.getByRole("button", { name: "New board" }));
    expect(screen.getByText(/Move any piece to start/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("opens a saved game from the Games page, and explains one that cannot be opened", async () => {
    backend({
      gamesGet: ({ id }) => {
        if (id !== "g1") throw new Error("no such game");
        return {
          id,
          status: "finished",
          mode: "vs_engine",
          white: "You",
          black: "Stockfish 19",
          engineSetupJson: null,
          startFen: null,
          pgn: '[White "You"]\n[Black "Stockfish 19"]\n[Result "0-1"]\n\n1. f3 e5 2. g4 Qh4# 0-1',
          result: "0-1",
          termination: "checkmate",
          plyCount: 4,
          createdAt: 0,
          updatedAt: 0,
        };
      },
    });
    const { router } = renderApp("/analysis?game=g1");
    await waitFor(() => expect(moveText()).toBe("1.f3e52.g4Qh4#"));
    await waitFor(() => expect(router.state.location.search).toEqual({}));

    await act(() => router.navigate({ to: "/analysis", search: { game: "missing" } }));
    expect(await screen.findByText(/That game could not be opened: no such game/)).toBeInTheDocument();
  });

  it("says when there is nothing to analyse: checkmate, stalemate, a dead draw", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    await loadOk("1. f3 e5 2. g4 Qh4#"); // fool's mate
    await userEvent.keyboard("{End}");
    expect(await screen.findByTestId("analysis-status")).toHaveTextContent("Checkmate: no moves to analyse.");
    await loadOk("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1"); // Black to move, no legal move, not in check (FIDE 5.2.1)
    expect(await screen.findByTestId("analysis-status")).toHaveTextContent("Stalemate: no moves to analyse.");
    await loadOk("8/8/8/4k3/8/8/8/4K3 w - - 0 1"); // king against king (FIDE 5.2.2)
    expect(await screen.findByTestId("analysis-status")).toHaveTextContent("Draw: no moves to analyse.");
  });

  it("clicking an engine line plays it on the board", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    // Wait until the analysis service has started its search here (it clears the
    // lines when it does), then give it a line as if the engine had sent it.
    await waitFor(() =>
      expect(useAnalysisStore.getState()).toMatchObject({
        status: "running",
        fen: INITIAL_FEN,
        finished: false,
      }),
    );
    act(() =>
      useAnalysisStore.setState({
        lines: [
          {
            depth: 20,
            multipv: 1,
            score: { kind: "cp", value: 30 },
            bound: null,
            pv: ["e2e4", "e7e5", "g1f3"],
            nodes: 1,
          },
        ],
      }),
    );
    await userEvent.click(await screen.findByTestId("engine-line"));
    await waitFor(() => expect(moveText()).toBe("1.e4e52.Nf3"));
    expect(useAnalysisBoard.getState().current).toBe("e2e4");
  });

  it("with two engines installed, the analysis engine can be chosen, and its name is shown", async () => {
    const calls = backend({
      enginesList: () => [
        { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
        { id: 2, name: "Second Engine", path: "/engines/second", isBundled: false, optionsJson: "{}" },
      ],
    });
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    await waitFor(() => expect(screen.getByTestId("engine-name")).toHaveTextContent("Stockfish 19"));
    await userEvent.click(screen.getByRole("button", { name: "Analysis settings" }));
    // jsdom has no layout, so it may count the open menu as hidden: look inside it anyway.
    await userEvent.click(await screen.findByRole("combobox", { name: "Engine", hidden: true }));
    // jsdom has no layout, so the menu counts as hidden; the option is still there to click.
    await userEvent.click(await screen.findByRole("option", { name: "Second Engine", hidden: true }));
    await waitFor(() =>
      expect(calls.calls).toContainEqual({
        command: "settingsSet",
        args: { key: "analysis.engine", valueJson: "2" },
      }),
    );
    await waitFor(() => expect(screen.getByTestId("engine-name")).toHaveTextContent("Second Engine"));
  });

  it("with one engine there is nothing to choose", async () => {
    backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    await userEvent.click(screen.getByRole("button", { name: "Analysis settings" }));
    await screen.findByRole("switch", { name: "Eval bar", hidden: true });
    expect(screen.queryByRole("combobox", { name: "Engine", hidden: true })).not.toBeInTheDocument();
  });

  it("the eval bar can be switched off in the settings", async () => {
    const calls = backend();
    renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });
    expect(screen.getByTestId("eval-bar")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Analysis settings" }));
    await userEvent.click(await screen.findByRole("switch", { name: "Eval bar", hidden: true }));
    await waitFor(() => expect(screen.queryByTestId("eval-bar")).not.toBeInTheDocument());
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "display.evalBar", valueJson: "false" },
    });
  });
});

describe("learn page", () => {
  beforeEach(() => {
    resetLearnStore();
    useAnalysisBoard.getState().load(newTree());
  });

  const learn = () => useLearnStore.getState();
  /** The move list as text, e.g. "1.e4e52.Nf3…" (… for Black's move still to come). */
  const moveText = () => screen.getByRole("list", { name: "Moves" }).textContent;

  it("is in the navigation, with openings, endgames and World Championship games", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Learn"));

    expect(await screen.findByRole("tab", { name: "Openings", selected: true })).toBeInTheDocument();
    const families = await screen.findByRole("list", { name: "Opening families" });
    expect(within(families).getByRole("button", { name: "Sicilian Defense" })).toHaveTextContent("400");
    await userEvent.click(screen.getByRole("tab", { name: "Endgames" }));
    const endgames = await screen.findByRole("list", { name: "Endgame positions" });
    expect(within(endgames).getAllByRole("button")).toHaveLength(14);
    await userEvent.click(screen.getByRole("tab", { name: "World Championships" }));
    const matches = await screen.findByRole("list", { name: "World Championship matches" });
    expect(within(matches).getAllByRole("button")).toHaveLength(54);
    expect(within(matches).getByRole("button", { name: "1886 · Steinitz – Zukertort" })).toBeInTheDocument();
  });

  it("finds an opening by family or search and shows its moves, step by step", async () => {
    backend();
    renderApp("/learn");
    await userEvent.click(await screen.findByRole("button", { name: "Ruy Lopez" }));
    expect(await screen.findByRole("list", { name: "Ruy Lopez" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "All families" }));

    await userEvent.type(screen.getByLabelText("Search openings"), "C60");
    const results = await screen.findByRole("list", { name: "Search results" });
    expect(within(results).getAllByRole("button")).toHaveLength(19);
    await userEvent.click(within(results).getByRole("button", { name: "C60 Ruy Lopez" }));

    expect(await screen.findByTestId("opening-name")).toHaveTextContent("C60 Ruy Lopez");
    expect(moveText()).toBe("1.e4e52.Nf3Nc63.Bb5…");
    // It opens at the opening's position; the arrows and buttons step through the line.
    expect(screen.getByRole("button", { name: "Bb5" })).toHaveAttribute("data-current");
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("button", { name: "Nc6" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "First move" }));
    expect(screen.getByRole("list", { name: "Moves" }).querySelector("[data-current]")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Nf3" }));
    expect(screen.getByRole("button", { name: "Nf3" })).toHaveAttribute("data-current");

    await userEvent.click(screen.getByRole("button", { name: "Open in Analysis" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Moves" }).textContent).toBe("1.e4e52.Nf3Nc63.Bb5"),
    );
    expect(useAnalysisBoard.getState().current).toBe("e2e4 e7e5 g1f3");
  });

  it("practises an opening: a move that is not the book move is refused, the book answers, the line completes", async () => {
    backend();
    renderApp("/learn");
    await userEvent.type(await screen.findByLabelText("Search openings"), "C60");
    await userEvent.click(await screen.findByRole("button", { name: "C60 Ruy Lopez" }));
    await userEvent.click(await screen.findByRole("button", { name: "Practise as White" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(screen.getByText(/No moves yet/)).toBeInTheDocument();

    let played = true;
    act(() => {
      played = learn().practiceMove("d2", "d4");
    });
    expect(played).toBe(false);
    expect(await screen.findByTestId("practice-status")).toHaveTextContent("Not the book move — try again");
    expect(screen.getByText(/No moves yet/)).toBeInTheDocument(); // d4 was not played
    await userEvent.click(screen.getByRole("button", { name: "Show move" }));

    act(() => {
      played = learn().practiceMove("e2", "e4");
    });
    expect(played).toBe(true);
    expect(screen.queryByTestId("practice-status")).toBeNull();
    await waitFor(() => expect(moveText()).toBe("1.e4e5")); // the book's reply
    act(() => void learn().practiceMove("g1", "f3"));
    await waitFor(() => expect(moveText()).toBe("1.e4e52.Nf3Nc6"));
    act(() => void learn().practiceMove("f1", "b5"));
    expect(await screen.findByTestId("practice-status")).toHaveTextContent("Line complete");

    await userEvent.click(screen.getByRole("button", { name: "Restart" }));
    expect(screen.getByText(/No moves yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Stop practice" }));
    expect(moveText()).toBe("1.e4e52.Nf3Nc63.Bb5…");
  });

  it("practising as Black, the book makes White's first move", async () => {
    backend();
    renderApp("/learn");
    await userEvent.type(await screen.findByLabelText("Search openings"), "C60");
    await userEvent.click(await screen.findByRole("button", { name: "C60 Ruy Lopez" }));
    await userEvent.click(await screen.findByRole("button", { name: "Practise as Black" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await waitFor(() => expect(moveText()).toBe("1.e4…"));
  });

  it("plays an endgame position against the computer, and judges it by the rules", async () => {
    backend();
    setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
    renderApp("/learn");
    await userEvent.click(await screen.findByRole("tab", { name: "Endgames" }));
    await userEvent.click(await screen.findByRole("button", { name: "Queen checkmate" }));
    expect(screen.getByTestId("endgame-name")).toHaveTextContent("Queen checkmate");
    expect(screen.getAllByTestId("endgame-goal")[0]).toHaveTextContent("Checkmate");

    let played = false;
    act(() => {
      played = learn().endgameMove("e1", "e5"); // not a queen move from e1 with the king on e3
    });
    expect(played).toBe(false);
    act(() => {
      played = learn().endgameMove("e1", "e2");
    });
    expect(played).toBe(true);
    // The computer (the test engine) answers with Black's king.
    await waitFor(() =>
      expect(screen.getByRole("list", { name: "Moves" }).querySelectorAll("[data-ply]")).toHaveLength(2),
    );
    expect(moveText()).toMatch(/^1\.Qe2K/);

    // A position one move from mate: Qh8 is checkmate (a7, b7, b8 covered).
    act(() =>
      useLearnStore.setState({
        endgame: startSession({
          id: "queen-mate",
          name: "Queen checkmate",
          fen: "k7/8/1K6/8/8/8/7Q/8 w - - 0 1",
          learner: "white",
          goal: { kind: "mate" },
          source: "test",
        }),
      }),
    );
    act(() => void learn().endgameMove("h2", "h8"));
    expect(await screen.findByTestId("endgame-status")).toHaveTextContent("Goal reached · Checkmate");

    await userEvent.click(screen.getByRole("button", { name: "Next position" }));
    expect(screen.getByTestId("endgame-name")).toHaveTextContent("Rook checkmate");
    expect(screen.queryByTestId("endgame-status")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Back to the endgames" }));
    expect(await screen.findByRole("list", { name: "Endgame positions" })).toBeInTheDocument();
  });

  it("the computer starts when the learner defends with the side not to move", async () => {
    backend();
    setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
    renderApp("/learn");
    await userEvent.click(await screen.findByRole("tab", { name: "Endgames" }));
    await userEvent.click(await screen.findByRole("button", { name: "Queen vs c-pawn (draw)" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(screen.getByTestId("endgame-moves")).toHaveTextContent("0 / 20");
    await waitFor(() => expect(learn().endgame?.game.moves).toHaveLength(1)); // White's first move
  });

  it("opens a World Championship game, steps through it and opens it in Analysis", async () => {
    backend();
    renderApp("/learn");
    await userEvent.click(await screen.findByRole("tab", { name: "World Championships" }));
    await userEvent.click(await screen.findByRole("button", { name: "1886 · Steinitz – Zukertort" }));
    const games = await screen.findByRole("list", { name: "Games" });
    expect(within(games).getAllByRole("button")).toHaveLength(20);
    await userEvent.click(within(games).getByRole("button", { name: "Game 1: Zukertort – Steinitz, 0-1" }));

    expect(await screen.findByTestId("wcc-game")).toHaveTextContent("Zukertort – Steinitz · 0-1");
    expect(moveText()).toMatch(/^1\.d4d52\.c4c63\.e3Bf5/);
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled(); // it opens at the start
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    expect(screen.getByRole("button", { name: "d5" })).toHaveAttribute("data-current");
    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");

    await userEvent.click(screen.getByRole("button", { name: "Open in Analysis" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    expect(useAnalysisBoard.getState()).toMatchObject({ current: "d2d4 d7d5", orientation: "black" });
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Moves" }).textContent).toMatch(/^1\.d4d52\.c4c6/),
    );

    // Back on Learn, the game is still open.
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Learn"));
    expect(await screen.findByTestId("wcc-game")).toHaveTextContent("Zukertort – Steinitz");
  });
});
