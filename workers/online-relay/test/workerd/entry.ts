/**
 * The relay as the workerd tests run it: the real Worker and objects, plus
 * (test code only, never deployed) a few things a test needs to see or steer:
 *
 * - how many times a Room or Budget object was built (to prove hibernation),
 *   and how many close events reached a Room;
 * - the relay's clock: `Date.now` frozen at a time the test sets, so time limits
 *   (30 min, 12 h, the UTC day) can be tested without waiting;
 * - the Budget object's GET /state and POST /report;
 * - the Budget's alarm: the frozen clock is in the past, so a real alarm would
 *   fire at once and again; the test Budget keeps the time it was set to, and
 *   /__test/alarm runs it when the frozen clock has reached it (or always, with
 *   `force`, as a second delivery would);
 * - the Budget's storage, every row of every table (/__test/rows), and a voice
 *   period's totals set by a test (/__test/voice-period).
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

/** The Budget's alarm, as the test Budget keeps it (null: none). */
let alarmAt: number | null = null;

export class Budget extends RelayBudget {
  private readonly testSql: ConstructorParameters<typeof RelayBudget>[0]["storage"]["sql"];

  constructor(...args: ConstructorParameters<typeof RelayBudget>) {
    super(...args);
    built.budget += 1;
    this.testSql = args[0].storage.sql;
  }

  protected override async schedule(at: number | null): Promise<void> {
    alarmAt = at;
  }

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/__rows") {
      const tables = this.testSql
        .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%'")
        .toArray()
        .map((row) => String(row.name));
      return Response.json(
        Object.fromEntries(
          tables.map((name) => [name, this.testSql.exec(`SELECT * FROM "${name}"`).toArray()]),
        ),
      );
    }
    if (url.pathname === "/__voice-period") {
      const row = (await request.json()) as {
        period: string;
        reserved?: number;
        ended?: number;
        calls?: number;
      };
      this.testSql.exec(
        `INSERT INTO voice_period (period, reserved, ended, calls) VALUES (?, ?, ?, ?)
         ON CONFLICT(period) DO UPDATE SET reserved = excluded.reserved, ended = excluded.ended, calls = excluded.calls`,
        row.period,
        row.reserved ?? 0,
        row.ended ?? 0,
        row.calls ?? 0,
      );
      return Response.json({ ok: true });
    }
    if (url.pathname !== "/__alarm") return super.fetch(request);
    const force = url.searchParams.get("force") === "1";
    if (!force && (alarmAt === null || alarmAt > Date.now())) return Response.json({ fired: false });
    alarmAt = null;
    await this.alarm();
    return Response.json({ fired: true });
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
      case "/__test/rows":
        return budget().fetch("https://budget/__rows");
      case "/__test/voice-period":
        return budget().fetch("https://budget/__voice-period", {
          method: "POST",
          body: await request.text(),
        });
      case "/__test/alarm":
        return budget().fetch(`https://budget/__alarm${url.search}`);
      case "/__test/report":
        return budget().fetch("https://budget/report", { method: "POST", body: await request.text() });
    }
    return relay.fetch(request, env);
  },
};
