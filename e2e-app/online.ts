/**
 * Two real apps playing each other online on one computer
 * (docs/online-testing.md §6.5): a relay in `wrangler dev --local`, one chaos
 * proxy per app, and two apps of the `online-test` build, each driven by a
 * tauri-driver of its own (A on 4460/4461, B on 4462/4463) with its own data
 * folder. Everything is new for each test and stopped by process id after it;
 * the stop checks that no app or Stockfish of these builds is left running.
 */
import { join } from "node:path";
import { expect, onTestFinished } from "vitest";
import { ONLINE_APP_BINARY, onlineEngineOf } from "../scripts/online/build.mjs";

export { wrongCodeFor } from "../scripts/online/codes.mjs";

import { type ChaosProxy, startChaosProxy } from "../scripts/online/chaos-proxy.mjs";
import { processesOf } from "../scripts/online/processes.mjs";
import { type LocalRelay, startRelay, type VoiceSettings } from "../scripts/online/relay.mjs";
import { type App, AppDriver, freshDataHome, moves, playMove, text, waitUntilStill } from "./driver";

export type Label = "A" | "B";
/** Additional apps only start for flows that need them. */
type AnyLabel = Label | "C" | "D";

/** The drivers' ports, off the main tests' 4444/4445 (E3 in docs/online-testing.md). */
export const SEAT_PORTS: Record<AnyLabel, { port: number; nativePort: number }> = {
  A: { port: 4460, nativePort: 4461 },
  B: { port: 4462, nativePort: 4463 },
  C: { port: 4464, nativePort: 4465 },
  D: { port: 4466, nativePort: 4467 },
};

/** One app: its driver, its proxy (between it and the relay), its window and its data. */
export interface Seat {
  label: AnyLabel;
  driver: AppDriver;
  proxy: ChaosProxy;
  app: App;
  home: string;
  binary: string;
}

export interface Online {
  relay: LocalRelay;
  A: Seat;
  B: Seat;
  /** A third app, when asked for (`third`). */
  C?: Seat;
  D?: Seat;
  /** Stops both apps, the proxies and the relay; fails if an app or engine of these builds is left. */
  stop(): Promise<void>;
}

/** The environment an online-test app gets: its proxy as the relay, no version check (agreed hooks). */
export function onlineEnv(label: AnyLabel, proxyPort: number): Record<string, string> {
  return {
    EIGHTH_RANK_ONLINE_RELAY: `ws://127.0.0.1:${proxyPort}`,
    EIGHTH_RANK_ONLINE_SKIP_GATE: "1",
    EIGHTH_RANK_WINDOW_LABEL: label,
  };
}

interface OnlineOptions {
  /** A third app, C, with its own proxy and data. */
  third?: boolean;
  /** Start C and D for a teacher with three students. */
  fourth?: boolean;
  binaryA?: string;
  binaryB?: string;
  connectionsPerMinute?: number;
  seed?: number;
  /** Voice settings for the relay (calls through a local stand-in for Cloudflare). */
  voice?: VoiceSettings;
  /** More environment for one app (a computer with no sound device…). */
  env?: Partial<Record<AnyLabel, Record<string, string>>>;
  /** The name each app's player gives at the first start (none: Skip). */
  names?: Partial<Record<AnyLabel, string>>;
}

/** A timeout can end a test before its own finally block. The hook holds the
 * ports until this test's setup and cleanup have both finished. */
export function startOnline(options: OnlineOptions = {}): Promise<Online> {
  const starting = launchOnline(options);
  onTestFinished(async () => {
    const run = await starting.catch(() => undefined);
    await run?.stop();
  });
  return starting;
}

// One failed seat must not leave other seats opening or closing in the next test.
async function allSeats(tasks: Promise<void>[]) {
  const results = await Promise.allSettled(tasks);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

async function launchOnline(options: OnlineOptions): Promise<Online> {
  const labels: AnyLabel[] = options.fourth
    ? ["A", "B", "C", "D"]
    : options.third
      ? ["A", "B", "C"]
      : ["A", "B"];
  const binaries: Record<AnyLabel, string> = {
    A: options.binaryA ?? process.env.ONLINE_APP_A ?? ONLINE_APP_BINARY,
    B: options.binaryB ?? process.env.ONLINE_APP_B ?? ONLINE_APP_BINARY,
    C: ONLINE_APP_BINARY,
    D: ONLINE_APP_BINARY,
  };
  const stops: (() => Promise<void>)[] = [];
  // Every part is stopped even when one fails (a check that an app was left must not leave the
  // relay and the proxies running); the first failure is then thrown.
  let stopping: Promise<void> | undefined;
  const stopAll = () => (stopping ??= stopParts());
  async function stopParts() {
    const failures: unknown[] = [];
    for (const stop of stops.splice(0).reverse()) await stop().catch((err: unknown) => failures.push(err));
    if (failures.length > 0) throw failures[0];
  }
  try {
    const relay = await startRelay({
      runDir: join(freshDataHome(), "relay"),
      connectionsPerMinute: options.connectionsPerMinute,
      voice: options.voice ?? null,
    });
    stops.push(async () => {
      await relay.stop();
      relay.removeSecrets();
    });
    const target = { host: "127.0.0.1", port: relay.port };
    const seed = options.seed ?? 1;
    const proxies = {} as Record<AnyLabel, ChaosProxy>;
    for (const [n, l] of labels.entries()) {
      const proxy = await startChaosProxy({ target, name: l, seed: seed + n });
      proxies[l] = proxy;
      stops.push(() => proxy.close());
    }
    const drivers = {} as Record<AnyLabel, AppDriver>;
    const homes = {} as Record<AnyLabel, string>;
    for (const l of labels) {
      drivers[l] = new AppDriver(SEAT_PORTS[l], binaries[l]);
      homes[l] = freshDataHome();
    }
    const seats = {} as Record<AnyLabel, Seat>;
    stops.push(async () => {
      await allSeats(labels.map((l) => drivers[l].closeApp(seats[l]?.app)));
      await expectNothingLeft(labels.map((l) => binaries[l]));
    });
    await allSeats(
      labels.map(async (l) => {
        const app = await drivers[l].launchApp(
          homes[l],
          true,
          { ...onlineEnv(l, proxies[l].port), ...options.env?.[l] },
          options.names?.[l],
        );
        seats[l] = {
          label: l,
          driver: drivers[l],
          proxy: proxies[l],
          app,
          home: homes[l],
          binary: binaries[l],
        };
      }),
    );
    return { relay, A: seats.A, B: seats.B, C: seats.C, D: seats.D, stop: stopAll };
  } catch (err) {
    await stopAll().catch(() => undefined);
    throw err;
  }
}

/** No app of these builds, and none of their Stockfish, is still running (Linux; checked by program path). */
export async function expectNothingLeft(binaries: string[]): Promise<void> {
  const programs = [...new Set(binaries.flatMap((b) => [b, onlineEngineOf(b)]))];
  const start = Date.now();
  while (processesOf(programs).length > 0 && Date.now() - start < 10_000)
    await new Promise((r) => setTimeout(r, 200));
  expect(processesOf(programs), "apps or engines left running").toEqual([]);
}

/** Closes the app and opens it again on the same data folder and settings. */
export async function restart(seat: Seat): Promise<void> {
  seat.app = await seat.driver.restartApp(seat.app);
}

// ------------------------------------------------------------------ the page

const byTestId = (id: string) => `[data-testid="${id}"]`;

/** Waits until the element is still (an opening dialog moves its buttons), then clicks it. */
export async function clickTestId(app: App, id: string, timeout = 15_000): Promise<void> {
  await clickStill(app, byTestId(id), id, timeout);
}

/** Clicks the element (a selector, or one already found) once it is clickable and has stopped moving. */
export async function clickStill(
  app: App,
  target: string | ChainablePromiseElementLike,
  what = String(target),
  timeout = 15_000,
): Promise<void> {
  const element = typeof target === "string" ? await app.$(target) : target;
  await element.waitForClickable({ timeout, timeoutMsg: `${what} was not there to click` });
  await waitUntilStill(app, element as unknown as WebdriverIO.Element, what);
  await element.click();
}

type ChainablePromiseElementLike = Awaited<ReturnType<App["$"]>>;

export async function exists(app: App, id: string): Promise<boolean> {
  return app.$(byTestId(id)).isExisting();
}

/** What the window shows as text (the page's visible words, not its styles or scripts). */
export async function visibleText(app: App): Promise<string> {
  try {
    const words = await app.execute(() => document.body.innerText);
    return String(words).replace(/\s+/g, " ").trim();
  } catch (err) {
    return `(the page's text could not be read: ${err instanceof Error ? err.message : String(err)})`;
  }
}

/** Waits until the element with `id` exists; says what the page showed if it never does. */
export async function waitForTestId(app: App, id: string, timeout = 20_000): Promise<void> {
  try {
    await app.waitUntil(() => exists(app, id), { timeout });
  } catch {
    throw new Error(`${id} never appeared; the page showed: ${(await visibleText(app)).slice(0, 800)}`);
  }
}

/** Waits until the text of `id` contains `part` (a string or a pattern). */
export async function waitForText(
  app: App,
  id: string,
  part: string | RegExp,
  timeout = 20_000,
): Promise<string> {
  let last = "";
  try {
    await app.waitUntil(
      async () => {
        last = await text(app, byTestId(id));
        return typeof part === "string" ? last.includes(part) : part.test(last);
      },
      { timeout },
    );
  } catch {
    throw new Error(`${id} never said ${part}; it said "${last}"`);
  }
  return last;
}

/** Play → "Play a friend online" (Online → Add board once a board is open), once the version gate has let it open. */
export async function openOnline(app: App): Promise<void> {
  const more = await app.$(byTestId("online-new-board"));
  const button = (await more.isExisting()) ? more : await app.$(byTestId("online-open"));
  if (!(await button.isExisting()))
    throw new Error(
      "this build offers no online play (online-open is missing): it needs the online-test build with the Rust commands (ONLINE_COMMANDS_READY)",
    );
  await clickStill(app, button, "Play a friend online");
  await waitForTestId(app, "online-dialog");
  await app.waitUntil(() => app.$('[aria-label="Create or join"]').isExisting(), {
    timeout: 20_000,
    timeoutMsg: "the online dialog never opened Create / Join (the version gate?)",
  });
  await waitForOpened(app, '[data-testid="online-dialog"] [role="dialog"]', "the online dialog");
}

/**
 * Waits until a dialog or drawer has finished coming in: its opacity 1 and no transition running
 * on it. A starved WebKit can call an element still while the opening transition has not moved on;
 * the next frame moves it between the press and the release, or under WebDriver's own check of what
 * is at the click point, and the click goes elsewhere (CI runs 50393667620: a colour never chosen;
 * 50426873796: "element click intercepted" on the session chat's Send as its drawer slid in).
 */
export async function waitForOpened(
  app: App,
  selector = '[role="dialog"]',
  what = "the dialog",
): Promise<void> {
  await app.waitUntil(
    () =>
      app.execute((sel: string) => {
        const el = document.querySelector(sel);
        return el !== null && getComputedStyle(el).opacity === "1" && el.getAnimations().length === 0;
      }, selector),
    { timeout: 10_000, timeoutMsg: `${what} never finished opening` },
  );
}

/** The time control as the tiles name it ("3+2"), or a custom one. */
export type TimeChoice = string | { minutes: number; increment: number };

// WebKitGTK can send pointerover and pointerdown together. If the button
// moves on entry, pointerup can land elsewhere with a successful WebDriver
// response. Move first and check the actual hit target before pressing once.
// Aim again at each check: the button can move or be drawn anew after the
// pointer reached it, and WebKitGTK works out :hover again only when the
// pointer moves, so a pointer left where the button was never counts as on it
// (E7 on CI: the dialog still and in view, but no :hover for 5 s).
async function clickCreate(app: App): Promise<void> {
  const button = await app.$(byTestId("online-create"));
  await button.waitForClickable({ timeout: 15_000 });
  let last: unknown;
  const before = await app
    .waitUntil(
      async () => {
        await app.action("pointer").move({ origin: button, duration: 0 }).perform();
        await waitUntilStill(app, button, "Create game");
        const seen = await app.execute((element) => {
          const create = element as HTMLButtonElement;
          const { x, y, width, height } = create.getBoundingClientRect();
          const centreHit = create.contains(document.elementFromPoint(x + width / 2, y + height / 2));
          const hovered = create.matches(":hover");
          if (create.disabled || !hovered || !centreHit)
            return { ready: false, disabled: create.disabled, hovered, centreHit, at: [x, y, width, height] };
          // Where the press and the click landed, so a missed click says why (E9 on CI: a real
          // click that was not on Create). Kept on the page: the button may be a new node by then.
          const describe = (event: MouseEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            const now = document.querySelector<HTMLElement>('[data-testid="online-create"]');
            const rect = now?.getBoundingClientRect();
            return {
              at: [Math.round(event.clientX), Math.round(event.clientY)],
              target: target
                ? `${target.tagName.toLowerCase()}.${String(target.className).slice(0, 40)}`
                : null,
              onButton: create.contains(event.target as Node),
              sameNode: now === create,
              button: rect && [rect.x, rect.y, rect.width, rect.height].map(Math.round),
              trusted: event.isTrusted,
            };
          };
          const record = (kind: string) => (event: Event) => {
            const log = JSON.parse(document.body.dataset.createClicks ?? "[]");
            log.push({ kind, ...describe(event as MouseEvent) });
            document.body.dataset.createClicks = JSON.stringify(log);
          };
          const signal = AbortSignal.timeout(5_000);
          document.body.dataset.createClicks = "[]";
          for (const kind of ["pointerdown", "pointerup"])
            document.addEventListener(kind, record(kind), { capture: true, once: true, signal });
          document.addEventListener(
            "click",
            (event) => {
              record("click")(event);
              create.dataset.createClick = JSON.stringify({
                onButton: create.contains(event.target as Node),
                trusted: event.isTrusted,
              });
            },
            { capture: true, once: true, signal },
          );
          return { ready: true, focused: document.hasFocus(), centreHit };
        }, button);
        last = seen;
        return seen.ready && seen;
      },
      {
        timeout: 10_000,
        timeoutMsg: "The pointer did not reach the centre of Create game",
      },
    )
    .catch((cause: unknown) => {
      throw new Error(
        `The pointer did not reach the centre of Create game (last check: ${JSON.stringify(last)})`,
        {
          cause,
        },
      );
    });
  // Even a still button moved 29 px between pointerdown and pointerup on CI.
  // Keep one press, then aim at the same element again before releasing it.
  // A second click could create a second game.
  const pointer = { id: "create" };
  try {
    await app.action("pointer", pointer).move({ origin: button, duration: 0 }).down().perform(true);
    await waitUntilStill(app, button, "Create game while pressed");
    await app.action("pointer", pointer).move({ origin: button, duration: 0 }).up().perform(true);
  } finally {
    await app.releaseActions();
  }
  // The form goes away before the relay is asked for a code.
  try {
    await app.waitUntil(() => app.execute(() => !document.querySelector('[data-testid="online-create"]')), {
      timeout: 5_000,
    });
  } catch (cause) {
    const click = await app.execute(
      () => document.querySelector<HTMLElement>('[data-testid="online-create"]')?.dataset.createClick,
    );
    const events = await app.execute(() => document.body.dataset.createClicks);
    throw new Error(
      `Create game stayed open (before=${JSON.stringify(before)}, click=${click ?? "none"}, events=${events ?? "none"})`,
      { cause },
    );
  }
}

/** A creates a game and returns the code its window shows. */
export async function createGame(
  app: App,
  { time = "10+0", color = "white" }: { time?: TimeChoice; color?: "white" | "black" | "random" } = {},
): Promise<string> {
  await openOnline(app);
  await chooseSegment(app, "Create or join", "Create a game");
  if (typeof time === "string") await clickStill(app, await radioTile(app, time), `the ${time} tile`);
  else {
    await clickStill(app, await radioTile(app, "Custom"), "the Custom tile");
    await setNumber(app, "Minutes", time.minutes);
    await setNumber(app, "Seconds per move", time.increment);
  }
  const colourName = { white: "White", black: "Black", random: "Random" }[color];
  await clickStill(
    app,
    await app.$(`//*[@aria-labelledby="online-color-label"]//label[normalize-space(.)="${colourName}"]`),
    `the colour ${colourName}`,
  );
  await app.waitUntil(
    () =>
      app.execute(
        (value) =>
          document.querySelector<HTMLInputElement>(
            `[aria-labelledby="online-color-label"] input[value="${value}"]`,
          )?.checked === true,
        color,
      ),
    { timeout: 5_000, timeoutMsg: `the colour ${colourName} was clicked but not chosen` },
  );
  await clickCreate(app);
  await waitForTestId(app, "online-code-text", 30_000);
  return (await text(app, byTestId("online-code-text"))).trim();
}

async function radioTile(app: App, name: string) {
  return app.$(`//button[@role="radio"][.//*[normalize-space(.)="${name}"]]`);
}

export async function chooseSegment(app: App, group: string, label: string) {
  await clickStill(
    app,
    await app.$(`//*[@aria-label="${group}"]//label[normalize-space(.)="${label}"]`),
    label,
  );
}

async function setNumber(app: App, label: string, value: number) {
  const input = await app.$(`//label[normalize-space(.)="${label}"]/following::input[1]`);
  await input.waitForDisplayed({ timeout: 10_000 });
  await input.clearValue();
  await input.setValue(String(value));
}

/** B types the code and finds the game; returns the invitation ("10+0, you play Black"). */
export async function findGame(app: App, code: string): Promise<string> {
  await openOnline(app);
  await chooseSegment(app, "Create or join", "Join a game");
  const input = await app.$(byTestId("online-code-input"));
  await input.waitForDisplayed({ timeout: 10_000 });
  await input.setValue(code);
  await clickTestId(app, "online-find");
  await waitForTestId(app, "online-invitation", 30_000);
  return (await text(app, byTestId("online-invitation"))).trim();
}

/** A creates (White by default), B joins: both are in the game. */
export async function startGame(
  online: Online,
  options: { time?: TimeChoice; color?: "white" | "black" } = {},
): Promise<string> {
  const code = await createGame(online.A.app, options);
  await findGame(online.B.app, code);
  await clickTestId(online.B.app, "online-join");
  await Promise.all([
    waitForTestId(online.A.app, "online-game", 30_000),
    waitForTestId(online.B.app, "online-game", 30_000),
  ]);
  return code;
}

/** The side to move, from the number of moves played. */
const toMove = (plies: number) => (plies % 2 === 0 ? "white" : "black");

/**
 * Plays `line` (from-to squares) from the current position: each move by the
 * app whose turn it is, then waits until the other app shows it too.
 */
export async function playLine(online: Online, line: [string, string][], white: Label = "A"): Promise<void> {
  for (const [from, to] of line) {
    const plies = (await moves(online.A.app)).length;
    const mover = toMove(plies) === "white" ? online[white] : online[white === "A" ? "B" : "A"];
    const other = mover === online.A ? online.B : online.A;
    await playMove(mover.app, from, to);
    await waitForMoves(other.app, plies + 1);
  }
}

/** Waits until the app's move list has `count` moves. */
export async function waitForMoves(app: App, count: number, timeout = 30_000): Promise<void> {
  let last: string[] = [];
  try {
    await app.waitUntil(
      async () => {
        last = await moves(app);
        return last.length >= count;
      },
      { timeout },
    );
  } catch {
    throw new Error(`expected ${count} moves, the app shows ${last.length}: ${last.join(" ")}`);
  }
}

/** The connection line under the board ("Connected · 3 ms", "Reconnecting…", "Your friend is away (0:12)"). */
export const connectionLine = (app: App) => text(app, byTestId("online-connection"));

/** Types a chat message and sends it with Send (the app allows one a second). */
export async function sayInChat(app: App, words: string): Promise<void> {
  const input = await app.$(byTestId("online-chat-input"));
  await input.waitForEnabled({ timeout: 10_000 });
  await typeInto(app, input, words);
  await clickTestId(app, "online-chat-send");
  await app.waitUntil(async () => (await input.getValue()) === "", {
    timeout: 10_000,
    timeoutMsg: `the chat message "${words}" did not go`,
  });
}

/** Characters outside the Basic Multilingual Plane (emoji and the like). */
const ASTRAL = /[\u{10000}-\u{10FFFF}]/u;

/**
 * Types `words` into a text field as a person would. WebKitGTK's WebDriver
 * drops characters outside the Basic Multilingual Plane from what it types
 * (an emoji: checked 2026-12-12, "नमस्ते 👋" arrived as "नमस्ते "), so those go
 * in through the page's own text insertion at the caret, as an input method
 * (the emoji picker) puts them in. Fails if the field does not hold `words`.
 */
export async function typeInto(app: App, input: Awaited<ReturnType<App["$"]>>, words: string): Promise<void> {
  await input.clearValue();
  for (const run of words.match(/[\u{10000}-\u{10FFFF}]+|[^\u{10000}-\u{10FFFF}]+/gu) ?? []) {
    if (ASTRAL.test(run)) {
      await app.execute(
        (field: HTMLInputElement, text: string) => {
          field.focus();
          document.execCommand("insertText", false, text);
        },
        input as unknown as HTMLInputElement,
        run,
      );
    } else await input.addValue(run);
  }
  const typed = String(await input.getValue());
  if (typed !== words)
    throw new Error(`the field holds ${JSON.stringify(typed)}, not ${JSON.stringify(words)}`);
}

/** Chat asks first: `inviter` presses Invite to chat, the other app accepts; both show the box. */
export async function openChat(inviter: App, friend: App): Promise<void> {
  await clickTestId(inviter, "online-chat-invite", 30_000);
  await waitForText(inviter, "online-chat-waiting", "Waiting for your friend…");
  await waitForText(friend, "online-chat-invited", "Your friend wants to chat.", 30_000);
  await clickTestId(friend, "online-chat-accept");
  await Promise.all([
    waitForTestId(inviter, "online-chat-input", 30_000),
    waitForTestId(friend, "online-chat-input", 30_000),
  ]);
}

/** The chat as shown, oldest first: "You: …" or "Friend: …" (read in the page). */
export async function chatLines(app: App): Promise<string[]> {
  return app.execute(() =>
    [...document.querySelectorAll<HTMLElement>('[data-testid="online-chat-message"]')].map(
      (m) =>
        `${m.dataset.from === "you" ? "You" : "Friend"}: ${m.querySelector('[dir="auto"]')?.textContent ?? ""}`,
    ),
  );
}

/** Waits until the chat shows exactly `lines`. */
export async function waitForChat(app: App, lines: string[], timeout = 30_000): Promise<void> {
  let last: string[] = [];
  try {
    await app.waitUntil(
      async () => {
        last = await chatLines(app);
        return JSON.stringify(last) === JSON.stringify(lines);
      },
      { timeout },
    );
  } catch {
    throw new Error(`the chat never showed ${JSON.stringify(lines)}; it showed ${JSON.stringify(last)}`);
  }
}

/** A Tauri command called from the page, as the app's own code calls it; null when this build has no such command. */
export async function invoke<T>(
  app: App,
  command: string,
  args: Record<string, unknown> = {},
): Promise<T | null> {
  // Not { error }: WebDriver reads a returned object with an `error` key as its own error.
  const answer = (await app.execute(
    async (cmd: string, a: Record<string, unknown>) => {
      const internals = (
        window as unknown as { __TAURI_INTERNALS__?: { invoke(c: string, a: unknown): Promise<unknown> } }
      ).__TAURI_INTERNALS__;
      if (!internals) return { failed: "no Tauri here" };
      try {
        return { ok: await internals.invoke(cmd, a) };
      } catch (err) {
        return { failed: typeof err === "string" ? err : JSON.stringify(err) };
      }
    },
    command,
    args,
  )) as { ok: unknown } | { failed: string };
  if ("ok" in answer) return answer.ok as T;
  if (/not found|unknown command|not allowed/i.test(answer.failed)) return null;
  throw new Error(`${command} failed: ${answer.failed}`);
}

/** One entry of the online log, as both apps hold it: who sent it, its number, stamp and message. */
export interface SharedEntry {
  by: "creator" | "joiner";
  seq: number;
  stamp: number | null;
  message: unknown;
}

/** What `online_test_log` returns (online-test builds only; docs/online-bindings.md, "Test builds"). */
export interface TestLog {
  game: number;
  role: "creator" | "joiner";
  entries: SharedEntry[];
  mine: { sent: number; acknowledged: number };
  friend: { received: number; acknowledged: number };
  settled: boolean;
  horizon: number | null;
  /** SHA-256 of `entries`: equal on both apps when they agree. */
  hash: string;
}

/** The app's online log (of game `id`; without: of the only game); null when the build has no test log. */
export async function testLog(seat: Seat, id?: string): Promise<TestLog | null> {
  return invoke<TestLog | null>(seat.app, "online_test_log", id ? { id } : {});
}

// ------------------------------------------------------------------ several boards

/** The games an app holds, in the order they were made: their ids and names (`online_games`). */
export async function boardIds(seat: Seat): Promise<{ id: string; name: string }[]> {
  return (await invoke<{ id: string; name: string }[]>(seat.app, "online_games")) ?? [];
}

/** The main board's name. */
export const mainBoard = (app: App) => text(app, byTestId("online-board-name"));

/** Makes the board named `name` the main board (a click on its small board), unless it is already. */
export async function showBoard(app: App, name: string): Promise<void> {
  if ((await mainBoard(app)) === name) return;
  await clickStill(
    app,
    `[data-testid="online-thumbnail"][aria-label^="Board ${name},"]`,
    `the board ${name}`,
  );
  await app.waitUntil(async () => (await mainBoard(app)) === name, {
    timeout: 10_000,
    timeoutMsg: `${name} did not become the main board`,
  });
}

/** What a board's small board says (its state in words), by the board's name. */
export async function boardState(app: App, name: string): Promise<string> {
  return app.execute(
    (n: string) =>
      document.querySelector(
        `[data-testid="online-thumbnail"][aria-label^="Board ${n},"] [data-testid="online-thumbnail-state"]`,
      )?.textContent ?? "",
    name,
  );
}

/** The Online menu's badge: how many boards wait for your move (0 without a badge). */
export async function yourMoveBadge(app: App): Promise<number> {
  return Number(
    await app.execute(
      () => document.querySelector('[data-testid="nav-online-your-move"]')?.textContent ?? "0",
    ),
  );
}

/** `maker` makes a board (`time`, 10+0 unless said; `color`), `joiner` joins it: both show it as their main board. Its name (the code's group). */
export async function startBoard(
  maker: Seat,
  joiner: Seat,
  color: "white" | "black" = "white",
  time: TimeChoice = "10+0",
): Promise<string> {
  const code = await createGame(maker.app, { time, color });
  await findGame(joiner.app, code);
  await clickTestId(joiner.app, "online-join");
  const name = code.slice(0, 4);
  for (const app of [maker.app, joiner.app]) {
    await app.waitUntil(async () => (await mainBoard(app).catch(() => "")) === name, {
      timeout: 30_000,
      timeoutMsg: `the board ${name} did not open`,
    });
  }
  return name;
}

/** Both apps' logs of one game (by its name on each) agree, entry for entry, settled. */
export async function expectSameBoard(x: Seat, y: Seat, name: string, timeout = 30_000): Promise<TestLog> {
  const idOf = async (seat: Seat) => (await boardIds(seat)).find((g) => g.name === name)?.id;
  const [ix, iy] = await Promise.all([idOf(x), idOf(y)]);
  expect(ix, `${x.label} holds ${name}`).toBeDefined();
  expect(iy, `${y.label} holds ${name}`).toBeDefined();
  let logs: (TestLog | null)[] = [null, null];
  await x.app
    .waitUntil(
      async () => {
        logs = await Promise.all([testLog(x, ix), testLog(y, iy)]);
        const [a, b] = logs;
        return Boolean(a && b && a.settled && b.settled && a.hash === b.hash);
      },
      { timeout, timeoutMsg: `${name}: the two apps' logs never settled into the same log` },
    )
    .catch(() => undefined);
  const [a, b] = logs as [TestLog, TestLog];
  expect(b.entries, `${name}: ${y.label}'s log`).toEqual(a.entries);
  expect(a.settled && b.settled, `${name}: both logs settled`).toBe(true);
  return a;
}

/**
 * Both apps show the same game: the same moves, and (where the build has the
 * test log) the same settled log, entry for entry. Waits for them to agree,
 * since the last message may still be on its way.
 */
export async function expectSameGame(online: Online, timeout = 30_000): Promise<string[]> {
  const { A, B } = online;
  let a: string[] = [];
  let b: string[] = [];
  try {
    await A.app.waitUntil(
      async () => {
        [a, b] = await Promise.all([moves(A.app), moves(B.app)]);
        return JSON.stringify(a) === JSON.stringify(b);
      },
      { timeout },
    );
  } catch {
    expect(b, "B's moves").toEqual(a);
  }
  let logs: [TestLog | null, TestLog | null] = [null, null];
  await A.app
    .waitUntil(
      async () => {
        logs = await Promise.all([testLog(A), testLog(B)]);
        const [la, lb] = logs;
        if (!la || !lb) return true; // a build without the test log: the moves above are all there is
        // Settled on both, and everything each sent is acknowledged by the other.
        return (
          la.settled &&
          lb.settled &&
          la.hash === lb.hash &&
          la.mine.acknowledged === la.mine.sent &&
          lb.mine.acknowledged === lb.mine.sent
        );
      },
      { timeout, timeoutMsg: "the two apps' logs never settled into the same log" },
    )
    .catch(() => undefined);
  const [la, lb] = logs;
  if (la && lb) {
    expect(lb.game, "the same game number").toBe(la.game);
    expect(lb.entries, "B's log").toEqual(la.entries);
    expect(lb.hash, "the logs' hashes").toBe(la.hash);
    expect(la.settled && lb.settled, "both logs settled").toBe(true);
    expect(la.mine.acknowledged, "everything A sent reached B").toBe(la.mine.sent);
    expect(lb.mine.acknowledged, "everything B sent reached A").toBe(lb.mine.sent);
  }
  return a;
}

// ------------------------------------------------------------------ the clocks

/** One change of a clock bar's text, as the page drew it. */
export interface ClockChange {
  color: "white" | "black";
  /** What the bar shows ("8:02"). */
  text: string;
  /** When it changed, in the page's `Date.now()` (the same clock for both apps on this computer). */
  at: number;
  /** The bar's clock runs. */
  running: boolean;
  /** Moves in the move list then (with this app's own move not stamped yet). */
  plies: number;
  /** This app's own latest move: "sending" (no stamp yet), "sent", "delivered", or "" (none). */
  sending: string;
}

/**
 * Starts recording, in the page, every change of the two clock bars' text
 * with the time it was drawn, so two apps' clocks can be compared to the
 * millisecond, not only to the second they show.
 */
export async function recordClocks(app: App): Promise<void> {
  await app.execute(() => {
    type Change = {
      color: "white" | "black";
      text: string;
      at: number;
      running: boolean;
      plies: number;
      sending: string;
    };
    const page = window as unknown as { __clockChanges?: Change[]; __clockObserver?: MutationObserver };
    if (page.__clockObserver) return;
    const changes: Change[] = [];
    page.__clockChanges = changes;
    const last: Record<string, string> = {};
    const look = () => {
      const at = Date.now();
      const plies = document.querySelectorAll('[aria-label="Moves"] [data-ply]').length;
      const sending =
        document.querySelector('[data-testid="online-connection"]')?.getAttribute("data-move") ?? "";
      for (const color of ["white", "black"] as const) {
        const bar = document.querySelector(`[data-testid="clock-${color}"]`);
        const text = bar?.querySelector('[role="timer"]')?.textContent ?? "";
        const running = bar?.hasAttribute("data-running") ?? false;
        const key = `${text}|${running}|${plies}`;
        if (key === last[color]) continue;
        last[color] = key;
        changes.push({ color, text, at, running, plies, sending });
      }
    };
    const observer = new MutationObserver(look);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-running", "data-move"],
    });
    page.__clockObserver = observer;
    look();
  });
}

/** The clock changes recorded so far (see `recordClocks`). */
export async function clockChanges(app: App): Promise<ClockChange[]> {
  return app.execute(
    () => (window as unknown as { __clockChanges?: ClockChange[] }).__clockChanges ?? [],
  ) as Promise<ClockChange[]>;
}

/** Rust's relay-time estimate and round trips, from the online-test build's test log. */
export interface ClockEstimate {
  /** Relay time − the app's clock (Rust's monotonic one, which starts at the wall clock). */
  offsetMs: number | null;
  rttMs: number | null;
  upMs: number | null;
  /** What the connection line shows. */
  latencyMs: number | null;
  /** The latest receipts: when sent, stamped, received; whether they measured the relay's time. */
  trace: {
    seq: number;
    sent: number;
    stamp: number;
    received: number;
    clean: boolean;
    offset: number | null;
    up: number | null;
  }[];
}

/** The app's relay-time estimate now (null when the build's test log has none). */
export async function clockEstimate(seat: Seat): Promise<ClockEstimate | null> {
  const log = (await testLog(seat)) as (TestLog & { clock?: ClockEstimate }) | null;
  return log?.clock ?? null;
}

/** Two apps' drawings of the same second of the same clock: how far apart in time they were. */
export interface ClockPair {
  color: "white" | "black";
  text: string;
  plies: number;
  /** A's drawing time − B's (ms): positive when A's clock shows more time than B's. */
  diff: number;
  /** When B drew it. */
  at: number;
}

/**
 * Pairs the seconds both apps counted down on a running clock: the same
 * clock, the same text, at the same move. Only ticks count (the clock ran
 * on, nothing else changed): not the moment a clock starts or stops, which
 * each app sees when its own messages arrive, nor a second drawn while a move
 * of this app's was not stamped yet (it counts from the local move then).
 */
export function pairClockTicks(a: ClockChange[], b: ClockChange[]): ClockPair[] {
  const ticks = (changes: ClockChange[]) => {
    const out = new Map<string, ClockChange>();
    const previous: Partial<Record<ClockChange["color"], ClockChange>> = {};
    for (const c of changes) {
      const p = previous[c.color];
      previous[c.color] = c;
      const tick =
        p !== undefined &&
        c.running &&
        p.running &&
        p.plies === c.plies &&
        p.sending === c.sending &&
        c.sending !== "sending";
      if (tick) out.set(`${c.color}|${c.plies}|${c.text}`, c);
    }
    return out;
  };
  const fromA = ticks(a);
  const pairs: ClockPair[] = [];
  for (const [key, cb] of ticks(b)) {
    const ca = fromA.get(key);
    if (ca) pairs.push({ color: cb.color, text: cb.text, plies: cb.plies, diff: ca.at - cb.at, at: cb.at });
  }
  return pairs.sort((x, y) => x.at - y.at);
}
