/**
 * Whole-app tests: the real routes, stores and components, with the Rust
 * backend mocked through the generated bindings and the engine replaying a
 * real Stockfish 19 handshake.
 */
import { clearMocks } from "@tauri-apps/api/mocks";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { resetTransportFactory, setTransportFactory, useEngineStore } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { ScriptedTransport, scriptFromHandshake } from "@/engine/testing/scriptedTransport";
import { useAnalysisStore } from "@/features/analysis/analysis";
import { useAnalysisBoard } from "@/features/analysis/analysisBoard";
import { moveKey, type PositionEval, positionKey } from "@/features/analysis/moveQuality";
import { movesTo, newTree, node, ROOT } from "@/features/analysis/tree";
import soundFixture from "@/features/blindfold/__fixtures__/sounds.json";
import { useBlindfoldStore } from "@/features/blindfold/blindfold";
import { type ListeningBackend, setListeningBackend, useVoiceStore } from "@/features/blindfold/listening";
import { setSpeechBackend } from "@/features/blindfold/speech";
import { useVoiceOfferStore } from "@/features/blindfold/VoiceOffer";
import { INITIAL_FEN, newGame, positionFromFen } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { useAutosaveStore } from "@/features/games/savedGames";
import { useBasicsStore } from "@/features/learn/basics/basicsStore";
import { lessonById } from "@/features/learn/basics/lessons";
import { startSession } from "@/features/learn/endgameSession";
import { resetLearnStore, useLearnStore } from "@/features/learn/learnStore";
import { answerOf, makeQuestion } from "@/features/learn/vision/drills";
import { Rng } from "@/features/learn/vision/random";
import { rotate180 } from "@/features/learn/vision/squares";
import { useVisionStore } from "@/features/learn/vision/visionStore";
import { useReviewStore } from "@/features/myPuzzles/reviewStore";
import { setOnlineBackend } from "@/features/online/backend";
import { onlineGameInProgress, useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/features/settings/settingsStore";
import { setAudioBackend } from "@/features/sound/player";
import { SOUND_GAIN } from "@/features/sound/sounds";
import {
  type AvailableUpdate,
  type DownloadProgress,
  type InstalledUpdate,
  type PreparedUpdate,
  setUpdaterBackend,
  type UpdateCheck,
} from "@/features/updates/updater";
import { useUpdateStore } from "@/features/updates/updateStore";
import type {
  AppInfo_Serialize,
  GameInput,
  MockCommandHandlers,
  VisionAnswer,
  VisionSessionInput_Deserialize,
  VisionSessionSummary_Serialize,
} from "@/lib/bindings";
import { RELEASES_URL, SUPPORT_URL, setLinkOpener } from "@/lib/links";
import { mockAppCommands } from "@/test/appCommands";
import { installOnlineMock } from "@/test/e2e/onlineMock";
import { renderApp } from "@/test/render";
import { resetAppStore } from "./appStore";

const HEALTHY: AppInfo_Serialize = {
  version: "0.1.0",
  dataDir: "/data/org.eighthrank.chess",
  database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
};

function backend(overrides: Partial<MockCommandHandlers> = {}) {
  const stored = new Map<string, string>();
  return mockAppCommands({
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
  // The start-up update check finds nothing unless a test says otherwise.
  updates({ check: async () => ({ kind: "upToDate", current: "0.1.0" }) });
});

/**
 * A stand-in for the Rust updater (the frontend boundary): counts what the app
 * asked for. Unset parts fail the test if they are used.
 */
function updates(
  parts: {
    check?: () => Promise<UpdateCheck>;
    download?: (version: string, onProgress: (step: DownloadProgress) => void) => Promise<void>;
    backUp?: () => Promise<void>;
    install?: (version: string, withoutBackup: boolean) => Promise<InstalledUpdate>;
    restart?: () => Promise<void>;
    prepare?: () => Promise<PreparedUpdate>;
    quit?: () => Promise<void>;
  } = {},
) {
  const counts = { checks: 0, downloads: 0, installs: 0, restarts: 0, prepares: 0, quits: 0 };
  setUpdaterBackend({
    async check() {
      counts.checks += 1;
      if (!parts.check) throw new Error("no update check expected");
      return parts.check();
    },
    async download(version, onProgress) {
      counts.downloads += 1;
      await parts.download?.(version, onProgress);
    },
    async backUp() {
      await parts.backUp?.();
    },
    async install(version, withoutBackup) {
      counts.installs += 1;
      if (!parts.install) throw new Error("no install expected");
      return parts.install(version, withoutBackup);
    },
    async restart() {
      counts.restarts += 1;
      if (!parts.restart) throw new Error("no restart expected");
      return parts.restart();
    },
    async prepare() {
      counts.prepares += 1;
      if (!parts.prepare) throw new Error("no required update expected");
      return parts.prepare();
    },
    async quit() {
      counts.quits += 1;
      if (!parts.quit) throw new Error("no quit expected");
      return parts.quit();
    },
  });
  return counts;
}

const OFFERED: AvailableUpdate = {
  currentVersion: "0.1.0",
  version: "0.3.1",
  notes: "### Added\n\n- In-app updates.",
  date: "2026-12-20T10:00:00Z",
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
  install: { kind: "appImage", canInstall: true, reason: null },
  critical: false,
  required: false,
};

const available = async (): Promise<UpdateCheck> => ({ kind: "available", ...OFFERED });

async function installed(): Promise<InstalledUpdate> {
  return {
    version: "0.3.1",
    previousVersion: "0.1.0",
    backupPath: "/data/org.eighthrank.chess/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db",
    previousReleaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.1.0",
  };
}

/** A promise the test resolves when it wants. */
function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    open = done;
  });
  return { promise, open };
}

/** Records the pages the app asked the browser to open. */
function browser() {
  const opened: string[] = [];
  setLinkOpener(async (url) => void opened.push(url));
  return opened;
}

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

  it("opens the Credits page from the status bar", async () => {
    backend();
    const { router } = renderApp("/");
    await userEvent.click(await screen.findByTestId("link-credits"));
    expect(await screen.findByRole("heading", { name: "Credits" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/credits");
    // The broadcast games' credit, with their licence (CC BY-SA 4.0 asks for both).
    const games = screen.getByRole("list", { name: "Games, puzzles and openings" });
    const broadcasts = within(games).getByText("lichess.org broadcasts").closest("li") as HTMLElement;
    expect(within(broadcasts).getByRole("link", { name: /CC BY-SA 4\.0/ })).toHaveAttribute(
      "href",
      "https://creativecommons.org/licenses/by-sa/4.0/",
    );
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
  it("has Play, Games, Analysis, Puzzles, Learn, Engines, Settings, Report an issue and Request a feature, nothing coming soon", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");

    const main = screen.getByRole("navigation", { name: "Main" });
    expect(within(main).getByText("Play")).toBeInTheDocument();
    expect(within(main).getByText("Puzzles").closest("[data-disabled]")).toBeNull();
    expect(within(main).getByText("Learn").closest("[data-disabled]")).toBeNull();
    const app = screen.getByRole("navigation", { name: "App" });
    expect(within(app).getByRole("link", { name: "Engines" })).toBeInTheDocument();
    expect(within(app).getByRole("link", { name: "Settings" })).toBeInTheDocument();
    expect(within(app).getByRole("button", { name: "Report an issue" })).toBeInTheDocument();
    expect(within(app).getByRole("button", { name: "Request a feature" })).toBeInTheDocument();

    await userEvent.click(within(main).getByText("Analysis"));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    expect(screen.getByText(/Move any piece to start/)).toBeInTheDocument();
  });

  it("Report an issue sits under Settings and opens a dialog over the page, which sends through Rust", async () => {
    const sent: { title: string; description: string; kind: string }[] = [];
    backend({
      settingsGetAll: () => [VOICE_OFFERED],
      userReportAbout: () => ({ version: "0.1.0", os: "linux", arch: "x86_64" }),
      userReportSend: (args) => {
        sent.push(args);
        return { kind: "sent", issue: 9, url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/9" };
      },
    });
    const { router } = renderApp("/analysis");
    await screen.findByRole("heading", { name: "Analysis" });

    const app = screen.getByRole("navigation", { name: "App" });
    expect([...app.children].map((item) => item.textContent)).toEqual([
      "Engines",
      "Settings",
      "Report an issue",
      "Request a feature",
    ]);
    const item = within(app).getByRole("button", { name: "Report an issue" });
    expect(item).toHaveAttribute("aria-haspopup", "dialog");
    await userEvent.click(item);

    const dialog = within(await screen.findByRole("dialog", { name: "Report an issue" }));
    expect(router.state.location.pathname).toBe("/analysis"); // not a page: the page stays
    expect(await dialog.findByTestId("report-issue-about")).toHaveTextContent(
      "Also sent: 8th Rank 0.1.0 · Linux · x86_64",
    );
    await userEvent.type(dialog.getByRole("textbox", { name: "Title" }), "The clock runs on");
    await userEvent.type(dialog.getByRole("textbox", { name: "Description" }), "After the mate.");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("report-issue-sent")).toHaveTextContent("Your report is now issue #9");
    expect(sent).toEqual([{ title: "The clock runs on", description: "After the mate.", kind: "issue" }]);
  });

  it("Request a feature sits under Report an issue and sends an idea through Rust, as a feature", async () => {
    const sent: { title: string; description: string; kind: string }[] = [];
    backend({
      settingsGetAll: () => [VOICE_OFFERED],
      userReportAbout: () => ({ version: "0.1.0", os: "linux", arch: "x86_64" }),
      userReportSend: (args) => {
        sent.push(args);
        return { kind: "sent", issue: 10, url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/10" };
      },
    });
    const { router } = renderApp("/games");
    await screen.findByRole("heading", { name: "Games" });

    const item = within(screen.getByRole("navigation", { name: "App" })).getByRole("button", {
      name: "Request a feature",
    });
    expect(item).toHaveAttribute("aria-haspopup", "dialog");
    await userEvent.click(item);

    const dialog = within(await screen.findByRole("dialog", { name: "Request a feature" }));
    expect(router.state.location.pathname).toBe("/games");
    expect(await dialog.findByTestId("request-feature-about")).toHaveTextContent(
      "Also sent: 8th Rank 0.1.0 · Linux · x86_64",
    );
    await userEvent.type(dialog.getByRole("textbox", { name: "Your idea" }), "Endgames on the clock");
    await userEvent.type(dialog.getByRole("textbox", { name: "What would it help you do?" }), "Practise.");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(await screen.findByTestId("request-feature-sent")).toHaveTextContent("Your idea is now issue #10");
    expect(sent).toEqual([{ title: "Endgames on the clock", description: "Practise.", kind: "feature" }]);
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
  it("shows the app's version; the Releases and Support links open the browser", async () => {
    backend();
    const opened = browser();
    renderApp("/settings#updates");
    expect(await screen.findByTestId("settings-version")).toHaveTextContent("Version 0.1.0"); // the mocked app info
    expect(screen.queryByRole("button", { name: "Copy link" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Releases page" }));
    // Support 8th Rank (About): the owner's Buy Me a Coffee page, as in the README.
    await userEvent.click(screen.getByRole("tab", { name: "About" }));
    expect(await screen.findByTestId("about-version")).toHaveTextContent("Version 0.1.0");
    expect(screen.getByTestId("settings-support")).toHaveTextContent("support it with a coffee");
    await userEvent.click(screen.getByRole("link", { name: "Buy me a coffee" }));
    expect(opened).toEqual([RELEASES_URL, SUPPORT_URL]);
    expect(opened).toEqual([
      "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases",
      "https://buymeacoffee.com/abhiraj_tulsyan",
    ]);
  });

  it("says so when the browser cannot be opened, with the address", async () => {
    backend();
    setLinkOpener(async () => {
      throw new Error("no browser");
    });
    renderApp("/settings#about");
    await userEvent.click(await screen.findByRole("link", { name: "Buy me a coffee" }));
    expect(await screen.findByText(/The browser could not be opened \(no browser\)/)).toHaveTextContent(
      SUPPORT_URL,
    );
  });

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
    renderApp("/settings#about");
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

describe("updates (Settings → Updates)", () => {
  it("Check for updates: checking, then the newest version", async () => {
    backend();
    const reply = gate<UpdateCheck>();
    const counts = updates({ check: () => reply.promise });
    renderApp("/settings#updates");
    await screen.findByTestId("settings-version");
    await waitFor(() => expect(counts.checks).toBe(1)); // the start-up check
    reply.open({ kind: "upToDate", current: "0.1.0" });

    const second = gate<UpdateCheck>();
    updates({ check: () => second.promise });
    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    expect(screen.getByTestId("update-status")).toHaveTextContent("Checking for updates…");
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeDisabled();
    second.open({ kind: "upToDate", current: "0.1.0" });
    expect(await screen.findByText("You have the newest version.")).toBeInTheDocument();
  });

  it("offline: says calmly that GitHub could not be reached", async () => {
    backend();
    updates({ check: async () => ({ kind: "unreachable", reason: "dns error" }) });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    const status = await screen.findByTestId("update-status");
    expect(status).toHaveTextContent("Could not get the update information from GitHub just now");
    expect(status).toHaveTextContent("works without the internet");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("a check that fails says why", async () => {
    backend();
    updates({
      check: async () => {
        throw {
          kind: "update",
          message:
            "update error: a newer version is published, but not for this kind of computer (Linux, aarch64); see the release page",
        };
      },
    });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Check for updates" }));
    expect(await screen.findByTestId("update-status")).toHaveTextContent(
      "The check did not work: update error: a newer version is published, but not for this kind of computer (Linux, aarch64)",
    );
  });

  it("a newer version: its notes, Download and install with progress, then Restart to finish", async () => {
    backend();
    const opened = browser();
    const steps = {
      downloaded: gate(),
      backedUp: gate(),
      done: gate(),
    };
    const counts = updates({
      check: available,
      async download(_version, onProgress) {
        onProgress({ percent: 0 });
        onProgress({ percent: 40 });
        await steps.downloaded.promise;
        onProgress({ percent: 100 });
      },
      backUp: () => steps.backedUp.promise,
      async install() {
        await steps.done.promise;
        return installed();
      },
      restart: async () => {},
    });
    renderApp("/settings#updates");
    const offer = await screen.findByTestId("update-available");
    expect(offer).toHaveTextContent("Version 0.3.1 is available");
    expect(offer).toHaveTextContent("You have version 0.1.0.");
    // Release notes (Markdown) are shown as plain text with their structure, never as HTML.
    expect(within(screen.getByTestId("update-notes")).getByText("Added")).toBeInTheDocument();
    expect(within(screen.getByTestId("update-notes")).getByText("• In-app updates.")).toBeInTheDocument();
    expect(screen.getByTestId("update-notes").textContent).not.toContain("#");
    expect(offer).toHaveTextContent("your data is backed up, before anything is installed");

    await userEvent.click(screen.getByRole("button", { name: "Download and install" }));
    expect(await screen.findByText("Downloading version 0.3.1… 40%")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Update progress" })).toHaveAttribute(
      "aria-valuenow",
      "40",
    );
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeDisabled();
    steps.downloaded.open();
    expect(await screen.findByText("Backing up your data…")).toBeInTheDocument();
    steps.backedUp.open();
    expect(await screen.findByText("Installing…")).toBeInTheDocument();
    steps.done.open();

    expect(await screen.findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(screen.getByText("Restart 8th Rank to finish.")).toBeInTheDocument();
    expect(screen.getByTestId("update-backup")).toHaveTextContent(
      "Your data was backed up first: /data/org.eighthrank.chess/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db",
    );
    // Going back: the version you had stays on its page.
    await userEvent.click(screen.getByRole("link", { name: "version 0.1.0" }));
    expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.1.0"]);

    await userEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(counts).toEqual({ checks: 1, downloads: 1, installs: 1, restarts: 1, prepares: 0, quits: 0 });
  });

  it.each([
    ["windowsSetup", /^8th Rank closes now and opens again by itself/],
    [
      "windowsMsi",
      /^Windows asks for permission to install it .*if you say no, open it again from the Start menu\.$/,
    ],
  ] as const)("on Windows (%s), says what happens while installing", async (kind, words) => {
    backend();
    const hold = gate();
    updates({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: { kind, canInstall: true, reason: null },
      }),
      async install() {
        await hold.promise;
        return installed();
      },
    });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Download and install" }));
    expect(await screen.findByText(words)).toBeInTheDocument();
    // It closes any moment: no page is left where a game could begin or go on.
    expect(screen.getByRole("heading", { name: "Updating 8th Rank" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).toBeNull();
    hold.open();
    await screen.findByText("Version 0.3.1 is installed");
  });

  it("nothing is installed when the backup fails: it says why, and the person chooses", async () => {
    backend();
    const chosen: boolean[] = [];
    let backUps = 0;
    updates({
      check: available,
      async backUp() {
        backUps += 1;
        throw {
          kind: "backup",
          message:
            "backup failed: the update was not installed, because a backup of your data could not be made first: disk full",
        };
      },
      async install(_version, withoutBackup) {
        chosen.push(withoutBackup);
        return { ...(await installed()), backupPath: null };
      },
    });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Download and install" }));
    const warning = await screen.findByTestId("update-backup-failed");
    expect(warning).toHaveTextContent("Your data could not be backed up");
    expect(screen.getByTestId("update-failure")).toHaveTextContent(
      "This time the copy could not be made, so nothing has been installed yet.",
    );
    expect(warning).toHaveTextContent(
      "the new version makes its own backup before it changes how they are stored",
    );
    expect(warning).toHaveTextContent("What went wrong: backup failed:");
    expect(warning).toHaveTextContent("disk full");
    expect(screen.getByTestId("update-safety")).toHaveTextContent(
      "Either way, the download is checked against 8th Rank's signature before anything is installed.",
    );
    expect(screen.queryByText("Version 0.3.1 is installed")).not.toBeInTheDocument();

    // Try again: still the backup first.
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(backUps).toBe(2));
    await screen.findByTestId("update-backup-failed");
    expect(chosen).toEqual([]);

    // Install without a backup: the person's choice, said plainly afterwards.
    await userEvent.click(screen.getByRole("button", { name: "Install without a backup" }));
    expect(await screen.findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(chosen).toEqual([true]);
    expect(screen.getByTestId("update-backup")).toHaveTextContent(
      "No backup was made before this update (you chose to install without one).",
    );
    expect(screen.getByRole("link", { name: "version 0.1.0" })).toBeInTheDocument();
  });

  it("installing without a backup is offered only after a failed backup", async () => {
    backend();
    updates({
      check: available,
      async install() {
        throw { kind: "update", message: "update error: signature verification failed" };
      },
    });
    renderApp("/settings#updates");
    await screen.findByRole("button", { name: "Download and install" });
    expect(screen.queryByRole("button", { name: "Install without a backup" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Download and install" }));
    await screen.findByTestId("update-failure");
    expect(screen.queryByRole("button", { name: "Install without a backup" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("update-backup-failed")).not.toBeInTheDocument();
  });

  it("a download that does not match its signature installs nothing", async () => {
    backend();
    updates({
      check: available,
      async install() {
        throw { kind: "update", message: "update error: signature verification failed" };
      },
    });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Download and install" }));
    expect(await screen.findByTestId("update-failure")).toHaveTextContent(
      "Nothing was changed. update error: signature verification failed",
    );
  });

  it("a .deb install is sent to the release page, with the reason", async () => {
    backend();
    const opened = browser();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: {
          kind: "deb",
          canInstall: false,
          reason:
            "8th Rank was installed from its .deb package, which only your system's package manager can update.",
        },
      }),
    });
    renderApp("/settings#updates");
    expect(await screen.findByTestId("update-manual")).toHaveTextContent("installed from its .deb package");
    expect(screen.queryByRole("button", { name: "Download and install" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("link", { name: "Open the page of version 0.3.1" }));
    expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1"]);
    expect(counts.installs).toBe(0);
  });

  it("a restart that fails says to close and reopen", async () => {
    backend();
    updates({
      check: available,
      install: installed,
      restart: async () => {
        throw new Error("not allowed");
      },
    });
    renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Download and install" }));
    await userEvent.click(await screen.findByRole("button", { name: "Restart now" }));
    expect(await screen.findByTestId("update-restart-failed")).toHaveTextContent(
      "8th Rank could not restart itself (not allowed). Close it and open it again.",
    );
  });
});

describe("the start-up update check", () => {
  it("runs once per start, in the background; a newer version shows a notice that opens Settings → Updates", async () => {
    backend();
    const counts = updates({ check: available });
    const { router } = renderApp("/");
    const notice = await screen.findByTestId("update-notice");
    expect(notice).toHaveTextContent("Version 0.3.1 is available");
    expect(counts.checks).toBe(1);
    // The dialog that comes with it (below) answered first.
    await userEvent.click(await screen.findByRole("button", { name: "Later" }));

    await userEvent.click(notice);
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings"));
    expect(router.state.location.hash).toBe("updates"); // Settings → Updates
    expect(await screen.findByTestId("update-available")).toHaveTextContent("Version 0.3.1 is available");
    expect(screen.queryByTestId("update-notice")).not.toBeInTheDocument();

    // Starting again in the same run does not check again.
    await act(() => useUpdateStore.getState().checkOnStart());
    expect(counts.checks).toBe(1);
  });

  it("is silent when this is the newest version or GitHub cannot be reached", async () => {
    for (const reply of [
      { kind: "upToDate", current: "0.1.0" },
      { kind: "unreachable", reason: "dns error" },
    ] as UpdateCheck[]) {
      backend();
      const counts = updates({ check: async () => reply });
      const view = renderApp("/");
      await screen.findByTestId("board");
      await waitFor(() => expect(counts.checks).toBe(1));
      expect(screen.queryByTestId("update-notice")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      view.unmount();
      resetAppStore();
      useUpdateStore.setState({ status: { kind: "idle" }, notice: null, startupCheckDone: false });
    }
  });

  it("does not ask GitHub at all when switched off in Settings", async () => {
    backend({
      settingsGetAll: () => [{ key: "updates.checkOnStart", valueJson: "false" }],
    });
    const counts = updates({ check: available });
    renderApp("/settings#updates");
    const toggle = await screen.findByLabelText(/^Check for updates when 8th Rank starts/);
    expect(toggle).not.toBeChecked();
    await waitFor(() => expect(useUpdateStore.getState().startupCheckDone).toBe(true));
    expect(counts.checks).toBe(0);
    expect(screen.queryByTestId("update-notice")).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("can be switched off, and is stored", async () => {
    const calls = backend();
    renderApp("/settings#updates");
    const toggle = await screen.findByLabelText(/^Check for updates when 8th Rank starts/);
    expect(toggle).toBeChecked();
    expect(screen.getByText(/nothing about you or your games is sent/)).toBeInTheDocument();
    await userEvent.click(toggle);
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "updates.checkOnStart", valueJson: "false" },
    });
  });

  it("does not ask GitHub when the computer is offline", async () => {
    backend();
    const counts = updates({ check: available });
    Object.defineProperty(navigator, "onLine", { configurable: true, get: () => false });
    try {
      renderApp("/");
      await screen.findByTestId("board");
      await waitFor(() => expect(useUpdateStore.getState().startupCheckDone).toBe(true));
      expect(counts.checks).toBe(0);
      expect(screen.queryByTestId("update-notice")).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    } finally {
      Reflect.deleteProperty(navigator, "onLine");
    }
  });
});

describe("the start-up update dialog", () => {
  const dialog = (version = "0.3.1") =>
    screen.findByRole("dialog", { name: `8th Rank ${version} is available` });
  /** The app closed: the next render is a new start, with the settings as stored. */
  const quit = (view: { unmount(): void }) => {
    view.unmount();
    resetAppStore();
    useUpdateStore.setState({
      status: { kind: "idle" },
      notice: null,
      startupCheckDone: false,
      dialog: null,
    });
  };

  it("offers a newer version with what is new; Later closes it for this start, the notice stays", async () => {
    const calls = backend();
    const counts = updates({ check: available });
    renderApp("/");
    const shown = await dialog();
    expect(shown).toHaveTextContent("You have version 0.1.0.");
    expect(shown).toHaveTextContent("What is new");
    const notes = within(shown).getByTestId("update-dialog-notes");
    expect(within(notes).getByText("Added")).toBeInTheDocument();
    expect(within(notes).getByText("• In-app updates.")).toBeInTheDocument();
    expect(shown).toHaveTextContent("checked against 8th Rank's signature, and your data is backed up");
    expect(within(shown).queryByTestId("update-dialog-critical")).not.toBeInTheDocument();
    expect(within(shown).getByRole("button", { name: "Update now" })).toBeInTheDocument();

    await userEvent.click(within(shown).getByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByTestId("update-notice")).toHaveTextContent("Version 0.3.1 is available");
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "updates.laterVersion", valueJson: '"0.3.1"' },
    });
    // At most once per start.
    await act(() => useUpdateStore.getState().checkOnStart());
    expect(counts.checks).toBe(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(counts.installs).toBe(0);
  });

  it("closing it is Later; at the next start that version comes only as the notice, a newer one with the dialog", async () => {
    const stored = new Map<string, string>();
    const remembering = () =>
      backend({
        settingsGetAll: () => [...stored].map(([key, valueJson]) => ({ key, valueJson })),
        settingsSet: ({ key, valueJson }) => {
          stored.set(key, valueJson);
          return null;
        },
      });
    remembering();
    updates({ check: available });
    let view = renderApp("/");
    await dialog();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(stored.get("updates.laterVersion")).toBe('"0.3.1"');
    quit(view);

    remembering();
    const again = updates({ check: available });
    view = renderApp("/");
    expect(await screen.findByTestId("update-notice")).toHaveTextContent("Version 0.3.1 is available");
    expect(again.checks).toBe(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    quit(view);

    remembering();
    updates({ check: async () => ({ kind: "available", ...OFFERED, version: "0.3.2" }) });
    renderApp("/");
    expect(await dialog("0.3.2")).toBeInTheDocument();
  });

  it("Update now installs as Settings → Updates does: progress, backup, then the restart offer", async () => {
    const calls = backend();
    const download = gate();
    const counts = updates({
      check: available,
      async download(_version, onProgress) {
        onProgress({ percent: 40 });
        await download.promise;
      },
      async install(_version, withoutBackup) {
        expect(withoutBackup).toBe(false);
        return installed();
      },
      restart: async () => {},
    });
    const { router } = renderApp("/");
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Update now" }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/settings"));
    expect(router.state.location.hash).toBe("updates");
    expect(await screen.findByTestId("update-installing")).toHaveTextContent(
      "Downloading version 0.3.1… 40%",
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    download.open();
    expect(await screen.findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(screen.getByTestId("update-backup")).toHaveTextContent("pre-update-0.1.0-to-0.3.1");
    // A game that ended meanwhile and could not be saved comes first.
    act(() => useAutosaveStore.setState({ unsavedPrevious: 1 }));
    expect(screen.getByRole("button", { name: "Restart now" })).toBeDisabled();
    expect(
      within(screen.getByTestId("update-waits-for-save")).getByRole("button", { name: "Retry save" }),
    ).toBeEnabled();
    act(() => useAutosaveStore.setState({ unsavedPrevious: 0 }));
    expect(screen.queryByTestId("update-waits-for-save")).toBeNull();
    // So does a session that began meanwhile.
    act(() => useClassroom.setState({ phase: "live" }));
    expect(screen.getByRole("button", { name: "Restart now" })).toBeDisabled();
    expect(screen.getByTestId("update-waits")).toHaveTextContent(
      "Restarting waits until you leave the session.",
    );
    act(() => useClassroom.setState({ phase: "idle" }));
    // And a game with a clock running, until its flag falls.
    act(() => {
      const game = useGameStore.getState();
      game.startFriendGame({ timeControl: { minutes: 0.005, increment: 0 }, turnBoard: false });
      game.tryMove("e2", "e4");
    });
    expect(screen.getByTestId("update-waits")).toHaveTextContent("Restarting waits until your game is over.");
    await waitFor(() => expect(screen.queryByTestId("update-waits")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Restart now" }));
    expect(counts.installs).toBe(1);
    expect(counts.restarts).toBe(1);
    // Not a "Later": nothing remembered.
    expect(calls.calls.filter((c) => c.command === "settingsSet")).toEqual([]);
  });

  it("a critical release says so, and comes at every start, even after Later", async () => {
    const critical = async (): Promise<UpdateCheck> => ({
      kind: "available",
      ...OFFERED,
      critical: true,
      notes: "### Critical\n\n- Fixes a problem that could lose the games of the last day.",
    });
    for (const start of [1, 2]) {
      // Later was answered for this version before.
      backend({ settingsGetAll: () => [{ key: "updates.laterVersion", valueJson: '"0.3.1"' }] });
      updates({ check: critical });
      const view = renderApp("/");
      const shown = await dialog();
      expect(within(shown).getByTestId("update-dialog-critical")).toHaveTextContent(
        "Important update: it fixes a serious problem. Please update.",
      );
      expect(within(shown).getByTestId("update-dialog-notes")).toHaveTextContent(
        "Critical• Fixes a problem that could lose the games of the last day.",
      );
      // Later is still possible: the app is never blocked.
      await userEvent.click(within(shown).getByRole("button", { name: "Later" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(screen.getByTestId("update-notice")).toBeInTheDocument();
      expect(screen.getByTestId("game-status"), `start ${start}`).toBeInTheDocument();
      quit(view);
    }
  });

  it("waits while a game against the computer is played, and comes when it is over", async () => {
    backend();
    const answer = gate<UpdateCheck>();
    updates({ check: () => answer.promise });
    renderApp("/");
    await screen.findByTestId("board");
    playTheComputer();
    answer.open({ kind: "available", ...OFFERED });
    // The check has answered (the notice shows), but the game goes on undisturbed.
    expect(await screen.findByTestId("update-notice")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // The game ends while the game review is open: it still waits...
    act(() => {
      useReviewStore.setState({ phase: "analysing" });
      useGameStore.getState().resign();
    });
    expect(await screen.findByText(/You resigned/)).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: /8th Rank/ })).not.toBeInTheDocument();
    // ...until the review is closed.
    act(() => useReviewStore.getState().close());
    expect(await dialog()).toBeInTheDocument();
  });

  it("waits while another dialog the app opened by itself is open", async () => {
    backend();
    const answer = gate<UpdateCheck>();
    updates({ check: () => answer.promise });
    renderApp("/");
    await screen.findByTestId("board");
    act(() => useVoiceOfferStore.setState({ open: true }));
    answer.open({ kind: "available", ...OFFERED });
    await screen.findByTestId("update-notice");
    expect(screen.queryByRole("dialog", { name: /8th Rank/ })).not.toBeInTheDocument();
    act(() => useVoiceOfferStore.setState({ open: false }));
    expect(await dialog()).toBeInTheDocument();
  });

  it("waits during a game until another page is opened", async () => {
    backend();
    const answer = gate<UpdateCheck>();
    updates({ check: () => answer.promise });
    const { router } = renderApp("/");
    await screen.findByTestId("board");
    playTheComputer();
    answer.open({ kind: "available", ...OFFERED });
    await screen.findByTestId("update-notice");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await act(() => router.navigate({ to: "/games" }));
    expect(await dialog()).toBeInTheDocument();
  });

  it("is not needed on Settings → Updates, which shows the same update", async () => {
    backend();
    updates({ check: available });
    const { router } = renderApp("/settings#updates");
    expect(await screen.findByTestId("update-available")).toHaveTextContent("Version 0.3.1 is available");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    // Nor later in this start.
    await act(() => router.navigate({ to: "/" }));
    await screen.findByTestId("board");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(useUpdateStore.getState().dialog).toBeNull();
  });

  it("a Snap update offers store instructions without a second installer", async () => {
    backend();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: { kind: "snap", canInstall: false, reason: "Quit and run sudo snap refresh eighth-rank." },
      }),
    });
    renderApp("/");
    const shown = await dialog();
    expect(within(shown).getByTestId("update-dialog-manual")).toHaveTextContent("snap refresh eighth-rank");
    expect(within(shown).queryByRole("link", { name: /Open the page of version/ })).not.toBeInTheDocument();
    expect(within(shown).queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
    expect(counts.installs).toBe(0);
  });

  it("a .deb install is given the reason and the release page instead of Update now", async () => {
    backend();
    const opened = browser();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: {
          kind: "deb",
          canInstall: false,
          reason:
            "8th Rank was installed from its .deb package, which only your system's package manager can update.",
        },
      }),
    });
    renderApp("/");
    const shown = await dialog();
    expect(within(shown).getByTestId("update-dialog-manual")).toHaveTextContent(
      "installed from its .deb package",
    );
    expect(within(shown).queryByRole("button", { name: "Update now" })).not.toBeInTheDocument();
    await userEvent.click(within(shown).getByRole("link", { name: "Open the page of version 0.3.1" }));
    expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1"]);
    expect(counts.installs).toBe(0);
  });
});

describe("an update that closes 8th Rank, and a game without a clock", () => {
  it("playing on while it downloads holds it: Settings → Updates says so, and the button installs it", async () => {
    backend();
    const download = gate();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...OFFERED,
        install: { kind: "windowsSetup", canInstall: true, reason: null },
      }),
      download: () => download.promise,
      install: installed,
    });
    const { router } = renderApp("/settings#updates");
    await userEvent.click(await screen.findByRole("button", { name: "Download and install" }));
    await act(() => router.navigate({ to: "/" }));
    await screen.findByTestId("board");
    playTheComputer();
    download.open();
    // The status bar shows the way back to it.
    await userEvent.click(await screen.findByTestId("update-notice"));
    expect(await screen.findByTestId("update-played-on")).toHaveTextContent(
      "The update was not installed: it closes 8th Rank, and you were playing. Press the button when you want to stop. Your game is saved, and you can go on with it after the update.",
    );
    expect(counts.installs).toBe(0);
    await userEvent.click(screen.getByRole("button", { name: "Download and install" }));
    expect(await screen.findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(counts.installs).toBe(1);
  });
});

describe("a required update (the whole window is blocked)", () => {
  const REQUIRED: AvailableUpdate = {
    ...OFFERED,
    version: "0.7.1",
    critical: true,
    required: true,
    notes: "### Required\n\n- Fixes a way to cheat in online games.\n\n### Fixed\n\n- Something small.",
    releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.7.1",
  };
  const found = async (): Promise<UpdateCheck> => ({ kind: "available", ...REQUIRED });
  const confirmed = async (): Promise<PreparedUpdate> => ({ version: "0.7.1", confirmed: "downloaded" });
  const blocking = () => screen.findByRole("dialog", { name: "Update required" });

  it("confirmed at start-up, it is all there is: no Later, no ×, the app is not underneath", async () => {
    backend();
    const counts = updates({ check: found, prepare: confirmed });
    renderApp("/");
    const shown = await blocking();
    expect(counts.prepares).toBe(1);
    expect(within(shown).getByTestId("required-update-reason")).toHaveTextContent(
      "This version of 8th Rank has a problem that is fixed in 0.7.1. It must be updated before you can go on.",
    );
    expect(shown).toHaveTextContent("You have version 0.1.0.");
    const notes = within(shown).getByTestId("required-update-notes");
    expect(within(notes).getByText("Required")).toBeInTheDocument();
    expect(within(notes).getByText("• Fixes a way to cheat in online games.")).toBeInTheDocument();
    expect(shown).toHaveTextContent("checked against 8th Rank's signature, and your data is backed up");
    expect(
      within(shown)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Quit", "Update now"]);
    expect(within(shown).queryByRole("button", { name: /later|close/i })).toBeNull();
    // Nothing of the app: no menu, no board, no status bar, no other dialog.
    expect(screen.queryByRole("navigation")).toBeNull();
    expect(screen.queryByTestId("board")).toBeNull();
    expect(screen.queryByTestId("update-notice")).toBeNull();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(counts.installs).toBe(0);
  });

  it("cannot be closed: Escape and clicks outside do nothing, and the keyboard stays inside", async () => {
    backend();
    updates({ check: found, prepare: confirmed });
    renderApp("/");
    const shown = await blocking();
    await waitFor(() => expect(shown).toContainElement(document.activeElement as HTMLElement));
    await userEvent.keyboard("{Escape}");
    await userEvent.click(document.body);
    fireEvent.keyDown(document.body, { key: "Escape" });
    const overlay = document.querySelector(".mantine-Modal-overlay");
    if (overlay) await userEvent.click(overlay);
    expect(await blocking()).toBe(shown);
    // Tab and Shift+Tab go round its buttons only.
    for (let i = 0; i < 6; i++) {
      await userEvent.tab();
      expect(shown).toContainElement(document.activeElement as HTMLElement);
    }
    for (let i = 0; i < 6; i++) {
      await userEvent.tab({ shift: true });
      expect(shown).toContainElement(document.activeElement as HTMLElement);
    }
    // Nor does a page change from outside (the address) bring the app back.
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("Update now installs inside it: progress, the backup, then Restart now", async () => {
    backend();
    const download = gate();
    const counts = updates({
      check: found,
      prepare: confirmed,
      async download(_version, onProgress) {
        onProgress({ percent: 100 });
        await download.promise;
      },
      async install(_version, withoutBackup) {
        expect(withoutBackup).toBe(false);
        return { ...(await installed()), version: "0.7.1" };
      },
      restart: async () => {},
    });
    renderApp("/");
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Update now" }));
    expect(await screen.findByTestId("update-installing")).toHaveTextContent(
      "Downloading version 0.7.1… 100%",
    );
    // Nothing to press while it installs.
    expect(within(await blocking()).queryAllByRole("button")).toEqual([]);
    download.open();
    const shown = await blocking();
    expect(await within(shown).findByText("Version 0.7.1 is installed")).toBeInTheDocument();
    expect(within(shown).getByTestId("update-backup")).toHaveTextContent("pre-update-0.1.0-to-0.3.1");
    // It hides a session that goes on: that cannot hold the restart, which is the only way out.
    act(() => useClassroom.setState({ phase: "live" }));
    expect(within(shown).queryByTestId("update-waits")).toBeNull();
    await userEvent.click(within(shown).getByRole("button", { name: "Restart now" }));
    expect(counts.installs).toBe(1);
    expect(counts.restarts).toBe(1);
    // Still blocked until the new version runs.
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("gives way to a rematch a friend accepts while the backup is made, and is not installed over it", async () => {
    backend({ gamesSaveOnline: () => "online" });
    const backup = gate();
    const counts = updates({
      check: found,
      prepare: confirmed,
      backUp: () => backup.promise,
      install: installed,
    });
    renderApp("/settings");
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Update now" }));
    expect(await screen.findByText("Backing up your data…")).toBeInTheDocument();
    const { backend: rust } = installOnlineMock(new URLSearchParams("online=running"));
    setOnlineBackend(rust);
    await act(() => useOnlineStore.getState().loadSaved());
    // Its clock runs: the game is there at once, not when the backup is done.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Update required" })).toBeNull());
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    backup.open();
    await waitFor(() => expect(useUpdateStore.getState().status.kind).toBe("available"));
    expect(counts.installs).toBe(0);
    act(() => useOnlineStore.setState({ boards: {}, order: [] }));
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Update now" }));
    expect(await within(await blocking()).findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(counts.installs).toBe(1);
  });

  it("gives way to an online game that comes back on its board, until that is over", async () => {
    backend({ gamesSaveOnline: () => "online" });
    updates({ check: found, prepare: confirmed });
    renderApp("/settings");
    await blocking();
    const { backend: rust } = installOnlineMock(new URLSearchParams("online=running"));
    setOnlineBackend(rust);
    await act(() => useOnlineStore.getState().loadSaved());
    await waitFor(() => expect(onlineGameInProgress(useOnlineStore.getState())).toBe(true));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Update required" })).toBeNull());
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    act(() => useOnlineStore.setState({ boards: {}, order: [] }));
    await blocking();
    expect(screen.queryByRole("navigation")).toBeNull();
  });

  it("after a failed backup: Try again or Install without a backup; after another failure: Try again", async () => {
    backend();
    let attempt = 0;
    const counts = updates({
      check: found,
      prepare: confirmed,
      async download() {
        attempt += 1;
        if (attempt === 2) throw { kind: "update", message: "update error: the download stopped" };
      },
      async backUp() {
        if (attempt === 1) throw { kind: "backup", message: "backup failed: disk full" };
      },
      async install(_version, withoutBackup) {
        expect(withoutBackup).toBe(false);
        return installed();
      },
      restart: async () => {},
    });
    renderApp("/");
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Update now" }));
    const shown = await blocking();
    expect(await within(shown).findByTestId("required-update-backup-failed")).toHaveTextContent(
      "Your data could not be backed up",
    );
    expect(within(shown).getByTestId("required-update-backup-failed")).toHaveTextContent("disk full");
    expect(
      within(shown)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Quit", "Install without a backup", "Try again"]);
    await userEvent.click(within(shown).getByRole("button", { name: "Try again" }));
    expect(await within(shown).findByTestId("required-update-failure")).toHaveTextContent(
      "Nothing was changed. update error: the download stopped",
    );
    expect(within(shown).queryByRole("button", { name: "Install without a backup" })).toBeNull();
    await userEvent.click(within(shown).getByRole("button", { name: "Try again" }));
    expect(await within(shown).findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(counts).toMatchObject({ downloads: 3, installs: 1 });
  });

  it("Install without a backup, after the person was told the backup failed", async () => {
    backend();
    const choices: boolean[] = [];
    updates({
      check: found,
      prepare: confirmed,
      async backUp() {
        throw { kind: "backup", message: "backup failed: disk full" };
      },
      async install(_version, withoutBackup) {
        choices.push(withoutBackup);
        return { ...(await installed()), backupPath: null };
      },
      restart: async () => {},
    });
    renderApp("/");
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Update now" }));
    const without = await within(await blocking()).findByRole("button", { name: "Install without a backup" });
    act(() => useAutosaveStore.setState({ unsavedPrevious: 1 }));
    expect(without).toBeDisabled();
    act(() => useAutosaveStore.setState({ unsavedPrevious: 0 }));
    await userEvent.click(without);
    expect(await screen.findByTestId("update-backup")).toHaveTextContent(
      "No backup was made before this update (you chose to install without one).",
    );
    expect(choices).toEqual([true]);
  });

  it("Quit closes the app", async () => {
    backend();
    const counts = updates({ check: found, prepare: confirmed, quit: async () => {} });
    renderApp("/");
    await userEvent.click(within(await blocking()).getByRole("button", { name: "Quit" }));
    expect(counts.quits).toBe(1);
    expect(counts.installs).toBe(0);
  });

  it("a required Snap update keeps Quit and never offers a DEB", async () => {
    backend();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...REQUIRED,
        install: { kind: "snap", canInstall: false, reason: "Quit and run sudo snap refresh eighth-rank." },
      }),
      prepare: async () => ({ version: "0.7.1", confirmed: "published" }),
      quit: async () => {},
    });
    renderApp("/");
    const shown = await blocking();
    expect(shown).toHaveTextContent("snap refresh eighth-rank");
    expect(shown).not.toHaveTextContent("Download it");
    expect(within(shown).getByRole("button", { name: "Quit" })).toBeVisible();
    expect(within(shown).queryByRole("button", { name: "Open the download page" })).not.toBeInTheDocument();
    expect(counts.installs).toBe(0);
  });

  it("a .deb install: the download page and Quit, said plainly", async () => {
    backend();
    const opened = browser();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...REQUIRED,
        install: {
          kind: "deb",
          canInstall: false,
          reason:
            "8th Rank was installed from its .deb package, which only your system's package manager can update.",
        },
      }),
      prepare: async () => ({ version: "0.7.1", confirmed: "published" }),
      quit: async () => {},
    });
    renderApp("/");
    const shown = await blocking();
    expect(within(shown).getByTestId("required-update-manual")).toHaveTextContent(
      "installed from its .deb package",
    );
    expect(shown).toHaveTextContent(
      "The new .deb package must be installed before 8th Rank can be used again. Download it from the page of version 0.7.1, install it, then open 8th Rank again.",
    );
    expect(
      within(shown)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Quit", "Open the download page"]);
    await userEvent.click(within(shown).getByRole("button", { name: "Open the download page" }));
    expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.7.1"]);
    // Still blocked: the package is installed outside 8th Rank.
    expect(await blocking()).toBeInTheDocument();
    await userEvent.click(within(shown).getByRole("button", { name: "Quit" }));
    expect(counts.quits).toBe(1);
    expect(counts.installs).toBe(0);
  });

  it("not confirmed genuine (a bad signature, offline): the app stays usable, with the critical dialog and Later", async () => {
    backend();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    updates({
      check: found,
      prepare: async () => {
        throw { kind: "update", message: "update error: signature verification failed" };
      },
    });
    renderApp("/");
    const shown = await screen.findByRole("dialog", { name: "8th Rank 0.7.1 is available" });
    expect(within(shown).getByTestId("update-dialog-critical")).toHaveTextContent("Important update");
    await userEvent.click(within(shown).getByRole("button", { name: "Later" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeInTheDocument();
  });

  it("confirmed during a game against the computer, it waits for the game to end, then blocks", async () => {
    backend();
    const answer = gate<UpdateCheck>();
    updates({ check: () => answer.promise, prepare: confirmed });
    renderApp("/");
    await screen.findByTestId("board");
    playTheComputer();
    answer.open({ kind: "available", ...REQUIRED });
    // Confirmed: the status bar says so, but the game goes on undisturbed.
    expect(await screen.findByTestId("update-notice")).toHaveTextContent("Version 0.7.1 is required");
    await waitFor(() => expect(useUpdateStore.getState().required.kind).toBe("ready"));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByTestId("board")).toBeInTheDocument();
    act(() => useGameStore.getState().resign());
    expect(await blocking()).toBeInTheDocument();
    expect(screen.queryByTestId("board")).toBeNull();
  });

  it("a build from source is never blocked", async () => {
    backend();
    const counts = updates({
      check: async () => ({
        kind: "available",
        ...REQUIRED,
        install: { kind: "other", canInstall: false, reason: "built from source" },
      }),
    });
    renderApp("/");
    expect(await screen.findByRole("dialog", { name: "8th Rank 0.7.1 is available" })).toBeInTheDocument();
    expect(counts.prepares).toBe(0);
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();
  });

  it("Settings → Updates says it is required while the app waits", async () => {
    backend();
    const answer = gate<PreparedUpdate>();
    updates({ check: found, prepare: () => answer.promise });
    renderApp("/settings#updates");
    expect(await screen.findByTestId("update-required-note")).toHaveTextContent(
      "This update is required: 8th Rank fixes a problem with it, and cannot be used without it.",
    );
    answer.open({ version: "0.7.1", confirmed: "downloaded" });
    expect(await blocking()).toBeInTheDocument();
  });

  it("confirmed after a check by hand that could not reach GitHub, it can still be installed, once", async () => {
    backend();
    const download = gate();
    let checks = 0;
    const counts = updates({
      check: async () => (++checks === 1 ? found() : { kind: "unreachable", reason: "offline" }),
      prepare: async () => {
        await download.promise;
        return confirmed();
      },
      install: installed,
    });
    renderApp("/settings#updates");
    await screen.findByTestId("update-available");
    await userEvent.click(screen.getByRole("button", { name: "Check for updates" }));
    await waitFor(() => expect(useUpdateStore.getState().status.kind).toBe("unreachable"));
    download.open();
    const now = within(await blocking()).getByRole("button", { name: "Update now" });
    await userEvent.click(now);
    await userEvent.click(now);
    expect(await within(await blocking()).findByText("Version 0.3.1 is installed")).toBeInTheDocument();
    expect(counts.installs).toBe(1);
  });
});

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
    expect(screen.getByTestId("blindfold-move")).toHaveTextContent("White e4");
    expect(screen.getByTestId("blindfold-mover")).toHaveTextContent("You played");
    expect(box).toHaveValue("");
    computerPlays("g8f6");
    await waitFor(() => expect(said()).toHaveTextContent(/^knight f6$/));
    expect(screen.getByText("Black Nf6")).toBeVisible();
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
/** The name question at first start not answered yet (the test baseline says it was: test/appCommands.ts). */
const NAME_NOT_ASKED = { key: "player.nameAsked", valueJson: "false" };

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

describe("voice setup (Settings → Voice)", () => {
  it("downloads once, checks the room and three spoken moves, plays the voice, and remembers it", async () => {
    const mic = fakeMicrophone([], false);
    backend({ settingsGetAll: () => [VOICE_OFFERED] });
    renderApp("/settings#voice");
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

  it("the offer closes also when the answer cannot be saved (a full disk)", async () => {
    fakeMicrophone([], false);
    backend({
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    renderApp("/");
    const offer = within(await screen.findByTestId("voice-offer"));
    await userEvent.click(offer.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByTestId("voice-offer")).toBeNull());
    await new Promise((later) => setTimeout(later, 50)); // It would be back by now.
    expect(screen.queryByTestId("voice-offer")).toBeNull();
  });

  it("at first start your name is asked first, then the voice download; Save keeps it, cleaned, and tells Rust", async () => {
    fakeMicrophone([], false);
    const calls = backend({ settingsGetAll: () => [NAME_NOT_ASKED], onlineMyName: () => null });
    renderApp("/");
    const ask = within(await screen.findByTestId("name-ask"));
    // Never both at once: the voice offer waits for the name.
    expect(screen.queryByTestId("voice-offer")).toBeNull();
    expect(ask.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.type(ask.getByRole("textbox", { name: /What should your friends see/ }), "  Asha   Rao ");
    await userEvent.click(ask.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByTestId("name-ask")).toBeNull());
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "player.name", valueJson: '"Asha Rao"' },
    });
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "player.nameAsked", valueJson: "true" },
    });
    expect(calls.calls).toContainEqual({ command: "onlineMyName", args: { name: "Asha Rao" } });
    // Then the voice download, as before.
    expect(await screen.findByTestId("voice-offer")).toBeInTheDocument();
  });

  it("Skip keeps no name and is remembered: Rust is told nothing; an app asked before is never asked again", async () => {
    fakeMicrophone([], true);
    const calls = backend({ settingsGetAll: () => [NAME_NOT_ASKED] });
    const first = renderApp("/");
    const ask = within(await screen.findByTestId("name-ask"));
    await userEvent.click(ask.getByRole("button", { name: "Skip" }));
    await waitFor(() => expect(screen.queryByTestId("name-ask")).toBeNull());
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "player.nameAsked", valueJson: "true" },
    });
    expect(
      calls.calls.some(
        (c) =>
          c.command === "onlineMyName" ||
          (c.command === "settingsSet" && (c.args as { key: string }).key === "player.name"),
      ),
    ).toBe(false);
    expect(useSettingsStore.getState().settings.playerName).toBe("");
    first.unmount();
    // Asked before (this test file's settings say so unless a test says otherwise).
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    expect(screen.queryByTestId("name-ask")).toBeNull();
  });

  it("Settings → Your name: kept cleaned when the field is left or Enter is pressed, and Rust is told; emptied: no name", async () => {
    fakeMicrophone([], true);
    const calls = backend({ onlineMyName: () => null });
    renderApp("/settings");
    const field = await screen.findByRole("textbox", { name: "Your name" });
    await userEvent.type(field, "  Ravi  ");
    fireEvent.blur(field);
    await waitFor(() =>
      expect(calls.calls).toContainEqual({ command: "onlineMyName", args: { name: "Ravi" } }),
    );
    expect(field).toHaveValue("Ravi");
    await userEvent.clear(field);
    await userEvent.type(field, "{Enter}");
    await waitFor(() =>
      expect(calls.calls).toContainEqual({ command: "onlineMyName", args: { name: null } }),
    );
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "player.name", valueJson: '""' },
    });
    // At most 20 characters can be typed.
    await userEvent.type(field, "abcdefghijklmnopqrstuvwxyz");
    expect(field).toHaveValue("abcdefghijklmnopqrst");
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
    await userEvent.click(await screen.findByRole("tab", { name: "Voice" }));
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
    renderApp("/settings#voice");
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

  it("a closed result comes back with Play: only it leads to the review of that game", async () => {
    backend();
    const { router } = renderApp("/");
    await screen.findByTestId("board");
    // The second game's result shows too, though the first one's was closed.
    for (const _game of [1, 2]) {
      act(() => useGameStore.getState().startGame({ color: "white", level: 3 }));
      act(() => void useGameStore.getState().tryMove("e2", "e4"));
      await userEvent.click(await screen.findByRole("button", { name: "Resign" }));
      const card = within(await screen.findByRole("alertdialog"));
      await userEvent.click(card.getByRole("button", { name: "Close" }));
      expect(screen.queryByRole("alertdialog")).toBeNull();
    }
    await act(async () => router.navigate({ to: "/games" }));
    await waitFor(() => expect(screen.queryByTestId("board")).toBeNull());
    await act(async () => router.navigate({ to: "/" }));
    expect(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Review this game" }),
    ).toBeVisible();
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

  it("an unfinished game against Maia goes on with Maia, whose turn it was", async () => {
    const { calls } = backend({
      gamesLatestUnfinished: () => ({
        id: "01938a6b-0000-7000-8000-0000000000bb",
        status: "in_progress",
        mode: "vs_engine",
        white: "You",
        black: "Maia 1400",
        engineSetupJson: '{"engine":"Maia-3 5M","maia":1400,"playerColor":"white"}',
        startFen: null,
        pgn: "1. d4 d5 2. c4 *",
        result: "*",
        termination: null,
        plyCount: 3,
        createdAt: 1,
        updatedAt: 2,
      }),
      maiaAnswer: ({ moves }) => ({
        moves: moves.map((m) => (m === "e7e6" ? 1 : 0)),
        win: 0,
        draw: 0,
        loss: 1,
      }),
    });
    renderApp("/");
    expect(await screen.findByText("e6", {}, { timeout: 5_000 })).toBeInTheDocument();
    expect(screen.getByTestId("players")).toHaveTextContent("Maia 1400");
    const asked = calls.filter((c) => c.command === "maiaAnswer");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.args).toMatchObject({ rating: 1400, fens: { length: 4 } }); // the whole game so far
    await waitFor(() => {
      const saved = calls.filter((c) => c.command === "gamesSave").at(-1)?.args as {
        input: { engineSetupJson: string; plyCount: number };
      };
      expect(saved.input.plyCount).toBe(4);
      expect(JSON.parse(saved.input.engineSetupJson)).toMatchObject({ maia: 1400 });
    });
  });
});

describe("two people on this computer", () => {
  /** The players' clock bars, top to bottom, as shown: "Black 1:00". */
  const clocks = () =>
    ["board-above", "board-below"].map((id) => screen.queryByTestId(id)?.textContent ?? null);

  it("the free board offers a friend game next to the computer; the dialog's choices are remembered", async () => {
    const calls = backend();
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().loaded).toBe(true));
    expect(screen.getByRole("button", { name: "Play the computer" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Play a friend here" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Play a friend here" }));
    // The common time controls, one of your own, or none; 10+0 the first time.
    const tiles = dialog.getAllByRole("radio");
    expect(tiles.map((t) => t.textContent)).toEqual([
      "3+2Blitz",
      "5+0Blitz",
      "5+3Blitz",
      "10+0Rapid",
      "10+5Rapid",
      "15+10Rapid",
      "30+0Classical",
      "CustomYour own",
      "No clockTake your time",
    ]);
    expect(dialog.getByRole("radio", { name: /^10\+0/ })).toHaveAttribute("aria-checked", "true");
    expect(dialog.getByRole("switch", { name: /^Turn the board for each player/ })).not.toBeChecked();
    expect(dialog.queryByRole("textbox", { name: "Minutes" })).toBeNull();

    // A time control of their own: 7 minutes and 2 seconds a move, the board turning.
    await userEvent.click(dialog.getByRole("radio", { name: /^Custom/ }));
    const minutes = dialog.getByRole("textbox", { name: "Minutes" });
    await userEvent.clear(minutes);
    expect(dialog.getByRole("button", { name: "Start game" })).toBeDisabled(); // no minutes yet
    await userEvent.type(minutes, "7");
    const seconds = dialog.getByRole("textbox", { name: "Seconds per move" });
    await userEvent.clear(seconds);
    await userEvent.type(seconds, "2");
    await userEvent.click(dialog.getByRole("switch", { name: /^Turn the board for each player/ }));
    await userEvent.click(dialog.getByRole("button", { name: "Start game" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Play a friend here" })).toBeNull());

    expect(useGameStore.getState()).toMatchObject({
      mode: "vs_friend",
      friend: { timeControl: { minutes: 7, increment: 2 }, turnBoard: true },
    });
    expect(screen.getByTestId("players")).toHaveTextContent(/^White\s*vs\s*Black\s*7\+2$/);
    expect(clocks()).toEqual(["Black7:00", "White7:00"]);
    expect(screen.getByTestId("game-status")).toHaveTextContent(
      "White to moveThe clocks start after White's first move.",
    );
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "play.friend.timeControl", valueJson: '{"minutes":7,"increment":2}' },
    });
    expect(calls.calls).toContainEqual({
      command: "settingsSet",
      args: { key: "play.friend.turnBoard", valueJson: "true" },
    });

    // The board turns to the player to move, and the clocks go with their sides.
    act(() => void useGameStore.getState().tryMove("e2", "e4"));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(clocks()).toEqual(["White7:02", expect.stringMatching(/^Black(7:00|6:59)$/)]);

    // Back to the free board; the dialog opens with the same choices.
    await userEvent.click(screen.getByRole("button", { name: "New game" }));
    await userEvent.click(await screen.findByRole("button", { name: "Play a friend here" }));
    const again = within(await screen.findByRole("dialog", { name: "Play a friend here" }));
    expect(again.getByRole("radio", { name: /^Custom/ })).toHaveAttribute("aria-checked", "true");
    expect(again.getByRole("textbox", { name: "Minutes" })).toHaveValue("7");
    expect(again.getByRole("textbox", { name: "Seconds per move" })).toHaveValue("2");
    expect(again.getByRole("switch", { name: /^Turn the board for each player/ })).toBeChecked();
    // No clock: no clock bars.
    await userEvent.click(again.getByRole("radio", { name: /^No clock/ }));
    await userEvent.click(again.getByRole("button", { name: "Start game" }));
    await waitFor(() => expect(useGameStore.getState().mode).toBe("vs_friend"));
    expect(clocks()).toEqual([null, null]);
    expect(screen.getByTestId("players")).toHaveTextContent(/No clock$/);
    await userEvent.click(screen.getByRole("button", { name: "New game" }));
    await userEvent.click(await screen.findByRole("button", { name: "Play a friend here" }));
    await userEvent.click(
      within(await screen.findByRole("dialog", { name: "Play a friend here" })).getByRole("button", {
        name: "Cancel",
      }),
    );
    expect(useGameStore.getState().mode).toBe("two_player");
  });

  it("no help from the engine: no eval bar, hints, take-backs, view settings, safety view or blindfold", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    act(() =>
      useGameStore
        .getState()
        .startFriendGame({ timeControl: { minutes: 5, increment: 3 }, turnBoard: false }),
    );
    act(() => void useGameStore.getState().tryMove("e2", "e4"));
    expect(await screen.findByText("e4")).toBeInTheDocument();
    expect(screen.queryByTestId("eval-bar")).toBeNull();
    for (const name of ["Hint", "Take back", "View settings", "Blindfold", "Play the computer"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(screen.queryByRole("switch", { name: /safety/i })).toBeNull();
    const footer = within(screen.getByTestId("board-footer"));
    expect(footer.getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual([
      "First move",
      "Back",
      "Forward",
      "Last move",
      "Flip board",
    ]);
    expect(screen.getByRole("button", { name: "Offer draw" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Resign" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "New game" })).toBeEnabled();
    // No engine runs for this game.
    expect(useAnalysisStore.getState().status).toBe("off");
  });

  it("the clock of the side to move runs, shows tenths under ten seconds, and the flag ends the game", async () => {
    backend();
    const played: string[] = [];
    setAudioBackend({ play: async (sound) => void played.push(sound.kind) });
    renderApp("/");
    await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().loaded).toBe(true));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    act(() =>
      useGameStore
        .getState()
        .startFriendGame({ timeControl: { minutes: 1, increment: 0 }, turnBoard: false }),
    );
    const white = () => screen.getByTestId("clock-white");
    const black = () => screen.getByTestId("clock-black");
    expect(white()).toHaveAttribute("data-to-move");
    expect(white()).not.toHaveAttribute("data-running"); // not before White's first move
    expect(clocks()).toEqual(["Black1:00", "White1:00"]);

    act(() => void useGameStore.getState().tryMove("e2", "e4"));
    expect(black()).toHaveAttribute("data-running");
    expect(black()).toHaveAttribute("data-to-move");
    expect(white()).not.toHaveAttribute("data-to-move");
    await act(() => vi.advanceTimersByTimeAsync(50_500));
    expect(within(black()).getByRole("timer", { name: "Black's clock" })).toHaveTextContent(/^0:09\.[45]$/);
    expect(black()).toHaveAttribute("data-low");
    expect(within(white()).getByRole("timer", { name: "White's clock" })).toHaveTextContent("1:00");

    await act(() => vi.advanceTimersByTimeAsync(10_000));
    const card = within(await screen.findByRole("alertdialog"));
    expect(card.getByRole("heading")).toHaveTextContent("White wins");
    expect(card.getByText("Black ran out of time · 1-0")).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Play again" })).toBeInTheDocument();
    expect(card.getByRole("button", { name: "Analyse" })).toBeInTheDocument();
    expect(card.queryByRole("button", { name: "Review this game" })).toBeNull();
    expect(screen.getByTestId("game-status")).toHaveTextContent("Black ran out of time — White wins (1-0)");
    expect(black()).toHaveTextContent("0:00.0");
    expect(black()).toHaveAttribute("data-out");
    expect(black()).not.toHaveAttribute("data-running");
    await waitFor(() => expect(played).toEqual(["move", "gameOver"]));

    // Play again: the same clock, a fresh game.
    await userEvent.click(card.getByRole("button", { name: "Play again" }));
    expect(useGameStore.getState().game.moves).toEqual([]);
    expect(clocks()).toEqual(["Black1:00", "White1:00"]);
  });

  it("resigning asks who resigns; a draw offer is accepted or declined on the same screen", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    act(() =>
      useGameStore
        .getState()
        .startFriendGame({ timeControl: { minutes: 5, increment: 3 }, turnBoard: false }),
    );
    // Nothing to resign or offer before the first move.
    expect(screen.getByRole("button", { name: "Resign" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
    act(() => void useGameStore.getState().tryMove("e2", "e4"));

    // Black offers a draw; White declines it.
    await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
    const offer = within(screen.getByTestId("draw-offer"));
    expect(offer.getByText("Black offers a draw.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Offer draw" })).toBeDisabled();
    await userEvent.click(offer.getByRole("button", { name: "Decline" }));
    expect(screen.queryByTestId("draw-offer")).toBeNull();
    expect(screen.getByTestId("game-status")).toHaveTextContent("Black to move");

    // Again; this time it is accepted.
    await userEvent.click(screen.getByRole("button", { name: "Offer draw" }));
    await userEvent.click(
      within(screen.getByTestId("draw-offer")).getByRole("button", { name: "Accept draw" }),
    );
    let card = within(await screen.findByRole("alertdialog"));
    expect(card.getByRole("heading")).toHaveTextContent("Draw");
    expect(card.getByText("Draw agreed · ½-½")).toBeInTheDocument();

    // A new game: White resigns while it is Black's move.
    await userEvent.click(card.getByRole("button", { name: "Play again" }));
    act(() => void useGameStore.getState().tryMove("d2", "d4"));
    await userEvent.click(screen.getByRole("button", { name: "Resign" }));
    expect(await screen.findByText("Who resigns?")).toBeInTheDocument();
    // (Mantine's menus never finish opening in jsdom: their content counts as hidden here.)
    await userEvent.click(await screen.findByRole("menuitem", { name: "White resigns", hidden: true }));
    card = within(await screen.findByRole("alertdialog"));
    expect(card.getByRole("heading")).toHaveTextContent("Black wins");
    expect(card.getByText("White resigned · 0-1")).toBeInTheDocument();
    expect(useGameStore.getState().clock?.running).toBeNull();
  });

  it("is saved like any game and opens again with its clock", async () => {
    const saved: GameInput[] = [];
    backend({
      gamesSave: ({ input }) => {
        saved.push(input);
        return "01938a6b-0000-7000-8000-0000000000cc";
      },
    });
    renderApp("/");
    await screen.findByTestId("board");
    act(() =>
      useGameStore
        .getState()
        .startFriendGame({ timeControl: { minutes: 3, increment: 2 }, turnBoard: false }),
    );
    act(() => void useGameStore.getState().tryMove("e2", "e4"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({ mode: "two_player", white: "White", black: "Black", plyCount: 1 });
    expect(saved[0]?.pgn).toContain('[TimeControl "180+2"]');
    expect(saved[0]?.pgn).toContain("1. e4 { [%clk 0:03:02] } *");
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
    // There are moves on the board: it asks first (#168).
    const question = await screen.findByRole("dialog", { name: "Start a new board?" });
    expect(moveText()).toBe("1.e4e5");
    await userEvent.click(within(question).getByRole("button", { name: "New board" }));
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

  it("is in the menu with its sections under it, each a page of its own; no tabs on the page", async () => {
    resetLearnStore(); // a first visit
    backend();
    const { router } = renderApp("/");
    await screen.findByTestId("board");
    const main = screen.getByRole("navigation", { name: "Main" });
    const learnLink = within(main).getByRole("link", { name: "Learn" });
    // Elsewhere the sections are folded away under Learn, out of reach of the keyboard.
    expect(learnLink).toHaveAttribute("aria-expanded", "false");
    expect(within(main).queryByRole("link", { name: "Basics" })).toBeNull();

    await userEvent.click(learnLink);
    expect(await screen.findByRole("list", { name: "Basics lessons" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/learn/basics");
    expect(learnLink).toHaveAttribute("aria-expanded", "true");
    const sections = () => within(screen.getByRole("navigation", { name: "Main" }));
    const sectionLinks = [
      "Basics",
      "Tactics and mates",
      "Board vision",
      "Openings",
      "Endgames",
      "Theoretical draws",
      "Championships",
    ];
    // They unfold in the next frames.
    for (const name of sectionLinks)
      expect(await sections().findByRole("link", { name })).toBeInTheDocument();
    // Learn names the part it shows and hides: the sections, in this order.
    const controlled = document.getElementById(learnLink.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(
      within(controlled)
        .getAllByRole("link")
        .map((a) => a.textContent),
    ).toEqual(sectionLinks);
    /** The links marked as the page shown: exactly the section's own. */
    const current = () =>
      within(main)
        .getAllByRole("link")
        .filter((a) => a.getAttribute("aria-current") === "page")
        .map((a) => a.textContent);
    expect(current()).toEqual(["Basics"]);
    expect(screen.queryAllByRole("tab")).toEqual([]);

    await userEvent.click(sections().getByRole("link", { name: "Openings" }));
    const families = await screen.findByRole("list", { name: "Opening families" });
    expect(within(families).getByRole("button", { name: "Sicilian Defense" })).toHaveTextContent("400");
    expect(router.state.location.pathname).toBe("/learn/openings");
    expect(current()).toEqual(["Openings"]);
    await userEvent.click(sections().getByRole("link", { name: "Endgames" }));
    const endgames = await screen.findByRole("list", { name: "Endgame positions" });
    expect(within(endgames).getAllByRole("button")).toHaveLength(14);
    await userEvent.click(sections().getByRole("link", { name: "Championships" }));
    const matches = await screen.findByRole("list", { name: "World Championship matches" });
    expect(within(matches).getAllByRole("button")).toHaveLength(55);
    expect(within(matches).getByRole("button", { name: "1886 · Steinitz – Zukertort" })).toBeInTheDocument();
    expect(within(matches).getByRole("button", { name: "2026 · Sindarov – Gukesh" })).toBeInTheDocument();
    expect(current()).toEqual(["Championships"]);

    // Away and back: Learn opens the section left last.
    await userEvent.click(within(main).getByRole("link", { name: "Play" }));
    await screen.findByTestId("board");
    await waitFor(() => expect(within(main).queryByRole("link", { name: "Basics" })).toBeNull());
    expect(learnLink).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(within(main).getByRole("link", { name: "Learn" }));
    expect(await screen.findByRole("list", { name: "World Championship matches" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/learn/championships");
    await waitFor(() => expect(current()).toEqual(["Championships"])); // once unfolded
  });

  it("the address /learn opens Basics", async () => {
    backend();
    const { router } = renderApp("/learn");
    expect(await screen.findByRole("list", { name: "Basics lessons" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/learn/basics");
  });

  it("the menu works from the keyboard: Learn, then each section, by Tab and Enter", async () => {
    backend();
    const { router } = renderApp("/learn/vision");
    await screen.findByRole("list", { name: "Board vision drills" });
    const main = screen.getByRole("navigation", { name: "Main" });
    within(main).getByRole("link", { name: "Learn" }).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(main).getByRole("link", { name: "Basics" }));
    await userEvent.tab();
    expect(document.activeElement).toBe(within(main).getByRole("link", { name: "Tactics and mates" }));
    await userEvent.tab();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(main).getByRole("link", { name: "Openings" }));
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByRole("list", { name: "Opening families" })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/learn/openings");
  });

  it("each section keeps its place when another section is opened and this one again", async () => {
    backend();
    renderApp("/learn/openings");
    await userEvent.type(await screen.findByLabelText("Search openings"), "C60");
    await userEvent.click(await screen.findByRole("button", { name: "C60 Ruy Lopez" }));
    expect(await screen.findByTestId("opening-name")).toHaveTextContent("C60 Ruy Lopez");
    const main = screen.getByRole("navigation", { name: "Main" });
    await userEvent.click(within(main).getByRole("link", { name: "Board vision" }));
    await userEvent.click(await screen.findByRole("button", { name: "Diagonals" }));
    expect(await screen.findByTestId("vision-drill")).toHaveTextContent("Diagonals");
    await userEvent.click(within(main).getByRole("link", { name: "Openings" }));
    expect(await screen.findByTestId("opening-name")).toHaveTextContent("C60 Ruy Lopez");
    await userEvent.click(within(main).getByRole("link", { name: "Board vision" }));
    expect(await screen.findByTestId("vision-drill")).toHaveTextContent("Diagonals");
  });

  it("finds an opening by family or search and shows its moves, step by step", async () => {
    backend();
    renderApp("/learn/openings");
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

    await userEvent.click(screen.getByRole("button", { name: "Analyse" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("region", { name: "Moves" }).textContent).toBe("1.e4e52.Nf3Nc63.Bb5"),
    );
    expect(useAnalysisBoard.getState().current).toBe("e2e4 e7e5 g1f3");
  });

  it("practises an opening: a move that is not the book move is refused, the book answers, the line completes", async () => {
    backend();
    renderApp("/learn/openings");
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
    renderApp("/learn/openings");
    await userEvent.type(await screen.findByLabelText("Search openings"), "C60");
    await userEvent.click(await screen.findByRole("button", { name: "C60 Ruy Lopez" }));
    await userEvent.click(await screen.findByRole("button", { name: "Practise as Black" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await waitFor(() => expect(moveText()).toBe("1.e4…"));
  });

  it("plays an endgame position against the computer, and judges it by the rules", async () => {
    backend();
    setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
    renderApp("/learn/endgames");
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

  it("an endgame played out opens on the analysis board: from its position, at the last move, your side", async () => {
    backend();
    setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
    renderApp("/learn/endgames");
    await userEvent.click(await screen.findByRole("button", { name: "Queen checkmate" }));
    const fen = "k7/8/1K6/8/8/8/7Q/8 w - - 0 1";
    act(() =>
      useLearnStore.setState({
        endgame: startSession({
          id: "queen-mate",
          name: "Queen checkmate",
          fen,
          learner: "white",
          goal: { kind: "mate" },
          source: "test",
        }),
      }),
    );
    act(() => void learn().endgameMove("h2", "h8")); // Qh8#
    expect(await screen.findByTestId("endgame-status")).toHaveTextContent("Goal reached");
    await userEvent.click(screen.getByRole("button", { name: "Analyse" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    const board = useAnalysisBoard.getState();
    expect(node(board.tree, ROOT).fen).toBe(fen);
    expect(movesTo(board.tree, board.current)).toEqual(["h2h8"]);
    expect(board.orientation).toBe("white");
  });

  it("the computer starts when the learner defends with the side not to move", async () => {
    backend();
    setTransportFactory(() => new FakeEngineTransport({ name: "Stockfish 19", thinkMs: 1 }));
    renderApp("/learn/endgames");
    await userEvent.click(await screen.findByRole("button", { name: "Queen vs c-pawn (draw)" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(screen.getByTestId("endgame-moves")).toHaveTextContent("0 / 20");
    await waitFor(() => expect(learn().endgame?.game.moves).toHaveLength(1)); // White's first move
  });

  it("opens a World Championship game, steps through it and opens it in Analysis", async () => {
    backend();
    renderApp("/learn/championships");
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

    await userEvent.click(screen.getByRole("button", { name: "Analyse" }));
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
  const puzzleBackend = (more: Parameters<typeof backend>[0] = {}) =>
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
      ...more,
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

  it("starts with the level, phase and theme chosen last; with no puzzle for them, with any of the level", async () => {
    // What the person chose last time: this set has no Hard puzzle of an endgame fork (any more).
    const calls = puzzleBackend({
      settingsGetAll: () => [
        { key: "puzzles.choice", valueJson: '{"level":"hard","phase":"endgame","theme":"fork"}' },
      ],
      puzzlesNext: ({ filter }) => (filter.themes.length ? null : puzzle),
    });
    renderApp("/puzzles");
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-stats")).toHaveTextContent("Solved 3 of 60,000 hard puzzles"),
    );
    expect(await screen.findByTestId("puzzle-feedback")).toHaveTextContent("Your turn");
    const asked = () =>
      calls.calls
        .filter((c) => c.command === "puzzlesNext")
        .map((c) => (c.args as { filter: { minRating: number; themes: string[] } }).filter);
    expect(asked().slice(-2)).toMatchObject([
      { minRating: 1800, themes: ["endgame", "fork"] },
      { minRating: 1800, themes: [] },
    ]);
  });

  it("showing the solution records a miss, and a finished puzzle can come back later", async () => {
    const calls = puzzleBackend();
    renderApp("/puzzles");
    await screen.findByTestId("puzzle-feedback");
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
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

  it("the hint shows the piece, then the move; the solution shown starts at the move to find and is stepped through", async () => {
    puzzleBackend();
    renderApp("/puzzles");
    await screen.findByTestId("puzzle-feedback");
    // Lichess 00008 after 24…Bxg3: 25.Rxe7 is the move to find.
    await userEvent.click(screen.getByRole("button", { name: "Hint" }));
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: move your rook");
    await userEvent.click(screen.getByRole("button", { name: "Show where" }));
    expect(screen.getByTestId("puzzle-hint")).toHaveTextContent("Hint: Rxe7");
    expect(screen.getByRole("button", { name: "Show where" })).toBeDisabled();
    // Not while it is being solved: the list would give the solution away.
    expect(screen.queryByRole("list", { name: "Moves" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent("Here is the solution.");
    expect(screen.queryByTestId("puzzle-hint")).toBeNull();
    const moves = within(screen.getByRole("list", { name: "Moves" }));
    const current = () =>
      moves.getAllByRole("button").find((b) => b.hasAttribute("data-current"))?.textContent;
    expect(moves.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Bxg3",
      "Rxe7",
      "Qb1+",
      "Nc1",
      "Qxc1+",
      "Qxc1",
    ]);
    expect(current()).toBe("Bxg3");
    await userEvent.click(screen.getByRole("button", { name: "Forward" }));
    expect(current()).toBe("Rxe7");
    await userEvent.keyboard("{ArrowRight}");
    expect(current()).toBe("Qb1+");
    await userEvent.keyboard("{ArrowLeft}");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(current()).toBe("Bxg3");
    await userEvent.click(moves.getByRole("button", { name: "Nc1" }));
    expect(current()).toBe("Nc1");
    await userEvent.keyboard("{End}");
    expect(current()).toBe("Qxc1");
    // The next puzzle starts without the list.
    await userEvent.click(screen.getByRole("button", { name: "Next puzzle" }));
    await waitFor(() =>
      expect(screen.getByTestId("puzzle-feedback")).toHaveTextContent(
        "Your turn: find the best move for White.",
      ),
    );
    expect(screen.queryByRole("list", { name: "Moves" })).toBeNull();
  });

  it("a finished puzzle opens on the analysis board with its whole solution, from your side", async () => {
    puzzleBackend();
    renderApp("/puzzles");
    await screen.findByTestId("puzzle-feedback");
    // Not while it is being solved: the engine would give it away.
    expect(screen.queryByRole("button", { name: "Analyse" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Solution" }));
    await userEvent.click(screen.getByRole("button", { name: "Analyse" }));
    expect(await screen.findByRole("heading", { name: "Analysis" })).toBeInTheDocument();
    const board = useAnalysisBoard.getState();
    expect(node(board.tree, ROOT).fen).toBe(puzzle.fen);
    // Lichess 00008: 24...Bxg3, then the solution 25.Rxe7 Qb1+ 26.Nc1 Qxc1+ 27.Qxc1.
    expect(movesTo(board.tree, board.current)).toEqual(puzzle.moves);
    expect(board.orientation).toBe("white"); // Black moved first: you are White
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

describe("board vision (Learn)", () => {
  const vision = () => useVisionStore.getState();
  const current = () => {
    const s = vision().session;
    if (!s) throw new Error("no session");
    return s;
  };
  const marks = (kind: string) =>
    [...document.querySelectorAll(`[data-testid="board"] [data-mark="${kind}"]`)].map((m) =>
      m.getAttribute("data-square"),
    );
  const feedback = () => screen.getByTestId("vision-feedback");

  /** The backend with Board vision sessions kept in memory, as the database would. */
  function visionBackend(overrides: Partial<MockCommandHandlers> = {}) {
    const sessions: { summary: VisionSessionSummary_Serialize; answers: VisionAnswer[] }[] = [];
    const saved: VisionSessionInput_Deserialize[] = [];
    backend({
      visionSaveSession: ({ session }) => {
        saved.push(session);
        const id = `01938a6b-0000-7000-8000-${String(sessions.length + 1).padStart(12, "0")}`;
        const summary: VisionSessionSummary_Serialize = {
          id,
          drill: session.drill,
          variant: session.variant,
          side: session.side,
          coordinates: session.coordinates,
          plannedQuestions: session.plannedQuestions ?? null,
          sprintSeconds: session.sprintSeconds ?? null,
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          completed: session.completed,
          answers: session.answers.length,
          correct: session.answers.filter((a) => a.correct).length,
          medianMs: 1000,
        };
        sessions.push({
          summary,
          answers: session.answers.map((a) => ({
            ...a,
            sessionId: id,
            endedAt: session.endedAt, // each answer keeps its own side
          })),
        });
        return summary;
      },
      visionProgress: ({ drill }) => {
        const mine = sessions.filter((s) => s.summary.drill === drill);
        return { answers: mine.flatMap((s) => s.answers), sessions: mine.map((s) => s.summary).reverse() };
      },
      visionOverview: () => sessions.map((s) => s.summary),
      ...overrides,
    });
    return { saved };
  }

  async function openDrill(title: string) {
    renderApp("/learn/vision");
    await userEvent.click(await screen.findByRole("button", { name: title }));
    expect(await screen.findByTestId("vision-drill")).toHaveTextContent(title);
  }

  async function choose(group: string, label: string) {
    await userEvent.click(within(screen.getByRole("radiogroup", { name: group })).getByLabelText(label));
  }

  /** Answers the question on screen rightly (or with `given`) and goes on. */
  function play(given?: string) {
    const q = current().question;
    act(() => vision().answer(given ?? (q.kind === "reach" ? q.squares : answerOf(q))));
    act(() => vision().next());
  }

  it("is the third Learn section: nine drills, each with its settings and progress", async () => {
    visionBackend();
    renderApp("/learn/vision");
    const main = await screen.findByRole("navigation", { name: "Main" });
    expect(await within(main).findByRole("link", { name: "Board vision" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    const list = await screen.findByRole("list", { name: "Board vision drills" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual([
      "Find the square",
      "Name the square",
      "Light or dark",
      "Piece moves",
      "Diagonals",
      "Piece distance",
      "Checks and captures",
      "Remember a position",
      "Moves in your head",
    ]);
    await userEvent.click(within(list).getByRole("button", { name: "Piece moves" }));
    expect(screen.getByTestId("vision-how")).toHaveTextContent("play it on the board");
    for (const group of ["Mode", "Piece", "Board seen from", "Coordinates", "Length", "Show progress"]) {
      expect(screen.getByRole("radiogroup", { name: group })).toBeInTheDocument();
    }
    // Random side by default; untimed ten questions; coordinates on the edges.
    expect(
      within(screen.getByRole("radiogroup", { name: "Board seen from" })).getByLabelText("Random"),
    ).toBeChecked();
    expect(
      within(screen.getByRole("radiogroup", { name: "Length" })).getByLabelText("10 questions"),
    ).toBeChecked();
    // No answers from this side yet: one line instead of the heat map's switch and legend.
    expect(screen.getByTestId("vision-summary")).toHaveTextContent(
      "Do a session from this side to see your progress here.",
    );
    expect(screen.queryByRole("radiogroup", { name: "Heat map on the board" })).toBeNull();
    expect(screen.queryByTestId("heat-legend")).toBeNull();
    await choose("Mode", "Every square it reaches");
    expect(screen.getByTestId("vision-how")).toHaveTextContent("Click every square the piece can move to");
    await userEvent.click(screen.getByRole("button", { name: "Back to the drills" }));
    expect(await screen.findByRole("list", { name: "Board vision drills" })).toBeInTheDocument();
  });

  it("find the square: a right click goes on by itself; a miss shows the square, says where the click was and waits", async () => {
    visionBackend();
    await openDrill("Find the square");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    const first = current().question;
    if (first.kind !== "find") throw new Error("not a find question");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(first.square);
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 10");

    act(() => vision().answer(first.square));
    expect(feedback()).toHaveAttribute("data-correct", "true");
    expect(feedback()).toHaveTextContent("Right");
    await waitFor(() => expect(marks("right")).toEqual([first.square]));
    await waitFor(() => expect(current().status).toBe("asking"), { timeout: 2000 }); // on by itself
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("2 / 10");

    const second = current().question;
    if (second.kind !== "find") throw new Error("not a find question");
    const turned = rotate180(second.square);
    act(() => vision().answer(turned));
    expect(feedback()).toHaveAttribute("data-correct", "false");
    expect(feedback()).toHaveTextContent(`Wrong`);
    expect(feedback()).toHaveTextContent(`The answer: ${second.square}`);
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(
      `You clicked ${turned}: that is where ${second.square} would be if the board were turned round.`,
    );
    await waitFor(() => expect(marks("wrong")).toEqual([turned]));
    expect(marks("target")).toEqual([second.square]);
    await new Promise((done) => setTimeout(done, 900));
    expect(current().status).toBe("answered"); // a miss waits for the learner
    await userEvent.keyboard("{Enter}");
    expect(current().status).toBe("asking");
    expect(screen.getByTestId("vision-score")).toHaveTextContent("1 of 2 right at the first try");
  });

  it("a session of ten is scored, saved, and shown in the progress with its heat map and in the list", async () => {
    const { saved } = visionBackend();
    await openDrill("Find the square");
    await choose("Board seen from", "Black");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    let missed = "";
    for (let i = 0; i < 10; i++) {
      const q = current().question;
      if (q.kind !== "find") throw new Error("not a find question");
      if (i === 4) {
        missed = q.square;
        play(q.square === "a1" ? "b1" : "a1");
      } else {
        play();
      }
    }
    const results = await screen.findByTestId("vision-results");
    expect(within(results).getByTestId("vision-result-score")).toHaveTextContent("9 / 10");
    expect(within(results).getByTestId("vision-missed")).toHaveTextContent(`Missed: ${missed}.`);
    expect(await screen.findByTestId("vision-saved")).toHaveTextContent("Saved to your progress.");
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      drill: "find-square",
      variant: "",
      side: "black",
      coordinates: "edges",
      plannedQuestions: 10,
      sprintSeconds: null,
      completed: true,
    });
    expect(saved[0]?.answers).toHaveLength(10);
    expect(saved[0]?.answers[4]).toMatchObject({ target: missed, correct: false });
    // The results board: every square asked, right or wrong.
    await waitFor(() => expect(marks("wrong")).toEqual([missed]));
    expect(marks("right")).toHaveLength(9);

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByTestId("vision-summary")).toHaveTextContent(
      "Your last 10 answers as Black: 90% right first time",
    );
    expect(
      within(screen.getByRole("radiogroup", { name: "Show progress" })).getByLabelText("As Black"),
    ).toBeChecked();
    await waitFor(() => expect(marks("heat")).toHaveLength(10));
    const heat = document.querySelector(`[data-mark="heat"][data-square="${missed}"]`);
    expect(heat).toHaveAttribute("data-value", "0");
    expect(heat).toHaveAttribute("data-step", "4"); // the darkest
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(within(screen.getByRole("list", { name: "Last sessions" })).getByText("9/10")).toBeInTheDocument();
    await choose("Heat map on the board", "Speed");
    await waitFor(() =>
      expect(document.querySelector('[data-mark="heat"]')?.getAttribute("data-value")).toMatch(/^\d+\.\d$/),
    );
    expect(screen.getByTestId("heat-legend")).toHaveTextContent("Median time:");
    await choose("Show progress", "As White");
    expect(screen.getByTestId("vision-summary")).toHaveTextContent(
      "Do a session from this side to see your progress here.",
    );
    expect(screen.queryByRole("radiogroup", { name: "Heat map on the board" })).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: "Back to the drills" }));
    const list = await screen.findByRole("list", { name: "Board vision drills" });
    expect(await within(list).findByText("9/10")).toBeInTheDocument();
  });

  it("the next session goes on with the squares not yet asked in the round", async () => {
    visionBackend();
    await openDrill("Find the square");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const asked = new Set<string>();
    for (let i = 0; i < 10; i++) {
      asked.add(current().question.target);
      play();
    }
    await screen.findByTestId("vision-saved");
    // "Again" at once, before the progress has been read back: still no square twice.
    await userEvent.click(screen.getByRole("button", { name: "Again" }));
    for (let i = 0; i < 10; i++) {
      expect(asked.has(current().question.target)).toBe(false);
      asked.add(current().question.target);
      play();
    }
    expect(asked.size).toBe(20);
  });

  it("name the square: three names, by click or number key; a wrong pick is explained", async () => {
    visionBackend();
    await openDrill("Name the square");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const q = current().question;
    if (q.kind !== "name") throw new Error("not a name question");
    await waitFor(() => expect(marks("target")).toEqual([q.square]));
    const buttons = q.choices.map((c) => screen.getByRole("button", { name: new RegExp(`^${c.label}`) }));
    expect(buttons).toHaveLength(3);
    const turned = rotate180(q.square);
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${turned}`) }));
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(
      `You chose ${turned}: that would be this square's name with the board turned round.`,
    );
    expect(screen.getByRole("button", { name: new RegExp(`^${turned}`) })).toHaveAttribute(
      "data-result",
      "wrong",
    );
    expect(screen.getByRole("button", { name: new RegExp(`^${q.square}`) })).toHaveAttribute(
      "data-result",
      "right",
    );
    await userEvent.keyboard("{Enter}");

    const next = current().question;
    if (next.kind !== "name") throw new Error("not a name question");
    const place = next.choices.findIndex((c) => c.value === next.square) + 1;
    await userEvent.keyboard(String(place));
    expect(feedback()).toHaveAttribute("data-correct", "true");
  });

  it("light or dark: answered from memory with L and D; the board shows the square afterwards", async () => {
    visionBackend();
    await openDrill("Light or dark");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const q = current().question;
    if (q.kind !== "color") throw new Error("not a colour question");
    expect(screen.getByTestId("vision-cover")).toHaveTextContent("Answer from memory");
    const right = answerOf(q);
    await userEvent.keyboard(right === "light" ? "l" : "d");
    expect(feedback()).toHaveAttribute("data-correct", "true");
    expect(screen.queryByTestId("vision-cover")).toBeNull();
    await waitFor(() => expect(marks("right")).toEqual([q.square]));

    await waitFor(() => expect(current().status).toBe("asking"), { timeout: 2000 });
    const next = current().question;
    if (next.kind !== "color") throw new Error("not a colour question");
    await userEvent.keyboard(answerOf(next) === "light" ? "d" : "l");
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(`${next.square} is ${answerOf(next)}:`);
  });

  it("piece moves: the move named in words and notation is played; a wrong square sends the piece back", async () => {
    visionBackend();
    await openDrill("Piece moves");
    await choose("Piece", "Knight");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const q = current().question;
    if (q.kind !== "move") throw new Error("not a move question");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(`N${q.to}`);
    expect(screen.getByTestId("vision-words")).toHaveTextContent(`Knight to ${q.to}: play it on the board.`);
    expect(screen.getByTestId("board").querySelectorAll("piece.knight.white")).toHaveLength(1);
    act(() => vision().answer(q.to));
    expect(feedback()).toHaveAttribute("data-correct", "true");

    await waitFor(() => expect(current().status).toBe("asking"), { timeout: 2000 });
    const next = current().question;
    if (next.kind !== "move") throw new Error("not a move question");
    const wrong = next.to === "h8" ? "h7" : "h8";
    act(() => vision().answer(wrong));
    expect(feedback()).toHaveTextContent(`The answer: ${next.to}`);
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(`You moved to ${wrong},`);
    await waitFor(() =>
      expect(screen.getByTestId("board").querySelectorAll(".cg-shapes line")).toHaveLength(1),
    );
  });

  it("every square it reaches: squares are clicked on and off, and Check counts found, missed and extra ones", async () => {
    const { saved } = visionBackend();
    await openDrill("Piece moves");
    await choose("Mode", "Every square it reaches");
    await choose("Piece", "Knight");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const q = current().question;
    if (q.kind !== "reach") throw new Error("not a reach question");
    const [left, ...found] = q.squares;
    const extra = q.from === "h8" || q.squares.includes("h8") ? "a8" : "h8";
    act(() => {
      for (const sq of found) vision().pick(sq);
      vision().pick(extra);
    });
    await waitFor(() => expect(marks("picked")).toHaveLength(found.length + 1));
    expect(screen.getByRole("button", { name: /^Check/ })).toHaveTextContent(
      `Check (${found.length + 1} squares)`,
    );
    await userEvent.click(screen.getByRole("button", { name: /^Check/ }));
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(
      `You found ${found.length} of ${q.squares.length} squares; missed ${left}; ${extra} is not a knight move from ${q.from}.`,
    );
    await waitFor(() => expect(marks("missed")).toEqual([left]));
    expect(marks("wrong")).toEqual([extra]);
    expect(marks("right")).toHaveLength(found.length);
    await new Promise((done) => setTimeout(done, 900));
    expect(current().status).toBe("answered"); // waits for Next
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(await screen.findByText("Stopped early")).toBeInTheDocument();
    await screen.findByTestId("vision-saved");
    expect(saved[0]).toMatchObject({ drill: "piece-reach", variant: "knight", completed: false });
  });

  it("diagonals: same diagonal or not, which square shares one, and the marked diagonal's name", async () => {
    visionBackend();
    await openDrill("Diagonals");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    let q = current().question;
    if (q.kind !== "same-diagonal") throw new Error("not a same-diagonal question");
    expect(screen.getByTestId("vision-words")).toHaveTextContent(
      `Are ${q.a} and ${q.b} on the same diagonal?`,
    );
    await userEvent.keyboard(answerOf(q) === "yes" ? "y" : "n");
    expect(feedback()).toHaveAttribute("data-correct", "true");
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    await userEvent.click(await screen.findByRole("button", { name: "Done" }));

    await choose("Mode", "Which shares it?");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    q = current().question;
    if (q.kind !== "pick-diagonal") throw new Error("not a pick question");
    const answer = answerOf(q);
    const wrong = q.choices.find((c) => c.value !== answer)?.value as string;
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${wrong}`) }));
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(`You chose ${wrong},`);
    await waitFor(() => expect(marks("right")).toEqual([answer]));
    expect(marks("target")).toEqual([q.anchor]);
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    await userEvent.click(await screen.findByRole("button", { name: "Done" }));

    await choose("Mode", "Name the diagonal");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    q = current().question;
    if (q.kind !== "name-diagonal") throw new Error("not a name-diagonal question");
    await waitFor(() => expect(marks("line")).toHaveLength(q.diagonal.squares.length));
    const right = q.choices.find((c) => c.value === answerOf(q));
    await userEvent.click(screen.getByRole("button", { name: new RegExp(`^${right?.label}`) }));
    expect(feedback()).toHaveAttribute("data-correct", "true");
  });

  it("piece distance: asked in words with the board covered, then the piece, one shortest route and the reason", async () => {
    visionBackend();
    await openDrill("Piece distance");
    await choose("Piece", "Knight");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const q = current().question;
    if (q.kind !== "distance") throw new Error("not a distance question");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(`Knight ${q.from} → ${q.to}`);
    expect(screen.getByTestId("vision-words")).toHaveTextContent(
      `Fewest moves for a knight from ${q.from} to ${q.to}?`,
    );
    // Nothing to count on the board: it is covered, with no piece and no marked square.
    expect(screen.getByTestId("vision-cover")).toHaveTextContent(
      "The board shows the piece and a shortest route once you have answered.",
    );
    expect(screen.getByTestId("board").querySelectorAll("piece:not(.ghost)")).toHaveLength(0);
    expect(marks("target")).toEqual([]);
    const answer = answerOf(q);
    const wrong = q.choices.find((c) => c.value !== answer)?.value as string;
    await userEvent.keyboard(wrong); // the number key picks that number
    expect(feedback()).toHaveTextContent(`The answer: ${answer}`);
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent("a knight changes colour on every move");
    expect(screen.queryByTestId("vision-cover")).toBeNull();
    await waitFor(() => expect(marks("target")).toEqual([q.to]));
    expect(screen.getByTestId("board").querySelectorAll("piece.knight:not(.ghost)")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByTestId("board").querySelectorAll(".cg-shapes line")).toHaveLength(Number(answer)),
    );
    expect(screen.getByRole("button", { name: /^Next/ })).toBeInTheDocument();
  });

  /**
   * Puts OKR9A on screen (a lichess puzzle's start), White to move: White Kf3
   * and Ra1, Black Kc3, Rc6 and pawns a6 and f4. By hand: the checks are Ra3+
   * (3rd rank) and Rc1+ (c-file); the captures Kxf4 (f4 is not defended) and
   * Rxa6; e3 and g3 are guarded by the f4 pawn.
   */
  function showOKR9A() {
    const question = makeQuestion(
      "checks-captures",
      { target: "OKR9A", review: false },
      { rng: new Rng(1), pieces: "all", yesNo: { yes: 0, no: 0 } },
    );
    act(() => useVisionStore.setState({ session: { ...current(), question } }));
  }

  it("checks and captures: every check, then every capture, played on the board; then what was missed, named and drawn", async () => {
    const { saved } = visionBackend();
    await openDrill("Checks and captures");
    expect(screen.getByTestId("vision-how")).toHaveTextContent("Play every move that gives check");
    expect(screen.queryByRole("radiogroup", { name: "Piece" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Mode" })).toBeNull();
    const lengths = within(screen.getByRole("radiogroup", { name: "Length" }));
    expect(lengths.getAllByRole("radio").map((r) => r.getAttribute("value"))).toEqual(["5", "10"]);
    await choose("Board seen from", "White");
    await choose("Length", "5 positions");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(current().question.kind).toBe("checks-captures");
    showOKR9A();
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    expect(screen.getByTestId("board").closest("[data-fen]")).toHaveAttribute(
      "data-fen",
      "8/8/p1r5/8/5p2/2k2K2/8/R7 w - - 0 65",
    );
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 5");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("Every check");
    expect(screen.getByTestId("vision-words")).toHaveTextContent(
      "White to move. Step 1 of 2: play every move that gives check, then Done.",
    );
    expect(screen.getByTestId("hunt-found")).toHaveTextContent("Checks found (0)None yet.");

    act(() => vision().huntTry("a1", "a3"));
    expect(screen.getByTestId("hunt-try")).toHaveTextContent("Ra3+ gives check.");
    expect(screen.getByTestId("hunt-try")).toHaveAttribute("data-verdict", "found");
    expect(screen.getByTestId("hunt-found")).toHaveTextContent("Checks found (1)Ra3+");
    act(() => vision().huntTry("a1", "a2"));
    expect(screen.getByTestId("hunt-try")).toHaveTextContent("Ra2 is not a check.");
    expect(screen.getByTestId("hunt-try")).toHaveAttribute("data-verdict", "wrong");
    await waitFor(() => expect(marks("wrong")).toEqual(["a2"])); // with a cross, not colour alone

    await userEvent.keyboard("{Enter}"); // Done with the checks
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("Every capture");
    expect(screen.queryByTestId("hunt-try")).toBeNull(); // the last try was in the checks
    expect(screen.getByTestId("hunt-found")).toHaveTextContent("Captures found (0)None yet.");
    act(() => vision().huntTry("f3", "f4"));
    expect(screen.getByTestId("hunt-try")).toHaveTextContent("Kxf4 takes the pawn on f4.");

    await userEvent.click(screen.getByRole("button", { name: /^Done: no more captures/ }));
    expect(feedback()).toHaveAttribute("data-correct", "false");
    expect(feedback()).toHaveTextContent("Not all found");
    expect(screen.getByTestId("vision-sentence")).toHaveTextContent(
      "You found 1 of 2 checks and 1 of 2 captures; you missed Rc1+ and Rxa6; 1 wrong try.",
    );
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("Result");
    expect(
      within(screen.getByRole("list", { name: "Checks" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Ra3+", "You missed Rc1+"]);
    expect(
      within(screen.getByRole("list", { name: "Captures" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Kxf4", "You missed Rxa6"]);
    expect(screen.getByTestId("hunt-wrong")).toHaveTextContent("Ra2 is not a check.");
    await waitFor(() => expect(marks("right").sort()).toEqual(["a3", "f4"]));
    expect(marks("missed").sort()).toEqual(["a6", "c1"]);

    await userEvent.keyboard("{Enter}"); // the next position
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("2 / 5");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("Every check");
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(await screen.findByTestId("vision-results")).toHaveTextContent("Stopped early");
    expect(screen.getByTestId("vision-missed")).toHaveTextContent("You missed Rc1+, Rxa6.");
    await screen.findByTestId("vision-saved");
    expect(saved[0]).toMatchObject({
      drill: "checks-captures",
      variant: "",
      side: "white",
      plannedQuestions: 5,
      completed: false,
      answers: [
        { target: "OKR9A", prompt: "OKR9A", given: "checks a1a3; captures f3f4; wrong 1", correct: false },
      ],
    });

    // Its progress counts positions, with no heat map (it asks about positions, not squares).
    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByTestId("vision-summary")).toHaveTextContent(
      "Your last 1 position as White: 0% right first time",
    );
    expect(screen.queryByRole("radiogroup", { name: "Heat map on the board" })).toBeNull();
    expect(screen.queryByTestId("heat-legend")).toBeNull();
    expect(
      within(screen.getByRole("list", { name: "Last sessions" })).getByRole("listitem"),
    ).toHaveTextContent("White · 5 positions, stopped");
  });

  it("checks and captures: a second click of a double click on Done does not end the captures too", async () => {
    visionBackend();
    await openDrill("Checks and captures");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const done = screen.getByRole("button", { name: /^Done: no more checks/ });
    fireEvent.click(done, { detail: 1 });
    expect(current().hunt?.phase).toBe("captures");
    fireEvent.click(screen.getByRole("button", { name: /^Done: no more captures/ }), { detail: 2 });
    expect(current().status).toBe("asking");
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent("Every capture");
  });

  it("checks and captures offers five or ten positions; a sprint chosen in another drill becomes five", async () => {
    visionBackend();
    await openDrill("Light or dark");
    await choose("Length", "30 s sprint");
    await userEvent.click(screen.getByRole("button", { name: "Back to the drills" }));
    await userEvent.click(await screen.findByRole("button", { name: "Checks and captures" }));
    expect(
      within(screen.getByRole("radiogroup", { name: "Length" })).getByLabelText("5 positions"),
    ).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 5");
  });

  it("settings: the side, the coordinates and the length apply; stopping before any answer goes back", async () => {
    visionBackend();
    await openDrill("Find the square");
    await choose("Board seen from", "Black");
    await choose("Coordinates", "Hidden");
    await choose("Length", "20 questions");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect(screen.getByTestId("board").querySelectorAll("coords")).toHaveLength(0);
    expect(screen.getByTestId("vision-counter")).toHaveTextContent("1 / 20");
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(await screen.findByRole("button", { name: "Start" })).toBeInTheDocument(); // nothing to show

    await choose("Coordinates", "On every square");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("board").querySelectorAll("coords.squares")).toHaveLength(8);
  });

  it("a sprint runs for thirty seconds and ends by itself", async () => {
    const { saved } = visionBackend();
    await openDrill("Light or dark");
    await choose("Length", "30 s sprint");
    act(() => vision().start({ now: Date.now() - 28_000 }));
    expect(screen.getByTestId("vision-counter")).toHaveTextContent(/^0:0[12]$/);
    play();
    expect(await screen.findByTestId("vision-results", {}, { timeout: 4000 })).toHaveTextContent(
      "1 answered in 30 seconds.",
    );
    await screen.findByTestId("vision-saved");
    expect(saved[0]).toMatchObject({ plannedQuestions: null, sprintSeconds: 30, completed: true });
  });

  it("a session that could not be saved says so, and can be saved again", async () => {
    let fail = true;
    const tried: string[] = [];
    visionBackend({
      visionSaveSession: ({ session }) => {
        tried.push(session.drill);
        if (fail) {
          fail = false;
          throw { kind: "database", message: "database error: disk is full" };
        }
        return {
          id: "01938a6b-0000-7000-8000-000000000001",
          drill: session.drill,
          variant: session.variant,
          side: session.side,
          coordinates: session.coordinates,
          plannedQuestions: session.plannedQuestions ?? null,
          sprintSeconds: session.sprintSeconds ?? null,
          startedAt: session.startedAt,
          endedAt: session.endedAt,
          completed: session.completed,
          answers: session.answers.length,
          correct: session.answers.filter((a) => a.correct).length,
          medianMs: null,
        };
      },
    });
    await openDrill("Find the square");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    play();
    await userEvent.click(screen.getByRole("button", { name: "Stop the session" }));
    expect(await screen.findByText("Not saved")).toBeInTheDocument();
    expect(screen.getByText("database error: disk is full")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("vision-saved")).toBeInTheDocument();
    expect(tried).toEqual(["find-square", "find-square"]);
  });

  it("says so when the progress cannot be loaded, and the drill still works", async () => {
    visionBackend({
      visionProgress: () => {
        throw { kind: "databaseTooNew", message: "this data was saved by a newer version of the app" };
      },
    });
    await openDrill("Find the square");
    expect(
      await screen.findByText(/Your progress could not be loaded: this data was saved/),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    expect(screen.getByTestId("vision-prompt")).toHaveTextContent(/^[a-h][1-8]$/);
  });
  /** The side shown in the panel and under the board, and the flash if it is showing. */
  const sideShown = () => ({
    tag: screen.getByTestId("vision-side-tag").getAttribute("data-side"),
    tagText: screen.getByTestId("vision-side-tag").textContent,
    pill: screen.getByTestId("vision-prompt").parentElement?.getAttribute("data-side"),
    strip: screen.getByTestId("vision-side-strip").getAttribute("data-side"),
    board: screen.getByTestId("board").getAttribute("data-orientation"),
    flash: screen.queryByTestId("vision-side-flash")?.textContent ?? null,
  });

  // One test per drill and side (all of them in one test ran past 5 s on a CI runner).
  it.each(
    (
      [
        ["Find the square", null],
        ["Name the square", null],
        ["Light or dark", null],
        ["Piece moves", "Play the move"],
        ["Piece moves", "Every square it reaches"],
        ["Diagonals", "Same diagonal?"],
        ["Diagonals", "Which shares it?"],
        ["Diagonals", "Name the diagonal"],
        ["Piece distance", null],
      ] as const
    ).flatMap(([title, mode]) => (["Black", "White"] as const).map((side) => [title, mode, side] as const)),
  )(
    "%s %s, seen from %s: a tag by the prompt, the prompt in its colour, a strip under the board, a flash at the start",
    async (title, mode, side) => {
      visionBackend();
      await openDrill(title);
      if (mode) await choose("Mode", mode);
      await choose("Board seen from", side);
      await userEvent.click(screen.getByRole("button", { name: "Start" }));
      const value = side.toLowerCase();
      expect(sideShown()).toEqual({
        tag: value,
        tagText: `Seen from ${side}`,
        pill: value,
        strip: value,
        board: value,
        flash: `Seen from ${side}`,
      });
    },
  );

  it("the side's flash goes after about a second; the tag and strip stay", async () => {
    visionBackend();
    await openDrill("Name the square");
    await choose("Board seen from", "White");
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    const flash = screen.getByTestId("vision-side-flash");
    expect(flash).toHaveTextContent("Seen from White");
    expect(flash).toHaveAttribute("data-side", "white");
    // It never holds the question back: the choices can be used at once.
    expect(screen.getAllByRole("button", { name: /^[a-h][1-8]/ })).toHaveLength(3);
    await waitFor(() => expect(screen.queryByTestId("vision-side-flash")).toBeNull(), { timeout: 2000 });
    expect(sideShown()).toMatchObject({ tag: "white", strip: "white", flash: null });
  });

  it("with Random, each question's side is drawn: the tag, strip and board follow it, and a new side flashes", async () => {
    visionBackend();
    await openDrill("Find the square");
    await choose("Length", "20 questions");
    act(() => vision().start({ seed: 7 }));
    const sides: string[] = [];
    let flashes = 0;
    for (let i = 0; i < 20; i++) {
      const s = current();
      sides.push(s.side);
      const shown = sideShown();
      expect(shown).toMatchObject({ tag: s.side, pill: s.side, strip: s.side, board: s.side });
      // The flash shows exactly when the side is new (and at the start).
      expect(shown.flash !== null, `question ${i + 1}`).toBe(s.flash);
      expect(s.flash).toBe(i === 0 || sides[i] !== sides[i - 1]);
      if (s.flash) {
        flashes++;
        expect(shown.flash).toBe(`Seen from ${s.side === "white" ? "White" : "Black"}`);
      }
      play();
    }
    expect(new Set(sides)).toEqual(new Set(["white", "black"]));
    expect(flashes).toBeGreaterThan(1);
  });

  it("progress counts a Random session's answers under the side each was asked from", async () => {
    const { saved } = visionBackend();
    await openDrill("Light or dark");
    act(() => vision().start({ seed: 11 }));
    for (let i = 0; i < 10; i++) play();
    await screen.findByTestId("vision-saved");
    const answers = saved[0]?.answers ?? [];
    expect(saved[0]?.side).toBe("random");
    const white = answers.filter((a) => a.side === "white").length;
    const black = answers.filter((a) => a.side === "black").length;
    expect(white + black).toBe(10);
    expect(white).toBeGreaterThan(0);
    expect(black).toBeGreaterThan(0);

    await userEvent.click(screen.getByRole("button", { name: "Done" }));
    await choose("Show progress", "As White");
    expect(await screen.findByTestId("vision-summary")).toHaveTextContent(
      `Your last ${white} ${white === 1 ? "answer" : "answers"} as White: 100% right first time`,
    );
    await waitFor(() => expect(marks("heat")).toHaveLength(white));
    await choose("Show progress", "As Black");
    expect(screen.getByTestId("vision-summary")).toHaveTextContent(
      `Your last ${black} ${black === 1 ? "answer" : "answers"} as Black: 100% right first time`,
    );
    await waitFor(() => expect(marks("heat")).toHaveLength(black));
    expect(
      within(screen.getByRole("list", { name: "Last sessions" })).getByText(/Random/),
    ).toBeInTheDocument();
  });
});

describe("learn the basics (Learn)", () => {
  const basics = () => useBasicsStore.getState();
  const feedback = () => screen.getByTestId("basics-feedback");
  const marks = (kind: string) =>
    [...document.querySelectorAll(`[data-testid="board"] [data-mark="${kind}"]`)].map((m) =>
      m.getAttribute("data-square"),
    );

  /** The backend with the settings kept, as the database would. */
  function basicsBackend(stored: Record<string, string> = {}) {
    const saved: { key: string; valueJson: string }[] = [];
    backend({
      settingsGetAll: () => Object.entries(stored).map(([key, valueJson]) => ({ key, valueJson })),
      settingsSet: (args) => {
        saved.push(args);
        stored[args.key] = args.valueJson;
        return null;
      },
    });
    return saved;
  }

  async function openLesson(title: string) {
    renderApp("/learn");
    await userEvent.click(await screen.findByRole("button", { name: title }));
    expect(await screen.findByTestId("basics-lesson")).toHaveTextContent(title);
  }

  it("is the first Learn section: sixteen lessons, the first one suggested", async () => {
    resetLearnStore();
    basicsBackend();
    renderApp("/learn");
    const main = await screen.findByRole("navigation", { name: "Main" });
    expect(await within(main).findByRole("link", { name: "Basics" })).toHaveAttribute("aria-current", "page");
    const list = await screen.findByRole("list", { name: "Basics lessons" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((b) => b.getAttribute("aria-label"))).toEqual([
      "The board",
      "The rook",
      "The bishop",
      "The queen",
      "The king",
      "The knight",
      "The pawn",
      "Capturing",
      "Check",
      "Getting out of check",
      "Checkmate in one",
      "Castling",
      "En passant",
      "Promotion",
      "Stalemate",
      "Draws",
    ]);
    expect(rows[0]).toHaveAttribute("data-suggested");
    expect(rows[0]).toHaveTextContent("Next");
    expect(screen.getByTestId("basics-overall")).toHaveTextContent("0 of 16 lessons finished.");
  });

  it("shows the progress kept in the settings: ticks, steps done, the next lesson suggested", async () => {
    resetLearnStore();
    basicsBackend({ "learn.basics": '{"done":["board","rook"],"steps":{"queen":["first","corner"]}}' });
    renderApp("/");
    await screen.findByTestId("board");
    await userEvent.click(within(screen.getByRole("navigation", { name: "Main" })).getByText("Learn"));
    const list = await screen.findByRole("list", { name: "Basics lessons" });
    const row = (name: string) => within(list).getByRole("button", { name });
    expect(row("The board")).toHaveAttribute("data-finished");
    expect(row("The rook")).toHaveAccessibleDescription(/finished/);
    expect(row("The bishop")).toHaveAttribute("data-suggested");
    expect(row("The queen")).toHaveTextContent("2/5");
    expect(screen.getByTestId("basics-overall")).toHaveTextContent("2 of 16 lessons finished.");
    // A lesson in progress opens at its first step not done.
    await userEvent.click(row("The queen"));
    expect(await screen.findByTestId("basics-counter")).toHaveTextContent("Step 3 / 5");
    expect(screen.getByRole("button", { name: "Step 1, done" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Step 3" })).toHaveAttribute("aria-current", "step");
  });

  it("a rook lesson step: a wrong move is explained with its rule, a right one says why, Enter goes on", async () => {
    resetLearnStore();
    const saved = basicsBackend();
    const sounds: string[] = [];
    setAudioBackend({ play: async (sound) => void sounds.push(sound.kind) });
    await openLesson("The rook");
    expect(screen.getByTestId("basics-text")).toHaveTextContent("Move it to the star");
    expect(screen.getByTestId("basics-side-tag")).toHaveTextContent("Seen from White");
    expect(screen.getByTestId("basics-you-play")).toHaveTextContent("You play White");
    await waitFor(() => expect(marks("star")).toEqual(["c7"]));

    act(() => basics().move("c2", "d3"));
    expect(feedback()).toHaveAttribute("data-kind", "illegal");
    expect(feedback()).toHaveTextContent("Not allowed");
    expect(screen.getByTestId("basics-explanation")).toHaveTextContent(/never diagonally \(3\.3\)/);
    await waitFor(() => expect(sounds).toEqual(["wrongMove"]));

    act(() => basics().move("c2", "c7"));
    expect(feedback()).toHaveAttribute("data-kind", "done");
    expect(screen.getByTestId("basics-explanation")).toHaveTextContent("Straight up the c-file in one move.");
    await waitFor(() => expect(sounds).toEqual(["wrongMove", "move"]));
    await waitFor(() =>
      expect(saved).toContainEqual({
        key: "learn.basics",
        valueJson: '{"done":[],"steps":{"rook":["first"]}}',
      }),
    );
    expect(screen.getByRole("button", { name: "Step 1, done" })).toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    expect(screen.getByTestId("basics-counter")).toHaveTextContent("Step 2 / 5");
    expect(screen.queryByTestId("basics-feedback")).not.toBeInTheDocument();
  });

  it("after two misses a hint is offered, and shows the move as an arrow; a step can be started again", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("The rook");
    act(() => basics().move("c2", "d3"));
    expect(screen.queryByRole("button", { name: "Show a hint" })).not.toBeInTheDocument();
    act(() => basics().move("c2", "b1"));
    await userEvent.click(screen.getByRole("button", { name: "Show a hint" }));
    expect(basics().hint).toEqual({ arrow: ["c2", "c7"] });
    expect(screen.queryByRole("button", { name: "Show a hint" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Start the step again" }));
    expect(basics().step?.misses).toBe(0);
    expect(basics().hint).toBeNull();
  });

  it("rook moves use the board without a text box across steps", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("The rook");
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => basics().move("c2", "c7"));
    expect(feedback()).toHaveAttribute("data-kind", "done");
    await userEvent.click(screen.getByRole("button", { name: "Next step" }));
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => basics().move("a1", "a5"));
    expect(basics().step?.found).toEqual(["a5"]);
    expect(screen.getByTestId("basics-progress")).toHaveTextContent("Stars left: 1 · Moves: 1");
  });

  it("promotes a pawn without a move entry field", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("Promotion");
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => basics().move("e7", "e8", "queen"));
    expect(feedback()).toHaveAttribute("data-kind", "done");
  });

  it("questions: answered by click or number key; a wrong answer shows the reason, the right one ends the step", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("The bishop");
    act(() => basics().goToStep(2));
    expect(await screen.findByTestId("basics-text")).toHaveTextContent("How many moves does it need");
    await waitFor(() => expect(marks("star")).toEqual(["e4"]));
    await userEvent.keyboard("2");
    expect(feedback()).toHaveAttribute("data-kind", "wrong");
    expect(screen.getByRole("button", { name: /Two/ })).toHaveAttribute("data-result", "wrong");
    expect(screen.getByTestId("basics-explanation")).toHaveTextContent(/stays on its own colour \(3\.2\)/);
    await userEvent.click(screen.getByRole("button", { name: /Never/ }));
    expect(feedback()).toHaveAttribute("data-kind", "done");
    expect(screen.getByRole("button", { name: /Never/ })).toHaveAttribute("data-result", "right");
    expect(screen.queryByLabelText("Or type your move")).not.toBeInTheDocument();
  });

  it("taps mark correct squares and explain incorrect choices without typing", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("The board");
    act(() => basics().tap("e2"));
    act(() => basics().tap("d3"));
    await waitFor(() => expect(marks("right")).toEqual(["e2"]));
    await waitFor(() => expect(marks("wrong")).toEqual(["d3"]));
    expect(screen.getByTestId("basics-explanation")).toHaveTextContent("d3 is on the d-file.");
    expect(screen.getByTestId("basics-progress")).toHaveTextContent("Found: 1 of 3");
    expect(screen.queryByRole("textbox")).toBeNull();
    act(() => basics().tap("e5"));
    await waitFor(() => expect(marks("right")).toEqual(["e2", "e5"]));
  });

  it("the lesson's end: finished, with the next lesson; or the steps still to do", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("Draws");
    for (let i = 0; i < 8; i++) {
      const step = lessonById("draws")?.steps[i];
      if (step?.kind !== "choice") throw new Error("draws are questions");
      act(() => basics().choose(step.answer));
      await userEvent.keyboard("{Enter}");
    }
    expect(await screen.findByTestId("basics-end")).toHaveTextContent("Lesson finished");
    expect(screen.getByTestId("basics-end")).toHaveTextContent("(FIDE Laws 5.2.2, 9.2, 9.3, 9.6)");
    await userEvent.click(screen.getByRole("button", { name: "Next lesson: The board" }));
    expect(screen.getByTestId("basics-lesson")).toHaveTextContent("1. The board");
    // Straight to the last step of a lesson, then past it: the steps still to do are offered.
    act(() => basics().goToStep(7));
    act(() => basics().choose("knight"));
    await userEvent.click(screen.getByRole("button", { name: "Finish the lesson" }));
    expect(screen.getByTestId("basics-end")).toHaveTextContent("End of the lesson");
    expect(screen.getByTestId("basics-end")).toHaveTextContent("Still to do: step 1, step 2");
    await userEvent.click(within(screen.getByTestId("basics-end")).getByRole("button", { name: "Step 2" }));
    expect(screen.getByTestId("basics-counter")).toHaveTextContent("Step 2 / 8");
    act(() => basics().next());
    act(() => basics().next());
    await userEvent.click(screen.getByRole("button", { name: "Back to the lessons" }));
    expect(await screen.findByRole("list", { name: "Basics lessons" })).toBeInTheDocument();
  });

  it("when progress cannot be saved, the lesson says so and goes on", async () => {
    resetLearnStore();
    backend({
      settingsSet: () => {
        throw { kind: "database", message: "disk full" };
      },
    });
    await openLesson("The rook");
    act(() => basics().move("c2", "c7"));
    expect(await screen.findByTestId("basics-save-error")).toHaveTextContent(
      "Your progress could not be saved: disk full",
    );
    expect(feedback()).toHaveAttribute("data-kind", "done");
  });

  it("the opponent's scripted reply comes by itself after a pause", async () => {
    resetLearnStore();
    basicsBackend();
    await openLesson("Castling");
    act(() => basics().goToStep(7));
    act(() => basics().move("e1", "f1"));
    expect(screen.getByTestId("basics-progress")).toHaveTextContent("The opponent is answering…");
    await waitFor(() => expect(basics().step?.lastMove).toEqual(["e8", "d8"]), { timeout: 2000 });
    expect(screen.queryByTestId("basics-progress")).not.toBeInTheDocument();
  });
});

describe("safety view and coach", () => {
  // Qa7?? Rxa7: White's queen goes where Black's rook takes it.
  const BEFORE = "r5k1/8/8/8/3Q4/8/8/7K w - - 0 1";
  const AFTER = "r5k1/Q7/8/8/8/8/8/7K b - - 1 1";
  const SENTENCE = "Your queen on a7 can be taken for free. Rxa7 wins it.";
  const evals: Record<string, PositionEval> = {
    [positionKey(BEFORE)]: { score: { kind: "cp", value: 400 }, turn: "white", depth: 22, best: "d4a1" },
    [positionKey(AFTER)]: {
      score: { kind: "cp", value: 500 },
      turn: "black",
      depth: 22,
      best: "a8a7",
      line: ["a8a7"],
    },
  };
  /** What the engine would have found and judged (the analysis store, as the analysis fills it). */
  const judged = () =>
    act(() => useAnalysisStore.setState({ evals, judgements: { [moveKey(BEFORE, "d4a7")]: "blunder" } }));

  const marks = (board: HTMLElement) =>
    [...board.querySelectorAll('[data-safety="free"]')].map((m) => m.getAttribute("data-square"));
  const arrows = (board: HTMLElement) => board.querySelectorAll("svg.cg-shapes line").length;

  it("the safety view is off at first, one click away in a game, and remembered", async () => {
    const saved = new Map<string, string>();
    backend({
      settingsGetAll: () => [...saved].map(([key, valueJson]) => ({ key, valueJson })),
      settingsSet: ({ key, valueJson }) => {
        saved.set(key, valueJson);
        return null;
      },
    });
    const { unmount } = renderApp("/");
    const board = await screen.findByTestId("board");
    await waitFor(() => expect(useSettingsStore.getState().loaded).toBe(true));
    // Not on the free board.
    expect(screen.queryByRole("button", { name: "Safety view" })).toBeNull();
    playTheComputer(BEFORE);
    act(() => void useGameStore.getState().tryMove("d4", "a7"));
    const button = await screen.findByRole("button", { name: "Safety view" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(marks(board)).toEqual([]);

    await userEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(saved.get("display.safetyView")).toBe("true");
    // The queen on a7 is marked, and the rook's capture is an arrow.
    await waitFor(() => expect(marks(board)).toEqual(["a7"]));
    await waitFor(() => expect(arrows(board)).toBe(1));

    // Started again, the switch is still on.
    unmount();
    resetAppStore();
    useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
    renderApp("/");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Safety view" })).toHaveAttribute("aria-pressed", "true"),
    );
    await userEvent.click(screen.getByRole("button", { name: "Safety view" }));
    expect(saved.get("display.safetyView")).toBe("false");
    await waitFor(() => expect(marks(screen.getByTestId("board"))).toEqual([]));
  });

  it("the safety view hides with the pieces in blindfold", async () => {
    backend({ settingsGetAll: () => [{ key: "display.safetyView", valueJson: "true" }] });
    renderApp("/");
    const board = await screen.findByTestId("board");
    playTheComputer(BEFORE);
    act(() => void useGameStore.getState().tryMove("d4", "a7"));
    await waitFor(() => expect(marks(board)).toEqual(["a7"]));
    await userEvent.click(screen.getByRole("button", { name: "Blindfold" }));
    await waitFor(() => expect(marks(board)).toEqual([]));
    expect(arrows(board)).toBe(0);
  });

  it("the coach says why under your move in the list, and follows the move feedback switch", async () => {
    backend();
    renderApp("/");
    await screen.findByTestId("board");
    playTheComputer(BEFORE);
    act(() => void useGameStore.getState().tryMove("d4", "a7"));
    expect(screen.queryByTestId("coach")).toBeNull(); // not judged yet
    judged();
    const coach = await screen.findByTestId("coach");
    expect(coach).toHaveTextContent(SENTENCE);
    // Under the row with the mark in words.
    const row = within(screen.getByRole("list", { name: "Moves" })).getAllByRole("listitem")[0];
    expect(row).toContainElement(coach);
    expect(row).toHaveTextContent("Blunder");
    // It stays after the computer replies.
    const { applyComputerMove, generation } = useGameStore.getState();
    act(() => void applyComputerMove("a8a7", generation));
    expect(screen.getByTestId("coach")).toHaveTextContent(SENTENCE);

    act(() =>
      useSettingsStore.setState({
        settings: { ...useSettingsStore.getState().settings, showMoveFeedback: false },
      }),
    );
    await waitFor(() => expect(screen.queryByTestId("coach")).toBeNull());
  });

  it("on the analysis board: the coach under the move looked at, and the safety view for the side at the bottom", async () => {
    backend();
    useAnalysisBoard.getState().load(newTree(BEFORE));
    renderApp("/analysis");
    const board = await screen.findByTestId("board");
    act(() => void useAnalysisBoard.getState().play("d4a7"));
    judged();
    expect(await screen.findByTestId("coach")).toHaveTextContent(SENTENCE);
    // Back at the start, no move is looked at: no sentence.
    await userEvent.click(screen.getByRole("button", { name: "First move" }));
    await waitFor(() => expect(screen.queryByTestId("coach")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "Last move" }));
    await screen.findByTestId("coach");

    expect(marks(board)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: "Safety view" }));
    await waitFor(() => expect(marks(board)).toEqual(["a7"]));
    // Turned round, the side at the bottom is Black: its rook on a8 is the one the queen can take.
    await userEvent.click(screen.getByRole("button", { name: "Flip board" }));
    await waitFor(() => expect(marks(board)).toEqual(["a8"]));
  });
});
