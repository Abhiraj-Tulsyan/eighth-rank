/**
 * How many threads and how much memory (`Hash`, Stockfish's table of
 * positions it has searched, in MB) each engine gets, from the computer it
 * runs on. The owner's rules (2026-12-21), from measurements on a 24-thread
 * desktop and the owner's phone:
 *
 * - Analysis threads. A computer: all of them up to 4; above that half, at
 *   least 4 and at most 16. A phone: all but 2 (left for the screen, touch
 *   and sound while analysis is the only engine searching; the computer
 *   opponent's engine takes some while it thinks), at least 1 and at most 4.
 *   They are the threads the app may use (src-tauri/src/system.rs): on Linux
 *   and Android the processors it may run on (a `taskset`, a container's CPU
 *   set or quota), not every processor the computer has; on Windows and macOS
 *   every logical processor (Windows: of one processor group, at most 64),
 *   even where an affinity mask or a job object allows fewer. A phone's most
 *   is 4, not 6 (the owner, 2026-12-21), from the owner's realme Note 70
 *   (2 fast and 6 slow cores): 4 threads search as fast as 6 there (599k
 *   against 601k nodes a second); with Stockfish searching the whole time,
 *   23–24% of the screen's frames were janky at 6 threads (nice 5) against
 *   11% at 4 (0.9.6's 2 threads at nice 0: 8.5%); and each Stockfish 19
 *   thread holds about 29 MB, so 4 threads save about 58 MB.
 * - Analysis memory. A computer: 512 MB from 4 GB of memory, 256 MB from
 *   2 GB, else 128 MB. A phone: 256 MB from 6 GB, 128 MB from 3 GB, else
 *   64 MB (a 10 s search on the owner's phone fills 16 MB to 85% but 128 MB
 *   only to 15%).
 * - Analysis (the board, Sessions, the puzzle editor) gets both.
 * - The My puzzles review (and its check of a puzzle's moves): analysis's
 *   threads, at most 4, and analysis's memory.
 * - The computer opponent, levels 1–7: 2 threads (fewer if analysis has
 *   fewer) and 64 MB; they search for under a second. Level 8 (Maximum): half
 *   analysis's threads rounded up, at least 2 (never more than analysis's;
 *   on a phone that is levels 1–7's threads), and half its memory, never less
 *   than levels 1–7's 64 MB.
 * - Learn (the Endgames player, the Theoretical draws judge): 1 thread and
 *   64 MB on every device. The Draws judge searches a fixed depth from a
 *   fresh start, so the same position gets the same verdict on every device
 *   (what a search finds depends on its threads and its memory); the
 *   Endgames computer searches 300 ms, so its replies can vary. A drawn
 *   fortress searched on many threads takes far longer and its score drifts
 *   (8 threads: 52 s to depth 22, against 0.29 s on one).
 *
 * Every engine gets them the same way, the bundled Stockfish and engines the
 * person added: an option is sent only if the engine announces it, and kept
 * within the range the engine announces for it. They are sent when an engine
 * starts (the computer opponent's when a game's level needs other sizes):
 * Stockfish clears and rebuilds its whole table when its threads change, so
 * they never change from one position to the next.
 */
import { type EngineConnection, type EngineOption, errorMessage } from "@/engine/engineService";
import { commands, type Platform, type SystemResources } from "@/lib/bindings";
import { log } from "@/lib/log";
import { onTestReset } from "@/lib/resettable";

/**
 * What an engine is used for: analysis, the My puzzles review, the Learn
 * engine, the computer opponent at levels 1–7 and at level 8 (Maximum).
 */
export type EngineUse = "analysis" | "review" | "learn" | "opponent" | "maximumOpponent";

/** Every use, in the order the log names them. */
export const ENGINE_USES: readonly EngineUse[] = [
  "analysis",
  "review",
  "learn",
  "opponent",
  "maximumOpponent",
];

export interface EngineSizes {
  threads: number;
  /** `Hash` in MB (Stockfish's MB are MiB). */
  hashMb: number;
}

const GIB = 1024 ** 3;

/** The computer opponent's memory at levels 1–7, in MB. */
const OPPONENT_HASH_MB = 64;
/** The computer opponent's threads at levels 1–7 (fewer if analysis has fewer). */
const OPPONENT_THREADS = 2;
/** The review's threads at most. */
const REVIEW_MAX_THREADS = 4;
/** Learn's memory in MB, the same on every device. */
const LEARN_HASH_MB = 64;

/** Analysis's threads, from the threads the system lets the app use. */
export function engineThreads(platform: Platform, usable: number): number {
  const threads = Number.isFinite(usable) ? Math.max(1, Math.floor(usable)) : 1;
  if (platform === "android") return Math.min(4, Math.max(1, threads - 2));
  return threads <= 4 ? threads : Math.min(16, Math.max(4, Math.floor(threads / 2)));
}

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
  if (hasNominalGb(memoryBytes, 4)) return 512;
  if (hasNominalGb(memoryBytes, 2)) return 256;
  return 128;
}

/** The threads and memory for one use of an engine on this computer. */
export function engineSizes(resources: SystemResources, use: EngineUse): EngineSizes {
  const threads = engineThreads(resources.platform, resources.threads);
  const hashMb = analysisHashMb(resources.platform, resources.memoryBytes);
  switch (use) {
    case "analysis":
      return { threads, hashMb };
    case "review":
      return { threads: Math.min(threads, REVIEW_MAX_THREADS), hashMb };
    case "learn":
      return { threads: 1, hashMb: LEARN_HASH_MB };
    case "opponent":
      return { threads: Math.min(threads, OPPONENT_THREADS), hashMb: OPPONENT_HASH_MB };
    case "maximumOpponent":
      return {
        threads: Math.min(threads, Math.max(2, Math.ceil(threads / 2))),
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
