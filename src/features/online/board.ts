/**
 * The board check of online play (protocol 2; owner, 2026-12-12: "compare the
 * whole board after every move"). Every move carries the fingerprint of the
 * position after it, as the sender's window worked it out, and every `sync`
 * the fingerprint of the sender's current position. This window works out the
 * same with its own chess (chessops) and compares; the first difference stops
 * the game on both sides (a `boardMismatch` message): the two apps no longer
 * play the same game, and a mismatch is never mended silently.
 *
 * A fingerprint is the SHA-256 of the FEN's first four fields (placement,
 * side to move, castling, en passant as chessops writes it: only when a pawn
 * can really take en passant), its first 8 bytes as 16 hex digits. Two
 * different positions share one by chance with odds of 2⁻⁶⁴ (about 5 × 10⁻²⁰)
 * per comparison. It is a check against bugs and changed apps, not a secret:
 * Rust only carries the bytes (src-tauri/src/online/message.rs, BOARD_LEN).
 */
import type { Game } from "@/features/game/game";
import { sha256, toHex } from "@/lib/sha256";
import type { LogEvent } from "./log";

/** Bytes kept of the SHA-256. */
export const BOARD_BYTES = 8;

/** A FEN's first four fields: placement, side to move, castling, en passant. */
export const fen4 = (fen: string): string => fen.split(" ").slice(0, 4).join(" ");

/** The fingerprint of the position a FEN describes (16 hex digits). */
export function boardOfFen(fen: string): string {
  return toHex(sha256(new TextEncoder().encode(fen4(fen))).subarray(0, BOARD_BYTES));
}

/** The board after the game's first `plies` moves (the starting position's for 0). */
export function boardAfter(game: Game, plies: number): string {
  const move = plies > 0 ? game.moves[plies - 1] : undefined;
  return boardOfFen(move ? move.fenAfter : game.startFen);
}

/** Where the boards first differ, as a `boardMismatch` message says it. */
export interface Mismatch {
  /** The moves played when it was found. */
  ply: number;
  on: "move" | "sync";
}

/**
 * The first move in `events` whose fingerprint is not this window's board
 * after it (`game`, the game the log describes). Only the move the game took
 * for each ply counts (a second copy of a ply is not played). A move without
 * a fingerprint does not match: protocol 2 requires one.
 */
export function moveMismatch(game: Game, events: readonly LogEvent[]): Mismatch | null {
  const firstOfPly = new Map<number, LogEvent>();
  for (const e of events) {
    if (e.body.type !== "move") continue;
    const seen = firstOfPly.get(e.body.ply);
    if (!seen || e.seq < seen.seq) firstOfPly.set(e.body.ply, e);
  }
  for (let ply = 0; ply < game.moves.length; ply++) {
    const e = firstOfPly.get(ply);
    const body = e?.body;
    if (!body || body.type !== "move" || body.uci !== game.moves[ply]?.uci) continue;
    if (body.board !== boardAfter(game, ply + 1)) return { ply: ply + 1, on: "move" };
  }
  return null;
}

/** The friend's position in its latest `sync`, when this window has played as far: does it match? */
export function syncMismatch(game: Game, friend: { plies: number; board: string } | null): Mismatch | null {
  if (!friend || friend.plies > game.moves.length) return null;
  return friend.board === boardAfter(game, friend.plies) ? null : { ply: friend.plies, on: "sync" };
}
