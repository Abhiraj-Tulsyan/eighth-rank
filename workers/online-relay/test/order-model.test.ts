/**
 * The order the apps' finality relies on (docs/online-testing.md §4.4, #69),
 * made hard to keep. test/scenarios.ts `stampOrder` checks it on the model and
 * in workerd as the runtime runs; here, on the model, signatures that are
 * being made at the same time finish newest first. The room handles one event
 * at a time, so it never has two signatures being made and nothing changes
 * for it. A room that handled two events at once would forward the older
 * frame after the newer one's receipt, and this test would fail every time,
 * not now and then.
 */

import { afterEach, expect, test, vi } from "vitest";
import { setUp, tearDown } from "./fakes";
import { stampOrder } from "./scenarios";

afterEach(tearDown);

/**
 * From now until the returned function is called, signatures asked for in the
 * same turn of the event loop are made one after another, newest first. Each
 * caller goes on before the next signature is made.
 */
function signaturesNewestFirst(): { restore: () => void; mostAtOnce: () => number } {
  const subtle = crypto.subtle;
  const sign = subtle.sign.bind(subtle);
  let waiting: (() => Promise<void>)[] = [];
  let most = 0;
  const spy = vi.spyOn(subtle, "sign").mockImplementation(
    (...args: Parameters<SubtleCrypto["sign"]>) =>
      new Promise<ArrayBuffer>((resolve, reject) => {
        waiting.push(() => sign(...args).then(resolve, reject));
        most = Math.max(most, waiting.length);
        if (waiting.length === 1)
          setImmediate(async () => {
            const turn = waiting.reverse();
            waiting = [];
            for (const make of turn) await make();
          });
      }),
  );
  return { restore: () => spy.mockRestore(), mostAtOnce: () => most };
}

test(`${stampOrder.name}, even when signatures made at once finish newest first`, async () => {
  const signatures = signaturesNewestFirst();
  try {
    await stampOrder.run(setUp());
    // The room never made two signatures at once: one event at a time.
    expect(signatures.mostAtOnce()).toBe(1);
  } finally {
    signatures.restore();
  }
});
