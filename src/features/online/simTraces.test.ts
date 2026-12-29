// The simulator's games through the window's own rules (docs/online-testing.md §6.2, item 4).
//
// Rust's simulator (src-tauri/src/online/sim.rs, sim_impolite.rs) plays whole rooms with impolite
// players on a rough network: moves in the last second, resignations as the flag falls, draw
// offers and answers crossing moves, both pressing Rematch at once, going away in a time scramble.
// It records every Started, Log and Ended event each app's window got. Here both windows' logs go
// through the window's real rules (onlineStore.ts `readLog`, `stampedState`, `isFinal`, which run
// log.ts), as the window replays them, and:
//
// 1. a result, once final, never changes (in one life of the window, nor after the app restarts), and
//    a window that starts again shows it as final at once, also while the friend is away (#143);
// 2. both apps end every game with the same game: the same moves, the same end, the same clocks;
// 3. a settled log's clocks, once the horizon has passed its last frame, never change afterwards
//    (only unconfirmed stamps move them);
// 4. every game the apps went on from was a rematch both windows agreed to;
// 5. honest apps never see a move that is not legal, or boards that differ.
//
// The sample (src/test/fixtures/online-sim-traces.json.gz) is made by Rust and checked to be
// current there (`the_impolite_sample_is_current`), without the simulator's `late` fault: the
// window's finality relies on the relay's order (docs/online-testing.md §4.4, #69). One seed by hand: `replay_one_impolite_seed`
// (session_tests.rs) writes its trace, then SIM_TRACES=<file.json[.gz]> with this file.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { OnlineLogEntry, OnlineMessage, RoomSetup } from "./backend";
import type { GameEnd, OnlineGameState, Seat } from "./log";
import { confirmedEnd, gameSetup, isFinal, readLog, stampedState } from "./onlineStore";

/** A message as the trace keeps it (sim_impolite.rs `compact`). */
type Compact = [string, ...(number | string)[]];
type Op = [number, number, number | null, Compact] | [number, number];
type TraceEvent = ["g", number] | ["s", number] | ["e", string] | ["l", number, number, number | null, Op[]];
interface Room {
  seed: number;
  games: number;
  timeControl: { minutes: number; increment: number };
  creatorColor: "white" | "black";
  apps: TraceEvent[][];
}
interface Traces {
  format: number;
  rooms: Room[];
}

function message(c: Compact): OnlineMessage {
  const [kind, a, b, c3] = c;
  switch (kind) {
    case "m":
      return { type: "move", ply: Number(a), uci: String(b), thinkMs: Number(c3), board: "" };
    case "o":
      return { type: "drawOffer", ply: Number(a) };
    case "a":
      return { type: "drawAccept", offerSeq: Number(a) };
    case "d":
      return { type: "drawDecline", offerSeq: Number(a) };
    case "r":
      return { type: "resign" };
    case "x":
      return { type: "abort" };
    case "f":
      return { type: "flagClaim" };
    case "R":
      return { type: "rematchOffer" };
    case "A":
      return { type: "rematchAccept" };
    case "D":
      return { type: "rematchDecline" };
    case "l":
      return { type: "leave" };
    case "b":
      return { type: "boardMismatch", ply: Number(a), on: b as "move" | "sync" };
    default:
      throw new Error(`a message the trace does not know: ${kind}`);
  }
}

/** What a snapshot of the game is, for comparing: the moves, the end, the clocks. */
interface Game {
  moves: string[];
  end: GameEnd | null;
  left: OnlineGameState["clock"]["left"];
  history: number[];
  stoppedAt: number | null;
}
const gameOf = (s: OnlineGameState): Game => ({
  moves: s.game.moves.map((m) => m.uci),
  end: s.end,
  left: s.clock.left,
  history: s.clock.history,
  stoppedAt: s.clock.stoppedAt,
});

/** One window's game at one moment: the store's own view of the log Rust sent (onlineStore `withLog`). */
interface Snapshot {
  state: OnlineGameState;
  final: boolean;
  settled: boolean;
  /** The end the window remembers as final (`Session.finalEnd`). */
  finalEnd: string | null;
}
function snapshot(
  room: RoomSetup,
  game: number,
  role: Seat,
  entries: Map<string, OnlineLogEntry>,
  settled: boolean,
  horizon: number | null,
  before: string | null,
): Snapshot {
  const { log } = readLog([...entries.values()], role);
  const facts = { log, setup: gameSetup(room, game), horizon, settled, role };
  const finalEnd = confirmedEnd(facts, before);
  return { state: stampedState(facts), final: isFinal({ ...facts, finalEnd }), settled, finalEnd };
}

/** What the replay of one room found. */
interface Findings {
  problems: string[];
  ends: Record<string, number>;
  /** Ends shown before they were final (waiting for a confirmation), and ones that changed meanwhile. */
  waited: number;
  changedBeforeFinal: number;
  crossedDrawOffers: number;
  crossedRematchOffers: number;
  movesAfterTheirDeadline: number;
  snapshots: number;
}

/** Plays one app's window through its trace; returns each game's snapshots and its last held log. */
function replayApp(room: Room, app: number, f: Findings) {
  const role: Seat = app === 0 ? "creator" : "joiner";
  const setup: RoomSetup = { timeControl: room.timeControl, creatorColor: room.creatorColor };
  const say = (what: string) => f.problems.push(`seed ${room.seed}, ${role}: ${what}`);
  let life = 0;
  let current = 0;
  let entries = new Map<number, Map<string, OnlineLogEntry>>();
  /** Per game: the first final game seen (any life), the final one in this life, and the last held log. */
  const firstFinal = new Map<number, Game>();
  let finalInLife = new Map<number, Game>();
  /** The games shown as final, in any life. */
  const shownFinal = new Set<number>();
  /** The games this life of the window has shown. */
  let shownInLife = new Set<number>();
  const lastHeld = new Map<number, Snapshot>();
  /** The end each game's window remembers as final, in this life of the app. */
  const remembered = new Map<number, string | null>();
  const settledHistories = new Map<number, number[][]>();
  const shownEnds = new Map<number, string[]>();
  for (const ev of room.apps[app] ?? []) {
    if (ev[0] === "g") {
      // The app restarted: its window starts again (nothing remembered).
      life += 1;
      // Killed in the instant between showing something and writing its file: the friend's app sends
      // again what the file does not hold, so nothing is asked of this window until then.
      if (ev[1] === 1) shownFinal.clear();
      current = 0;
      entries = new Map();
      finalInLife = new Map();
      shownInLife = new Set();
      remembered.clear();
      continue;
    }
    if (ev[0] === "s") {
      current = ev[1];
      continue;
    }
    if (ev[0] === "e") continue;
    const [, game, settledBit, horizon, ops] = ev;
    const held = entries.get(game) ?? new Map<string, OnlineLogEntry>();
    entries.set(game, held);
    for (const op of ops) {
      const key = `${op[0]}:${op[1]}`;
      if (op.length === 2) held.delete(key);
      else
        held.set(key, {
          mine: op[0] === 1,
          seq: op[1],
          stamp: op[2],
          delivered: true,
          message: message(op[3]),
        });
    }
    const snap = snapshot(setup, game, role, held, settledBit === 1, horizon, remembered.get(game) ?? null);
    remembered.set(game, snap.finalEnd);
    lastHeld.set(game, snap);
    // The window replays only the game it shows (onlineStore `handle`): another game's log is chat only.
    if (game !== current) continue;
    f.snapshots += 1;
    const now = gameOf(snap.state);
    if (snap.state.end?.kind === "illegal" || snap.state.end?.kind === "mismatch") {
      say(`game ${game} stopped (${snap.state.end.kind}) in an honest room`);
    }
    if (snap.state.end && !snap.final) {
      f.waited += 1;
      const shown = shownEnds.get(game) ?? [];
      shown.push(JSON.stringify(snap.state.end));
      shownEnds.set(game, shown);
    }
    // Settled alone is not enough: a frame of the friend's stamped earlier and never announced (a
    // resignation sent while this app was away) can still end the game before a move of ours (#74).
    const lastStamp = snap.state.lastStamp;
    if (snap.settled && horizon !== null && lastStamp !== null && lastStamp < horizon) {
      const list = settledHistories.get(game) ?? [];
      list.push(now.history);
      settledHistories.set(game, list);
    }
    const before = finalInLife.get(game);
    if (!shownInLife.has(game) && shownFinal.has(game) && !snap.final) {
      say(
        `game ${game}: its final result is not final after a restart (life ${life}): ` +
          `${JSON.stringify(firstFinal.get(game))} → ${JSON.stringify(now)} (settled ${snap.settled}, horizon ${horizon})`,
      );
    }
    shownInLife.add(game);
    if (before && !snap.final) {
      say(
        `game ${game}: a final result became unconfirmed again (life ${life}): ${JSON.stringify(before)} → ` +
          `${JSON.stringify(now)} (settled ${snap.settled}, horizon ${horizon}, proof ${JSON.stringify(snap.state.proof)})`,
      );
    }
    if (snap.final) {
      if (before && JSON.stringify(before) !== JSON.stringify(now)) {
        say(
          `game ${game}: a final result changed (life ${life}): ${JSON.stringify(before)} → ${JSON.stringify(now)}`,
        );
      }
      const first = firstFinal.get(game);
      if (first && JSON.stringify(first) !== JSON.stringify(now)) {
        say(
          `game ${game}: the final result differs after a restart: ${JSON.stringify(first)} → ${JSON.stringify(now)}`,
        );
      }
      if (!first) {
        firstFinal.set(game, now);
        const end = JSON.stringify(snap.state.end);
        if ((shownEnds.get(game) ?? []).some((e) => e !== end)) f.changedBeforeFinal += 1;
      }
      finalInLife.set(game, now);
      shownFinal.add(game);
    }
  }
  return { lastHeld, settledHistories };
}

function replayRoom(room: Room, f: Findings): void {
  const apps = [0, 1].map((app) => replayApp(room, app, f));
  for (let game = 1; game <= room.games; game++) {
    const [a, b] = apps.map((x) => x.lastHeld.get(game));
    const where = `seed ${room.seed}, game ${game}`;
    if (!a || !b) {
      f.problems.push(`${where}: an app never held it`);
      continue;
    }
    if (!a.final || !b.final) {
      f.problems.push(`${where}: not final at the end (creator ${a.final}, joiner ${b.final})`);
    }
    const [ga, gb] = [gameOf(a.state), gameOf(b.state)];
    if (JSON.stringify(ga) !== JSON.stringify(gb)) {
      f.problems.push(
        `${where}: the apps hold different games: ${JSON.stringify(ga)} vs ${JSON.stringify(gb)}`,
      );
    }
    // A settled log's clocks, known up to its last frame, never change: each is where the final game's begin.
    for (const [app, x] of apps.entries()) {
      for (const history of x.settledHistories.get(game) ?? []) {
        if (JSON.stringify(history) !== JSON.stringify(ga.history.slice(0, history.length))) {
          f.problems.push(`${where}, app ${app}: a settled clock changed: ${history} vs ${ga.history}`);
          break;
        }
      }
    }
    // Rust went on to the next game only after a rematch both windows agree on.
    if (game < room.games && !(a.state.rematch.agreed && b.state.rematch.agreed)) {
      f.problems.push(`${where}: the next game started without a rematch log.ts agrees to`);
    }
    const end = a.state.end;
    const kind = end?.kind === "over" ? end.outcome.kind : (end?.kind ?? "none");
    f.ends[kind] = (f.ends[kind] ?? 0) + 1;
  }
}

function load(): Traces {
  const path = process.env.SIM_TRACES ?? join(__dirname, "../../test/fixtures/online-sim-traces.json.gz");
  const bytes = readFileSync(path);
  const text = path.endsWith(".gz") ? gunzipSync(bytes).toString("utf8") : bytes.toString("utf8");
  return JSON.parse(text) as Traces;
}

describe("the simulator's impolite games, replayed through the window's rules for both seats", () => {
  const traces = load();
  const f: Findings = {
    problems: [],
    ends: {},
    waited: 0,
    changedBeforeFinal: 0,
    crossedDrawOffers: 0,
    crossedRematchOffers: 0,
    movesAfterTheirDeadline: 0,
    snapshots: 0,
  };
  for (const room of traces.rooms) replayRoom(room, f);

  it("both apps end with the same games, every result final and never changed, the clocks agreeing", () => {
    // biome-ignore lint/suspicious/noConsole: what the sample covered, for the record (shown with --silent=false)
    console.log(
      `${traces.rooms.length} rooms, ${traces.rooms.reduce((n, r) => n + r.games, 0)} games, ` +
        `${f.snapshots} logs shown; ends ${JSON.stringify(f.ends)}; ` +
        `${f.waited} shown waiting for a confirmation, ${f.changedBeforeFinal} of them changed before final`,
    );
    expect(f.problems).toEqual([]);
  });
});
