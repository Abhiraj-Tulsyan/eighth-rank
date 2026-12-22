/**
 * The owner's rules for engine threads and memory (2026-12-21), every edge,
 * and the way each option reaches an engine. Expected values are the rules'
 * own numbers; memory sizes are what real devices report (MemTotal is
 * physical memory less firmware's and the kernel's share).
 */
import { describe, expect, it, onTestFinished, vi } from "vitest";
import handshake from "@/engine/__fixtures__/stockfish-19-handshake.txt?raw";
import { EngineConnection, type EngineOption, parseOptionLine } from "@/engine/engineService";
import { FakeEngineTransport } from "@/engine/testing/fakeEngine";
import { COMPUTER_LEVELS } from "@/features/play/levels";
import { mockCommands, type Platform, type SystemResources } from "@/lib/bindings";
import { log } from "@/lib/log";
import { NodeTransport, stockfishAvailable } from "@/test/nodeStockfish";
import {
  analysisHashMb,
  applySizes,
  ENGINE_USES,
  type EngineSizes,
  type EngineUse,
  engineSizes,
  engineThreads,
  hasNominalGb,
  loadEngineSizes,
  sizeOptions,
  systemResources,
  UNKNOWN_SYSTEM,
} from "./resources";

vi.mock("@/lib/log", () => ({ log: vi.fn() }));

const GIB = 1024 ** 3;
const KIB = 1024;

const stockfish19: EngineOption[] = handshake
  .split("\n")
  .map(parseOptionLine)
  .filter((o): o is EngineOption => o !== null);

describe("threads on a computer: all up to 4, then half, at least 4, at most 16", () => {
  it.each([
    [1, 1],
    [2, 2],
    [3, 3],
    [4, 4],
    [5, 4],
    [6, 4],
    [7, 4],
    [8, 4],
    [9, 4],
    [10, 5],
    [12, 6],
    [16, 8],
    [20, 10],
    [24, 12],
    [32, 16],
    [33, 16],
    [64, 16],
    [128, 16],
  ])("%i usable threads: %i for the engine", (usable, expected) => {
    expect(engineThreads("desktop", usable)).toBe(expected);
  });
});

// At most 4 (the owner, 2026-12-21; it was 6): on the owner's realme Note 70 (8 cores) 4 threads
// search as fast as 6, and the screen had about half the janky frames. 5 cores are the last below
// the most, 6 the first at it.
describe("threads on a phone: all but 2, at least 1, at most 4", () => {
  it.each([
    [1, 1],
    [2, 1],
    [3, 1],
    [4, 2],
    [5, 3],
    [6, 4],
    [7, 4],
    [8, 4],
    [9, 4],
    [10, 4],
    [12, 4],
    [16, 4],
    [64, 4],
  ])("%i usable threads: %i for the engine", (usable, expected) => {
    expect(engineThreads("android", usable)).toBe(expected);
  });
});

describe("a thread count that makes no sense still gives one thread", () => {
  it.each([0, -3, Number.NaN, Number.POSITIVE_INFINITY])("%s", (usable) => {
    expect(engineThreads("desktop", usable)).toBe(1);
    expect(engineThreads("android", usable)).toBe(1);
  });
  it("a fraction counts its whole threads", () => {
    expect(engineThreads("desktop", 4.9)).toBe(4);
    // 5.9 is 5 threads (3 for the engine), not 6 (4).
    expect(engineThreads("android", 5.9)).toBe(3);
  });
});

describe("a device sold with N GB counts from 0.83 × N GiB", () => {
  // The rule's own edges: 2 GB from 1.66 GiB, 3 GB from 2.49, 4 GB from 3.32, 6 GB from 4.98.
  it.each([
    [2, 1.66],
    [3, 2.49],
    [4, 3.32],
    [6, 4.98],
  ])("%i GB from %f GiB, not a byte less", (gb, from) => {
    const edge = from * GIB;
    expect(hasNominalGb(Math.ceil(edge), gb)).toBe(true);
    expect(hasNominalGb(Math.floor(edge), gb)).toBe(false);
  });

  it.each([
    // [what the device reports, as sold]: each counts as what it was sold as, never as more.
    ['a "2 GB" phone reporting 1.70 GiB (7/8 of 2 GiB, 1.75, missed it)', 1.7 * GIB, 2],
    ['a "2 GB" phone (1,857,420 kB: 1.77 GiB)', 1_857_420 * KIB, 2],
    ['a "3 GB" phone (2.7 GiB)', 2.7 * GIB, 3],
    ['a "4 GB" laptop (3,884,476 kB: 3.70 GiB)', 3_884_476 * KIB, 4],
    ['the owner\'s "4 GB" phone, a realme Note 70 (3.7 GiB)', 3.7 * GIB, 4],
    ['a "6 GB" phone (5,605,152 kB: 5.35 GiB)', 5_605_152 * KIB, 6],
    ['an "8 GB" laptop (7.6 GiB)', 7.6 * GIB, 8],
  ])("%s", (_, bytes, soldAs) => {
    expect(hasNominalGb(bytes, soldAs)).toBe(true);
    // The next size up starts higher than any of these reports.
    const next = { 2: 3, 3: 4, 4: 6, 6: 8, 8: 12 }[soldAs] ?? soldAs + 1;
    expect(hasNominalGb(bytes, next)).toBe(false);
  });
});

describe("analysis memory on a computer: 512 MB from 4 GB, 256 MB from 2 GB, else 128 MB", () => {
  it.each([
    ["one byte from 3.32 GiB (counts as 4 GB)", Math.ceil(3.32 * GIB), 512],
    ["one byte under 3.32 GiB", Math.floor(3.32 * GIB), 256],
    ["one byte from 1.66 GiB (counts as 2 GB)", Math.ceil(1.66 * GIB), 256],
    ["one byte under 1.66 GiB", Math.floor(1.66 * GIB), 128],
    ["memory that could not be read (0)", 0, 128],
    ['a "4 GB" laptop (3,884,476 kB: 3.70 GiB)', 3_884_476 * KIB, 512],
    ['a "4 GB" laptop with 256 MB for graphics (3.6 GiB)', 3.6 * GIB, 512],
    ['a "4 GB" laptop with 512 MB for graphics (3.4 GiB)', 3.4 * GIB, 512],
    ['a "3 GB" laptop (2.8 GiB)', 2.8 * GIB, 256],
    ['a "2 GB" laptop (1,887,436 kB: 1.80 GiB)', 1_887_436 * KIB, 256],
    ['a "2 GB" laptop reporting 1.70 GiB', 1.7 * GIB, 256],
    ['a "1.5 GB" computer (1.4 GiB)', 1.4 * GIB, 128],
    ['a "1 GB" computer (0.95 GiB)', 0.95 * GIB, 128],
    ['an "8 GB" laptop (7.6 GiB)', 7.6 * GIB, 512],
    ['a "16 GB" desktop (16,304,184 kB: 15.5 GiB)', 16_304_184 * KIB, 512],
    ["this development computer (131,252,836 kB: 125 GiB)", 131_252_836 * KIB, 512],
  ])("%s: %i MB", (_, bytes, expected) => {
    expect(analysisHashMb("desktop", bytes)).toBe(expected);
  });
});

describe("analysis memory on a phone: 256 MB from 6 GB, 128 MB from 3 GB, else 64 MB", () => {
  it.each([
    ["one byte from 4.98 GiB (counts as 6 GB)", Math.ceil(4.98 * GIB), 256],
    ["one byte under 4.98 GiB", Math.floor(4.98 * GIB), 128],
    ["one byte from 2.49 GiB (counts as 3 GB)", Math.ceil(2.49 * GIB), 128],
    ["one byte under 2.49 GiB", Math.floor(2.49 * GIB), 64],
    ["memory that could not be read (0)", 0, 64],
    ['a "6 GB" phone (5.3 GiB)', 5.3 * GIB, 256],
    ['a "6 GB" phone (5,605,152 kB: 5.35 GiB)', 5_605_152 * KIB, 256],
    ['a "6 GB" phone (5.6 GiB)', 5.6 * GIB, 256],
    ['an "8 GB" phone (7.4 GiB)', 7.4 * GIB, 256],
    ['a "12 GB" phone (11.2 GiB)', 11.2 * GIB, 256],
    ['a "4 GB" phone (3.6 GiB): a computer would get 512', 3.6 * GIB, 128],
    ["the owner's realme Note 70 (3.7 GiB)", 3.7 * GIB, 128],
    ['a "3 GB" phone (2.7 GiB)', 2.7 * GIB, 128],
    ['a "2 GB" phone (1,857,420 kB: 1.77 GiB)', 1_857_420 * KIB, 64],
    ['a "2 GB" phone (1.70 GiB)', 1.7 * GIB, 64],
    ['a "1.5 GB" phone (1.4 GiB)', 1.4 * GIB, 64],
    ['a "1 GB" phone (0.9 GiB)', 0.9 * GIB, 64],
  ])("%s: %i MB", (_, bytes, expected) => {
    expect(analysisHashMb("android", bytes)).toBe(expected);
  });
});

/** [threads, Hash in MB] for analysis, the review, Learn, levels 1–7 and level 8. */
type Row = [number, number];

describe("whole devices: what each engine gets", () => {
  const device = (platform: Platform, threads: number, memoryBytes: number): SystemResources => ({
    platform,
    threads,
    memoryBytes,
  });
  it.each<[string, SystemResources, Row, Row, Row, Row, Row]>([
    // name, device, analysis, review, learn, levels 1–7, level 8
    [
      "a 32-thread desktop with 64 GB",
      device("desktop", 32, 62.7 * GIB),
      [16, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [8, 256],
    ],
    [
      "the 24-thread development desktop",
      device("desktop", 24, 131_252_836 * KIB),
      [12, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [6, 256],
    ],
    [
      "a 20-thread desktop with 32 GB",
      device("desktop", 20, 31.2 * GIB),
      [10, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [5, 256],
    ],
    [
      "a 16-thread laptop with 16 GB",
      device("desktop", 16, 16_304_184 * KIB),
      [8, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [4, 256],
    ],
    [
      "a 10-thread laptop with 16 GB",
      device("desktop", 10, 15.5 * GIB),
      [5, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [3, 256],
    ],
    [
      "an 8-thread laptop with 8 GB",
      device("desktop", 8, 7.6 * GIB),
      [4, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [2, 256],
    ],
    [
      "a 4-thread laptop with 4 GB",
      device("desktop", 4, 3_884_476 * KIB),
      [4, 512],
      [4, 512],
      [1, 64],
      [2, 64],
      [2, 256],
    ],
    [
      "a 3-thread laptop with 3 GB",
      device("desktop", 3, 2.8 * GIB),
      [3, 256],
      [3, 256],
      [1, 64],
      [2, 64],
      [2, 128],
    ],
    [
      "a 2-thread laptop with 2 GB",
      device("desktop", 2, 1_887_436 * KIB),
      [2, 256],
      [2, 256],
      [1, 64],
      [2, 64],
      [2, 128],
    ],
    [
      "a desktop limited to one CPU (taskset -c 0)",
      device("desktop", 1, 15.5 * GIB),
      [1, 512],
      [1, 512],
      [1, 64],
      [1, 64],
      [1, 256],
    ],
    [
      "an 8-core phone with 8 GB",
      device("android", 8, 7.4 * GIB),
      [4, 256],
      [4, 256],
      [1, 64],
      [2, 64],
      [2, 128],
    ],
    [
      "an 8-core phone with 6 GB",
      device("android", 8, 5.35 * GIB),
      [4, 256],
      [4, 256],
      [1, 64],
      [2, 64],
      [2, 128],
    ],
    [
      "the owner's realme Note 70 (8 cores, 3.7 GiB)",
      device("android", 8, 3.7 * GIB),
      [4, 128],
      [4, 128],
      [1, 64],
      [2, 64],
      [2, 64],
    ],
    [
      "a 7-core phone with 4 GB",
      device("android", 7, 3.6 * GIB),
      [4, 128],
      [4, 128],
      [1, 64],
      [2, 64],
      [2, 64],
    ],
    [
      "a 6-core phone with 3 GB",
      device("android", 6, 2.7 * GIB),
      [4, 128],
      [4, 128],
      [1, 64],
      [2, 64],
      [2, 64],
    ],
    // Half of analysis's 64 MB would be 32: level 8 never gets less than levels 1–7's 64 MB.
    [
      "a 4-core phone with 2 GB",
      device("android", 4, 1.77 * GIB),
      [2, 64],
      [2, 64],
      [1, 64],
      [2, 64],
      [2, 64],
    ],
    [
      "a 3-core phone with 1 GB",
      device("android", 3, 0.9 * GIB),
      [1, 64],
      [1, 64],
      [1, 64],
      [1, 64],
      [1, 64],
    ],
    [
      "a computer that could not say (UNKNOWN_SYSTEM)",
      UNKNOWN_SYSTEM,
      [1, 128],
      [1, 128],
      [1, 64],
      [1, 64],
      [1, 64],
    ],
  ])("%s", (_, system, analysis, review, learn, opponent, maximum) => {
    const got = (use: EngineUse): Row => {
      const s = engineSizes(system, use);
      return [s.threads, s.hashMb];
    };
    expect(got("analysis"), "analysis").toEqual(analysis);
    expect(got("review"), "the review").toEqual(review);
    expect(got("learn"), "Learn").toEqual(learn);
    expect(got("opponent"), "levels 1–7").toEqual(opponent);
    expect(got("maximumOpponent"), "level 8").toEqual(maximum);
  });

  it("every use is in the table, and the log names them all", () => {
    expect([...ENGINE_USES].sort()).toEqual(["analysis", "learn", "maximumOpponent", "opponent", "review"]);
  });
});

describe("on every device, whatever it reports", () => {
  const memories = [0, 0.5, 1, 1.5, 1.66, 1.7, 2, 2.49, 2.5, 3, 3.32, 3.5, 4, 4.98, 5, 6, 8, 16, 64, 512].map(
    (g) => g * GIB,
  );
  const systems = (["desktop", "android"] as const).flatMap((platform) =>
    Array.from({ length: 256 }, (_, i) => i + 1).flatMap((threads) =>
      memories.map((memoryBytes): SystemResources => ({ platform, threads, memoryBytes })),
    ),
  );

  const where = (system: SystemResources) =>
    `${system.platform} ${system.threads} threads ${system.memoryBytes / GIB} GiB`;

  it("Learn: one thread and 64 MB on every device, so the Theoretical draws judge gives a position the same verdict everywhere", () => {
    for (const system of systems) {
      expect(engineSizes(system, "learn"), where(system)).toEqual({ threads: 1, hashMb: 64 });
    }
  });

  it("no engine gets more threads than analysis, the review at most 4, levels 1–7 at most 2", () => {
    for (const system of systems) {
      const at = (use: EngineUse): EngineSizes => engineSizes(system, use);
      const analysis = at("analysis").threads;
      const here = where(system);
      expect(at("review").threads, here).toBe(Math.min(4, analysis));
      expect(at("opponent").threads, here).toBe(Math.min(2, analysis));
      expect(at("maximumOpponent").threads, here).toBeLessThanOrEqual(analysis);
      expect(at("maximumOpponent").threads, here).toBeGreaterThanOrEqual(Math.min(2, analysis));
      expect(at("maximumOpponent").threads, here).toBe(
        Math.min(analysis, Math.max(2, Math.ceil(analysis / 2))),
      );
      // A phone's analysis has at most 4 threads (a computer's 16), so level 8 searches on
      // levels 1–7's threads there.
      expect(analysis, here).toBeLessThanOrEqual(system.platform === "android" ? 4 : 16);
      if (system.platform === "android") {
        expect(at("maximumOpponent").threads, here).toBe(at("opponent").threads);
      }
    }
  });

  it("memory: the review has analysis's, levels 1–7 always 64 MB, level 8 half of analysis's but never less than 64 MB; never more on less memory", () => {
    for (const platform of ["desktop", "android"] as const) {
      let before = 0;
      for (const memoryBytes of memories) {
        const at = (use: EngineUse) => engineSizes({ platform, threads: 8, memoryBytes }, use).hashMb;
        const analysis = at("analysis");
        expect(analysis).toBeGreaterThanOrEqual(before);
        before = analysis;
        expect(at("review")).toBe(analysis);
        expect(at("maximumOpponent")).toBe(Math.max(64, analysis / 2));
        expect(at("maximumOpponent")).toBeGreaterThanOrEqual(at("opponent"));
        expect(at("opponent")).toBe(64);
        // Stockfish takes whole MB: every size is one.
        for (const use of ENGINE_USES) expect(Number.isInteger(at(use)), use).toBe(true);
      }
    }
  });
});

describe("the options an engine is sent", () => {
  const spin = (name: string, min: number | null, max: number | null): EngineOption => ({
    name,
    type: "spin",
    default: min ?? 1,
    min,
    max,
  });

  it("Stockfish 19 gets Threads, then Hash, both within the ranges it announces", () => {
    const options = sizeOptions(stockfish19, { threads: 8, hashMb: 512 });
    expect(Object.entries(options)).toEqual([
      ["Threads", 8],
      ["Hash", 512],
    ]);
    for (const [name, value] of Object.entries(options)) {
      const announced = stockfish19.find((o) => o.name === name);
      expect(announced?.type).toBe("spin");
      if (announced?.type !== "spin") continue;
      expect(value).toBeGreaterThanOrEqual(announced.min ?? Number.NEGATIVE_INFINITY);
      expect(value).toBeLessThanOrEqual(announced.max ?? Number.POSITIVE_INFINITY);
    }
  });

  it("an engine announcing a lower maximum gets its maximum", () => {
    // A one-thread engine, and a 32-bit build's Hash (Stockfish caps it at 2048 there).
    expect(sizeOptions([spin("Threads", 1, 1), spin("Hash", 1, 256)], { threads: 8, hashMb: 512 })).toEqual({
      Threads: 1,
      Hash: 256,
    });
    expect(sizeOptions([spin("Hash", 1, 2048)], { threads: 8, hashMb: 512 })).toEqual({ Hash: 512 });
  });

  it("an engine announcing a higher minimum gets its minimum", () => {
    expect(
      sizeOptions([spin("Threads", 2, 64), spin("Hash", 1024, 4096)], { threads: 1, hashMb: 128 }),
    ).toEqual({ Threads: 2, Hash: 1024 });
  });

  it("an engine announcing no range gets the sizes as they are", () => {
    expect(
      sizeOptions([spin("Threads", null, null), spin("Hash", null, null)], { threads: 6, hashMb: 256 }),
    ).toEqual({ Threads: 6, Hash: 256 });
  });

  it("an engine without the options gets none", () => {
    expect(sizeOptions([], { threads: 8, hashMb: 512 })).toEqual({});
    expect(
      sizeOptions([spin("MultiPV", 1, 256), spin("Skill Level", 0, 20), spin("Contempt", -100, 100)], {
        threads: 8,
        hashMb: 512,
      }),
    ).toEqual({});
  });

  it("only spin options count: a Threads or Hash of another type is not sent", () => {
    const odd: EngineOption[] = [
      { name: "Threads", type: "string", default: "1" },
      { name: "Hash", type: "combo", default: "16", choices: ["16", "64"] },
      { name: "Clear Hash", type: "button" },
    ];
    expect(sizeOptions(odd, { threads: 8, hashMb: 512 })).toEqual({});
  });

  it("names match in any case (UCI says they should) and are sent as the engine spells them", () => {
    expect(sizeOptions([spin("hash", 1, 1024), spin("THREADS", 1, 64)], { threads: 4, hashMb: 512 })).toEqual(
      {
        THREADS: 4,
        hash: 512,
      },
    );
  });
});

describe("sending them to an engine", () => {
  it("sends setoption Threads then Hash, and waits until the engine is ready", async () => {
    const engine = new FakeEngineTransport();
    const connection = await EngineConnection.connect(engine);
    await applySizes(connection, { threads: 6, hashMb: 256 });
    const after = engine.sent.slice(engine.sent.indexOf("isready") + 1);
    expect(after).toEqual(["setoption name Threads value 6", "setoption name Hash value 256", "isready"]);
    expect(engine.options.get("Threads")).toBe("6");
    expect(engine.options.get("Hash")).toBe("256");
    expect(engine.errors).toEqual([]);
    await connection.close();
  });

  it("sends nothing at all to an engine that announces neither", async () => {
    const engine = new FakeEngineTransport({
      options: ["option name MultiPV type spin default 1 min 1 max 4"],
    });
    const connection = await EngineConnection.connect(engine);
    const before = engine.sent.length;
    await applySizes(connection, { threads: 6, hashMb: 256 });
    expect(engine.sent.slice(before)).toEqual([]);
    await connection.close();
  });
});

describe("this computer, as the app reports it", () => {
  it("is asked once, the sizes follow the rules for its platform, and the log says what each engine gets", async () => {
    // An 8-core phone sold with 6 GB (it reports 5.35 GiB).
    const phone: SystemResources = { platform: "android", threads: 8, memoryBytes: 5_605_152 * KIB };
    const { calls } = mockCommands({ systemResources: () => phone });
    expect(await systemResources()).toEqual(phone);
    expect(await loadEngineSizes("analysis")).toEqual({ threads: 4, hashMb: 256 });
    expect(await loadEngineSizes("review")).toEqual({ threads: 4, hashMb: 256 });
    expect(await loadEngineSizes("learn")).toEqual({ threads: 1, hashMb: 64 });
    expect(await loadEngineSizes("opponent")).toEqual({ threads: 2, hashMb: 64 });
    expect(await loadEngineSizes("maximumOpponent")).toEqual({ threads: 2, hashMb: 128 });
    expect(calls.filter((c) => c.command === "systemResources")).toHaveLength(1);
    expect(vi.mocked(log)).toHaveBeenCalledWith(
      "info",
      "android: 8 threads, 5.3 GiB of memory; engines get: analysis 4 threads and 256 MB, " +
        "review 4 threads and 256 MB, learn 1 threads and 64 MB, opponent 2 threads and 64 MB, " +
        "maximumOpponent 2 threads and 128 MB",
    );
  });

  // The build says which it is (VITE_ANDROID, from vite.config.ts): resources.ts is loaded again under each.
  it.each([
    ["the desktop app", "computer", 128, "0", "desktop"],
    ["the phone app", "phone", 64, "1", "android"],
  ] as const)(
    "when %s cannot say: the smallest %s, one thread and %i MB for analysis",
    async (_app, _device, analysisMb, android, platform) => {
      vi.stubEnv("VITE_ANDROID", android);
      onTestFinished(() => void vi.unstubAllEnvs());
      vi.resetModules();
      const fresh = await import("./resources");
      const { log: freshLog } = await import("@/lib/log");
      mockCommands({
        systemResources: () => {
          throw new Error("no such command");
        },
      });
      expect(fresh.UNKNOWN_SYSTEM).toEqual({ platform, threads: 1, memoryBytes: 0 });
      expect(await fresh.systemResources()).toEqual(fresh.UNKNOWN_SYSTEM);
      expect(await fresh.loadEngineSizes("analysis")).toEqual({ threads: 1, hashMb: analysisMb });
      expect(await fresh.loadEngineSizes("review")).toEqual({ threads: 1, hashMb: analysisMb });
      expect(await fresh.loadEngineSizes("learn")).toEqual({ threads: 1, hashMb: 64 });
      expect(await fresh.loadEngineSizes("opponent")).toEqual({ threads: 1, hashMb: 64 });
      expect(await fresh.loadEngineSizes("maximumOpponent")).toEqual({ threads: 1, hashMb: 64 });
      expect(vi.mocked(freshLog)).toHaveBeenCalledWith(
        "warn",
        "could not read this computer's threads and memory: no such command",
      );
    },
  );

  it("outside the app (no backend at all) the same", async () => {
    expect(await loadEngineSizes("analysis")).toEqual({ threads: 1, hashMb: 128 });
  });
});

describe.skipIf(!stockfishAvailable)("the real Stockfish 19", () => {
  const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  it("takes the biggest sizes (16 threads, 512 MB), says it uses those threads, and searches", async () => {
    const said: string[] = [];
    const connection = await EngineConnection.connect(new NodeTransport(), {
      onLog: (entry) => {
        if (entry.direction === "fromEngine") said.push(entry.line);
      },
    });
    onTestFinished(() => connection.close());
    await applySizes(connection, { threads: 16, hashMb: 512 });
    // Stockfish exits on a value outside an option's range: it is still here, and says so.
    expect(said).toContain("info string Using 16 threads");
    expect(await connection.bestMove({ startFen: START, moves: [], limits: { depth: 10 } })).toMatch(
      /^[a-h][1-8][a-h][1-8]$/,
    );
  }, 30_000);

  it("plays at a weak, a limited and the full level with each level's sizes, which it says it uses", async () => {
    const said: string[] = [];
    const connection = await EngineConnection.connect(new NodeTransport(), {
      onLog: (entry) => {
        if (entry.direction === "fromEngine") said.push(entry.line);
      },
    });
    onTestFinished(() => connection.close());
    // A 16-thread "16 GB" laptop: levels 1–7 2 threads and 64 MB, level 8 4 threads and 256 MB.
    const laptop: SystemResources = { platform: "desktop", threads: 16, memoryBytes: 16_304_184 * KIB };
    for (const level of [COMPUTER_LEVELS[0], COMPUTER_LEVELS[3], COMPUTER_LEVELS[7]]) {
      if (!level) throw new Error("no such level");
      said.length = 0;
      const sizes = engineSizes(laptop, level.use);
      await applySizes(connection, sizes);
      expect(said, `level ${level.level}`).toContain(`info string Using ${sizes.threads} threads`);
      await connection.newGame();
      await connection.configure(level.options);
      const move = await connection.bestMove({ startFen: START, moves: ["e2e4"], limits: level.limits });
      expect(move, `level ${level.level}`).toMatch(/^[a-h][1-8][a-h][1-8]$/);
    }
  }, 30_000);
});
