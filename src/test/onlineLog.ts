/**
 * Builds online-game logs for tests: each call adds one stamped frame from one
 * seat, with that seat's next sequence number (from 1), and a move gets the
 * next ply on its own. Nothing here decides a rule: the tests say what the
 * rules expect.
 */
import type { EventBody, GameSetup, LogEvent, Seat } from "@/features/online/log";

export const FIVE_PLUS_THREE: GameSetup = {
  timeControl: { minutes: 5, increment: 3 },
  creatorColor: "white",
};

export class LogBuilder {
  readonly events: LogEvent[] = [];
  private seqs: Record<Seat, number> = { creator: 0, joiner: 0 };
  private plies = 0;

  /** A frame from `seat` stamped at `stamp`; returns its sequence number. */
  add(seat: Seat, stamp: number, body: EventBody): number {
    this.seqs[seat] += 1;
    const seq = this.seqs[seat];
    this.events.push({ sender: seat, seq, stamp, body });
    return seq;
  }

  /** A move for the next ply (or for `ply`), with the mover's think time. */
  move(seat: Seat, stamp: number, uci: string, think = 0, ply?: number): number {
    const at = ply ?? this.plies;
    if (ply === undefined) this.plies += 1;
    return this.add(seat, stamp, { type: "move", ply: at, uci, thinkMs: think });
  }

  /** A draw offer, made with the plies played so far. */
  offer(seat: Seat, stamp: number): number {
    return this.add(seat, stamp, { type: "drawOffer", ply: this.plies });
  }

  /** Moves alternating from `first`, each `gap` ms after the last, each thought for `think` ms. */
  moves(first: Seat, startStamp: number, ucis: readonly string[], gap = 1000, think = 900): number {
    let seat = first;
    let stamp = startStamp;
    for (const uci of ucis) {
      this.move(seat, stamp, uci, think);
      seat = seat === "creator" ? "joiner" : "creator";
      stamp += gap;
    }
    return stamp - gap;
  }
}
