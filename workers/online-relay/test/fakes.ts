/**
 * The relay on the Node model of the runtime (test/runtime.ts), behind the same
 * `Relay` interface as workerd (test/workerd/harness.ts). Each test calls
 * `setUp()` for a relay of its own; `tearDown()` (in afterEach) checks that no
 * Room touched storage, nothing wrote to the console and no handler threw, then
 * puts the globals and the clock back.
 */

import { expect, type MockInstance, vi } from "vitest";
import { OPEN } from "../src/protocol";
import type { Facts } from "../src/room";
import { merge, type Stats } from "../src/stats";
import type { ClientEvent, Link, Relay } from "./client";
import { HttpRefusal, SUBPROTOCOL } from "./client";
import { type ClientSocket, Runtime, type RuntimeOptions, SECRET } from "./runtime";

/** 2026-12-11 12:00 UTC: the relay's clock starts here in every test. */
export const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
/** A documentation address (RFC 5737). */
export const IP = "203.0.113.7";

const CONSOLE = ["log", "info", "warn", "error", "debug", "trace"] as const;

function linkOf(client: ClientSocket, runtime: Runtime): Link {
  return {
    protocol: client.protocol,
    send: (data) => client.send(data),
    close: (code, reason) => client.close(code, reason),
    drop: () => client.drop(),
    stopReading: () => client.stopReading(),
    startReading: () => client.startReading(),
    next: async (): Promise<ClientEvent | undefined> => client.next(),
    quiet: async () => {
      await runtime.settle();
      return client.events.length === 0;
    },
  };
}

export interface ModelRelay extends Relay {
  readonly runtime: Runtime;
}

let consoleSpies: MockInstance[] = [];
let current: Runtime | null = null;

export function setUp(options: RuntimeOptions = {}): ModelRelay {
  vi.useFakeTimers({ toFake: ["Date"], now: T0 });
  consoleSpies = CONSOLE.map((method) => vi.spyOn(console, method));
  const runtime = new Runtime(options);
  runtime.install();
  current = runtime;
  const relay: ModelRelay = {
    name: "model",
    runtime,
    secret: options.env?.RELAY_SECRET ?? SECRET,
    async open(path, { protocols = [SUBPROTOCOL], ip = IP, country, headers: extra } = {}) {
      const headers: Record<string, string> = { Upgrade: "websocket", "CF-Connecting-IP": ip, ...extra };
      if (protocols.length > 0) headers["Sec-WebSocket-Protocol"] = protocols.join(", ");
      const response = await runtime.request(path, { headers, country });
      if (response.status !== 101) throw new HttpRefusal(response.status, await response.text());
      const client = (response as Response & { webSocket: ClientSocket }).webSocket;
      client.protocol = response.headers.get("Sec-WebSocket-Protocol") ?? "";
      return linkOf(client, runtime);
    },
    http: (path, init) => runtime.request(path, init),
    settle: () => runtime.settle(),
    async setTime(ms) {
      vi.setSystemTime(ms);
    },
    async advance(ms) {
      vi.setSystemTime(Date.now() + ms);
    },
    async hibernate() {
      await runtime.settle();
      runtime.hibernate();
    },
    async restart() {
      await runtime.settle();
      runtime.restart();
    },
    async dropped(links) {
      for (const link of links) link.drop();
      await runtime.settle();
    },
    async restartRoom(room) {
      await runtime.settle();
      runtime.restartRoom(room);
    },
    async failRoom(room, failing) {
      await runtime.settle();
      if (failing) runtime.failing.add(room);
      else runtime.failing.delete(room);
    },
    async stallBudget(stalled) {
      runtime.stallBudget(stalled);
    },
    // The model's clock is frozen, and its limits count by it: every test is inside one window.
    async freshLimitWindow() {},
    async roomConstructions() {
      return [...runtime.rooms.values()].reduce((n, host) => n + host.constructions, 0);
    },
    async budget() {
      await runtime.settle();
      return (await runtime.budget().fetch(new Request("https://budget/state"))).json();
    },
    async report(used) {
      await runtime
        .budget()
        .fetch(new Request("https://budget/report", { method: "POST", body: JSON.stringify(used) }));
    },
    realtime: runtime.realtime,
    alarm: (options) => runtime.alarm(options),
    async voicePeriod({ period, reserved = 0, ended = 0, calls = 0 }) {
      await runtime.settle();
      runtime.budget(); // its tables exist
      runtime.budgetSql.exec(
        `INSERT INTO voice_period (period, reserved, ended, calls) VALUES (?, ?, ?, ?)
         ON CONFLICT(period) DO UPDATE SET reserved = excluded.reserved, ended = excluded.ended, calls = excluded.calls`,
        period,
        reserved,
        ended,
        calls,
      );
    },
    async budgetRows() {
      await runtime.settle();
      runtime.budget();
      const tables = runtime.budgetSql.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all() as { name: string }[];
      return Object.fromEntries(
        tables.map(({ name }) => [name, runtime.budgetSql.db.prepare(`SELECT * FROM "${name}"`).all()]),
      ) as Record<string, Record<string, unknown>[]>;
    },
  };
  return relay;
}

/**
 * Every health number counted so far, wherever it waits: reported to the
 * budget, in a socket's attachment, or in the Worker's memory.
 */
export async function counted(relay: ModelRelay): Promise<Stats> {
  const total: Stats = { ...(await relay.budget()).stats } as Stats;
  for (const host of relay.runtime.rooms.values()) {
    for (const socket of host.sockets) {
      const facts = socket.deserializeAttachment() as Facts | null;
      if (facts && !facts.gone && socket.readyState === OPEN) merge(total, facts.stats);
    }
  }
  return merge(total, relay.runtime.worker.waiting());
}

/** After each test: the relay broke no rule of its own, and everything is put back. */
export async function tearDown(): Promise<void> {
  const runtime = current;
  current = null;
  try {
    if (runtime) {
      await runtime.settle();
      expect(runtime.storageTouches, "a Room touched storage").toEqual([]);
      expect(runtime.uncaught, "an event handler threw to the runtime").toEqual([]);
      expect(runtime.realtime.strays, "the relay fetched another address").toEqual([]);
    }
    for (const spy of consoleSpies) expect(spy, "the relay wrote to the console").not.toHaveBeenCalled();
  } finally {
    for (const spy of consoleSpies) spy.mockRestore();
    consoleSpies = [];
    vi.restoreAllMocks(); // spies a test put on the relay's code
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
}
