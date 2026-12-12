/**
 * The online soak (run by `pnpm online:soak`, never in `pnpm e2e:app`): two
 * real apps play random legal games for ONLINE_SOAK_MINUTES while the chaos
 * proxies break their connections at random (seeded by ONLINE_SOAK_SEED).
 * After each game and at the end, with the network healed, both apps must
 * show the same moves and the same log: nothing lost, nothing doubled.
 * ONLINE_APP_A and ONLINE_APP_B can be two different builds.
 */
import { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import type { NormalMove } from "chessops/types";
import { makeSquare, parseSquare } from "chessops/util";
import { afterAll, describe, expect, it } from "vitest";
import { seededRandom } from "../scripts/online/chaos-proxy.mjs";
import { clickSquares, moves, playMove } from "./driver";
import {
  clickStill,
  clickTestId,
  exists,
  expectSameGame,
  type Label,
  type Online,
  type Seat,
  startGame,
  startOnline,
  waitForMoves,
} from "./online";

const SOAK = process.env.ONLINE_SOAK === "1";
const MINUTES = Number(process.env.ONLINE_SOAK_MINUTES ?? "10");
const SEED = Number(process.env.ONLINE_SOAK_SEED ?? "1");
/** A game that has not ended by then is resigned, so a soak sees many games, rematches and ends. */
const MAX_PLIES = 60;
/** How long a move may take to reach the other app while the network is being broken. */
const SYNC_MS = 120_000;

let online: Online | undefined;
afterAll(async () => {
  await online?.stop();
}, 120_000);

/** The position after the moves an app shows. */
function positionOf(sans: string[]): Chess {
  const pos = Chess.default();
  for (const san of sans) {
    const move = parseSan(pos, san);
    if (!move)
      throw new Error(`the app showed a move that is not legal here: ${san} after ${sans.join(" ")}`);
    pos.play(move);
  }
  return pos;
}

/** A random legal move as squares to click (castling as the king's two steps); null when the game is over. */
function randomMove(pos: Chess, random: () => number): [string, string] | null {
  const all: NormalMove[] = [];
  for (const [from, dests] of pos.allDests()) for (const to of dests) all.push({ from, to });
  if (all.length === 0) return null;
  // Promotions open a dialog; play them only when nothing else is legal (then as a queen, below).
  const quiet = all.filter((m) => !isPromotion(pos, m));
  const pool = quiet.length > 0 ? quiet : all;
  const move = pool[Math.floor(random() * pool.length)] as NormalMove;
  let to = move.to;
  const piece = pos.board.get(move.from);
  if (piece?.role === "king" && pos.board.get(move.to)?.color === piece.color) {
    // chessops writes castling as king takes rook; the board takes the king's two steps.
    to = (move.to > move.from ? move.from + 2 : move.from - 2) as typeof to;
  }
  return [makeSquare(move.from), makeSquare(to)];
}

function isPromotion(pos: Chess, move: NormalMove): boolean {
  const piece = pos.board.get(move.from);
  const rank = move.to >> 3;
  return piece?.role === "pawn" && (rank === 0 || rank === 7);
}

/** The faults the soak uses, each switched on for a while (then cleared), on one side. */
const FAULTS = [
  "drop",
  "cut-after-send",
  "cut-before-send",
  "offline",
  "halfopen",
  "stall",
  "slow",
  "loss",
  "slice",
  "random-drops",
] as const;
type Fault = (typeof FAULTS)[number];

interface Summary {
  seed: number;
  minutes: number;
  games: number;
  plies: number;
  faults: Record<Fault, number>;
  connections: Record<Label, number>;
}

describe.runIf(SOAK)("soak: random games under random faults", () => {
  it(
    `plays for ${MINUTES} minutes and both apps end with the same games`,
    async () => {
      const random = seededRandom(SEED);
      const pick = <T>(items: readonly T[]) => items[Math.floor(random() * items.length)] as T;
      const summary: Summary = {
        seed: SEED,
        minutes: MINUTES,
        games: 0,
        plies: 0,
        faults: Object.fromEntries(FAULTS.map((f) => [f, 0])) as Record<Fault, number>,
        connections: { A: 0, B: 0 },
      };
      // A higher per-address limit than the real 30 a minute: every connection here comes from 127.0.0.1.
      online = await startOnline({ connectionsPerMinute: 1_000, seed: SEED });
      const o = online;
      const timers = new Set<ReturnType<typeof setTimeout>>();
      const later = (ms: number, work: () => void) => {
        const timer = setTimeout(() => {
          timers.delete(timer);
          work();
        }, ms);
        timers.add(timer);
      };

      /** Breaks one side's connection for a while. */
      const breakSomething = (seat: Seat) => {
        const fault = pick(FAULTS);
        summary.faults[fault]++;
        const p = seat.proxy;
        const forMs = 2_000 + Math.floor(random() * 8_000);
        switch (fault) {
          case "drop":
            p.drop();
            break;
          case "cut-after-send":
          case "cut-before-send":
            p.cut(fault === "cut-after-send" ? "after-send" : "before-send");
            break;
          case "offline":
            p.offline(forMs / 1000);
            break;
          case "halfopen":
            p.halfOpen();
            break;
          case "stall":
            p.stall(forMs / 1000);
            break;
          case "slow":
            p.set({ both: { delayMs: 100 + Math.floor(random() * 700), jitterMs: 100 } });
            later(forMs, () => p.set({ both: { delayMs: 0, jitterMs: 0 } }));
            break;
          case "loss":
            p.set({ both: { lossPercent: 10 + Math.floor(random() * 30) } });
            later(forMs, () => p.set({ both: { lossPercent: 0 } }));
            break;
          case "slice":
            p.set({ both: { sliceBytes: 1 + Math.floor(random() * 16) } });
            later(forMs, () => p.set({ both: { sliceBytes: 0 } }));
            break;
          case "random-drops":
            p.set({ randomDropsPerMinute: 10 });
            later(forMs * 2, () => p.set({ randomDropsPerMinute: 0 }));
            break;
        }
      };

      const deadline = Date.now() + MINUTES * 60_000;
      let white: Label = "A";
      await startGame(o, { time: "15+10", color: "white" });
      while (Date.now() < deadline) {
        // One game: random legal moves with random thinking, and now and then a fault.
        for (let ply = 0; ply < MAX_PLIES && Date.now() < deadline; ply++) {
          const shown = await moves(o.A.app);
          const pos = positionOf(shown);
          const move = randomMove(pos, random);
          if (!move || (await exists(o.A.app, "online-result"))) break;
          const mover = pos.turn === "white" ? o[white] : o[white === "A" ? "B" : "A"];
          const other = mover === o.A ? o.B : o.A;
          await new Promise((r) => setTimeout(r, Math.floor(random() * 1_500)));
          if (random() < 0.25) breakSomething(random() < 0.5 ? mover : other);
          if (isPromotion(pos, { from: parseSquare(move[0]) ?? 0, to: parseSquare(move[1]) ?? 0 })) {
            await clickSquares(mover.app, move[0], move[1]);
            await clickStill(mover.app, '[aria-label="Promote to queen"]');
            await waitForMoves(mover.app, shown.length + 1);
          } else await playMove(mover.app, move[0], move[1]);
          await waitForMoves(other.app, shown.length + 1, SYNC_MS);
          summary.plies++;
        }
        // End it (if the rules did not): the side to move resigns; then both must agree.
        if (!(await exists(o.A.app, "online-result"))) {
          const plies = (await moves(o.A.app)).length;
          const toMove = plies % 2 === 0 ? o[white] : o[white === "A" ? "B" : "A"];
          // Before both have moved it can only be aborted; after that, resigned.
          if (await exists(toMove.app, "online-abort")) await clickTestId(toMove.app, "online-abort");
          else {
            await clickTestId(toMove.app, "online-resign");
            await clickTestId(toMove.app, "online-resign-confirm");
          }
        }
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        o.A.proxy.clear();
        o.B.proxy.clear();
        await Promise.all(
          [o.A, o.B].map((s) => s.app.waitUntil(() => exists(s.app, "online-result"), { timeout: SYNC_MS })),
        );
        await expectSameGame(o, SYNC_MS);
        summary.games++;
        if (Date.now() >= deadline) break;
        // Rematch: colours swap.
        await clickTestId(o.A.app, "online-card-rematch");
        await o.B.app.waitUntil(() => exists(o.B.app, "online-rematch-offer"), { timeout: SYNC_MS });
        await clickTestId(o.B.app, "online-rematch-accept");
        await o.A.app.waitUntil(
          async () => (await moves(o.A.app)).length === 0 && !(await exists(o.A.app, "online-result")),
          {
            timeout: SYNC_MS,
            timeoutMsg: "the rematch did not start",
          },
        );
        white = white === "A" ? "B" : "A";
      }
      summary.connections = {
        A: o.A.proxy.status().counters.connections,
        B: o.B.proxy.status().counters.connections,
      };
      console.warn(`[online soak] ${JSON.stringify(summary)}`);
      expect(summary.games).toBeGreaterThan(0);
    },
    MINUTES * 60_000 + 10 * 60_000,
  );
});
