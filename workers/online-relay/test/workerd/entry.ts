/**
 * The relay as the workerd tests run it: the real Worker and objects, plus
 * (test code only, never deployed) a few things a test needs to see or steer:
 *
 * - how many times a Room or Budget object was built (to prove hibernation),
 *   and how many close events reached a Room;
 * - the relay's clock: `Date.now` frozen at a time the test sets, so time limits
 *   (30 min, 12 h, the UTC day) can be tested without waiting;
 * - the Budget object's GET /state and POST /report.
 *
 * These live under /__test/, which the real Worker answers with 404.
 */

import relay, { Budget as RelayBudget, Room as RelayRoom } from "../../src/index";

const built = { room: 0, budget: 0, closeEvents: 0 };
const realNow = Date.now.bind(Date);
let frozen: number | null = null;
Date.now = () => frozen ?? realNow();

export class Room extends RelayRoom {
  constructor(...args: ConstructorParameters<typeof RelayRoom>) {
    super(...args);
    built.room += 1;
  }

  override webSocketClose(...args: Parameters<RelayRoom["webSocketClose"]>) {
    built.closeEvents += 1;
    return super.webSocketClose(...args);
  }
}

export class Budget extends RelayBudget {
  constructor(...args: ConstructorParameters<typeof RelayBudget>) {
    super(...args);
    built.budget += 1;
  }
}

type TestEnv = Parameters<typeof relay.fetch>[1];

export default {
  async fetch(request: Request, env: TestEnv): Promise<Response> {
    const url = new URL(request.url);
    const budget = () => env.BUDGET.get(env.BUDGET.idFromName("budget"));
    switch (url.pathname) {
      case "/__test/built":
        return Response.json(built);
      case "/__test/clock": {
        const at = url.searchParams.get("at");
        frozen = at === null ? null : Number(at);
        return Response.json({ now: Date.now() });
      }
      case "/__test/budget":
        return budget().fetch("https://budget/state");
      case "/__test/report":
        return budget().fetch("https://budget/report", { method: "POST", body: await request.text() });
    }
    return relay.fetch(request, env);
  },
};
