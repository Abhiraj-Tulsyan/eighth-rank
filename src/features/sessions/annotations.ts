import type { DrawShape } from "@lichess-org/chessground/draw";
import { makeSquare, parseSquare } from "chessops/util";

/** Circles and arrows share one limit, also checked before sending or applying a packet. */
export const MAX_ANNOTATIONS = 12;

// Chessground mutates its array when drawing. Return a fresh copy even
// when rejecting the extra shape so the board restores the previous set.
export function annotationChange(previous: DrawShape[], next: DrawShape[]) {
  const annotationOverflow = next.length > MAX_ANNOTATIONS;
  return { shapes: [...(annotationOverflow ? previous : next)], annotationOverflow };
}

// Only coordinates and a known colour cross the connection. The two
// six-bit square numbers are equal for a circle. a1 is 0 and h8 is 63.
const brushes = ["green", "red", "blue", "yellow"];
export function pack({ orig, dest, brush }: DrawShape): number {
  const from = parseSquare(orig);
  const to = parseSquare(dest ?? orig);
  const colour = brushes.indexOf(brush ?? "green");
  if (from === undefined || to === undefined || colour < 0) throw new Error("Invalid drawing");
  return (colour << 12) | (from << 6) | to;
}

export function unpack(value: number): DrawShape {
  const orig = makeSquare((value >> 6) & 63);
  const dest = makeSquare(value & 63);
  const brush = brushes[value >> 12];
  if (!brush) throw new Error("Invalid drawing");
  return orig === dest ? { orig, brush } : { orig, dest, brush };
}
