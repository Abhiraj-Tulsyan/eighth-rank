/**
 * Browser-only test build (`vite --mode e2e`): stands in for the Rust backend
 * so Playwright can drive the real UI in Chromium/WebKit. The engine is a
 * fake that speaks UCI and always plays a legal move (the first one in UCI
 * order), and games are kept in memory.
 *
 * URL switches (before the #):
 *   ?db=too-new     simulate a database saved by a newer app version
 *   ?db=corrupt     simulate a database that failed its integrity check
 *   ?engine=missing simulate a missing engine program
 *   ?engine=slow    the engine takes 1.5 s per move
 *   ?engine=deep    the engine finds one depth every 1.1 s (a hard position
 *                   on a slow computer): depth 15 would take 16.5 s; with
 *                   &depthMs=N one every N ms
 *   ?update=…       what checking for updates finds (the app is 0.1.0 here):
 *                   none (default: up to date), available (0.3.1, installs
 *                   itself), windows (0.3.1; Windows closes the app to install it),
 *                   manual (0.3.1, a .deb install: download page),
 *                   offline (GitHub unreachable), error (the check fails),
 *                   backup-fails (the install stops: no backup; "Install without
 *                   a backup" then installs), bad-signature
 *                   (the install stops: the download does not match),
 *                   critical (0.3.1 marked critical, its notes starting with
 *                   "### Critical"; installs itself), required (0.3.1 marked
 *                   required, its notes starting with "### Required"; confirmed
 *                   genuine, then it blocks the app; installs itself),
 *                   required-manual (the same for a .deb install: confirmed by
 *                   its signed version, the download page offered),
 *                   required-unconfirmed (required, but its download does not
 *                   match its signature: not confirmed, nothing blocks),
 *                   required-backup-fails (required; the install stops: no
 *                   backup, until "Install without a backup")
 *   ?updateCheck=held  the start-up check waits for `releaseUpdateCheck()`
 *   ?mypuzzles=sample  your puzzles start with three: the knight fork (due
 *                   today, solved twice before), a mate in one (due in 3 days)
 *                   and a learned one
 *   ?onlineGate=…, ?online=saved  online play (onlineMock.ts: the Rust side
 *                   stood in for; the friend and the network are played by the
 *                   test through window.__eighthRankE2e.online)
 *   ?errorReport=…  error reports (the relay is faked; the hooks on
 *                   window.__eighthRankTestErrors cause errors): sent (default:
 *                   a new issue #123), repeat (a known one, #45), fail (the relay
 *                   cannot be reached), panic (a Rust panic's report is waiting
 *                   at start)
 *   ?chesscom=busy  Chess.com is busy at every Sync (Rust's answer to a 429). Otherwise
 *                   Chess.com knows one player, "erik" (any case), whose games are
 *                   chesscomArchive(): the first is his latest when he connects, Sync
 *                   brings the two he finished after it (one a Chess960 game);
 *                   "erik_the_red" is the same account, as if renamed on Chess.com.
 *   ?userReport=…   Report an issue and Request a feature (the relay is
 *                   faked): sent (default: issue #321, a feature request #322),
 *                   offline, too-many-now, too-many-you, too-many-today,
 *                   refused, unavailable, fail-then-send (offline once, then sent)
 *   ?hardware=small the computer the engines are sized by (engine/resources.ts)
 *                   has 2 threads and 2 GB of memory (it reports 1.8 GiB);
 *                   by default 16 threads and 16 GB (it reports 15.5 GiB)
 *
 * Settings survive a reload of the page, as they survive a restart of the
 * app: they are kept in the tab's sessionStorage (each test has its own).
 *
 * Game reviews use a small engine that counts material two plies ahead
 * (materialEngine.ts): it sees a piece left to be taken. Your puzzles are kept
 * in memory, scheduled as the backend schedules them (tested in Rust).
 *
 * Links open nothing here: the addresses asked for are recorded.
 * Sound is silent here: the move sound is recorded instead of played (so a
 * test run makes no noise), and tests read the record through the hooks below.
 */
import type { Channel, invoke as invokeTauri } from "@tauri-apps/api/core";
import { setTransportFactory } from "@/engine/engineStore";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import soundFixture from "@/features/blindfold/__fixtures__/sounds.json";
import { setListeningBackend } from "@/features/blindfold/listening";
import { setSpeechBackend } from "@/features/blindfold/speech";
import { puzzleProblem } from "@/features/customPuzzles/puzzleFormat";
import { type ErrorReport, setErrorReportBackend } from "@/features/errors/errorReports";
import { newGame } from "@/features/game/game";
import { useGameStore } from "@/features/game/gameStore";
import { EngineAnalyser, setAnalyserFactory } from "@/features/myPuzzles/analyser";
import { localDay } from "@/features/myPuzzles/days";
import { setOnlineBackend } from "@/features/online/backend";
import { boardOfFen } from "@/features/online/board";
import {
  setUserReportBackend,
  type UserReportKind,
  type UserReportOutcome,
} from "@/features/report/userReports";
import { MAX_STUDENTS } from "@/features/sessions/sessionStore";
import { setAudioBackend } from "@/features/sound/player";
import { setStartDecoder } from "@/features/sound/soundCheck";
import { BUILT_IN_SOUNDS } from "@/features/sound/sounds";
import { type AvailableUpdate, setUpdaterBackend } from "@/features/updates/updater";
import {
  type AppInfo_Serialize,
  type ClassroomEvent_Serialize,
  type CustomPuzzle_Serialize,
  type CustomPuzzleInput_Deserialize,
  type GameAccount_Serialize,
  type GameInput_Deserialize,
  type GameRecord_Serialize,
  type ImportedGame_Deserialize,
  type Marker,
  mockCommands,
  type PersonalPuzzle_Serialize,
  type PuzzleNotice_Serialize as PuzzleNotice,
  type ReviewResult,
  type VisionAnswer,
  type VisionSessionSummary_Serialize,
} from "@/lib/bindings";
import { setClipboardWriter } from "@/lib/clipboard";
import { setLinkOpener } from "@/lib/links";
import { chesscomArchive, erikLookup } from "../chesscomFixtures";
import { HAND_EDITED_MADE_PUZZLE, SAMPLE_MADE_PUZZLES } from "../madePuzzleFixtures";
import { forkPuzzle, personalPuzzle, scheduleLikeTheBackend, storedFrom } from "../myPuzzleFixtures";
import { MaterialEngineTransport } from "./materialEngine";
import { installOnlineMock, type OnlineHooks } from "./onlineMock";
import { TEST_PUZZLES } from "./puzzleFixtures";
import { roundFrom, TACTICS_TEST_PUZZLES } from "./tacticsPuzzles";

declare global {
  interface Window {
    /** Test hooks, present only in the e2e build. */
    __eighthRankE2e?: {
      setFen(fen: string): void;
      /** A game against the computer from `fen`, the person playing `color`. */
      startComputerGameFrom(fen: string, color: "white" | "black"): void;
      /** A game between two people from `fen`, with `minutes` + `increment` on the clocks. */
      startFriendGameFrom(fen: string, minutes: number, increment: number): void;
      /** Every sound the app asked for, in order: kind and volume (0–1). */
      soundsPlayed(): { kind: string; volume: number }[];
      /** The same sounds with when each was asked for (performance.now(), in ms). */
      soundTimes(): { kind: string; at: number }[];
      /** What blindfold mode said out loud (recorded, never played). */
      spoken(): string[];
      /** What the fake microphone "hears" next, one phrase per listen. */
      hear(...phrases: string[]): void;
      /** As if the voice pack had been downloaded earlier. */
      installVoicePack(): void;
      /** Every built-in sound file, by kind. */
      soundUrls: Record<string, string>;
      /** Every web address the app asked the browser to open, in order. */
      openedUrls(): string[];
      /** Every name the window told Rust (online_my_name), in order: Settings or the first-start question. */
      myNames(): (string | null)[];
      /** How often the app checked for updates, and asked to restart, to confirm a required update, and to quit. */
      updateChecks(): number;
      restarts(): number;
      prepares(): number;
      quits(): number;
      /** Lets the checks held by `?updateCheck=held` answer. */
      releaseUpdateCheck(): void;
      /** Holds the next install after 40% of the download, until `releaseInstall`. */
      holdInstall(): void;
      releaseInstall(): void;
      /** Holds the next voice pack download at 40%, until `releaseVoiceDownload`. */
      holdVoiceDownload(): void;
      releaseVoiceDownload(): void;
      /** Every error report sent to the (fake) relay, and every waiting one declined. */
      sentReports(): ErrorReport[];
      /** Every "Report an issue" and "Request a feature" report the (fake) relay was asked to file, in order. */
      sentUserReports(): { kind: UserReportKind; title: string; description: string }[];
      forgottenReports(): string[];
      /** Every try at one of your puzzles the app recorded, in order. */
      myPuzzleTries(): { id: string; result: ReviewResult; today: string }[];
      sessionPuzzle(notice: PuzzleNotice): void;
      /** Online play: the friend and the network, played by the test (onlineMock.ts). */
      online: OnlineHooks;
      /** Everything the app copied to the clipboard, in order. */
      copied(): string[];
      /** Android's Back button or swipe, on the phone. */
      back(): void;
      /** How often the phone app was left with it. */
      leftApp(): number;
    };
  }
}

const DATA_DIR = "/home/tester/.local/share/org.eighthrank.chess";

/** Where the settings are kept between reloads (sessionStorage: this tab only, gone with the test). */
const SETTINGS_KEY = "eighth-rank-e2e-settings";

function storedSettings(): Map<string, string> {
  try {
    const raw = sessionStorage.getItem(SETTINGS_KEY);
    return new Map(raw ? (JSON.parse(raw) as [string, string][]) : []);
  } catch {
    return new Map();
  }
}

function appInfo(db: string | null): AppInfo_Serialize {
  if (db === "too-new" || db === "corrupt") {
    const kind = db === "too-new" ? "databaseTooNew" : "databaseCorrupt";
    return {
      version: "0.1.0",
      dataDir: DATA_DIR,
      database: {
        ok: false,
        schemaVersion: null,
        migratedFrom: null,
        backupPath: null,
        error: { kind, message: `simulated ${db} database` },
      },
    };
  }
  return {
    version: "0.1.0",
    dataDir: DATA_DIR,
    database: { ok: true, schemaVersion: 1, migratedFrom: null, backupPath: null, error: null },
  };
}

/** Renames the saved games of a board, as Rust's online_rename does (set up by installE2eMocks). */
let renameBoardRows: ((board: string, name: string) => void) | null = null;

export function installE2eMocks(): void {
  const params = new URLSearchParams(window.location.search);
  const settings = storedSettings();
  // `?voice=ready`: the voice pack downloaded and set up already.
  if (params.get("voice") === "ready") {
    settings.set("blindfold.voiceReady", "true");
    modelInstalled = true;
  }
  // The one-time voice download offer at first start: only with `?firstrun=1`
  // (otherwise it would cover every test's first screen).
  if (params.get("firstrun") !== "1") settings.set("blindfold.voiceOffered", "true");
  // The name question at first start (settings/NameAsk.tsx): likewise only with `?firstrun=1`.
  if (params.get("firstrun") !== "1") settings.set("player.nameAsked", "true");
  const games = new Map<string, GameRecord_Serialize>();
  /** As the database (schema 6): each online game's row id and its online game id. */
  const onlineIds = new Map<string, string>();
  /** …and the board it was played on, with the board's name (only this computer knows them). */
  const onlineBoards = new Map<string, { board: string; name: string }>();
  // Renaming a board renames each of its games (Rust's online_rename does it in the database).
  renameBoardRows = (board, name) => {
    for (const row of onlineBoards.values()) if (row.board === board) row.name = name;
  };
  /** As the database (schema 7): each game brought in from Chess.com, its id there and its account. */
  const imported = new Map<string, { sourceId: string; account: string }>();
  let chesscomAccount: GameAccount_Serialize | null = null;
  // Erik's games on Chess.com, the first ended three days ago (a sync reaches back two months).
  const chesscomGames = chesscomArchive(Math.floor((Date.now() - 3 * 86_400_000) / 1000) * 1000);
  /** "2026-11": the month a game is filed under on Chess.com (UTC). */
  const monthKey = (ms: number) => new Date(ms).toISOString().slice(0, 7);
  const isOnlineSetup = (json: string | null | undefined): boolean => {
    try {
      return JSON.parse(json ?? "null")?.opponent === "online";
    } catch {
      return false;
    }
  };
  const putGame = (id: string, input: GameInput_Deserialize): string => {
    const now = Date.now();
    games.set(id, {
      id,
      status: input.status,
      mode: input.mode,
      white: input.white,
      black: input.black,
      engineSetupJson: input.engineSetupJson ?? null,
      startFen: input.startFen ?? null,
      pgn: input.pgn,
      result: input.result,
      termination: input.termination ?? null,
      plyCount: input.plyCount,
      createdAt: games.get(id)?.createdAt ?? now,
      updatedAt: now,
    });
    return id;
  };
  const solvedPuzzles = new Set<string>();
  let nextId = 1;
  /** As Rust's imports::save: a game already brought in is counted, not saved twice; the next sync starts after `marker`. */
  const keepImported = (list: ImportedGame_Deserialize[], marker: Marker | null) => {
    const account = chesscomAccount;
    if (!account) throw { kind: "notFound", message: "not found: a connected chesscom account" };
    let added = 0;
    for (const g of list) {
      if ([...imported.values()].some((i) => i.sourceId === g.sourceId)) continue;
      const id = putGame(`00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`, g.input);
      const row = games.get(id);
      if (row) games.set(id, { ...row, createdAt: g.startTime, updatedAt: g.endTime });
      imported.set(id, { sourceId: g.sourceId, account: account.accountId });
      added += 1;
    }
    const later =
      account.lastEndTime === null ||
      account.lastEndTime < (marker?.endTime ?? 0) ||
      (account.lastEndTime === marker?.endTime && (account.lastGameId ?? "") < marker.gameId);
    if (marker && later) {
      chesscomAccount = { ...account, lastEndTime: marker.endTime, lastGameId: marker.gameId };
    }
    return { added, already: list.length - added };
  };
  let failResult = params.get("save") === "fail-first-result";
  // Board vision: sessions newest last, each with its answers.
  const visionSessions: { summary: VisionSessionSummary_Serialize; answers: VisionAnswer[] }[] = [];
  // Your puzzles, by id; the same mistake (position and move) is kept once.
  const myPuzzles = new Map<string, PersonalPuzzle_Serialize>();
  const mistake = (p: { fen: string; played: string }) =>
    `${p.fen.split(" ").slice(0, 4).join(" ")}|${p.played}`;
  if (params.get("mypuzzles") === "sample") {
    const today = localDay();
    const inDays = (n: number) => localDay(new Date(Date.now() + n * 86_400_000));
    const threeDaysAgo = Date.now() - 3 * 86_400_000;
    for (const p of [
      forkPuzzle({
        stage: 2,
        tries: 2,
        dueOn: today,
        gameId: null,
        gameStartedAt: threeDaysAgo,
        createdAt: threeDaysAgo,
      }),
      personalPuzzle({
        id: "01938a6b-0000-7000-8000-0000000000e3",
        fen: "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 30",
        kind: "win",
        theme: "mate",
        played: "g1f1",
        solution: ["d1d8"],
        accepted: ["d1d8"],
        gameId: null,
        lastMove: null,
        lastMoveSan: null,
        stage: 1,
        dueOn: inDays(3),
      }),
      personalPuzzle({
        id: "01938a6b-0000-7000-8000-0000000000e4",
        gameId: null,
        stage: 6,
        learned: true,
        dueOn: null,
      }),
    ]) {
      myPuzzles.set(p.id, p);
    }
  }
  // Puzzles you made, newest first. Rust checks only their shape (db/custom_puzzles.rs); this
  // mock also refuses what the rules refuse, so a test fails if the app ever sends a puzzle its
  // own check (puzzleProblem) should have stopped. `?madepuzzles=damaged` adds a row edited by
  // hand that Rust reads without a problem and the rules refuse.
  const madePuzzles = new Map<string, CustomPuzzle_Serialize>();
  const madeSample = params.get("madepuzzles");
  if (madeSample === "sample" || madeSample === "damaged") {
    for (const p of SAMPLE_MADE_PUZZLES) madePuzzles.set(p.id, p);
  }
  if (madeSample === "damaged") madePuzzles.set(HAND_EDITED_MADE_PUZZLE.id, HAND_EDITED_MADE_PUZZLE);
  const madePuzzle = (
    input: CustomPuzzleInput_Deserialize,
    id: string,
    createdAt: number,
  ): CustomPuzzle_Serialize => {
    const name = input.name.trim();
    if (!name || [...name].length > 60)
      throw { kind: "invalidInput", message: "invalid input: a puzzle's name is 1-60 characters" };
    const problem = input.solution.v === 1 ? puzzleProblem(input.fen, input.solution.line) : "format";
    if (problem) throw { kind: "invalidInput", message: `invalid input: ${problem}` };
    return {
      id,
      format: 1,
      name,
      note: input.note?.trim() || null,
      fen: input.fen,
      side: input.fen.split(" ")[1] === "b" ? "black" : "white",
      solution: { v: 1, line: [...input.solution.line] },
      createdAt,
      updatedAt: Math.max(Date.now(), createdAt),
      problem: null,
    };
  };
  const myPuzzleTries: { id: string; result: ReviewResult; today: string }[] = [];
  const withGame = (p: PersonalPuzzle_Serialize): PersonalPuzzle_Serialize => ({
    ...p,
    gameExists: p.gameId !== null && games.has(p.gameId),
  });
  testHooks.myPuzzleTries = () => [...myPuzzleTries];

  let whileWaiting: (() => void) | undefined;
  mockCommands({
    // MemTotal as a 2 GB and a 16 GB computer print it (kB = KiB). The phone app's build
    // (e2e/android) is on a phone, as Rust says on Android: 8 cores, 4 GB (under 4 GiB).
    systemResources: () =>
      import.meta.env.VITE_ANDROID === "1"
        ? { platform: "android", threads: 8, memoryBytes: 3_700_000 * 1024 }
        : params.get("hardware") === "small"
          ? { platform: "desktop", threads: 2, memoryBytes: 1_887_436 * 1024 }
          : { platform: "desktop", threads: 16, memoryBytes: 16_304_184 * 1024 },
    // The desktop suite connects separate apps through the real local worker.
    classroomOpen: ({ start, onEvent }) => {
      const joining = Boolean(start.code);
      testHooks.chat = { me: joining ? 1 : 0, receive: onEvent.onmessage };
      if (joining) testHooks.sessionPuzzle = (notice) => onEvent.onmessage({ type: "puzzle", notice });
      if (!joining) onEvent.onmessage({ type: "created", code: "7KQ2-M9XA-3FD8" });
      const people = [{ id: 0, name: "Asha" }];
      if (joining) people.push({ id: 1, name: "Ravi" });
      else if (params.get("class") === "two") people.push({ id: 1, name: "Ravi" }, { id: 2, name: "Meera" });
      else if (params.get("class") === "same-name")
        people.push({ id: 1, name: "Ravi" }, { id: 2, name: "Ravi" });
      if (!joining && params.get("class") === "full") {
        for (let id = 1; id <= MAX_STUDENTS; id++) people.push({ id, name: `Student ${id}` });
      }
      const longLine = params.get("class") === "long-line";
      if (joining && (longLine || params.get("class") === "line")) {
        // Advance the eight pawn pairs twice, then shuffle the knights.
        const line = longLine
          ? [
              "h2h3 h7h6 g2g3 g7g6 f2f3 f7f6 e2e3 e7e6 d2d3 d7d6 c2c3 c7c6 b2b3 b7b6 a2a3 a7a6",
              "h3h4 h6h5 g3g4 g6g5 f3f4 f6f5 e3e4 e6e5 d3d4 d6d5 c3c4 c6c5 b3b4 b6b5 a3a4 a6a5",
              "b1c3 b8c6 g1f3 g8f6 c3b1 c6b8 f3g1 f6g8 ".repeat(3).trim(),
            ].join(" ")
          : "e2e4 c7c5 g1f3";
        const fen = longLine
          ? "rnbqkbnr/8/8/pppppppp/PPPPPPPP/8/8/RNBQKBNR w KQkq - 24 29"
          : "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
        onEvent.onmessage({
          type: "view",
          me: 1,
          people,
          annotations: [],
          position: {
            ...start.position,
            fen,
            fingerprint: boardOfFen(fen),
            proper: true,
            last: longLine ? "f6g8" : "g1f3",
            line,
            control: null,
            quality: null,
            score: null,
          },
        });
        return null;
      }
      if (joining && params.get("class") === "both") {
        // A teacher flip crosses a student move before it is confirmed.
        const fen = newGame().startFen;
        const view = (flipped: boolean) =>
          onEvent.onmessage({
            type: "view",
            me: 1,
            people,
            annotations: [],
            position: {
              ...start.position,
              fen,
              fingerprint: boardOfFen(fen),
              flipped,
              proper: true,
              control: { white: 1, black: 1, revision: 1 },
              score: null,
              quality: null,
            },
          });
        view(false);
        whileWaiting = () => view(true);
        return null;
      }
      onEvent.onmessage({
        type: "view",
        // A student joins with the teacher's e2-e4 arrow and d5 circle.
        annotations: joining ? [12 * 64 + 28, 35 * 64 + 35] : [],
        me: joining ? 1 : 0,
        people,
        position: { score: null, quality: null, control: null, ...start.position },
      });
      return null;
    },
    classroomUpdate: ({ update }) => {
      if (update.propose) whileWaiting?.();
      const chat = testHooks.chat;
      if (chat && update.chat)
        chat.receive({
          type: "chat",
          line: { from: chat.me, to: update.chat.to ?? null, text: update.chat.text },
        });
      if (chat?.me === 0 && update.mute !== undefined) chat.receive({ type: "muted", muted: update.mute });
      return null;
    },
    classroomLeave: () => {
      testHooks.chat = undefined;
      testHooks.sessionPuzzle = undefined;
      whileWaiting = undefined;
      return null;
    },
    appInfo: () => appInfo(params.get("db")),
    settingsGetAll: () => [...settings].map(([key, valueJson]) => ({ key, valueJson })),
    // Your name changed in Settings: Rust would tell every running game (recorded for the tests).
    onlineMyName: ({ name }) => {
      myNames.push(name);
      return null;
    },
    settingsSet: ({ key, valueJson }) => {
      settings.set(key, valueJson);
      sessionStorage.setItem(SETTINGS_KEY, JSON.stringify([...settings]));
      return null;
    },
    enginesList: () => [
      { id: 1, name: "Stockfish 19", path: "bundled:stockfish", isBundled: true, optionsJson: "{}" },
      // `?engines=2`: a second engine to choose for analysis.
      ...(params.get("engines") === "2"
        ? [{ id: 2, name: "Second Engine", path: "/engines/second", isBundled: false, optionsJson: "{}" }]
        : []),
    ],
    // Maia: 60 of 100 people play the last legal move, 25 the one before it, 15 the third last
    // (the test Stockfish plays the first one, so the two are easy to tell apart).
    // `?maia=missing`: its file is not there.
    maiaAnswer: ({ moves }) => {
      if (params.get("maia") === "missing")
        throw new Error("Maia's file cannot be read. Install 8th Rank again. (No such file)");
      return {
        moves: moves.map((_, i) => [0.6, 0.25, 0.15][moves.length - 1 - i] ?? 0),
        win: 0.5,
        draw: 0.1,
        loss: 0.4,
      };
    },
    gamesSave: ({ input }) => {
      if (failResult && input.status === "finished") {
        failResult = false;
        throw { kind: "database", message: "disk full" };
      }
      // As Rust: an online game is saved only under its online game id.
      if (isOnlineSetup(input.engineSetupJson)) {
        throw {
          kind: "invalidInput",
          message: "invalid input: an online game is saved with its online game id",
        };
      }
      if (input.id && onlineIds.has(input.id)) {
        throw {
          kind: "database",
          message: "an online game keeps its online_game_id, and only an online game has one",
        };
      }
      return putGame(input.id ?? `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`, input);
    },
    gamesSaveOnline: ({ input, onlineGameId, board, name }) => {
      if (!/^[0-9a-f]{32}$/.test(onlineGameId)) {
        throw {
          kind: "invalidInput",
          message: `invalid input: not an online game id: ${JSON.stringify(onlineGameId)}`,
        };
      }
      if (!/^[0-9a-f]{32}$/.test(board) || !name.trim() || name.length > 200 || /\p{Cc}/u.test(name)) {
        throw { kind: "invalidInput", message: "invalid input: a board id and its name must be well made" };
      }
      if (input.id != null) {
        throw {
          kind: "invalidInput",
          message: "invalid input: an online game's row is found by its online game id",
        };
      }
      if (input.mode !== "two_player" || !isOnlineSetup(input.engineSetupJson)) {
        throw { kind: "invalidInput", message: "invalid input: only an online game has an online game id" };
      }
      const row = [...onlineIds].find(([, gid]) => gid === onlineGameId)?.[0];
      const old = row === undefined ? undefined : games.get(row);
      // An older save never overwrites a newer one.
      if (
        old &&
        (input.plyCount < old.plyCount || (old.status === "finished" && input.status === "in_progress"))
      ) {
        return old.id;
      }
      const id = row ?? `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`;
      onlineIds.set(id, onlineGameId);
      onlineBoards.set(id, { board, name });
      putGame(id, input);
      // A save that changes nothing of the game (only its board's name) keeps its time, as Rust does.
      const saved = games.get(id);
      if (
        old &&
        saved &&
        old.pgn === input.pgn &&
        old.status === input.status &&
        old.termination === (input.termination ?? null) &&
        old.plyCount === input.plyCount
      )
        saved.updatedAt = old.updatedAt;
      return id;
    },
    gamesList: ({ limit, offset, search, opponent }) => {
      const wanted = search?.trim().toLowerCase() ?? "";
      if (wanted.length > 100)
        throw { kind: "invalidInput", message: "invalid input: a search is at most 100 characters" };
      // As Rust looks: the board name, the game id, the online game id or a player's name holds it.
      const holds = (g: GameRecord_Serialize) =>
        [
          onlineBoards.get(g.id)?.name,
          g.id,
          onlineIds.get(g.id),
          imported.get(g.id)?.sourceId,
          g.white,
          g.black,
        ].some((t) => t?.toLowerCase().includes(wanted));
      // The two tabs: games played here, and games brought in from Chess.com.
      const inTab = (g: GameRecord_Serialize) =>
        opponent === "here" ? !imported.has(g.id) : opponent === "chesscom" ? imported.has(g.id) : true;
      return [...games.values()]
        .filter((g) => inTab(g) && (!wanted || holds(g)))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(offset, offset + limit)
        .map((g) => ({
          id: g.id,
          status: g.status,
          mode: g.mode,
          white: g.white,
          black: g.black,
          result: g.result,
          termination: g.termination ?? null,
          plyCount: g.plyCount,
          createdAt: g.createdAt,
          updatedAt: g.updatedAt,
          online: onlineIds.has(g.id),
          onlineGameId: onlineIds.get(g.id) ?? null,
          name: onlineBoards.get(g.id)?.name ?? null,
          ...(imported.has(g.id) && {
            source: "chesscom",
            sourceId: imported.get(g.id)?.sourceId,
            sourceDetailsJson: g.engineSetupJson ?? undefined,
          }),
        }));
    },
    gamesGet: ({ id }) => {
      const game = games.get(id);
      if (!game) throw { kind: "notFound", message: `not found: game ${id}` };
      return game;
    },
    gamesLatestUnfinished: () =>
      [...games.values()]
        .filter((g) => g.status === "in_progress" && g.mode === "vs_engine")
        .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null,
    gamesDelete: ({ id }) => {
      imported.delete(id);
      onlineIds.delete(id);
      onlineBoards.delete(id);
      return games.delete(id);
    },
    importsAccount: () => chesscomAccount,
    chesscomLookup: ({ username }) => {
      const name = username.trim();
      if (name.toLowerCase() === "erik") return erikLookup({ latest: chesscomGames[0] });
      // The same account after a rename on Chess.com.
      if (name.toLowerCase() === "erik_the_red") {
        const found = erikLookup({ latest: chesscomGames[0] });
        return { ...found, player: { ...found.player, username: "Erik_The_Red" } };
      }
      throw { kind: "import", message: `No Chess.com player called ${name}, or the account was closed.` };
    },
    chesscomConnect: ({ accountId, username, games: list, marker }) => {
      // As Rust: the same account again (renamed) keeps where its sync was.
      const same = chesscomAccount?.accountId === accountId ? chesscomAccount : null;
      chesscomAccount = {
        source: "chesscom",
        accountId,
        username,
        lastEndTime: same?.lastEndTime ?? null,
        lastGameId: same?.lastGameId ?? null,
        connectedAt: same?.connectedAt ?? Date.now(),
        syncedAt: Date.now(),
      };
      // As Rust: the same account under a new name only takes the name.
      return same ? { added: 0, already: 0 } : keepImported(list, marker);
    },
    chesscomSyncPlan: () => {
      if (!chesscomAccount)
        throw { kind: "import", message: "Connect your Chess.com account in Settings first." };
      if (params.get("chesscom") === "busy")
        throw { kind: "import", message: "Chess.com is busy right now. Try again in a minute." };
      // As Rust: the months from the newest kept game's month (or two months back) on, oldest first.
      const fromTime = Date.now() - 61 * 86_400_000;
      const after = Math.max(chesscomAccount.lastEndTime ?? 0, fromTime);
      const months = [...new Set(chesscomGames.map((g) => monthKey(g.endTime)))]
        .filter((key) => key >= monthKey(after))
        .sort()
        .map((key) => ({ year: Number(key.slice(0, 4)), month: Number(key.slice(5)) }));
      const lastEnd = chesscomAccount.lastEndTime;
      return {
        accountId: chesscomAccount.accountId,
        username: chesscomAccount.username,
        renamedTo: null,
        fromTime,
        gapFrom: lastEnd !== null && lastEnd < fromTime ? lastEnd : null,
        months,
      };
    },
    chesscomMonthGames: ({ accountId, month, fromTime }) => {
      if (chesscomAccount?.accountId !== accountId)
        throw {
          kind: "import",
          message:
            "Another Chess.com account was connected during the sync, so nothing was saved. Sync again.",
        };
      // As Rust: the month's games after the newest one kept, by when they ended, then by id.
      const after = chesscomAccount.lastEndTime ?? 0;
      const kept = chesscomAccount.lastGameId ?? "";
      const key = `${month.year}-${String(month.month).padStart(2, "0")}`;
      return {
        games: chesscomGames.filter(
          (g) =>
            monthKey(g.endTime) === key &&
            g.endTime >= fromTime &&
            (g.endTime > after || (g.endTime === after && g.sourceId > kept)),
        ),
        leftOut: [],
      };
    },
    chesscomSave: ({ accountId, games: list, marker }) => {
      // As Rust: games fetched for one account never go into another.
      if (chesscomAccount?.accountId !== accountId)
        throw {
          kind: "import",
          message:
            "Another Chess.com account was connected during the sync, so nothing was saved. Sync again.",
        };
      const counts = keepImported(list, marker);
      if (chesscomAccount) chesscomAccount = { ...chesscomAccount, syncedAt: Date.now() };
      return counts;
    },
    importsDisconnect: ({ removeGames }) => {
      const account = chesscomAccount?.accountId;
      chesscomAccount = null;
      let removed = 0;
      for (const [id, row] of imported) {
        if (!removeGames || row.account !== account) continue;
        imported.delete(id);
        games.delete(id);
        removed += 1;
      }
      return removed;
    },
    gamesCountOlderThan: () => 0,
    gamesPurgeOlderThan: () => 0,
    // Puzzles: a tiny set, unsolved first (like the real store).
    puzzlesNext: ({ filter }) => {
      const matching = TEST_PUZZLES.filter(
        (p) =>
          p.rating >= filter.minRating &&
          p.rating <= filter.maxRating &&
          filter.themes.every((t) => p.themes.includes(t)),
      );
      return matching.find((p) => !solvedPuzzles.has(p.id)) ?? matching[0] ?? null;
    },
    // Learn → Tactics and mates: the first rounds of three topics (real lichess puzzles).
    puzzlesRound: ({ filter }) => roundFrom(TACTICS_TEST_PUZZLES, filter),
    puzzlesRecord: ({ puzzleId, solved }) => {
      if (solved) solvedPuzzles.add(puzzleId);
      return { puzzleId, solved: solvedPuzzles.has(puzzleId), attempts: 1, firstTriedAt: 0, lastTriedAt: 0 };
    },
    puzzlesForget: ({ puzzleId }) => solvedPuzzles.delete(puzzleId),
    puzzlesThemes: () => [
      { theme: "endgame", count: 1 },
      { theme: "middlegame", count: 1 },
      { theme: "mateIn1", count: 1 },
      { theme: "backRankMate", count: 1 },
    ],
    visionSaveSession: ({ session }) => {
      const id = `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`;
      const times = session.answers.map((a) => a.ms).sort((a, b) => a - b);
      const mid = Math.floor(times.length / 2);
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
        medianMs:
          times.length % 2 === 1
            ? (times[mid] ?? null)
            : Math.floor(((times[mid - 1] ?? 0) + (times[mid] ?? 0)) / 2),
      };
      visionSessions.push({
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
      const mine = visionSessions.filter((s) => s.summary.drill === drill);
      return {
        answers: mine.flatMap((s) => s.answers).slice(-2000),
        sessions: mine
          .map((s) => s.summary)
          .reverse()
          .slice(0, 20),
      };
    },
    visionOverview: () => {
      const latest = new Map<string, VisionSessionSummary_Serialize>();
      for (const s of visionSessions) latest.set(s.summary.drill, s.summary);
      return [...latest.values()];
    },
    myPuzzlesSave: ({ puzzles, today }) => {
      let added = 0;
      let again = 0;
      for (const input of puzzles) {
        const kept = [...myPuzzles.values()].find((p) => mistake(p) === mistake(input));
        if (kept) {
          const dueOn = kept.dueOn && kept.dueOn < today ? kept.dueOn : today;
          myPuzzles.set(kept.id, { ...kept, stage: 0, learned: false, dueOn });
          again += 1;
        } else {
          const id = `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`;
          myPuzzles.set(id, storedFrom(input, id, today));
          added += 1;
        }
      }
      return { added, again };
    },
    myPuzzlesList: () =>
      [...myPuzzles.values()]
        .map(withGame)
        .sort((a, b) =>
          a.learned !== b.learned
            ? Number(a.learned) - Number(b.learned)
            : (a.dueOn ?? "").localeCompare(b.dueOn ?? "") || a.createdAt - b.createdAt,
        ),
    myPuzzlesDueCount: ({ today }) =>
      [...myPuzzles.values()].filter((p) => !p.learned && p.dueOn !== null && (p.dueOn ?? "") <= today)
        .length,
    myPuzzlesRecord: ({ id, result, today }) => {
      const p = myPuzzles.get(id);
      if (!p) throw { kind: "notFound", message: `not found: puzzle ${id}` };
      if (p.learned || !p.dueOn || p.dueOn > today) {
        throw { kind: "invalidInput", message: `invalid input: puzzle ${id} is not due until ${p.dueOn}` };
      }
      const next = scheduleLikeTheBackend(p.stage, result, today);
      const updated: PersonalPuzzle_Serialize = {
        ...p,
        stage: next.stage,
        dueOn: next.dueOn,
        learned: next.dueOn === null,
        lapses: p.lapses + (result === "missed" ? 1 : 0),
        tries: p.tries + 1,
        reviewedAt: Date.now(),
      };
      myPuzzles.set(id, updated);
      myPuzzleTries.push({ id, result, today });
      return withGame(updated);
    },
    myPuzzlesDelete: ({ id }) => myPuzzles.delete(id),
    customPuzzlesList: () =>
      [...madePuzzles.values()].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id)),
    customPuzzlesCreate: ({ puzzle }) => {
      const id = `00000000-0000-7000-8000-${String(nextId++).padStart(12, "0")}`;
      const made = madePuzzle(puzzle, id, Date.now());
      madePuzzles.set(id, made);
      return made;
    },
    customPuzzlesUpdate: ({ id, puzzle }) => {
      const old = madePuzzles.get(id);
      if (!old) throw { kind: "notFound", message: `not found: puzzle ${id}` };
      const made = madePuzzle(puzzle, id, old.createdAt);
      madePuzzles.set(id, made);
      return made;
    },
    customPuzzlesDelete: ({ id }) => madePuzzles.delete(id),
    puzzlesStats: ({ levels }) =>
      levels.map((l) => ({
        total: TEST_PUZZLES.filter((p) => p.rating >= l.min && p.rating <= l.max).length,
        solved: TEST_PUZZLES.filter((p) => p.rating >= l.min && p.rating <= l.max && solvedPuzzles.has(p.id))
          .length,
      })),
  });

  // Android's Back: whoever listens decides (android/back.ts). Without a listener Android leaves the app.
  const tauri = (window as unknown as { __TAURI_INTERNALS__: { invoke: typeof invokeTauri } })
    .__TAURI_INTERNALS__;
  const invoke = tauri.invoke;
  tauri.invoke = ((command, args, options) => {
    if (command === "leave_app") leftApp += 1;
    else if (command === "plugin:app|register_listener")
      testHooks.back = (args as { handler: Channel }).handler.onmessage.bind(null, {});
    else return invoke(command, args, options);
    return Promise.resolve();
  }) as typeof invokeTauri;

  setAnalyserFactory(
    () =>
      new EngineAnalyser({
        engine: () => ({ id: 1, name: "Stockfish 19" }),
        createTransport: () => new MaterialEngineTransport(),
      }),
  );

  setTransportFactory(() => {
    if (params.get("engine") === "missing") {
      return {
        start: () => Promise.reject(new Error("engine program not found: /opt/8th-rank/stockfish")),
        send: () => Promise.resolve(),
        stop: () => Promise.resolve(),
      };
    }
    if (params.get("engine") === "deep")
      return new FakeEngineTransport({
        name: "Stockfish 19",
        depthMs: Number(params.get("depthMs") ?? 1100),
      });
    return new FakeEngineTransport({
      name: "Stockfish 19",
      thinkMs: params.get("engine") === "slow" ? 1500 : 30,
    });
  });
}

/** Hooks that need the mocked backend's state (set when the mocks are installed). */
const testHooks: {
  chat?: { me: number; receive: (event: ClassroomEvent_Serialize) => void };
  myPuzzleTries: () => { id: string; result: ReviewResult; today: string }[];
  sessionPuzzle?: (notice: PuzzleNotice) => void;
  back: () => void;
} = {
  myPuzzleTries: () => [],
  back: () => {
    leftApp += 1;
  },
};
let leftApp = 0;

const soundsPlayed: { kind: string; volume: number }[] = [];
/** When each sound was asked for (performance.now()), to check order and gaps. */
const soundTimes: { kind: string; at: number }[] = [];
/**
 * `?sound=broken`: as on a system whose audio cannot decode the app's sounds
 * (0.3.2's AppImage): the start-up check and every sound fail.
 */
const soundBroken = new URLSearchParams(window.location.search).get("sound") === "broken";
const decodeFailure = () => new DOMException("Unable to decode audio data", "EncodingError");
setAudioBackend({
  async play(sound, volume) {
    if (soundBroken) throw decodeFailure();
    soundsPlayed.push({ kind: sound.kind, volume });
    soundTimes.push({ kind: sound.kind, at: performance.now() });
  },
});
setStartDecoder(
  soundBroken
    ? async () => {
        throw decodeFailure();
      }
    : async () => undefined, // the real files are decoded by "this browser can decode every shipped sound"
);

const spoken: string[] = [];
setSpeechBackend({
  async say(text) {
    spoken.push(text);
  },
});

/** Speech sounds as the app's eSpeak NG gives them (fixture), else the plain letters. */
const fakeSounds = (text: string): string =>
  (soundFixture as Record<string, string>)[text] ?? text.toLowerCase().replace(/[^a-z0-9]/g, "");

// No microphone in the browser tests: listening "hears" scripted phrases, and
// the speech model starts not downloaded (the download is instant).
const toHear: string[] = [];
let modelInstalled = false;
let voiceHold: Promise<void> | null = null;
let releaseVoiceHold: (() => void) | null = null;
setListeningBackend({
  status: async () => ({
    listening: { installed: modelInstalled, downloadMb: modelInstalled ? 0 : 148 },
    speaking: { installed: modelInstalled, downloadMb: modelInstalled ? 0 : 93 },
  }),
  async download(onProgress) {
    for (const percent of [0, 40]) onProgress(percent);
    if (voiceHold) await voiceHold;
    onProgress(100);
    modelInstalled = true;
  },
  async calibrate(onLevel) {
    for (const level of [0.012, 0.009, 0.008]) onLevel(level);
    await new Promise((done) => setTimeout(done, 50));
    return 0.008; // a quiet room with a little hiss
  },
  async listen(onEvent) {
    onEvent({ kind: "speaking" });
    await new Promise((done) => setTimeout(done, 50));
    onEvent({ kind: "thinking" });
    return toHear.shift() ?? "";
  },
  cancel: async () => {},
  cue: async () => {},
  devices: async () => ({ microphone: "Test microphone", speaker: "Test speaker" }),
  sounds: async (texts) => texts.map(fakeSounds),
});

// Updates: what the check finds comes from `?update=…`; nothing is downloaded.
const updateMode = new URLSearchParams(window.location.search).get("update") ?? "none";
const openedUrls: string[] = [];
/** Every name the window told Rust (online_my_name), in order. */
const myNames: (string | null)[] = [];
let updateChecks = 0;
let restarts = 0;
let prepares = 0;
let quits = 0;
const requiredMode = updateMode.startsWith("required");
let installHold: Promise<void> | null = null;
let releaseHold: (() => void) | null = null;
let releaseCheckHold: (() => void) | null = null;
let checkHold: Promise<void> | null =
  new URLSearchParams(window.location.search).get("updateCheck") === "held"
    ? new Promise((done) => {
        releaseCheckHold = done;
      })
    : null;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What a release marked critical starts its notes with (its CHANGELOG section's "### Critical"). */
const CRITICAL_NOTES = "### Critical\n\n- Fixes a problem that could lose the games of the last day.\n\n";
/** What a release marked required starts its notes with (its CHANGELOG section's "### Required"). */
const REQUIRED_NOTES = "### Required\n\n- Fixes a way to cheat in online games.\n\n";

const OFFERED: AvailableUpdate = {
  currentVersion: "0.1.0",
  version: "0.3.1",
  notes: `${updateMode === "critical" ? CRITICAL_NOTES : requiredMode ? REQUIRED_NOTES : ""}### Added\n\n- In-app updates.\n- Clickable links in Settings.`,
  critical: updateMode === "critical" || requiredMode,
  required: requiredMode,
  date: "2026-12-20T10:00:00Z",
  releaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1",
  install:
    updateMode === "manual" || updateMode === "required-manual"
      ? {
          kind: "deb",
          canInstall: false,
          reason:
            "8th Rank was installed from its .deb package, which only your system's package manager can update (it asks for your administrator password). Download the new .deb from the release page and open it.",
        }
      : { kind: updateMode === "windows" ? "windowsSetup" : "appImage", canInstall: true, reason: null },
};

setUpdaterBackend({
  async check() {
    updateChecks += 1;
    if (checkHold) await checkHold;
    await pause(50);
    switch (updateMode) {
      case "available":
      case "windows":
      case "critical":
      case "manual":
      case "backup-fails":
      case "bad-signature":
      case "required":
      case "required-manual":
      case "required-unconfirmed":
      case "required-backup-fails":
        return { kind: "available", ...OFFERED };
      case "offline":
        return { kind: "unreachable", reason: "error sending request: dns error" };
      case "error":
        throw {
          kind: "update",
          message:
            "update error: a newer version is published, but not for this kind of computer (Linux, aarch64); see the release page",
        };
      default:
        return { kind: "upToDate", current: "0.1.0" };
    }
  },
  async download(_version, onProgress) {
    for (const percent of [0, 40]) {
      onProgress({ percent });
      await pause(30);
    }
    if (installHold) await installHold;
    if (updateMode === "bad-signature") {
      throw { kind: "update", message: "update error: signature verification failed" };
    }
    onProgress({ percent: 100 });
  },
  async backUp() {
    await pause(30);
    if (updateMode === "backup-fails" || updateMode === "required-backup-fails") {
      throw {
        kind: "backup",
        message:
          "backup failed: the update was not installed, because a backup of your data could not be made first: disk full",
      };
    }
  },
  async install(_version, withoutBackup) {
    await pause(30);
    return {
      version: "0.3.1",
      previousVersion: "0.1.0",
      backupPath: withoutBackup
        ? null
        : `${DATA_DIR}/backups/pre-update-0.1.0-to-0.3.1-20261220-100000-000.db`,
      previousReleaseUrl: "https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.1.0",
    };
  },
  async restart() {
    restarts += 1;
  },
  async prepare() {
    prepares += 1;
    await pause(50);
    if (updateMode === "required-unconfirmed") {
      throw { kind: "update", message: "update error: signature verification failed" };
    }
    return { version: "0.3.1", confirmed: updateMode === "required-manual" ? "published" : "downloaded" };
  },
  async quit() {
    quits += 1;
  },
});

setLinkOpener(async (url) => {
  openedUrls.push(url);
});

// The clipboard: what is copied is recorded (both browsers, no permissions needed).
const copied: string[] = [];
setClipboardWriter(async (text) => {
  copied.push(text);
});

// Online play: Rust's side stood in for (onlineMock.ts); a rename renames the board's saved games.
const onlineMock = installOnlineMock(new URLSearchParams(window.location.search), {
  onRenamed: (board, name) => renameBoardRows?.(board, name),
});
setOnlineBackend(onlineMock.backend);

// Error reports: Rust's part (scrubbing, fingerprint) is tested in Rust; here
// a report is built the same shape, and the relay is faked.
const errorReportMode = new URLSearchParams(window.location.search).get("errorReport") ?? "sent";
const sentReports: ErrorReport[] = [];
const forgottenReports: string[] = [];
let onPanic: (() => void) | null = null;

function fakeFingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (const c of text) {
    a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0;
    b = Math.imul(b ^ c.charCodeAt(0), 2246822519) >>> 0;
  }
  return (a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0")).slice(0, 16);
}

function fakeReport(
  kind: ErrorReport["error"]["kind"],
  module: string,
  message: string,
  stack: string,
): ErrorReport {
  return {
    schema: 1,
    app: {
      version: "0.1.0",
      os: "linux",
      osVersion: "ubuntu 24.04",
      arch: "x86_64",
      installKind: "appImage",
    },
    error: {
      kind,
      module: module.toLowerCase().replace(/[^a-z0-9]+/g, "-") || "app",
      message: message.slice(0, 500),
      stack: stack.split("\n").slice(0, 40).join("\n"),
      fingerprint: fakeFingerprint(`${kind}${module}${message}`),
    },
    test: true,
  };
}

const waitingReports: ErrorReport[] =
  errorReportMode === "panic"
    ? [
        fakeReport(
          "panic",
          "updates",
          "called `Option::unwrap()` on a `None` value",
          "at src/updates.rs:512:30",
        ),
      ]
    : [];

setErrorReportBackend({
  prepare: async (kind, module, message, stack) => fakeReport(kind, module, message, stack),
  async send(report) {
    await pause(150);
    if (errorReportMode === "fail") {
      throw { kind: "errorReport", message: "error report: the report could not be sent (offline)" };
    }
    sentReports.push(report);
    const issue = errorReportMode === "repeat" ? 45 : 123;
    return {
      issue,
      url: `https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/${issue}`,
      repeat: errorReportMode === "repeat",
    };
  },
  pending: async () => [...waitingReports],
  async forget(fingerprint) {
    forgottenReports.push(fingerprint);
    const at = waitingReports.findIndex((r) => r.error.fingerprint === fingerprint);
    if (at >= 0) waitingReports.splice(at, 1);
  },
  async onPending(onReport) {
    onPanic = onReport;
    return () => {
      onPanic = null;
    };
  },
  testMode: async () => true,
  async testPanic() {
    waitingReports.push(
      fakeReport("panic", "engine", "a test panic (EIGHTH_RANK_TEST_ERRORS)", "at src/commands.rs:1:1"),
    );
    onPanic?.();
  },
});

// Report an issue and Request a feature: the relay is faked; what Rust adds is fixed.
const userReportMode = new URLSearchParams(window.location.search).get("userReport") ?? "sent";
const sentUserReports: { kind: UserReportKind; title: string; description: string }[] = [];
let userReportTries = 0;
const USER_REPORT_FAILURES: Record<string, UserReportOutcome> = {
  offline: { kind: "offline" },
  "too-many-now": { kind: "tooMany", limit: "now" },
  "too-many-you": { kind: "tooMany", limit: "you" },
  "too-many-today": { kind: "tooMany", limit: "today" },
  refused: { kind: "refused", reason: "title is not valid" },
  unavailable: { kind: "unavailable" },
};
setUserReportBackend({
  about: async () => ({ version: "0.1.0", os: "linux", arch: "x86_64" }),
  async send(title, description, kind) {
    await pause(150);
    userReportTries += 1;
    const failure =
      userReportMode === "fail-then-send"
        ? userReportTries === 1
          ? USER_REPORT_FAILURES.offline
          : undefined
        : USER_REPORT_FAILURES[userReportMode];
    if (failure) return failure;
    sentUserReports.push({ kind, title, description });
    const issue = kind === "feature" ? 322 : 321;
    return { kind: "sent", issue, url: `https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/${issue}` };
  },
});

window.__eighthRankE2e = {
  online: onlineMock.hooks,
  sentUserReports: () => [...sentUserReports],
  copied: () => [...copied],
  back: () => testHooks.back(),
  leftApp: () => leftApp,
  myPuzzleTries: () => testHooks.myPuzzleTries(),
  sessionPuzzle: (notice) => testHooks.sessionPuzzle?.(notice),
  sentReports: () => [...sentReports],
  forgottenReports: () => [...forgottenReports],
  openedUrls: () => [...openedUrls],
  myNames: () => [...myNames],
  updateChecks: () => updateChecks,
  restarts: () => restarts,
  prepares: () => prepares,
  quits: () => quits,
  releaseUpdateCheck() {
    releaseCheckHold?.();
    checkHold = null;
  },
  holdInstall() {
    installHold = new Promise((done) => {
      releaseHold = done;
    });
  },
  releaseInstall() {
    releaseHold?.();
    installHold = null;
  },
  holdVoiceDownload() {
    voiceHold = new Promise((done) => {
      releaseVoiceHold = done;
    });
  },
  releaseVoiceDownload() {
    releaseVoiceHold?.();
    voiceHold = null;
  },
  soundsPlayed: () => [...soundsPlayed],
  soundTimes: () => [...soundTimes],
  spoken: () => [...spoken],
  hear: (...phrases) => void toHear.push(...phrases),
  installVoicePack() {
    modelInstalled = true;
  },
  soundUrls: { ...BUILT_IN_SOUNDS },
  startComputerGameFrom(fen, color) {
    useGameStore.getState().startGame({ color, level: 1 });
    useGameStore.setState((s) => ({
      game: newGame(fen),
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
    }));
  },
  startFriendGameFrom(fen, minutes, increment) {
    useGameStore.getState().startFriendGame({ timeControl: { minutes, increment }, turnBoard: false });
    useGameStore.setState((s) => ({
      game: newGame(fen),
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
    }));
  },
  setFen(fen) {
    useGameStore.setState((s) => ({
      game: newGame(fen),
      mode: "two_player",
      pendingPromotion: null,
      boardSync: s.boardSync + 1,
      generation: s.generation + 1,
    }));
  },
};
