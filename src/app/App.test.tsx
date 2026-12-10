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
import { movesTo, newTree } from "@/features/analysis/tree";
import soundFixture from "@/features/blindfold/__fixtures__/sounds.json";
import { useBlindfoldStore } from "@/features/blindfold/blindfold";
import { type ListeningBackend, setListeningBackend, useVoiceStore } from "@/features/blindfold/listening";
import { setSpeechBackend } from "@/features/blindfold/speech";
import { INITIAL_FEN, newGame, positionFromFen } from "@/features/game/game";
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

/** What the app said out loud (tests are silent: speech is recorded). */
const spoken: string[] = [];

beforeEach(async () => {
  resetAppStore();
  await useEngineStore.getState().stop();
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  useGameStore.getState().newBoard();
  useBlindfoldStore.setState({ on: false, revealed: false, speak: true });
  spoken.length = 0;
  setSpeechBackend({ say: async (text) => void spoken.push(text) });
  setListeningBackend(undefined);
  setTransportFactory(() => new ScriptedTransport(scriptFromHandshake(handshake)));
});

afterEach(() => {
  resetTransportFactory();
  setSpeechBackend(undefined);
  setListeningBackend(undefined);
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
  it("has Play, Games, Analysis, Puzzles, Learn, Engines and Settings, nothing coming soon", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");

    const main = screen.getByRole("navigation", { name: "Main" });
    expect(within(main).getByText("Play")).toBeInTheDocument();
    expect(within(main).getByText("Puzzles").closest("[data-disabled]")).toBeNull();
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

/**
 * A game against the computer, where blindfold is offered: from the start, or
 * from `fen` (you to move). The test engine never moves by itself: the
 * computer's moves are played with `computerPlays`.
 */
function playTheComputer(fen?: string) {
  act(() => {
    if (fen)
      useGameStore.getState().loadGame({
        id: `test ${fen}`,
        game: newGame(fen),
        mode: "vs_engine",
        playerColor: positionFromFen(fen).turn,
        level: 1,
        startedAt: 0,
      });
    else useGameStore.getState().startGame({ color: "white", level: 1 });
  });
}
function computerPlays(uci: string) {
  act(() => {
    const s = useGameStore.getState();
    s.applyComputerMove(uci, s.generation);
    s.setThinking(false); // as the opponent does when its search ends
  });
}

describe("blindfold", () => {
  const sans = () => useGameStore.getState().game.moves.map((m) => m.san);
  const said = () => screen.getByTestId("blindfold-announcement");

  it("is offered only in a game: not on the free board", async () => {
    backend();
    renderApp("/");
    const board = await screen.findByTestId("board");
    expect(screen.queryByRole("button", { name: "Blindfold" })).toBeNull();
    playTheComputer();
    // In a game it is the last button under the board (its bottom-right corner).
    const footer = within(screen.getByTestId("board-footer"));
    await waitFor(() => expect(footer.getAllByRole("button").at(-1)).toHaveAccessibleName("Blindfold"));
    await userEvent.click(footer.getByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(board.querySelectorAll("piece:not(.ghost)")).toHaveLength(0));
    // Back to the free board: no blindfold there, the pieces are shown, the panel is gone.
    await userEvent.click(screen.getByRole("button", { name: "New game" }));
    await waitFor(() => expect(board.querySelectorAll("piece:not(.ghost)")).toHaveLength(32));
    expect(screen.queryByRole("button", { name: "Blindfold" })).toBeNull();
    expect(screen.queryByTestId("blindfold-panel")).toBeNull();
    // It stays the choice for the next game.
    playTheComputer();
    await waitFor(() => expect(board.querySelectorAll("piece:not(.ghost)")).toHaveLength(0));
    expect(screen.getByRole("button", { name: "Blindfold" })).toHaveAttribute("aria-pressed", "true");
  });

  it("hides the pieces; moves are typed the way they are said; take back and show board work", async () => {
    backend();
    renderApp("/");
    const board = await screen.findByTestId("board");
    const pieces = () => board.querySelectorAll("piece:not(.ghost)").length;
    playTheComputer();
    await waitFor(() => expect(pieces()).toBe(32));

    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(pieces()).toBe(0));
    expect(screen.getByRole("button", { name: "Blindfold" })).toHaveAttribute("aria-pressed", "true");
    expect(said()).toHaveTextContent("No moves yet.");
    expect(screen.queryByTestId("blindfold-mover")).toBeNull();
    const box = screen.getByRole("textbox", { name: "Your move" });
    await waitFor(() => expect(box).toHaveFocus());

    await userEvent.type(box, "e four{Enter}");
    await waitFor(() => expect(said()).toHaveTextContent(/^e4$/));
    expect(screen.getByTestId("blindfold-mover")).toHaveTextContent("You played");
    expect(box).toHaveValue("");
    computerPlays("g8f6");
    await waitFor(() => expect(said()).toHaveTextContent(/^knight f6$/));
    expect(screen.getByTestId("blindfold-mover")).toHaveTextContent(/^Stockfish.* played$/);
    expect(sans()).toEqual(["e4", "Nf6"]);
    expect(pieces()).toBe(0);

    await userEvent.type(box, "king e5{Enter}");
    // One letter from Ke2, the king's only move, but a different square: offered, not played.
    expect(screen.getByTestId("blindfold-feedback")).toHaveTextContent(
      '"king e5" is not a legal move here. Did you mean Ke2?',
    );
    expect(sans()).toEqual(["e4", "Nf6"]);
    expect(box).toHaveValue("king e5"); // kept, to correct it
    await userEvent.clear(box);
    await userEvent.type(box, "night f three{Enter}"); // misheard "knight"
    await waitFor(() => expect(sans()).toEqual(["e4", "Nf6", "Nf3"]));
    computerPlays("b8c6");
    await waitFor(() => expect(said()).toHaveTextContent(/^knight c6$/));
    await userEvent.type(box, "take it back{Enter}");
    // Against the computer a take-back returns to your move: your Nf3 and its reply go.
    await waitFor(() => expect(sans()).toEqual(["e4", "Nf6"]));
    expect(screen.getByTestId("blindfold-feedback")).toHaveTextContent("Taken back.");
    expect(said()).toHaveTextContent(/^knight f6$/);

    await userEvent.type(box, "show board{Enter}");
    await waitFor(() => expect(pieces()).toBe(32));
    await userEvent.click(screen.getByRole("button", { name: "Hide pieces" }));
    await waitFor(() => expect(pieces()).toBe(0));
    await userEvent.click(screen.getByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(pieces()).toBe(32));
    expect(screen.queryByTestId("blindfold-panel")).toBeNull();
  });

  it("asks which move was meant when two fit, and plays a promotion it was told", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    // After 1.d4 d5 2.Nf3 Nf6: both knights can go to d2.
    playTheComputer("rnbqkb1r/ppp1pppp/5n2/3p4/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 2 3");
    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    const box = screen.getByRole("textbox", { name: "Your move" });
    await userEvent.type(box, "knight d2{Enter}");
    expect(screen.getByTestId("blindfold-feedback")).toHaveTextContent("Which one: Nbd2 or Nfd2?");
    await userEvent.clear(box);
    await userEvent.type(box, "knight b d2{Enter}");
    await waitFor(() => expect(said()).toHaveTextContent(/^knight b1 d2$/));
    expect(screen.queryByTestId("blindfold-feedback")).toBeNull();
    // The question is said; your own move is not read back.
    expect(spoken).toEqual(["Which one: Nbd2 or Nfd2?"]);

    playTheComputer("k7/4P3/8/8/8/8/8/K7 w - - 0 1");
    await userEvent.type(box, "e8 knight{Enter}");
    await waitFor(() => expect(sans()).toEqual(["e8=N"]));
    expect(said()).toHaveTextContent(/^e8 promotes to knight$/);
  });
});

/** Speech sounds as the app's eSpeak NG gives them (fixture), else the plain letters. */
const fakeSounds = (text: string): string =>
  (soundFixture as Record<string, string>)[text] ?? text.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * A fake microphone and voice pack: listening "hears" the queued phrases, one
 * per listen; `installed` says whether the voice pack is already downloaded.
 */
function fakeMicrophone(phrases: (string | Error)[], installed = true) {
  const state = { installed, listens: 0, downloads: 0, calibrations: 0 };
  const backend: ListeningBackend = {
    status: async () => ({
      listening: { installed: state.installed, downloadMb: state.installed ? 0 : 148 },
      speaking: { installed: state.installed, downloadMb: state.installed ? 0 : 93 },
    }),
    async download(onProgress) {
      state.downloads += 1;
      onProgress(50);
      onProgress(100);
      state.installed = true;
    },
    async calibrate(onLevel) {
      state.calibrations += 1;
      onLevel(0.01);
      return 0.008;
    },
    async listen(onEvent) {
      state.listens += 1;
      onEvent({ kind: "speaking" });
      onEvent({ kind: "level", level: 0.05 });
      onEvent({ kind: "thinking" });
      const next = phrases.shift() ?? "";
      if (next instanceof Error) throw next;
      return next;
    },
    cancel: async () => {},
    cue: async () => {},
    devices: async () => ({ microphone: "Test microphone", speaker: "Test speaker" }),
    sounds: async (texts) => texts.map(fakeSounds),
  };
  setListeningBackend(backend);
  return { state, hear: (...more: string[]) => void phrases.push(...more) };
}

/** Settings as stored: voice set up, and anything else given. */
const VOICE_READY = { key: "blindfold.voiceReady", valueJson: "true" };
/** The one-time download offer at first start was already answered. */
const VOICE_OFFERED = { key: "blindfold.voiceOffered", valueJson: "true" };

describe("blindfold listening", () => {
  const sans = () => useGameStore.getState().game.moves.map((m) => m.san);
  /** A key press where a real one goes: to the focused element, bubbling up to the window. */
  const pressKey = (key: string) =>
    act(() => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true }),
      );
    });
  const feedback = () => screen.getByTestId("blindfold-feedback");

  it("with voice set up: the room is checked as blindfold starts, then press I and say a move", async () => {
    const mic = fakeMicrophone(["Knight f3.", "e takes d5", "", new Error("no microphone was found")]);
    backend({ settingsGetAll: () => [VOICE_READY] });
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().settings.voiceReady).toBe(true));
    playTheComputer();
    act(() => void useGameStore.getState().tryMove("e2", "e4"));
    computerPlays("d7d5");
    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    // Two seconds of the room before the first move; then it says it is ready.
    await waitFor(() => expect(feedback()).toHaveTextContent("Ready. Press I and say your move."));
    expect(mic.state.calibrations).toBe(1);
    await waitFor(() => expect(screen.queryByTestId("room-check")).toBeNull());

    pressKey("i"); // the move box is focused but empty: I listens rather than types
    await waitFor(() => expect(sans()).toEqual(["e4", "d5", "Nf3"]));
    expect(screen.getByTestId("blindfold-heard")).toHaveTextContent("Heard: “Knight f3.”");

    // The button does the same. After 3...dxe4 the e-pawn is gone: "e takes d5" is not a move you have.
    computerPlays("d5e4");
    await userEvent.click(screen.getByRole("button", { name: "Speak your move" }));
    // Heard clearly, but not legal: said back, not swapped for another move.
    await waitFor(() => expect(feedback()).toHaveTextContent(/^E takes d5 is not a legal move here\./));
    expect(sans()).toEqual(["e4", "d5", "Nf3", "dxe4"]);

    pressKey("I");
    await waitFor(() =>
      expect(feedback()).toHaveTextContent("I didn't hear anything. Press I and say your move."),
    );
    pressKey("i");
    await waitFor(() => expect(feedback()).toHaveTextContent("Listening failed: no microphone was found"));
  });

  it("what the model misheard is matched to the legal moves by sound; unsure means a question, illegal is said", async () => {
    const mic = fakeMicrophone(["Rook etched.", "yes", "Rook etched.", "king e five", "yes", "Rook h8"]);
    backend({ settingsGetAll: () => [VOICE_READY] });
    renderApp("/");
    await screen.findByTestId("board");
    const load = (fen: string) =>
      act(() =>
        useGameStore.getState().loadGame({
          id: fen,
          game: newGame(fen),
          mode: "vs_engine",
          playerColor: "white",
          level: 1,
          startedAt: 0,
        }),
      );
    // A rook on h5 above its own pawn: "Rook etched." (the owner's "rook h8")
    // sounds as much like the impossible h2 as h8, so h8 is offered; "yes" plays it.
    load("4k3/8/8/7R/7P/8/8/4K3 w - - 0 1");
    await userEvent.click(screen.getByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(feedback()).toHaveTextContent("Ready."));
    pressKey("i");
    await waitFor(() => expect(feedback()).toHaveTextContent("Did you mean rook h8, check?"));
    expect(sans()).toEqual([]);
    pressKey("i");
    await waitFor(() => expect(sans()).toEqual(["Rh8+"]));

    // Rooks on a1 and h1: h2 sounds as close as h8, so it asks instead of guessing.
    load("4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1");
    pressKey("i");
    await waitFor(() => expect(feedback()).toHaveTextContent(/^Did you mean rook h\d.* or rook h\d/));
    expect(feedback()).toHaveTextContent("rook h8");
    expect(feedback()).toHaveTextContent("rook h2");
    expect(sans()).toEqual([]);

    // One suggestion ("Did you mean king e2?"): "yes" plays it.
    load("rnbqkb1r/pppppppp/5n2/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 1 2");
    pressKey("i");
    await waitFor(() =>
      expect(feedback()).toHaveTextContent("King e5 is not a legal move here. Did you mean king e2?"),
    );
    pressKey("i");
    await waitFor(() => expect(sans()).toEqual(["Ke2"]));

    // The Italian game: no rook can reach h8. Said clearly, it is reported, not "corrected".
    load("r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4");
    pressKey("i");
    await waitFor(() => expect(feedback()).toHaveTextContent(/^Rook h8 is not a legal move here\.$/));
    expect(sans()).toEqual([]);
    expect(mic.state.listens).toBe(6);
  });

  it("a move heard clearly but not legal is said back and offered, never swapped (the owner's game, 2026-12-11)", async () => {
    // 1.f3 e5 2.e4 d5 3.Nc3 dxe4: the owner said "knight takes e five"; the
    // knight can take on e4, not e5. It used to play knight takes e4.
    const mic = fakeMicrophone(["Knight takes e five.", "no", "Knight takes e five.", "yes"]);
    backend({ settingsGetAll: () => [VOICE_READY] });
    renderApp("/");
    await screen.findByTestId("board");
    act(() =>
      useGameStore.getState().loadGame({
        id: "owner-nxe4",
        game: newGame("rnbqkbnr/ppp2ppp/8/4p3/4p3/2N2P2/PPPP2PP/R1BQKBNR w KQkq - 0 4"),
        mode: "vs_engine",
        playerColor: "white",
        level: 1,
        startedAt: 0,
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(feedback()).toHaveTextContent("Ready."));
    spoken.length = 0;

    pressKey("i");
    await waitFor(() =>
      expect(feedback()).toHaveTextContent(
        "Knight takes e5 is not a legal move here. Did you mean knight takes e4?",
      ),
    );
    expect(sans()).toEqual([]);
    expect(screen.getByTestId("blindfold-heard")).toHaveTextContent("Heard: “Knight takes e five.”");
    // Said with the squares spaced, so the voice reads the digit.
    expect(spoken).toContain("Knight takes e 5 is not a legal move here. Did you mean knight takes e 4?");

    // Anything but "yes" drops the offer.
    pressKey("i");
    await waitFor(() => expect(mic.state.listens).toBe(2));
    await waitFor(() => expect(feedback()).toHaveTextContent('"no" is not a legal move here.'));
    expect(sans()).toEqual([]);

    pressKey("i");
    await waitFor(() => expect(mic.state.listens).toBe(3));
    await waitFor(() => expect(feedback()).toHaveTextContent("Did you mean knight takes e4?"));
    pressKey("i");
    await waitFor(() => expect(sans()).toEqual(["Nxe4"]));
  });

  it("without voice set up, the panel offers the setup and I does not open the microphone", async () => {
    const mic = fakeMicrophone(["e4"], false);
    backend({ settingsGetAll: () => [VOICE_OFFERED] });
    renderApp("/");
    await screen.findByTestId("board");
    playTheComputer();
    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    expect(await screen.findByTestId("blindfold-voice-off")).toHaveTextContent("set up voice once");
    pressKey("i");
    await waitFor(() =>
      expect(feedback()).toHaveTextContent("Set up voice first: Settings, Blindfold, Voice setup."),
    );
    expect(mic.state.listens).toBe(0);
    expect(mic.state.calibrations).toBe(0); // no room check without voice
    await userEvent.click(screen.getByRole("button", { name: "Set up voice" }));
    expect(await screen.findByRole("heading", { name: "Voice setup" })).toBeInTheDocument();
  });

  it("listens on the key chosen in Settings; a key that starts a move types in the box", async () => {
    const mic = fakeMicrophone(["e4"]);
    backend({ settingsGetAll: () => [VOICE_READY, { key: "blindfold.listenKey", valueJson: '"n"' }] });
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().settings.listenKey).toBe("n"));
    playTheComputer();
    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(feedback()).toHaveTextContent("Ready. Press N and say your move."));
    const box = screen.getByRole("textbox", { name: "Your move" });
    await userEvent.type(box, "n"); // in the box, N types ("knight")
    expect(box).toHaveValue("n");
    expect(mic.state.listens).toBe(0);
    pressKey("i"); // I is no longer the key
    expect(mic.state.listens).toBe(0);
    await userEvent.clear(box);
    box.blur();
    pressKey("n"); // outside the box, N listens
    await waitFor(() => expect(sans()).toEqual(["e4"]));
  });
});

describe("voice setup (Settings → Blindfold)", () => {
  it("downloads once, checks the room and three spoken moves, plays the voice, and remembers it", async () => {
    const mic = fakeMicrophone([], false);
    backend({ settingsGetAll: () => [VOICE_OFFERED] });
    renderApp("/settings");
    const setup = await screen.findByTestId("voice-setup");
    expect(setup).toHaveTextContent("241 MB, one time"); // the fake pack: 148 + 93 MB
    await userEvent.click(within(setup).getByRole("button", { name: "Set up voice" }));

    // 1. Download: what and how big, then progress.
    expect(setup).toHaveTextContent("Speech recognition: Cohere Transcribe 2.0 Nano");
    expect(setup).toHaveTextContent("Voice: Kokoro 82M");
    await userEvent.click(within(setup).getByRole("button", { name: "Download" }));
    await waitFor(() => expect(mic.state.downloads).toBe(1));

    // 2. Microphone: the devices, the room, then three moves (two must be right).
    await waitFor(() =>
      expect(within(setup).getByTestId("voice-devices")).toHaveTextContent(
        "Microphone: Test microphoneSpeaker: Test speaker",
      ),
    );
    await userEvent.click(within(setup).getByRole("button", { name: "Check the room" }));
    expect(await within(setup).findByTestId("room-result")).toHaveTextContent("Room: some noise.");
    const next = () => within(setup).getAllByRole("button", { name: "Next" }).at(-1) as HTMLElement;
    expect(next()).toBeDisabled();
    const checks = within(setup).getAllByTestId("say-move-check");
    expect(checks).toHaveLength(3);
    for (const [i, check] of checks.entries()) {
      const target = (within(check).getByTestId("say-move-target").textContent ?? "").slice(1, -1);
      mic.hear(i === 1 ? "something else" : target); // the second one misheard
      await userEvent.click(within(check).getByRole("button", { name: "Start" }));
      await within(check).findByTestId("say-move-result");
    }
    expect(within(checks[0] as HTMLElement).getByTestId("say-move-result")).toHaveTextContent(": right.");
    expect(within(checks[1] as HTMLElement).getByTestId("say-move-result")).toHaveTextContent("Try again");
    await waitFor(() => expect(next()).toBeEnabled()); // two of three is enough

    // 3. The voice, then Finish.
    await userEvent.click(next());
    await userEvent.click(within(setup).getByRole("button", { name: "Play" }));
    await waitFor(() => expect(spoken).toEqual(["knight takes e 5, check"]));
    await userEvent.click(within(setup).getByRole("button", { name: "Finish" }));
    await waitFor(() => expect(useSettingsStore.getState().settings.voiceReady).toBe(true));
    expect(await within(setup).findByText(/Voice is set up/)).toBeInTheDocument();
    expect(mic.state.calibrations).toBe(1);
  });

  it("at first start the one-time download is offered once; 'Not now' is remembered", async () => {
    const mic = fakeMicrophone([], false);
    const calls = backend();
    renderApp("/");
    const offer = within(await screen.findByTestId("voice-offer"));
    expect(offer.getByText(/downloaded once \(241 MB\)/)).toBeInTheDocument(); // 148 + 93 in this fake
    expect(offer.getByText(/Cohere Transcribe 2\.0 Nano/)).toBeInTheDocument();
    expect(offer.getByText(/Kokoro 82M/)).toBeInTheDocument();
    await userEvent.click(offer.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByTestId("voice-offer")).toBeNull());
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "blindfold.voiceOffered", valueJson: "true" },
    });
    expect(mic.state.downloads).toBe(0);
  });

  it("an answered offer, or a pack already downloaded, is not offered again", async () => {
    fakeMicrophone([], false);
    backend({ settingsGetAll: () => [VOICE_OFFERED] });
    const first = renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useVoiceStore.getState().status).not.toBeNull());
    expect(screen.queryByTestId("voice-offer")).toBeNull();
    first.unmount();
    fakeMicrophone([], true);
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useVoiceStore.getState().status?.listening.installed).toBe(true));
    expect(screen.queryByTestId("voice-offer")).toBeNull();
  });

  it("'Download now' goes on in the background; the status bar shows it and Voice setup picks it up", async () => {
    const mic = fakeMicrophone([], false);
    let finish = () => {};
    setListeningBackend({
      ...(await import("@/features/blindfold/listening")).listening(),
      async download(onProgress) {
        mic.state.downloads += 1;
        onProgress(40);
        await new Promise<void>((done) => {
          finish = done;
        });
        onProgress(100);
        mic.state.installed = true;
      },
    });
    backend();
    renderApp("/");
    const offer = within(await screen.findByTestId("voice-offer"));
    await userEvent.click(offer.getByRole("button", { name: "Download now" }));
    expect(await offer.findByRole("progressbar", { name: "Download progress" })).toBeInTheDocument();
    await userEvent.click(offer.getByRole("button", { name: "Continue in the background" }));
    await waitFor(() => expect(screen.queryByTestId("voice-offer")).toBeNull());
    expect(screen.getByTestId("voice-download-status")).toHaveTextContent("Downloading the voice pack: 40%");

    // Voice setup shows the same download, not a second one.
    await userEvent.click(within(screen.getByRole("navigation", { name: "App" })).getByText("Settings"));
    const setup = within(await screen.findByTestId("voice-setup"));
    await userEvent.click(setup.getByRole("button", { name: "Set up voice" }));
    expect(setup.getByRole("progressbar", { name: "Download progress" })).toBeInTheDocument();
    act(() => finish());
    await waitFor(() => expect(screen.queryByTestId("voice-download-status")).toBeNull());
    expect(await setup.findByText(/The voice pack is downloaded/)).toBeInTheDocument();
    expect(mic.state.downloads).toBe(1);
  });

  it("a failed download says why and can be tried again", async () => {
    const mic = fakeMicrophone([], false);
    setListeningBackend({
      ...(await import("@/features/blindfold/listening")).listening(),
      download: () =>
        Promise.reject({ kind: "speech", message: "the speech model could not be downloaded: offline" }),
    });
    backend({ settingsGetAll: () => [VOICE_OFFERED] });
    renderApp("/settings");
    const setup = await screen.findByTestId("voice-setup");
    await userEvent.click(within(setup).getByRole("button", { name: "Set up voice" }));
    await userEvent.click(within(setup).getByRole("button", { name: "Download" }));
    expect(await within(setup).findByTestId("voice-download-error")).toHaveTextContent(
      "The download failed: the speech model could not be downloaded: offline",
    );
    expect(within(setup).getByRole("button", { name: "Download" })).toBeEnabled();
    expect(mic.state.downloads).toBe(0);
  });
});

describe("blindfold against the computer", () => {
  it("says the computer's moves out loud, not yours, and can be kept quiet", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    useGameStore.getState().startGame({ color: "white", level: 1 });
    await userEvent.click(await screen.findByRole("button", { name: "Blindfold" }));
    const box = screen.getByRole("textbox", { name: "Your move" });
    await userEvent.type(box, "e4{Enter}");
    await waitFor(() => expect(screen.getByTestId("blindfold-mover")).toHaveTextContent("You played"));
    expect(spoken).toEqual([]); // your own move is not read back

    const { applyComputerMove, generation } = useGameStore.getState();
    act(() => void applyComputerMove("c7c5", generation));
    // Only the move is said, not who played it.
    await waitFor(() => expect(spoken).toEqual(["c 5"]));
    expect(screen.getByTestId("blindfold-announcement")).toHaveTextContent(/^c5$/);
    expect(screen.getByTestId("blindfold-mover")).toHaveTextContent(/^Stockfish.* played$/);

    await userEvent.click(screen.getByRole("switch", { name: "Say moves out loud" }));
    await userEvent.type(box, "repeat{Enter}");
    expect(screen.getByTestId("blindfold-feedback")).toHaveTextContent(/^c5$/);
    expect(spoken).toHaveLength(1); // shown, not said
  });
});

describe("play page", () => {
  it("starts on a free board: any move, no game buttons, one way to play the computer", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    expect(screen.getByRole("button", { name: "Play the computer" })).toBeInTheDocument();
    for (const name of ["Take back", "Resign", "New game", "Reset board", "Hint"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    // Board controls are always there; nothing to step through yet.
    expect(screen.getByRole("button", { name: "Flip board" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    // In a row right under the board: moving through the game and flipping. No blindfold on
    // the free board: that comes with a game (in the corner, see "blindfold").
    const footer = within(screen.getByTestId("board-footer"));
    expect(footer.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "First move",
      "Back",
      "Forward",
      "Last move",
      "Flip board",
    ]);

    useGameStore.getState().tryMove("e2", "e4");
    useGameStore.getState().tryMove("e7", "e5");
    expect(await screen.findByText("e5")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Resign" })).toBeNull();
    // No game is played on the free board, so the button resets the board rather than starting a game.
    expect(screen.queryByRole("button", { name: "New game" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reset board" }));
    expect(await screen.findByText(/No moves yet/)).toBeInTheDocument();
  });

  it("when a game against the computer ends: Play again starts the same game at once, Analyse opens it", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    // You are Black: the computer opens 1.e4, you answer 1...e5, then resign (it needs a move first).
    const opening = () =>
      act(() => {
        const s = useGameStore.getState();
        s.applyComputerMove("e2e4", s.generation);
        useGameStore.getState().tryMove("e7", "e5");
      });
    act(() => useGameStore.getState().startGame({ color: "black", level: 3 }));
    opening();
    await userEvent.click(await screen.findByRole("button", { name: "Resign" }));
    const card = within(await screen.findByRole("alertdialog"));
    expect(card.getByRole("heading")).toHaveTextContent(/won$/);
    // Play again and Analyse (and Close); no "New game" on the card.
    expect(card.getByRole("button", { name: "Play again" })).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Analyse" })).toBeInTheDocument();
    expect(card.queryByRole("button", { name: "New game" })).toBeNull();

    // Play again: no dialog, the same colour and level, a fresh game.
    await userEvent.click(card.getByRole("button", { name: "Play again" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByRole("dialog", { name: "Play the computer" })).toBeNull();
    expect(useGameStore.getState()).toMatchObject({ mode: "vs_engine", playerColor: "black", level: 3 });
    expect(useGameStore.getState().game.moves).toEqual([]);

    // The same opening, resign, and analyse the game.
    opening();
    await userEvent.click(screen.getByRole("button", { name: "Resign" }));
    await userEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Analyse" }),
    );
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    const board = useAnalysisBoard.getState();
    expect(movesTo(board.tree, board.current)).toEqual(["e2e4", "e7e5"]); // at the last move
    expect(board.orientation).toBe("black"); // seen from the player's side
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

  it("are silent when the board is reset and when switched off", async () => {
    backend({ settingsGetAll: () => [{ key: "sound.enabled", valueJson: "false" }] });
    const played = listen();
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().settings.soundEnabled).toBe(false));

    useGameStore.getState().tryMove("e2", "e4");
    await userEvent.click(await screen.findByRole("button", { name: "Reset board" }));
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

describe("puzzles page", () => {
  const puzzle = {
    id: "00008",
    fen: "r6k/pp2r2p/4Rp1Q/3p4/8/1N1P2R1/PqP2bPP/7K b - - 0 24",
    moves: ["f2g3", "e6e7", "b2b1", "b3c1", "b1c1", "h6c1"],
    rating: 1866,
    themes: ["crushing", "hangingPiece", "long", "middlegame"],
  };
  const puzzleBackend = () =>
    backend({
      puzzlesNext: () => puzzle,
      puzzlesRecord: ({ puzzleId, solved }) => ({
        puzzleId,
        solved,
        attempts: 1,
        firstTriedAt: 0,
        lastTriedAt: 0,
      }),
      puzzlesForget: () => true,
      puzzlesThemes: () => [
        { theme: "middlegame", count: 120 },
        { theme: "fork", count: 40 },
      ],
      puzzlesStats: ({ levels }) => levels.map(() => ({ total: 60000, solved: 3 })),
    });

  it("asks for a puzzle of the chosen level and phase, and shows whose move it is", async () => {
    const calls = puzzleBackend();
    renderApp("/puzzles");
    expect(await screen.findByTestId("puzzle-feedback")).toHaveTextContent(
      "Your turn: find the best move for White.",
    );
    expect(screen.getByTestId("puzzle-stats")).toHaveTextContent("Solved 3 of 60,000 easy puzzles");
    const asked = () =>
      calls.calls
        .filter((c) => c.command === "puzzlesNext")
        .map((c) => (c.args as { filter: unknown }).filter);
    expect(asked().at(-1)).toMatchObject({ minRating: 1000, maxRating: 1399, themes: [] });
    await userEvent.click(screen.getByLabelText("Hard"));
    await waitFor(() => expect(asked().at(-1)).toMatchObject({ minRating: 1800, maxRating: 2199 }));
  });

  it("showing the solution records a miss, and a finished puzzle can come back later", async () => {
    const calls = puzzleBackend();
    renderApp("/puzzles");
    await screen.findByTestId("puzzle-feedback");
    await userEvent.click(screen.getByRole("button", { name: "Show solution" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Here is the solution.");
    expect(screen.getByTestId("puzzle-rating")).toHaveTextContent("Rating 1866");
    await waitFor(() =>
      expect(calls.calls).toContainEqual({
        command: "puzzlesRecord",
        args: { puzzleId: "00008", solved: false },
      }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Solve again later" }));
    await waitFor(() =>
      expect(calls.calls).toContainEqual({ command: "puzzlesForget", args: { puzzleId: "00008" } }),
    );
    expect(screen.getByRole("button", { name: "It will come back later" })).toBeDisabled();
  });

  it("says so when no puzzle matches, and explains a loading error", async () => {
    backend({
      puzzlesNext: () => null,
      puzzlesThemes: () => [],
      puzzlesStats: ({ levels }) => levels.map(() => ({ total: 0, solved: 0 })),
    });
    renderApp("/puzzles");
    expect(await screen.findByTestId("puzzle-feedback")).toHaveTextContent(
      "No puzzle matches these choices.",
    );
  });

  it("explains a puzzle that cannot be loaded", async () => {
    backend({
      puzzlesNext: () => {
        throw new Error("the puzzle set is missing");
      },
      puzzlesThemes: () => [],
      puzzlesStats: () => [],
    });
    renderApp("/puzzles");
    expect(await screen.findByText(/Could not load a puzzle: the puzzle set is missing/)).toBeInTheDocument();
  });
});
