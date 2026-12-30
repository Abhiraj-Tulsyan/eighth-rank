import { clearMocks } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockCommands } from "@/lib/bindings";
import {
  DEFAULT_SETTINGS,
  SETTING_DEFINITIONS,
  settingsFromEntries,
  useSettingsStore,
} from "./settingsStore";

beforeEach(() => {
  useSettingsStore.setState({ settings: { ...DEFAULT_SETTINGS }, loaded: false, saveError: null });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => clearMocks());

describe("settingsFromEntries", () => {
  it("uses defaults when nothing is stored", () => {
    expect(settingsFromEntries([])).toEqual(DEFAULT_SETTINGS);
  });

  it("starts Android at two lines with depth 9 and leaves desktop defaults intact", () => {
    expect(settingsFromEntries([], "android")).toMatchObject({ engineLineCount: 2, analysisDepth: 9 });
    expect(settingsFromEntries([])).toMatchObject({ engineLineCount: 3, analysisDepth: 15 });
  });

  it.each([
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 3],
    [5, 3],
    [0, 2],
    [6, 2],
    [1.5, 2],
  ])("uses the Android limit for %s saved lines", (saved, expected) => {
    const entries = [{ key: "analysis.lines", valueJson: String(saved) }];
    expect(settingsFromEntries(entries, "android").engineLineCount).toBe(expected);
    if (saved >= 1 && saved <= 5 && Number.isInteger(saved))
      expect(settingsFromEntries(entries).engineLineCount).toBe(expected);
  });

  it("reads stored values", () => {
    expect(
      settingsFromEntries([
        { key: "appearance.colorScheme", valueJson: '"dark"' },
        { key: "board.coordinates", valueJson: "false" },
      ]),
    ).toEqual({ ...DEFAULT_SETTINGS, colorScheme: "dark", boardCoordinates: false });
  });

  it("falls back to the default for unreadable values, and ignores unknown keys", () => {
    const settings = settingsFromEntries([
      { key: "appearance.colorScheme", valueJson: '"purple"' },
      { key: "board.coordinates", valueJson: "{not json" },
      { key: "from.a.newer.version", valueJson: "42" },
    ]);
    expect(settings).toEqual(DEFAULT_SETTINGS);
    expect(console.warn).toHaveBeenCalledTimes(2);
  });

  it("accepts only whole-number volumes from 0 to 100", () => {
    const volume = (valueJson: string) =>
      settingsFromEntries([{ key: "sound.volume", valueJson }]).soundVolume;
    expect(volume("0")).toBe(0);
    expect(volume("100")).toBe(100);
    expect(volume("35")).toBe(35);
    for (const bad of ["-1", "101", "50.5", '"loud"', "true", "null"]) {
      expect(volume(bad)).toBe(DEFAULT_SETTINGS.soundVolume);
    }
  });

  it("validates the new-game choices and the retention years", () => {
    const read = (key: string, valueJson: string) => settingsFromEntries([{ key, valueJson }]);
    expect(read("play.level", "8").newGameLevel).toBe(8);
    expect(read("play.level", "9").newGameLevel).toBe(DEFAULT_SETTINGS.newGameLevel);
    expect(read("play.color", '"random"').newGameColor).toBe("random");
    expect(read("play.color", '"green"').newGameColor).toBe(DEFAULT_SETTINGS.newGameColor);
    expect(read("display.evalBar", "false").showEvalBar).toBe(false);
    expect(read("display.evalBar", '"no"').showEvalBar).toBe(DEFAULT_SETTINGS.showEvalBar);
    expect(read("display.engineLines", "true").showEngineLines).toBe(true);
    expect(read("analysis.lines", "5").engineLineCount).toBe(3);
    expect(read("analysis.lines", "6").engineLineCount).toBe(DEFAULT_SETTINGS.engineLineCount);
    expect(read("analysis.lines", "0").engineLineCount).toBe(DEFAULT_SETTINGS.engineLineCount);
    expect(read("analysis.depth", "28").analysisDepth).toBe(28);
    // Older builds went up to 40: those choices become the deepest one offered now.
    expect(read("analysis.depth", "29").analysisDepth).toBe(28);
    expect(read("analysis.depth", "40").analysisDepth).toBe(28);
    expect(read("analysis.depth", "4").analysisDepth).toBe(DEFAULT_SETTINGS.analysisDepth);
    expect(read("analysis.depth", "41").analysisDepth).toBe(DEFAULT_SETTINGS.analysisDepth);
    expect(read("analysis.engine", "5").analysisEngineId).toBe(5);
    expect(read("analysis.engine", "null").analysisEngineId).toBeNull();
    expect(read("analysis.engine", "-1").analysisEngineId).toBe(DEFAULT_SETTINGS.analysisEngineId);
    expect(read("analysis.engine", "1.5").analysisEngineId).toBe(DEFAULT_SETTINGS.analysisEngineId);
    expect(read("display.moveFeedback", "false").showMoveFeedback).toBe(false);
    expect(DEFAULT_SETTINGS.showMoveFeedback).toBe(true);
    expect(read("display.safetyView", "true").showSafetyView).toBe(true);
    expect(read("display.safetyView", '"yes"').showSafetyView).toBe(false);
    expect(DEFAULT_SETTINGS.showSafetyView).toBe(false); // off until switched on (owner, 2026-12-11)
    expect(read("games.keepYears", "5").gamesKeepYears).toBe(5);
    expect(read("games.keepYears", "-1").gamesKeepYears).toBe(0);
    expect(DEFAULT_SETTINGS.gamesKeepYears).toBe(0); // forever by default
  });

  it("validates the choices for a game between two people: minutes 1–180, seconds 0–60, or no clock", () => {
    const time = (valueJson: string) =>
      settingsFromEntries([{ key: "play.friend.timeControl", valueJson }]).friendTimeControl;
    expect(DEFAULT_SETTINGS.friendTimeControl).toEqual({ minutes: 10, increment: 0 });
    expect(time('{"minutes":5,"increment":3}')).toEqual({ minutes: 5, increment: 3 });
    expect(time('{"minutes":180,"increment":60}')).toEqual({ minutes: 180, increment: 60 });
    expect(time('{"minutes":1,"increment":0}')).toEqual({ minutes: 1, increment: 0 });
    expect(time("null")).toBeNull(); // no clock
    for (const bad of [
      '{"minutes":0,"increment":0}',
      '{"minutes":181,"increment":0}',
      '{"minutes":2.5,"increment":0}',
      '{"minutes":5,"increment":61}',
      '{"minutes":5,"increment":-1}',
      '{"minutes":"5","increment":3}',
      '{"minutes":5}',
      '"5+3"',
      "300",
    ]) {
      expect(time(bad), bad).toEqual(DEFAULT_SETTINGS.friendTimeControl);
    }
    const turn = (valueJson: string) =>
      settingsFromEntries([{ key: "play.friend.turnBoard", valueJson }]).friendTurnBoard;
    expect(DEFAULT_SETTINGS.friendTurnBoard).toBe(false); // off by default (owner, 2026-12-11)
    expect(turn("true")).toBe(true);
    expect(turn('"yes"')).toBe(false);
  });

  it("validates the choices for an online game: always a clock, and white, black or random", () => {
    const read = (key: string, valueJson: string) => settingsFromEntries([{ key, valueJson }]);
    expect(DEFAULT_SETTINGS.onlineTimeControl).toEqual({ minutes: 10, increment: 0 });
    expect(read("play.online.timeControl", '{"minutes":5,"increment":3}').onlineTimeControl).toEqual({
      minutes: 5,
      increment: 3,
    });
    // Online games always have a clock.
    expect(read("play.online.timeControl", "null").onlineTimeControl).toEqual(
      DEFAULT_SETTINGS.onlineTimeControl,
    );
    expect(read("play.online.timeControl", '{"minutes":0,"increment":0}').onlineTimeControl).toEqual(
      DEFAULT_SETTINGS.onlineTimeControl,
    );
    expect(DEFAULT_SETTINGS.onlineColor).toBe("random");
    expect(read("play.online.color", '"black"').onlineColor).toBe("black");
    expect(read("play.online.color", '"green"').onlineColor).toBe("random");
  });

  it("the opponent: Stockfish until Maia is chosen; Maia's rating is one it offers", () => {
    const read = (key: string, valueJson: string) => settingsFromEntries([{ key, valueJson }]);
    expect(DEFAULT_SETTINGS).toMatchObject({ newGameOpponent: "stockfish", newGameMaiaRating: 1000 });
    expect(read("play.opponent", '"maia"').newGameOpponent).toBe("maia");
    expect(read("play.opponent", '"leela"').newGameOpponent).toBe("stockfish");
    expect(read("play.maiaRating", "2600").newGameMaiaRating).toBe(2600);
    for (const bad of ["1100", "3000", '"1200"', "null"])
      expect(read("play.maiaRating", bad).newGameMaiaRating).toBe(1000);
  });

  it("keeps database keys stable", () => {
    // Changing a key would silently reset users' settings after an update.
    expect(Object.fromEntries(Object.entries(SETTING_DEFINITIONS).map(([k, d]) => [k, d.key]))).toEqual({
      colorScheme: "appearance.colorScheme",
      boardCoordinates: "board.coordinates",
      soundEnabled: "sound.enabled",
      soundVolume: "sound.volume",
      gamesKeepYears: "games.keepYears",
      newGameColor: "play.color",
      newGameLevel: "play.level",
      newGameOpponent: "play.opponent",
      newGameMaiaRating: "play.maiaRating",
      friendTimeControl: "play.friend.timeControl",
      friendTurnBoard: "play.friend.turnBoard",
      onlineTimeControl: "play.online.timeControl",
      onlineColor: "play.online.color",
      showEvalBar: "display.evalBar",
      showEngineLines: "display.engineLines",
      engineLineCount: "analysis.lines",
      analysisDepth: "analysis.depth",
      analysisEngineId: "analysis.engine",
      showMoveFeedback: "display.moveFeedback",
      showSafetyView: "display.safetyView",
      listenKey: "blindfold.listenKey",
      voiceReady: "blindfold.voiceReady",
      computerVoice: "blindfold.computerVoice",
      voiceOffered: "blindfold.voiceOffered",
      updatesCheckOnStart: "updates.checkOnStart",
      updatesLaterVersion: "updates.laterVersion",
      errorReportsAutoSend: "errorReports.autoSend",
      basicsProgress: "learn.basics",
      tacticsProgress: "learn.tactics",
      drawsProgress: "learn.draws",
      puzzleChoice: "puzzles.choice",
      reviewOfferAfterGame: "review.offerAfterGame",
      // Read by Rust too (src-tauri/src/commands.rs, CALL_MICROPHONE_SETTING).
      callMicrophone: "call.microphone",
      callSpeaker: "call.speaker",
      onlineView: "online.view",
      // Read by Rust too (src-tauri/src/commands.rs, PLAYER_NAME_SETTING).
      playerName: "player.name",
      playerNameAsked: "player.nameAsked",
    });
  });

  it('your name: read cleaned as friends see it; no name ("") when it is not text or nothing is left', () => {
    const read = (valueJson: string) => settingsFromEntries([{ key: "player.name", valueJson }]).playerName;
    expect(DEFAULT_SETTINGS.playerName).toBe("");
    expect(DEFAULT_SETTINGS.playerNameAsked).toBe(false);
    expect(read('"  Asha   Rao "')).toBe("Asha Rao");
    expect(read('"\\u202e\\u200b"')).toBe("");
    expect(read("42")).toBe("");
    expect(read('"abcdefghijklmnopqrstuvwxyz"')).toBe("abcdefghijklmnopqrst");
  });

  it("Learn → Tactics and mates progress: read when well formed, else no progress", () => {
    const read = (valueJson: string) =>
      settingsFromEntries([{ key: "learn.tactics", valueJson }]).tacticsProgress;
    expect(DEFAULT_SETTINGS.tacticsProgress).toEqual({ done: [], topics: {} });
    expect(read('{"done":["forks"],"topics":{"pins":{"round":2,"results":[true,false],"best":7}}}')).toEqual({
      done: ["forks"],
      topics: { pins: { round: 2, results: [true, false], best: 7 } },
    });
    expect(read('{"done":"forks","topics":{}}')).toEqual({ done: [], topics: {} });
    expect(read("null")).toEqual({ done: [], topics: {} });
  });

  it("Learn → Basics progress: read when well formed, else no progress", () => {
    const read = (valueJson: string) =>
      settingsFromEntries([{ key: "learn.basics", valueJson }]).basicsProgress;
    expect(DEFAULT_SETTINGS.basicsProgress).toEqual({ done: [], steps: {} });
    expect(read('{"done":["board"],"steps":{"rook":["first"]}}')).toEqual({
      done: ["board"],
      steps: { rook: ["first"] },
    });
    expect(read('{"done":"board"}')).toEqual({ done: [], steps: {} });
    expect(read("[1,2]")).toEqual({ done: [], steps: {} });
  });

  it("Learn → Theoretical draws progress: its own key, read like the Basics'", () => {
    const entries = [
      { key: "learn.draws", valueJson: '{"done":["rook-pawn"],"steps":{"philidor":["third-rank"]}}' },
      { key: "learn.basics", valueJson: '{"done":["board"],"steps":{}}' },
    ];
    expect(DEFAULT_SETTINGS.drawsProgress).toEqual({ done: [], steps: {} });
    expect(settingsFromEntries(entries).drawsProgress).toEqual({
      done: ["rook-pawn"],
      steps: { philidor: ["third-rank"] },
    });
    expect(settingsFromEntries(entries).basicsProgress.done).toEqual(["board"]);
    expect(settingsFromEntries([{ key: "learn.draws", valueJson: "7" }]).drawsProgress).toEqual({
      done: [],
      steps: {},
    });
  });

  it("Puzzles: the level, phase and theme chosen last; Easy at first, and when they cannot be read", () => {
    const read = (valueJson: string) =>
      settingsFromEntries([{ key: "puzzles.choice", valueJson }]).puzzleChoice;
    const first = { level: "easy", phase: null, theme: null };
    expect(DEFAULT_SETTINGS.puzzleChoice).toEqual(first);
    for (const choice of [
      { level: "expert", phase: "endgame", theme: "fork" },
      { level: "beginner", phase: null, theme: "mateIn1" },
    ])
      expect(read(JSON.stringify(choice))).toEqual(choice);
    for (const bad of [
      '{"level":"grandmaster","phase":null,"theme":null}',
      '{"level":"hard","phase":"fork","theme":null}',
      '{"level":"hard","phase":null,"theme":7}',
      '{"level":"hard"}',
      '"hard"',
      "null",
    ])
      expect(read(bad)).toEqual(first);
  });

  it("offers the game review after every game unless switched off", () => {
    expect(DEFAULT_SETTINGS.reviewOfferAfterGame).toBe(true);
    const read = (raw: string) =>
      settingsFromEntries([{ key: "review.offerAfterGame", valueJson: raw }]).reviewOfferAfterGame;
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
    expect(read("1")).toBe(true); // unreadable: the default
  });

  it("checks for updates at start-up unless switched off", () => {
    expect(DEFAULT_SETTINGS.updatesCheckOnStart).toBe(true);
    const read = (raw: string) =>
      settingsFromEntries([{ key: "updates.checkOnStart", valueJson: raw }]).updatesCheckOnStart;
    expect(read("false")).toBe(false);
    expect(read("true")).toBe(true);
    expect(read('"no"')).toBe(true); // unreadable: the default
  });

  it("remembers which version's update dialog was answered Later", () => {
    expect(DEFAULT_SETTINGS.updatesLaterVersion).toBeNull();
    const read = (raw: string) =>
      settingsFromEntries([{ key: "updates.laterVersion", valueJson: raw }]).updatesLaterVersion;
    expect(read('"0.5.1"')).toBe("0.5.1");
    expect(read("null")).toBeNull();
    // Unreadable: the default (no version answered).
    expect(read('""')).toBeNull();
    expect(read("5")).toBeNull();
    expect(read(JSON.stringify("9".repeat(65)))).toBeNull();
  });

  it("the listening key is any key the app does not use, stored in lower case", () => {
    const read = (value: string) =>
      settingsFromEntries([{ key: "blindfold.listenKey", valueJson: JSON.stringify(value) }]).listenKey;
    expect(DEFAULT_SETTINGS.listenKey).toBe("i");
    expect(read("j")).toBe("j");
    expect(read("F2")).toBe("F2");
    expect(read("`")).toBe("`");
    for (const taken of ["ArrowLeft", "Home", "End", "Escape", "Enter", " ", "Tab", "J", ""]) {
      expect(read(taken)).toBe("i"); // refused: the default stays
    }
  });
});

describe("settings store", () => {
  it("loads from the backend", async () => {
    mockCommands({ settingsGetAll: () => [{ key: "appearance.colorScheme", valueJson: '"light"' }] });
    await useSettingsStore.getState().load();
    expect(useSettingsStore.getState().settings.colorScheme).toBe("light");
    expect(useSettingsStore.getState().loaded).toBe(true);
  });

  it("saves a change under its stable key as JSON", async () => {
    const calls = mockCommands({ settingsSet: () => null });
    expect(await useSettingsStore.getState().update("colorScheme", "dark")).toBe(true);
    expect(useSettingsStore.getState().settings.colorScheme).toBe("dark");
    expect(calls.calls).toEqual([
      { command: "settingsSet", args: { key: "appearance.colorScheme", valueJson: '"dark"' } },
    ]);
  });

  it("reverts and explains when saving fails", async () => {
    mockCommands({
      settingsSet: () => {
        throw { kind: "database", message: "database error: disk full" };
      },
    });
    expect(await useSettingsStore.getState().update("boardCoordinates", false)).toBe(false);
    expect(useSettingsStore.getState().settings.boardCoordinates).toBe(true);
    expect(useSettingsStore.getState().saveError).toBe("database error: disk full");
  });

  /** A database that answers one save at a time, when told to. */
  const slowDatabase = (before: unknown) => {
    const db = { sent: [] as string[], stored: JSON.stringify(before), answer: (_ok: boolean) => {} };
    mockCommands({
      settingsSet: ({ key, valueJson }) => {
        db.sent.push(`${key}=${valueJson}`);
        return new Promise<null>((resolve, reject) => {
          db.answer = (ok) => {
            if (ok) db.stored = valueJson;
            ok ? resolve(null) : reject({ kind: "database", message: "database is locked" });
          };
        });
      },
    });
    return db;
  };

  it("another setting does not wait for a save on its way", async () => {
    const db = slowDatabase(3);
    const { update } = useSettingsStore.getState();
    void update("newGameLevel", 5);
    void update("newGameLevel", 6);
    void update("newGameColor", "black");
    expect(db.sent).toEqual(["play.level=5", 'play.color="black"']);
  });

  it.each([
    ["all are kept", [true, true, true], 6],
    ["the first fails", [false, true, true], 6],
    ["the last fails", [true, true, false], 7],
    ["the last two fail", [true, false, false], 5],
    ["all fail", [false, false, false], 3],
  ])("three quick changes: the app shows what the database holds (%s)", async (_, answers, held) => {
    const db = slowDatabase(DEFAULT_SETTINGS.newGameLevel);
    const { update } = useSettingsStore.getState();
    const saves = [5, 7, 6].map((level) => update("newGameLevel", level));
    for (const [i, ok] of answers.entries()) {
      expect(db.sent).toEqual(["play.level=5", "play.level=7", "play.level=6"].slice(0, i + 1));
      // The newest choice is shown until its own save has failed.
      expect(useSettingsStore.getState().settings.newGameLevel).toBe(6);
      db.answer(ok);
      expect(await saves[i]).toBe(ok);
    }
    expect(useSettingsStore.getState().settings.newGameLevel).toBe(held);
    expect(db.stored).toBe(String(held));
    // Only the newest choice counts: once it is saved, nothing is wrong.
    expect(useSettingsStore.getState().saveError).toBe(answers.at(-1) ? null : "database is locked");
  });

  it("a change that cannot be saved leaves a newer change of another setting alone", async () => {
    const db = slowDatabase(DEFAULT_SETTINGS.newGameLevel);
    const { update } = useSettingsStore.getState();
    const level = update("newGameLevel", 7);
    const failLevel = db.answer;
    const color = update("newGameColor", "black");
    db.answer(true);
    await color;
    failLevel(false);
    expect(await level).toBe(false);
    expect(useSettingsStore.getState()).toMatchObject({
      settings: { newGameLevel: DEFAULT_SETTINGS.newGameLevel, newGameColor: "black" },
      saveError: "database is locked",
    });
  });

  it("another setting that is saved later leaves the message about a failed one", async () => {
    const db = slowDatabase(DEFAULT_SETTINGS.newGameLevel);
    const { update } = useSettingsStore.getState();
    const color = update("newGameColor", "black");
    const saveColor = db.answer;
    const level = update("newGameLevel", 7);
    db.answer(false);
    await level;
    saveColor(true);
    await color;
    expect(useSettingsStore.getState().saveError).toBe("database is locked");
  });

  it("a change made after a failed one goes back to what the database holds too", async () => {
    const db = slowDatabase(DEFAULT_SETTINGS.newGameLevel);
    const { update } = useSettingsStore.getState();
    for (const [level, ok, held] of [
      [5, true, 5],
      [7, false, 5],
      [6, false, 5],
    ] as const) {
      const save = update("newGameLevel", level);
      db.answer(ok);
      await save;
      expect(useSettingsStore.getState().settings.newGameLevel).toBe(held);
    }
  });

  it("reports non-object errors too", async () => {
    mockCommands({
      settingsSet: () => {
        throw "offline";
      },
    });
    await useSettingsStore.getState().update("colorScheme", "light");
    expect(useSettingsStore.getState().saveError).toBe("offline");
  });

  it("one setting saved in the end does not hide that another was not, for the same reason", async () => {
    const answers = new Map<string, (saved: boolean) => void>();
    mockCommands({
      settingsSet: ({ key, valueJson }) =>
        new Promise<null>((resolve, reject) => {
          answers.set(`${key} ${valueJson}`, (saved) =>
            saved ? resolve(null) : reject(new Error("disk full")),
          );
        }),
    });
    const { update } = useSettingsStore.getState();
    const [first, second, other] = [
      update("soundVolume", 36),
      update("soundVolume", 37),
      update("boardCoordinates", false),
    ];
    answers.get("sound.volume 36")?.(false);
    await first;
    answers.get("board.coordinates false")?.(false);
    await other;
    answers.get("sound.volume 37")?.(true);
    await second;
    const { settings, saveError } = useSettingsStore.getState();
    expect(settings).toMatchObject({ soundVolume: 37, boardCoordinates: true });
    expect(saveError).toBe("disk full");
    // The next change clears it, also of another setting.
    const next = update("soundVolume", 40);
    expect(useSettingsStore.getState().saveError).toBeNull();
    answers.get("sound.volume 40")?.(true);
    await next;
    expect(useSettingsStore.getState().saveError).toBeNull();
  });
});
