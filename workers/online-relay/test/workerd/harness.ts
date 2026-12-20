/**
 * The relay in workerd, the runtime Cloudflare runs, through Miniflare (the
 * version wrangler 4.172.1 itself uses), behind the same `Relay` interface as
 * the Node model. Each test starts a workerd of its own, with wrangler.toml's
 * settings, on a free port, and stops it afterwards.
 *
 * The TypeScript is compiled per file with Vite's Oxc transform (no bundler
 * needed: workerd resolves `./room` to the module named `src/room`).
 */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { transformWithOxc } from "vite";
import { expect } from "vitest";
import WebSocket from "ws";
import type { BudgetState, ClientEvent, Link, Relay } from "../client";
import { HttpRefusal, SUBPROTOCOL } from "../client";
import { FakeRealtime, VOICE_ENV } from "../fake-realtime";
import { ROOT, wranglerSettings } from "../wrangler";

export { wranglerSettings };

export const SECRET = "workerd-test-secret-0123456789abcdef";
export const SALT = "workerd-test-salt";
/** The relay's clock starts here (the same as the model's). */
export const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
/** How long to wait for a message that should come, and for one that should not. */
const WAIT_MS = 5_000;
const QUIET_MS = 300;
/** Cloudflare hibernates an object after 10 s without events; workerd does too. */
export const HIBERNATE_WAIT_MS = 12_000;

let compiled: Promise<{ type: "ESModule"; path: string; contents: string }[]> | null = null;

/** The entry module first (the test entry), then the relay's modules. */
function modules() {
  compiled ??= Promise.all(
    [
      "test/workerd/entry.ts",
      ...readdirSync(join(ROOT, "src"))
        .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
        .map((f) => `src/${f}`),
    ].map(async (file) => ({
      type: "ESModule" as const,
      path: join(ROOT, file.replace(/\.ts$/, "")),
      contents: (await transformWithOxc(readFileSync(join(ROOT, file), "utf8"), file, { lang: "ts" })).code,
    })),
  );
  return compiled;
}

function linkOf(ws: WebSocket): Link {
  const events: ClientEvent[] = [];
  let wake: (() => void) | null = null;
  const push = (event: ClientEvent) => {
    events.push(event);
    wake?.();
  };
  ws.on("message", (data: Buffer, isBinary: boolean) =>
    push(
      isBinary
        ? { kind: "binary", bytes: new Uint8Array(data) }
        : { kind: "text", text: data.toString("utf8") },
    ),
  );
  // An app sees the close frame as it arrives (tokio-tungstenite yields it at once). `ws` emits
  // "close" only when TCP ends, which workerd delays by ~10 s for a hibernatable socket that never
  // sent a message; its receiver's "conclude" is the close frame itself (ws 8.23.1, pinned).
  let closed = false;
  const onClose = (code: number, reason: Buffer) => {
    if (closed) return;
    closed = true;
    push({ kind: "close", code, reason: reason.toString("utf8") });
  };
  ws.once("open", () => {
    (ws as unknown as { _receiver: NodeJS.EventEmitter })._receiver.once("conclude", onClose);
  });
  ws.on("close", onClose);
  ws.on("error", () => undefined); // a dropped connection ends in "close" (1006)
  const waitFor = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    }).finally(() => {
      wake = null;
    });
  return {
    protocol: ws.protocol,
    send: (data) => ws.send(data),
    close: (code, reason) => ws.close(code, reason),
    drop: () => ws.terminate(),
    stopReading: () => ws.pause(),
    startReading: () => ws.resume(),
    async next() {
      if (events.length === 0) await waitFor(WAIT_MS);
      return events.shift();
    },
    async quiet() {
      if (events.length === 0) await waitFor(QUIET_MS);
      return events.length === 0;
    },
  };
}

export interface WorkerdRelay extends Relay {
  readonly logs: unknown[];
  readonly mf: Miniflare;
  stop(): Promise<void>;
}

export async function startWorkerd(
  options: {
    bindings?: Record<string, string>;
    rateLimit?: number;
    resumeLimit?: number;
    cf?: Record<string, unknown>;
  } = {},
): Promise<WorkerdRelay> {
  const settings = wranglerSettings();
  const logs: unknown[] = [];
  // Every outbound request of the relay comes here (Cloudflare's Realtime API, faked): no network.
  const realtime = new FakeRealtime();
  const config = convertV4MiniflareOptions({
    port: 0,
    modules: await modules(),
    modulesRoot: ROOT,
    compatibilityDate: settings.compatibilityDate,
    bindings: { ...settings.vars, RELAY_SECRET: SECRET, RATE_SALT: SALT, ...VOICE_ENV, ...options.bindings },
    outboundService: (request: Request) => realtime.handle(request),
    durableObjects: {
      ROOM: { className: "Room", useSQLite: true },
      BUDGET: { className: "Budget", useSQLite: true },
    },
    ratelimits: {
      RATE_LIMITER: {
        namespace_id: settings.rateLimit.namespace,
        simple: {
          limit: options.rateLimit ?? settings.rateLimit.limit,
          // Cloudflare takes 10 or 60 (config.test.ts checks the file).
          period: settings.rateLimit.period as 10 | 60,
        },
      },
      RESUME_LIMITER: {
        namespace_id: settings.resumeLimit.namespace,
        simple: {
          limit: options.resumeLimit ?? settings.resumeLimit.limit,
          period: settings.resumeLimit.period as 10 | 60,
        },
      },
      SESSION_LIMITER: {
        namespace_id: settings.sessionLimit.namespace,
        simple: {
          limit: settings.sessionLimit.limit,
          period: settings.sessionLimit.period as 10 | 60,
        },
      },
    },
    handleStructuredLogs: (log: unknown) => logs.push(log),
    // Cloudflare's request.cf (the relay reads only the country).
    ...(options.cf ? { cf: options.cf } : {}),
  });
  const mf = new Miniflare(config);
  let base = await mf.ready;
  let time = T0;
  const open: WebSocket[] = [];

  const get = async (path: string) => {
    const response = await mf.dispatchFetch(new URL(path, base).href);
    expect(response.status, `${path} answered ${response.status}`).toBe(200);
    return response.json();
  };
  const freeze = async (at: number) => {
    time = at;
    await get(`/__test/clock?at=${at}`);
  };
  await freeze(T0);

  const relay: WorkerdRelay = {
    name: "workerd",
    secret: options.bindings?.RELAY_SECRET ?? SECRET,
    logs,
    mf,
    async open(path, { protocols = [SUBPROTOCOL], ip, headers } = {}) {
      const url = new URL(path, base);
      url.protocol = "ws:";
      const ws = new WebSocket(url, protocols, {
        headers: { ...(ip ? { "CF-Connecting-IP": ip } : {}), ...headers },
      });
      open.push(ws);
      return new Promise<Link>((resolve, reject) => {
        // Listen from the start, so no message sent right after the upgrade is missed.
        const link = linkOf(ws);
        ws.once("open", () => resolve({ ...link, protocol: ws.protocol }));
        ws.once("unexpected-response", (_request, response) => {
          let body = "";
          response.on("data", (chunk: Buffer) => {
            body += chunk.toString("utf8");
          });
          response.on("end", () => reject(new HttpRefusal(response.statusCode ?? 0, body)));
        });
        ws.once("error", reject);
      });
    },
    http: (path, init) =>
      // Miniflare answers with undici's Response, which is the same at run time.
      mf.dispatchFetch(new URL(path, base).href, init) as unknown as Promise<Response>,
    settle: () => new Promise((resolve) => setTimeout(resolve, QUIET_MS)),
    setTime: freeze,
    advance: (ms) => freeze(time + ms),
    async hibernate() {
      await new Promise((resolve) => setTimeout(resolve, HIBERNATE_WAIT_MS));
    },
    async restart() {
      await mf.setOptions(config);
      base = await mf.ready;
      await freeze(time);
    },
    async dropped(links) {
      const handled = async () => ((await get("/__test/built")) as { closeEvents: number }).closeEvents;
      const before = await handled();
      for (const link of links) link.drop();
      await expect
        .poll(handled, { timeout: WAIT_MS, interval: 20 })
        .toBeGreaterThanOrEqual(before + links.length);
    },
    async restartRoom(room) {
      // workerd's own eviction of one object, its WebSockets closed (the clients see 1006).
      await mf.unsafeEvictDurableObject("", "Room", { name: room, webSockets: "close" });
    },
    async failRoom(room, failing) {
      await get(`/__test/fail?room=${room}&on=${failing ? 1 : 0}`);
    },
    async stallBudget(stalled) {
      await get(`/__test/stall-budget?on=${stalled ? 1 : 0}`);
    },
    async freshLimitWindow(ms) {
      // Miniflare's limits count in windows aligned to the wall clock (ratelimit-object.worker.ts).
      const period =
        Math.max(settings.rateLimit.period, settings.resumeLimit.period, settings.sessionLimit.period) * 1000;
      const left = period - (Date.now() % period);
      if (left < ms) await new Promise((resolve) => setTimeout(resolve, left + 100));
    },
    async roomConstructions() {
      return ((await get("/__test/built")) as { room: number }).room;
    },
    budget: async () => (await get("/__test/budget")) as BudgetState,
    async report(used) {
      const response = await mf.dispatchFetch(new URL("/__test/report", base).href, {
        method: "POST",
        body: JSON.stringify(used),
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    },
    realtime,
    async voicePeriod(row) {
      const response = await mf.dispatchFetch(new URL("/__test/voice-period", base).href, {
        method: "POST",
        body: JSON.stringify(row),
      });
      expect(response.status).toBe(200);
      await response.arrayBuffer();
    },
    budgetRows: async () => (await get("/__test/rows")) as Record<string, Record<string, unknown>[]>,
    async alarm({ force = false } = {}) {
      const fired = (await get(`/__test/alarm${force ? "?force=1" : ""}`)) as { fired: boolean };
      return fired.fired;
    },
    async stop() {
      for (const ws of open) ws.terminate();
      await mf.dispose();
    },
  };
  return relay;
}
