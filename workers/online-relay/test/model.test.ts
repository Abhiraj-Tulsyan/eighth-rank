/**
 * The conformance scenarios (test/scenarios.ts) and the isolation between
 * rooms (test/isolation.ts) on the Node model of the runtime;
 * test/workerd/workerd.test.ts runs the same lists in workerd.
 */

import { afterEach, test } from "vitest";
import { setUp, tearDown } from "./fakes";
import { isolationScenarios } from "./isolation";
import { scenarios } from "./scenarios";

afterEach(tearDown);

for (const scenario of [...scenarios, ...isolationScenarios]) {
  test(
    scenario.name,
    async () => {
      await scenario.run(setUp());
    },
    scenario.timeout,
  );
}
