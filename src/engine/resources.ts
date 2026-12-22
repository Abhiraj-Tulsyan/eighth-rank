/**
 * How many threads and how much memory (`Hash`, Stockfish's table of
 * positions it has searched, in MB) each engine gets, from the device it runs
 * on. The owner's rules (2026-12-21, changed 2026-12-22):
 *
 * - Analysis (the board, Sessions, the puzzle editor, the My puzzles review).
 *   Threads: half of a computer's, rounded down, at most 4; all but 2 of a
 *   phone's, at most 4 from 4 GB of memory, else 2; at least 1. Memory: a
 *   computer 512 MB from 8 GB, 256 MB from 4 GB, else 128 MB; a phone 256 MB
 *   from 6 GB, 128 MB from 3 GB, else 64 MB.
 * - The computer opponent, levels 1–7: 2 threads (1 if the device can spare
 *   only one) and 64 MB; they search for under a second. Level 8 (Maximum): a
 *   quarter of a computer's threads, rounded, at least 2 (never more than it
 *   has) and at most 8; on a phone levels 1–7's. Half analysis's memory, at
 *   least 64 MB. It searches for a fixed time, where more threads do help.
 * - Learn (the Endgames player, the Theoretical draws judge): 1 thread and
 *   64 MB on every device. The judge searches a fixed depth from a fresh
 *   start, so a position gets the same verdict everywhere.
 *
 * Analysis searches to a fixed depth: more threads do more work for the same
 * depth, on average no sooner, and can get a simple endgame stuck. Half of a
 * computer's leaves the computer opponent room while both search. Measured on
 * a Core Ultra 9 285K (nine positions, depth 22, 3 lines): 0.98 s on 1
 * thread, 1.05 s on 2 and 1.38 s on 4 (geometric means); the slowest position
 * 2.4 s, 6.5 s and 18 s. An engine's memory also steps up at 3 threads and at 5.
 *
 * The sizes are sent when an engine starts (the computer opponent's when a
 * game's level needs other sizes), never from one position to the next:
 * Stockfish rebuilds its whole table when its threads change.
 */
import { type EngineConnection, type EngineOption, errorMessage } from "@/engine/engineService";
import { commands, type Platform, type SystemResources } from "@/lib/bindings";
import { log } from "@/lib/log";
import { onTestReset } from "@/lib/resettable";

/**
 * What an engine is used for: analysis (and the My puzzles review), the Learn
 * engine, the computer opponent at levels 1–7 and at level 8 (Maximum).
 */
export type EngineUse = "analysis" | "learn" | "opponent" | "maximumOpponent";

/** Every use, in the order the log names them. */
export const ENGINE_USES: readonly EngineUse[] = ["analysis", "learn", "opponent", "maximumOpponent"];

export interface EngineSizes {
  threads: number;
  /** `Hash` in MB (Stockfish's MB are MiB). */
  hashMb: number;
}

const GIB = 1024 ** 3;

/** The computer opponent's memory at levels 1–7, in MB. */
const OPPONENT_HASH_MB = 64;
/** Learn's memory in MB, the same on every device. */
const LEARN_HASH_MB = 64;

/**
 * Whether memory the system reports is that of a device sold with `gb` GB or
 * more. Firmware, graphics and the kernel keep part of it, so such a device
 * reports less (a "2 GB" phone 1.70 GiB, a "4 GB" laptop 3.6–3.9 GiB, a
 * "6 GB" phone 5.3–5.6 GiB): it counts from 0.83 × `gb` GiB.
 */
export function hasNominalGb(memoryBytes: number, gb: number): boolean {
  return memoryBytes >= (83 * gb * GIB) / 100;
}

/** Analysis's memory in MB (0 bytes, memory that could not be read: the smallest). */
export function analysisHashMb(platform: Platform, memoryBytes: number): number {
  if (platform === "android") {
    if (hasNominalGb(memoryBytes, 6)) return 256;
    if (hasNominalGb(memoryBytes, 3)) return 128;
    return 64;
  }
  if (hasNominalGb(memoryBytes, 8)) return 512;
  if (hasNominalGb(memoryBytes, 4)) return 256;
  return 128;
}

/** The threads and memory for one use of an engine on this device. */
export function engineSizes(resources: SystemResources, use: EngineUse): EngineSizes {
  const { platform, threads, memoryBytes } = resources;
  const phone = platform === "android";
  // A phone keeps 2 threads for the screen, touch and sound.
  const spare = phone ? Math.max(1, threads - 2) : threads;
  const opponentThreads = Math.min(2, spare);
  const hashMb = analysisHashMb(platform, memoryBytes);
  switch (use) {
    case "analysis":
      return {
        threads: phone
          ? Math.min(hasNominalGb(memoryBytes, 4) ? 4 : 2, spare)
          : Math.max(1, Math.min(4, Math.floor(threads / 2))),
        hashMb,
      };
    case "learn":
      return { threads: 1, hashMb: LEARN_HASH_MB };
    case "opponent":
      return { threads: opponentThreads, hashMb: OPPONENT_HASH_MB };
    case "maximumOpponent":
      return {
        threads: phone ? opponentThreads : Math.max(opponentThreads, Math.min(8, Math.round(threads / 4))),
        hashMb: Math.max(OPPONENT_HASH_MB, hashMb / 2),
      };
  }
}

/**
 * The `setoption`s for `sizes`, for the options the engine announced: only
 * spin options named Threads and Hash (in any case, sent as the engine spells
 * them), each kept within its announced range. Threads comes first: Stockfish
 * asks for Hash to be set after Threads.
 */
export function sizeOptions(announced: readonly EngineOption[], sizes: EngineSizes): Record<string, number> {
  const options: Record<string, number> = {};
  for (const [name, wanted] of [
    ["threads", sizes.threads],
    ["hash", sizes.hashMb],
  ] as const) {
    const option = announced.find((o) => o.name.toLowerCase() === name);
    if (option?.type !== "spin") continue;
    options[option.name] = Math.min(Math.max(wanted, option.min ?? wanted), option.max ?? wanted);
  }
  return options;
}

/** Sends an engine its threads and memory (nothing if it announces neither). */
export async function applySizes(connection: EngineConnection, sizes: EngineSizes): Promise<void> {
  const options = sizeOptions(connection.info.options, sizes);
  if (Object.keys(options).length > 0) await connection.configure(options);
}

/** When the app cannot say (unit tests without a mock): the smallest device of the kind it was built for. */
export const UNKNOWN_SYSTEM: SystemResources = {
  platform: import.meta.env.VITE_ANDROID === "1" ? "android" : "desktop",
  threads: 1,
  memoryBytes: 0,
};

let asked: Promise<SystemResources> | null = null;
onTestReset(() => {
  asked = null;
});

/** This computer's threads and memory, asked of the app once (they stay the same while it runs). */
export function systemResources(): Promise<SystemResources> {
  asked ??= Promise.resolve()
    .then(() => commands.systemResources())
    .then(
      (system) => {
        const sizes = ENGINE_USES.map((use) => {
          const s = engineSizes(system, use);
          return `${use} ${s.threads} threads and ${s.hashMb} MB`;
        });
        log(
          "info",
          `${system.platform}: ${system.threads} threads, ${(system.memoryBytes / GIB).toFixed(1)} GiB of memory; ` +
            `engines get: ${sizes.join(", ")}`,
        );
        return system;
      },
      (err) => {
        log("warn", `could not read this computer's threads and memory: ${errorMessage(err)}`);
        return UNKNOWN_SYSTEM;
      },
    );
  return asked;
}

/** The threads and memory for `use` on this computer. */
export async function loadEngineSizes(use: EngineUse): Promise<EngineSizes> {
  return engineSizes(await systemResources(), use);
}
