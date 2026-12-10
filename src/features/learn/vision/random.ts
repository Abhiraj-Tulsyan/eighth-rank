/**
 * A small seedable random number generator (mulberry32), so every drill can be
 * replayed exactly in tests. The state is one 32-bit number: a session keeps
 * it and makes a new `Rng` from it for each step.
 */
export class Rng {
  state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  /** A number in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [0, n). */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  /** One item, each equally likely. Throws on an empty list (a bug in the caller). */
  pick<T>(list: readonly T[]): T {
    if (list.length === 0) throw new Error("nothing to pick from");
    return list[this.int(list.length)] as T;
  }

  /** One item, with probability proportional to its weight (all weights > 0). */
  weighted<T>(list: readonly T[], weight: (item: T) => number): T {
    const total = list.reduce((sum, item) => sum + weight(item), 0);
    let at = this.next() * total;
    for (const item of list) {
      at -= weight(item);
      if (at < 0) return item;
    }
    return this.pick(list); // rounding left nothing chosen
  }

  /** A shuffled copy (Fisher–Yates). */
  shuffle<T>(list: readonly T[]): T[] {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.int(i + 1);
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  }
}

/** A fresh seed for a real session (tests pass their own). */
export function randomSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}
