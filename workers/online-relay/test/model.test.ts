/**
 * The conformance scenarios (test/scenarios.ts) on the Node model of the
 * runtime; test/workerd/workerd.test.ts runs the same list in workerd.
 */

import { afterEach, test } from "vitest";
import { setUp, tearDown } from "./fakes";
import { scenarios } from "./scenarios";

afterEach(tearDown);

for (const scenario of scenarios) {
  test(
    scenario.name,
    async () => {
      await scenario.run(setUp());
    },
    scenario.timeout,
  );
}
