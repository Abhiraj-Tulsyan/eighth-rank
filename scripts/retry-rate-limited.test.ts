// The Android build's retry after a refusal for rate (scripts/retry-rate-limited.mjs).
import { describe, expect, it } from "vitest";
import { RATE_LIMITED, retryRateLimited, runOnce } from "./retry-rate-limited.mjs";

/** A fake command that gives these results in turn; the waits it was given. */
function script(results: { code: number; limited: boolean }[]) {
  const ran: number[] = [];
  const waited: number[] = [];
  const options = {
    run: async () => {
      ran.push(ran.length + 1);
      return results[ran.length - 1] ?? { code: 0, limited: false };
    },
    wait: async (ms: number) => {
      waited.push(ms);
    },
    log: () => {},
  };
  return { ran, waited, options };
}

describe("a command refused for rate", () => {
  it("runs again after each refusal, waiting longer each time, until it passes", async () => {
    const s = script([
      { code: 1, limited: true },
      { code: 1, limited: true },
      { code: 0, limited: false },
    ]);
    expect(await retryRateLimited("gradle", [], s.options)).toBe(0);
    expect(s.ran).toEqual([1, 2, 3]);
    expect(s.waited).toEqual([120_000, 240_000]);
  });

  it("gives up after its tries, with the command's own exit code", async () => {
    const s = script(Array.from({ length: 8 }, () => ({ code: 7, limited: true })));
    expect(await retryRateLimited("gradle", [], s.options)).toBe(7);
    expect(s.ran).toEqual([1, 2, 3, 4, 5]);
    expect(s.waited).toEqual([120_000, 240_000, 480_000, 960_000]);
  });

  it("fails at once on any other failure, and passes at once on success", async () => {
    const failed = script([{ code: 1, limited: false }]);
    expect(await retryRateLimited("gradle", [], failed.options)).toBe(1);
    expect(failed.ran).toEqual([1]);
    const passed = script([{ code: 0, limited: false }]);
    expect(await retryRateLimited("gradle", [], passed.options)).toBe(0);
    expect(passed.waited).toEqual([]);
  });

  it("knows Gradle's refusal and nothing else", () => {
    expect(RATE_LIMITED.test("> Received status code 429 from server: Too Many Requests")).toBe(true);
    expect(RATE_LIMITED.test("> Received status code 404 from server: Not Found")).toBe(false);
    expect(RATE_LIMITED.test("BUILD FAILED in 15s")).toBe(false);
  });

  it("reads a real command's output and exit code, passing the output on", async () => {
    const sink = () => {
      const chunks: string[] = [];
      return { chunks, write: (c: Buffer) => chunks.push(c.toString()) };
    };
    const [stdout, stderr] = [sink(), sink()];
    const node = process.execPath;
    const refused = await runOnce(
      node,
      ["-e", "console.error('> Received status code 429 from server: Too Many Requests'); process.exit(3)"],
      { stdout, stderr } as never,
    );
    expect(refused).toEqual({ code: 3, limited: true });
    expect(stderr.chunks.join("")).toContain("status code 429");
    expect(await runOnce(node, ["-e", "console.log('ok')"], { stdout, stderr } as never)).toEqual({
      code: 0,
      limited: false,
    });
    expect(stdout.chunks.join("")).toContain("ok");
  });
});
