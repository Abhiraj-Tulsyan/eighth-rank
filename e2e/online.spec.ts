// Play a friend online (docs/online-play.md, docs/online-bindings.md): the version gate, making
// and joining a game, the game itself and every message of §10, with Rust's side stood in for
// (src/test/e2e/onlineMock.ts). The friend and the network are played by the test through
// window.__eighthRankE2e.online. Time is the browser's fake clock where it matters (page.clock),
// and the relay's clock is the page's.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { clickMove, moves, openApp } from "./helpers";

type Hooks = NonNullable<Window["__eighthRankE2e"]>["online"];

/** Plays the friend (or the network) through the mock's hooks. */
async function friend<K extends keyof Hooks>(
  page: Page,
  name: K,
  ...args: Parameters<Hooks[K]>
): Promise<void> {
  await page.evaluate(
    ([n, a]) => {
      const hooks = window.__eighthRankE2e?.online as unknown as Record<string, (...x: unknown[]) => unknown>;
      hooks[n as string]?.(...(a as unknown[]));
    },
    [name, args] as const,
  );
}

const sent = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.sent() ?? []);
const calls = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.calls() ?? {});
const copied = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.copied() ?? []);
const dialogOf = (page: Page) => page.getByRole("dialog", { name: /^Play a friend online/ });
const time = (page: Page, label: "Your clock" | "Your friend's clock") =>
  page.getByRole("timer", { name: label });
const status = (page: Page) => page.getByTestId("game-status");
const line = (page: Page) => page.getByTestId("online-connection");

/** Stops the fake clock where it is: from here on time moves only when the test moves it. */
async function stopTime(page: Page): Promise<void> {
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(now + 1000);
}

/** Your move, recorded on the board (chessground reports it 1 ms after the click). */
async function play(page: Page, from: string, to: string, paused = false): Promise<void> {
  const before = (await moves(page)).length;
  await clickMove(page, from, to);
  if (paused) await page.clock.runFor(1);
  await expect.poll(async () => (await moves(page)).length).toBe(before + 1);
}

/** Opens "Play a friend online" and waits for the gate to let Create and Join through. */
async function openOnline(page: Page): Promise<Locator> {
  await page.getByRole("button", { name: /^Play a friend online/ }).click();
  const dialog = dialogOf(page);
  await expect(dialog.getByText("Create a game", { exact: true })).toBeVisible();
  return dialog;
}

/** Creates a game (a preset, your colour) and has the friend join: the game opens. */
async function createAndStart(page: Page, control = "5+3", color: "White" | "Black" | "Random" = "White") {
  const dialog = await openOnline(page);
  await dialog.getByRole("radio", { name: new RegExp(`^${control.replace("+", "\\+")}`) }).click();
  await dialog.getByText(color, { exact: true }).click();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await expect(page.getByTestId("online-game")).toBeVisible();
}

/** Elements reaching outside `root` sideways, or cut off inside it (empty when everything fits). */
async function overflowIn(root: Locator): Promise<string[]> {
  return root.evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const out: string[] = [];
    for (const el of [panel, ...panel.querySelectorAll<HTMLElement>("*")]) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden" || style.opacity === "0") continue;
      if (el.closest(".mantine-ScrollArea-scrollbar, cg-container, .mantine-SegmentedControl-indicator"))
        continue;
      const name = `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${el.textContent?.slice(0, 30)}"`;
      if (r.right > box.right + 0.5 || r.left < box.left - 0.5)
        out.push(`${name} spans ${r.left}–${r.right}`);
      if (style.overflowX !== "visible" && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name} is cut off`);
    }
    return out;
  });
}

test.describe("starting online play", () => {
  test("Play a friend online checks the version before Create and Join", async ({ page }) => {
    await openApp(page);
    const button = page.getByRole("button", { name: /^Play a friend online/ });
    await expect(button).toHaveAccessibleName("Play a friend online");
    await button.click();
    const dialog = dialogOf(page);
    await expect(dialog).toHaveAccessibleName("Play a friend online");
    await expect(dialog.getByText("Create a game", { exact: true })).toBeVisible();
    expect((await calls(page)).gate).toBe(1);
    // Create and Join are rectangles, as the app's other segmented controls.
    await dialog.getByText("Join a game", { exact: true }).click();
    await expect(dialog.getByRole("textbox", { name: "Game code" })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
  });

  test("refused when GitHub cannot be reached: 'needs to check for the newest version first', with Retry", async ({
    page,
  }) => {
    await page.goto("/?onlineGate=unreachable");
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    const gate = dialogOf(page).getByTestId("online-gate");
    await expect(gate).toContainText(
      "Online play needs to check for the newest version first. Check your connection and try again.",
    );
    await expect(dialogOf(page).getByRole("button", { name: "Create game" })).toHaveCount(0);
    await gate.getByRole("button", { name: "Retry" }).click();
    await expect.poll(async () => (await calls(page)).gate).toBe(2);
    await expect(gate).toBeVisible();
  });

  test("refused when the check failed otherwise, with its reason", async ({ page }) => {
    await page.goto("/?onlineGate=failed");
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    await expect(dialogOf(page).getByTestId("online-gate")).toContainText(
      "the check failed: no build of 0.3.1 for this kind of computer",
    );
  });

  test("a newer version: 'needs the newest 8th Rank (0.3.1). You have 0.1.0.' and Update installs it", async ({
    page,
  }) => {
    await openApp(page, "/?onlineGate=update&update=available");
    const startup = page.getByRole("dialog", { name: "8th Rank 0.3.1 is available" });
    await startup.getByRole("button", { name: "Later" }).click();
    await expect(startup).toHaveCount(0);
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    const gate = dialogOf(page).getByTestId("online-gate");
    await expect(gate).toContainText("Online play needs the newest 8th Rank (0.3.1). You have 0.1.0.");
    await gate.getByRole("button", { name: "Update" }).click();
    // Installed as from Settings → Updates, which shows the progress and the restart.
    await expect(page).toHaveURL(/\/settings#updates$/);
    await expect(page.getByRole("button", { name: "Restart now" })).toBeVisible();
  });

  test("a newer version for a .deb install: its release page instead of Update", async ({ page }) => {
    await page.goto("/?onlineGate=manual");
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    const gate = dialogOf(page).getByTestId("online-gate");
    await expect(gate).toContainText("only your system's package manager can update");
    await expect(gate.getByRole("button", { name: "Update" })).toHaveCount(0);
    // Clicked once the dialog has finished opening (it grows in; a click before lands beside the link).
    await expect(dialogOf(page)).toHaveCSS("opacity", "1");
    await gate.getByRole("link", { name: "Open the page of version 0.3.1" }).click();
    await expect
      .poll(() => page.evaluate(() => window.__eighthRankE2e?.openedUrls()))
      .toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/releases/tag/v0.3.1"]);
  });
});

test.describe("creating a game", () => {
  test("the time-control tiles, your colour, the code with Copy and its 30 minutes; Cancel gives it up", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    const dialog = await openOnline(page);
    // The same tiles as Play a friend here, always with a clock.
    for (const name of ["3+2", "5+0", "5+3", "10+0", "10+5", "15+10", "30+0", "Custom"]) {
      await expect(
        dialog.getByRole("radio", { name: new RegExp(`^${name.replace("+", "\\+")}`) }),
      ).toBeVisible();
    }
    await expect(dialog.getByRole("radio", { name: /^No clock/ })).toHaveCount(0);
    await dialog.getByRole("radio", { name: /^Custom/ }).click();
    await dialog.getByRole("textbox", { name: "Minutes" }).fill("7");
    await dialog.getByRole("textbox", { name: "Seconds per move" }).fill("2");
    await dialog.getByText("Black", { exact: true }).click();
    await dialog.getByRole("button", { name: "Create game" }).click();

    const code = dialog.getByTestId("online-code-text");
    await expect(code).toHaveText(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    await expect(dialog).toContainText("Send this code to your friend. It works once, for 30 minutes.");
    await expect(dialog.getByTestId("online-code-life")).toHaveText(
      "7+2, you play Black. The code works for 30 min more.",
    );
    await dialog.getByRole("button", { name: "Copy" }).click();
    await expect(dialog.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await copied(page)).toEqual([await code.textContent()]);
    await stopTime(page);
    await page.clock.fastForward(61_000);
    await expect(dialog.getByTestId("online-code-life")).toContainText("works for 29 min more");
    await friend(page, "friendEntering");
    await expect(dialog.getByTestId("online-waiting")).toHaveText("Your friend is entering the code…");
    // Cancel: the code is given up.
    await page.clock.resume();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expect.poll(async () => (await calls(page)).leave).toBe(1);
    // The choices are remembered for the next game.
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    await expect(dialog.getByRole("radio", { name: /^Custom/ })).toBeChecked();
    await expect(dialog.getByRole("textbox", { name: "Minutes" })).toHaveValue("7");
  });

  test("a wrong code tried: a new code; the joiner leaving; the code running out", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    await dialog.getByRole("button", { name: "Create game" }).click();
    const code = dialog.getByTestId("online-code-text");
    await expect(code).toBeVisible();
    const first = await code.textContent();
    await friend(page, "wrongCodeTried");
    await expect(dialog.getByTestId("online-new-code")).toHaveText(
      "Someone entered a wrong code. Here is a new one.",
    );
    await expect(code).not.toHaveText(first ?? "");
    await friend(page, "friendLeftBeforeStart");
    await expect(dialog).toContainText(
      "Your friend left before the game started. The same code works again.",
    );
    await friend(page, "end", { kind: "codeExpired" });
    await expect(dialog.getByTestId("online-create-ended")).toHaveText(
      "This code is no longer in use: its 30 minutes are over, or it was tried too often.",
    );
    await dialog.getByRole("button", { name: "Make a new code" }).click();
    await expect(dialog.getByRole("button", { name: "Create game" })).toBeVisible();
  });

  test("the relay cannot be reached: it says so, and Retry makes the game; full for today: when it opens again", async ({
    page,
  }) => {
    await openApp(page);
    await friend(page, "nextCreate", "unreachable");
    const dialog = await openOnline(page);
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(dialog.getByTestId("online-create-ended")).toHaveText(
      "Cannot reach the online play server. Check your connection. On a network that allows only a web proxy, online play cannot work yet.",
    );
    await friend(page, "nextCreate", "waiting");
    await dialog.getByTestId("online-retry").click();
    await expect(dialog.getByTestId("online-code-text")).toBeVisible();
    expect((await calls(page)).create).toBe(2);
    await dialog.getByRole("button", { name: "Cancel" }).click();

    await friend(page, "nextCreate", "full");
    await openOnline(page);
    await dialog.getByRole("button", { name: "Create game" }).click();
    await expect(dialog.getByTestId("online-create-ended")).toHaveText(
      /^Online play is full for today\. It opens again at .+ \(in 3 h 12 min\)\. 8th Rank is free and open source, and online games have network costs\. Your donation helps us raise the limit for everyone\.$/,
    );
    await expect(dialog.getByTestId("online-full-support")).toHaveText("Support 8th Rank");
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await expect(dialog).toBeHidden();
  });
});

test.describe("joining a game", () => {
  test("a typing mistake is caught before anything is sent; the code is read as typed", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    await dialog.getByText("Join a game", { exact: true }).click();
    const box = dialog.getByRole("textbox", { name: "Game code" });
    const find = dialog.getByRole("button", { name: "Find the game" });
    await box.fill("03RJ-0XDW-T5HB"); // the last symbol mistyped (Rust's fixture)
    await expect(
      dialog.getByText("There is a typing mistake in this code. Check it with your friend."),
    ).toBeVisible();
    await expect(find).toBeDisabled();
    await box.fill("03RJ-0XEW-T5HA"); // one symbol of the secret mistyped
    await expect(find).toBeDisabled();
    await box.fill("03RJ-0XDW-T5HU");
    await expect(dialog.getByText(/"U" is not in game codes/)).toBeVisible();
    // Lower case, O for 0, spaces: the same code, shown grouped.
    await box.fill("o3rj 0xdw t5ha");
    await expect(box).toHaveValue("03RJ-0XDW-T5HA");
    await expect(find).toBeEnabled();
    expect((await calls(page)).join).toBeUndefined();
  });

  test("'5+3, you play Black', Join: the game opens from Black's side", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    await dialog.getByText("Join a game", { exact: true }).click();
    await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
    await dialog.getByRole("button", { name: "Find the game" }).click();
    const invitation = dialog.getByTestId("online-invitation");
    await expect(invitation).toContainText("5+3, you play Black");
    await expect(invitation).toContainText("Blitz. The clocks start after White's first move.");
    await dialog.getByRole("button", { name: "Join" }).click();
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(page.getByTestId("players")).toContainText("You");
    await expect(status(page)).toContainText("Your friend's move");
    await friend(page, "friendMove", "e2e4", 2_000);
    await expect(status(page)).toContainText("Your move");
    await play(page, "e7", "e5");
    expect(await sent(page)).toEqual([
      {
        type: "move",
        ply: 1,
        uci: "e7e5",
        thinkMs: expect.any(Number),
        board: expect.stringMatching(/^[0-9a-f]{16}$/),
      },
    ]);
  });

  test("between Join and the board the window stays: Escape and X never lose the game", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    const close = dialog.locator(".mantine-Modal-close");
    await dialog.getByText("Join a game", { exact: true }).click();
    await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
    await dialog.getByRole("button", { name: "Find the game" }).click();
    await expect(dialog.getByTestId("online-invitation")).toBeVisible();
    await expect(close).toBeVisible();
    await friend(page, "holdStart");
    await dialog.getByTestId("online-join").click();
    await expect(close).toHaveCount(0);
    await page.keyboard.press("Escape");
    await friend(page, "releaseStart");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(status(page)).toContainText("Your friend's move");
    expect((await calls(page)).leave).toBeUndefined();
  });

  test("every message when a code cannot be used (§10)", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    await dialog.getByText("Join a game", { exact: true }).click();
    const cases: [string, string | RegExp][] = [
      ["notFound", "This code is not in use. Ask your friend for a new one."],
      ["busy", "Someone is joining this game right now."],
      [
        "alreadyStarted",
        "This game has already started. If it is your game, open it with Return to your online game.",
      ],
      ["wrongCode", "That code did not work. Your friend's app now shows a new code: ask for it."],
      ["creatorAway", "Your friend's connection dropped. Try again."],
      ["connectionLost", "The connection was lost before the game started. Try again."],
      ["rateLimited", "Too many attempts from your network. Try again in a minute."],
      ["updateNeeded", "Update to play online: both of you need the newest version of 8th Rank."],
      [
        "full",
        /^Online play is full for today\. It opens again at .+ \(in 3 h 12 min\)\. 8th Rank is free and open source, and online games have network costs\. Your donation helps us raise the limit for everyone\.$/,
      ],
      [
        "unreachable",
        "Cannot reach the online play server. Check your connection. On a network that allows only a web proxy, online play cannot work yet.",
      ],
    ];
    for (const [outcome, text] of cases) {
      await friend(page, "nextJoin", outcome as never);
      await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
      await dialog.getByRole("button", { name: "Find the game" }).click();
      await expect(dialog.getByTestId("online-join-ended"), outcome).toHaveText(text);
      if (outcome === "full") {
        await dialog.getByRole("button", { name: "Close", exact: true }).click();
        await expect(dialog).toBeHidden();
        await openOnline(page);
        await dialog.getByText("Join a game", { exact: true }).click();
        continue;
      }
      await dialog.getByRole("button", { name: /^(Try again|Enter another code)$/ }).click();
    }
    // Unreachable: Retry tries the same code again.
    await friend(page, "nextJoin", "unreachable");
    await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
    await dialog.getByRole("button", { name: "Find the game" }).click();
    await friend(page, "nextJoin", "invitation");
    await dialog.getByTestId("online-retry").click();
    await expect(dialog.getByTestId("online-invitation")).toContainText("5+3, you play Black");
  });
});

test.describe("the online game", () => {
  test("Left, Right, Home and End step through the moves, as the buttons under the board do (#29)", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page, "5+3", "White");
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await expect.poll(async () => (await moves(page)).length).toBe(2);
    await play(page, "g1", "f3");
    await friend(page, "friendMove", "b8c6");
    await expect.poll(async () => (await moves(page)).length).toBe(4);
    const forward = page.getByRole("button", { name: "Forward" });
    const first = page.getByRole("button", { name: "First move" });
    await expect(forward).toBeDisabled();
    await page.keyboard.press("ArrowLeft");
    await expect(forward).toBeEnabled();
    await page.keyboard.press("Home");
    await expect(first).toBeDisabled();
    await page.keyboard.press("ArrowRight");
    await expect(first).toBeEnabled();
    await expect(forward).toBeEnabled();
    await page.keyboard.press("End");
    await expect(forward).toBeDisabled();
  });

  test("moves and clocks from the relay's stamps; the connection line with its latency, and slow", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page, "5+3", "White");
    await expect(page.getByTestId("time-control")).toHaveText("5+3");
    await expect(page.getByTestId("board-below")).toContainText("You");
    await expect(page.getByTestId("board-above")).toContainText("Friend");
    await expect(status(page)).toContainText("The clocks start after White's first move.");
    await expect(line(page)).toHaveText("Connected · 120 ms");
    await expect(line(page)).toHaveAttribute("data-tone", "ok");
    await stopTime(page);
    await page.clock.fastForward(20_000); // White's first move is not on the clock
    await play(page, "e2", "e4", true);
    await expect(time(page, "Your clock")).toHaveText("5:03");
    // Your friend's clock runs from your move's stamp, in relay time.
    await page.clock.fastForward(5_000);
    await expect(time(page, "Your friend's clock")).toHaveText("4:55");
    // They thought 4 s; stamped 5 s after your move: charged max(4, 5 − 0.5) = 4.5 s, +3.
    await friend(page, "friendMove", "e7e5", 4_000);
    await expect(time(page, "Your friend's clock")).toHaveText("4:58");
    await expect(status(page)).toContainText("Your move");
    await page.clock.fastForward(10_000);
    await expect(time(page, "Your clock")).toHaveText("4:53");
    await play(page, "g1", "f3", true);
    // 10.001 s thought and stamped: charged 10.001 s, +3: 303 − 10.001 + 3 = 295.999 s.
    await expect(time(page, "Your clock")).toHaveText("4:55");
    // Your think time goes with your move (White's first is not on the clock).
    expect((await sent(page)).map((m) => (m.type === "move" ? m.uci : m.type))).toEqual(["e2e4", "g1f3"]);
    expect((await sent(page))[1]).toEqual({
      type: "move",
      ply: 2,
      uci: "g1f3",
      thinkMs: 10_001,
      // The board after 1. e4 e5 2. Nf3: SHA-256 of the FEN's first four fields, 8 bytes.
      board: "a8d5998865a9743f",
    });

    await friend(page, "latency", 950);
    await expect(line(page)).toHaveText("Slow connection · 950 ms");
    await expect(line(page)).toHaveAttribute("data-tone", "slow");
    await friend(page, "latency", 800);
    await expect(line(page)).toHaveText("Connected · 800 ms");
  });

  test("your friend away: 'Your friend is away (0:23)'; reconnecting; a move made meanwhile keeps its place", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page);
    await stopTime(page);
    await play(page, "e2", "e4", true);
    await friend(page, "friendAway");
    await expect(line(page)).toHaveText("Your friend is away (0:00)");
    await page.clock.fastForward(23_000);
    await expect(line(page)).toHaveText("Your friend is away (0:23)");
    await expect(line(page)).toHaveAttribute("data-tone", "away");
    // The game waits; their clock keeps running.
    await expect(time(page, "Your friend's clock")).toHaveText("4:37");
    await friend(page, "friendBack");
    await expect(line(page)).toHaveText("Connected · 120 ms");

    await friend(page, "friendMove", "e7e5", 1_000);
    await friend(page, "drop");
    await expect(line(page)).toHaveText("Reconnecting…");
    await play(page, "g1", "f3", true);
    // Shown at once and kept while it waits to be sent.
    await page.clock.fastForward(3_000);
    expect(await moves(page)).toEqual(["e4", "e5", "Nf3"]);
    await friend(page, "reconnect");
    await expect(line(page)).toHaveText("Connected · 120 ms");
    await expect(status(page)).toContainText("Your friend's move");
    expect(await moves(page)).toEqual(["e4", "e5", "Nf3"]);
  });

  test("how far your move got: sending, slow, sent while your friend is away, then with their app", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page);
    await stopTime(page);
    const sending = page.getByTestId("online-sending");
    // The relay's receipt is slow to come.
    await friend(page, "holdReceipts");
    await play(page, "e2", "e4", true);
    await expect(sending).toHaveCount(0); // a quick receipt would show nothing
    await page.clock.runFor(300);
    await expect(sending).toHaveText("Sending your move…");
    await page.clock.runFor(4_700);
    await expect(sending).toHaveText("Sending your move… (slow connection)");
    await friend(page, "releaseReceipts");
    await expect(sending).toHaveText("Your friend's app has your move");
    await expect(sending).toHaveAttribute("data-state", "delivered");
    // Their reply: the line goes (it is about your latest move only while it is the last).
    await friend(page, "friendMove", "e7e5");
    await expect(sending).toHaveCount(0);
    // Sent while the friend is away: the relay has it, their app not yet.
    await friend(page, "friendAway");
    await play(page, "g1", "f3", true);
    await page.clock.runFor(10);
    await expect(sending).toHaveText("Sent. Your friend is away; their app will get it when they are back.");
    await friend(page, "friendBack");
    await expect(sending).toHaveText("Your friend's app has your move");
    // While reconnecting it waits to be sent.
    await friend(page, "friendMove", "b8c6");
    await friend(page, "drop");
    await play(page, "f1", "b5", true);
    await expect(sending).toHaveText("Reconnecting… Your move will be sent.");
    await friend(page, "reconnect");
    await expect(sending).toHaveText("Your friend's app has your move");
  });

  test("your friend's connection seems lost: nothing from them for 45 s though the relay says here", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page);
    await stopTime(page);
    await play(page, "e2", "e4", true);
    await friend(page, "friendMove", "e7e5");
    await play(page, "g1", "f3", true);
    await page.clock.fastForward(45_000);
    await friend(page, "friendSilent");
    await expect(line(page)).toHaveText(
      "Your friend's connection seems lost (0:45) — waiting for them to come back",
    );
    await expect(line(page)).toHaveAttribute("data-tone", "away");
    // The game waits: no claim, their clock runs. (5:03 − 1 ms for e5, then 45 s less 1 ms:
    // the relay's stamps go up by at least 1 ms, so Nf3 was stamped 1 ms after it was made.)
    await expect(time(page, "Your friend's clock")).toHaveText("4:18");
    expect((await sent(page)).map((m) => m.type)).toEqual(["move", "move"]);
    await friend(page, "friendMove", "b8c6");
    await friend(page, "friendBack");
    await expect(line(page)).toHaveText("Connected · 120 ms");
  });

  test("your clock never shows more time than the relay grants on a slow link (deadline less the delay)", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page);
    await stopTime(page);
    await play(page, "e2", "e4", true);
    await friend(page, "friendMove", "e7e5", 1_000);
    // A fast link: 5:03, as counted on this computer.
    await expect(time(page, "Your clock")).toHaveText("5:03");
    // A round trip of 1.6 s: a move takes about 0.8 s to reach the relay, 0.3 s more than the
    // 0.5 s allowance, so your clock shows 0.3 s less than your local count.
    await friend(page, "latency", 1_600);
    await expect(time(page, "Your clock")).toHaveText("5:02");
  });

  test("on a slow link your move on its way is charged as the relay will charge it; their clock starts when it arrives", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page, "5+3", "White");
    await stopTime(page);
    await play(page, "e2", "e4", true);
    await friend(page, "friendMove", "e7e5", 1_000);
    await expect(time(page, "Your friend's clock")).toHaveText("5:02");
    // 3 s each way, and the relay's receipt takes its time.
    await friend(page, "latency", 6_000);
    await friend(page, "holdReceipts");
    await page.clock.fastForward(7_000);
    await play(page, "g1", "f3", true);
    // It reaches the relay 3 s from now, 10 s after your friend's move: you thought 7 s, the relay
    // charges max(7, 10 − 0.5) = 9.5 s, +3 s: 5:03 − 9.5 s + 3 s = 4:56.5.
    await expect(time(page, "Your clock")).toHaveText("4:56");
    // Your friend's clock waits for your move to reach the relay.
    await page.clock.fastForward(3_000);
    await expect(time(page, "Your friend's clock")).toHaveText("5:02");
    // The stamp comes: the same charge, and their clock runs from it.
    await friend(page, "releaseReceipts");
    await expect(time(page, "Your clock")).toHaveText("4:56");
    await page.clock.fastForward(2_000);
    await expect(time(page, "Your friend's clock")).toHaveText("5:00");
  });

  test("draw offers both ways (FIDE 9.1.2): accepted, declined, and offered again after your next move", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    // Your offer, declined: Offer draw waits for your next move.
    await page.getByRole("button", { name: "Offer draw" }).click();
    await expect(page.getByTestId("online-your-offer")).toBeVisible();
    await friend(page, "friendAnswersDraw", false);
    await expect(page.getByTestId("online-your-offer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Offer draw" })).toBeDisabled();
    await play(page, "g1", "f3");
    await expect(page.getByRole("button", { name: "Offer draw" })).toBeEnabled();
    // The friend's offer: declined, then a new one accepted.
    await friend(page, "friendOffersDraw");
    const offer = page.getByTestId("online-draw-offer");
    await expect(offer).toContainText("Your friend offers a draw.");
    await offer.getByRole("button", { name: "Decline" }).click();
    await expect(offer).toHaveCount(0);
    await friend(page, "friendMove", "b8c6");
    await play(page, "f1", "b5");
    await friend(page, "friendOffersDraw");
    await offer.getByRole("button", { name: "Accept draw" }).click();
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("Draw");
    await expect(card).toContainText("Draw agreed · ½-½");
    expect((await sent(page)).map((m) => m.type)).toEqual([
      "move",
      "drawOffer",
      "move",
      "drawDecline",
      "move",
      "drawAccept",
    ]);
  });

  test("resign, then a rematch with colours swapped; the friend's rematch offer accepted", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await page.getByRole("button", { name: "Resign" }).click();
    await page.getByRole("menuitem", { name: "Resign" }).click();
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("Your friend won");
    await expect(card).toContainText("You resigned · 0-1");
    await card.getByRole("button", { name: "Rematch" }).click();
    await expect(card).toContainText("Rematch offered. Waiting for your friend…");
    await friend(page, "friendAnswersRematch", true);
    // Game 2: you play Black now.
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    await expect(status(page)).toContainText("Your friend's move");
    await friend(page, "friendMove", "d2d4");
    await friend(page, "friendResigns");
    await expect(card).toContainText("You won!");
    await expect(card).toContainText("Your friend resigned · 0-1");
    await friend(page, "friendOffersRematch");
    await expect(card.getByTestId("online-rematch-offer")).toContainText("Your friend wants a rematch.");
    await card.getByRole("button", { name: "Accept rematch" }).click();
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "white");
    await expect(status(page)).toContainText("Your move");
  });

  test("an end waits while our move's stamp is unconfirmed: no result, no card, until it is settled", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    // Our next move's receipt is late; the friend resigns meanwhile.
    await friend(page, "holdReceipts");
    await play(page, "g1", "f3");
    await friend(page, "friendResigns");
    await expect(page.getByTestId("online-pending")).toHaveText(
      "The game is over. Waiting for your friend's app to confirm the result.",
    );
    await expect(page.getByTestId("online-result")).toHaveCount(0);
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await friend(page, "releaseReceipts");
    await expect(page.getByTestId("online-pending")).toHaveCount(0);
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("You won!");
    await expect(card).toContainText("Your friend resigned · 1-0");
  });

  test("the result stays while your rematch offer waits for its receipt (no flicker back to waiting)", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendResigns");
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("You won!");
    await friend(page, "holdReceipts");
    await card.getByTestId("online-card-rematch").click();
    await expect(card).toContainText("Rematch offered. Waiting for your friend…");
    await expect(page.getByTestId("online-pending")).toHaveCount(0);
    await expect(card).toContainText("Your friend resigned · 1-0");
    await friend(page, "releaseReceipts");
    await expect(card).toContainText("You won!");
  });

  test("both press Rematch at the same moment: the offers cross and the rematch starts", async ({ page }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendResigns");
    const card = page.getByTestId("game-over");
    await card.getByTestId("online-card-rematch").click();
    await friend(page, "friendOffersRematch"); // sent before theirs saw yours
    // Rust starts the next game only on an accept: this window sends one by itself (G3).
    await expect(card).toHaveCount(0);
    await expect(page.getByTestId("board")).toHaveAttribute("data-orientation", "black");
    expect((await sent(page)).map((m) => m.type)).toEqual(["move", "rematchOffer", "rematchAccept"]);
  });

  test("a game that ends while you choose a promotion's piece: the choice closes, the end card can be used", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    // 1. e4 d5 2. exd5 c6 3. dxc6 Nf6 4. cxb7 Nbd7: b7-b8 promotes.
    for (const [from, to, answer] of [
      ["e2", "e4", "d7d5"],
      ["e4", "d5", "c7c6"],
      ["d5", "c6", "g8f6"],
      ["c6", "b7", "b8d7"],
    ] as const) {
      await play(page, from, to);
      await friend(page, "friendMove", answer);
      await expect(status(page)).toContainText("Your move");
    }
    await clickMove(page, "b7", "b8");
    const choice = page.getByRole("dialog", { name: "Promote pawn to…" });
    await expect(choice).toBeVisible();
    await friend(page, "friendResigns");
    await expect(choice).toHaveCount(0);
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("You won!");
    await card.getByRole("button", { name: "Rematch" }).click();
    await expect(card).toContainText("Rematch offered. Waiting for your friend…");
    expect(await moves(page)).toHaveLength(8);
  });

  test("abort before both have moved; an aborted game is not kept in Games", async ({ page }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await page.getByRole("button", { name: "Abort" }).click();
    await expect(page.getByTestId("game-over")).toContainText("Game aborted");
    await expect(page.getByTestId("game-over")).toContainText("You aborted the game");
    await page.getByTestId("game-over").getByRole("button", { name: "Leave" }).click();
    await expect(page.getByTestId("online-game")).toHaveCount(0);
    await page.getByRole("link", { name: "Games" }).click();
    await expect(page.getByText("No games yet. Games are saved automatically as you play.")).toBeVisible();
  });

  test("the friend's flag: claimed, waiting for confirmation, then final; or cancelled by a move that came in time", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page, "3+2");
    await stopTime(page);
    await play(page, "e2", "e4", true);
    const moveAt = await page.evaluate(() => Date.now());
    // The relay's answers are held: what Rust knows of the friend's messages stops here.
    await friend(page, "holdHorizon");
    // 180 s + 0.5 s later the friend's flag falls: a claim is sent (it is not in the game's log).
    await page.clock.fastForward(180_600);
    await expect.poll(async () => (await sent(page)).map((m) => m.type)).toEqual(["move", "flagClaim"]);
    // A draw offer stamped after the deadline is in the log, and shows the flag.
    await page.getByTestId("online-offer-draw").click();
    await expect(page.getByTestId("online-pending")).toHaveText(
      "Your friend ran out of time. Waiting for their app to confirm.",
    );
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    // Their move had reached the relay just in time (resent with its first stamp): the game goes on.
    await friend(page, "friendMove", "e7e5", 179_000, moveAt + 179_900);
    await expect(page.getByTestId("online-flag-cancelled")).toHaveText(
      "Your friend's move had reached the server in time, so the game goes on.",
    );
    await expect(status(page)).toContainText("Your move");
    await friend(page, "releaseHorizon");

    // This time their flag falls for good.
    await play(page, "g1", "f3", true);
    await page.clock.fastForward(5_000);
    await expect(time(page, "Your friend's clock")).toHaveText(/^0:0\d\.\d$/);
    await page.clock.fastForward(10_000);
    await expect(page.getByTestId("game-over")).toContainText("You won!");
    await expect(page.getByTestId("game-over")).toContainText("Your friend ran out of time · 1-0");
  });

  test("a move that is not legal from the friend's app stops the game; it is kept unfinished", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await play(page, "g1", "f3");
    await friend(page, "friendMove", "e8e6"); // a king cannot jump two squares
    const card = page.getByTestId("game-over");
    await expect(card).toContainText("Game stopped");
    await expect(card).toContainText("Your friend's app sent a move that is not legal");
    await expect(card.getByRole("button", { name: "Rematch" })).toHaveCount(0);
    await card.getByRole("button", { name: "Leave" }).click();
    await page.getByRole("link", { name: "Games" }).click();
    const row = page.getByRole("row").filter({ hasText: "Friend" });
    await expect(row.getByTestId("games-online")).toHaveText("Online");
    await expect(row).toContainText("Unfinished");
  });
});

test.describe("leaving and coming back", () => {
  test("Leave mid-game: 'Leave the game? Your clock keeps running.', then Return to your online game", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    const leave = page.getByTestId("play-panel").getByRole("button", { name: "Leave" });
    await leave.click();
    const confirm = page.getByRole("dialog", { name: "Leave the game? Your clock keeps running." });
    await confirm.getByRole("button", { name: "Stay" }).click();
    await expect(confirm).toBeHidden();
    await expect(page.getByTestId("online-game")).toBeVisible();
    await leave.click();
    await confirm.getByRole("button", { name: "Leave" }).click();
    await expect(page.getByTestId("online-game")).toHaveCount(0);
    // The game goes on: the friend moves meanwhile.
    await friend(page, "friendMove", "e7e5");
    const back = page.getByTestId("online-return");
    await expect(back).toContainText("Your online game is still going, and your clock keeps running.");
    await expect(page.getByRole("button", { name: /^Play a friend online/ })).toBeDisabled();
    await back.getByRole("button", { name: "Return to your online game" }).click();
    expect(await moves(page)).toEqual(["e4", "e5"]);
    await expect(status(page)).toContainText("Your move");
    // Leaving never told the friend anything.
    expect((await calls(page)).leave).toBeUndefined();
  });

  test("closing the window mid-game asks first: Stay, or close with the game kept (the friend sees you away)", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "requestClose");
    const confirm = page.getByRole("dialog", { name: "Leave the game? Your clock keeps running." });
    await expect(confirm).toBeVisible();
    await confirm.getByTestId("online-close-stay").click();
    await expect(confirm).toBeHidden();
    expect(await page.evaluate(() => window.__eighthRankE2e?.online.windowsClosed())).toBe(0);
    // From another page too.
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    await friend(page, "requestClose");
    await confirm.getByTestId("online-close-confirm-button").click();
    await expect.poll(() => page.evaluate(() => window.__eighthRankE2e?.online.windowsClosed())).toBe(1);
    // The room was not left: the game stays saved, to return to.
    expect((await calls(page)).leave).toBeUndefined();
  });

  test("closing the window while a code waits says that the code stops working (#179)", async ({ page }) => {
    await openApp(page);
    await page.getByRole("button", { name: /^Play a friend online/ }).click();
    await page.getByRole("button", { name: "Create game" }).click();
    await expect(page.getByTestId("online-code-text")).toBeVisible();
    await friend(page, "requestClose");
    const confirm = page.getByRole("dialog", { name: "Close 8th Rank?" });
    await expect(confirm).toContainText("Your game has not started yet.");
    // Above the dialog with the code, so it can be pressed.
    await confirm.getByTestId("online-close-confirm-button").click();
    await expect.poll(() => page.evaluate(() => window.__eighthRankE2e?.online.windowsClosed())).toBe(1);
  });

  test("a required update came after the game, and its room is still open: the window's X asks and closes", async ({
    page,
  }) => {
    await openApp(page, "/?update=required&updateCheck=held");
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendResigns");
    await page.evaluate(() => window.__eighthRankE2e?.releaseUpdateCheck());
    await expect(page.getByRole("dialog", { name: "Update required" })).toBeVisible();
    await friend(page, "requestClose");
    const confirm = page.getByRole("dialog", { name: "Close 8th Rank?" });
    await expect(confirm).toContainText("Your friend sees you away.");
    await confirm.getByTestId("online-close-confirm-button").click();
    await expect.poll(() => page.evaluate(() => window.__eighthRankE2e?.online.windowsClosed())).toBe(1);
  });

  test("a game saved at start: Return to your online game resumes it; Leave it gives it up", async ({
    page,
  }) => {
    await openApp(page, "/?online=saved");
    const back = page.getByTestId("online-return");
    await back.getByRole("button", { name: "Return to your online game" }).click();
    await expect(page.getByTestId("online-game")).toBeVisible();
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    await expect(line(page)).toHaveText("Connected · 120 ms");
    await expect(status(page)).toContainText("Your move");
    expect((await calls(page)).resume).toBe(1);

    await page.reload();
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByTestId("online-return").getByRole("button", { name: "Leave it" }).click();
    await page
      .getByRole("dialog", { name: "Leave your online game?" })
      .getByRole("button", { name: "Leave it" })
      .click();
    await expect(page.getByTestId("online-return")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Play a friend online/ })).toBeEnabled();
  });

  test("a game Rust reconnected at start: the window follows it unseen, Return shows it as it is, Leave it leaves it", async ({
    page,
  }) => {
    await openApp(page, "/?online=running");
    const back = page.getByTestId("online-return");
    await expect(back.getByRole("button", { name: "Return to your online game" })).toBeVisible();
    // Already followed (once), not shown until Return.
    await expect.poll(async () => (await calls(page)).resume).toBe(1);
    await expect(page.getByTestId("online-game")).toHaveCount(0);
    await back.getByRole("button", { name: "Return to your online game" }).click();
    await expect(page.getByTestId("online-game")).toBeVisible();
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    await expect(status(page)).toContainText("Your move");
    expect((await calls(page)).resume).toBe(1);
    await play(page, "g1", "f3");
    await expect
      .poll(async () => (await sent(page)).flatMap((m) => (m.type === "move" ? [m.uci] : [])))
      .toEqual(["g1f3"]);

    // After a reload the window follows it again; Leave it leaves the running game.
    await page.reload();
    await expect(page.getByTestId("engine-status")).toHaveText("Stockfish 19 ready");
    await page.getByTestId("online-return").getByRole("button", { name: "Leave it" }).click();
    await page
      .getByRole("dialog", { name: "Leave your online game?" })
      .getByRole("button", { name: "Leave it" })
      .click();
    await expect(page.getByTestId("online-return")).toHaveCount(0);
    await expect.poll(async () => (await calls(page)).leave).toBe(1);
    await expect(page.getByRole("button", { name: /^Play a friend online/ })).toBeEnabled();
  });

  test("when online play ends: the friend left, a server problem, another copy, the 12 hours, a broken protocol", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await friend(page, "friendLeaves");
    const ended = page.getByTestId("online-ended");
    await expect(ended).toContainText("Your friend left the game. It is saved in Games, unfinished.");
    await expect(page.getByRole("button", { name: "Offer draw" })).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Leave" }).click();
    await expect(page.getByTestId("online-game")).toHaveCount(0);

    const cases: [object, string][] = [
      [{ kind: "relayError" }, "The online play server had a problem. You can return to this game later."],
      [{ kind: "replaced" }, "This game was opened in another copy of 8th Rank, so it stopped here."],
      [{ kind: "cannotResume" }, "This game can no longer be returned to. It is saved in Games, unfinished."],
      [{ kind: "roomExpired" }, "This game's 12 hours are over. It is saved in Games, unfinished."],
      [
        { kind: "protocolError", detail: "a frame of the wrong size" },
        "Online play stopped: your friend's app or the server sent something it should not have (a frame of the wrong size).",
      ],
    ];
    for (const [reason, text] of cases) {
      await createAndStart(page);
      await friend(page, "end", reason as never);
      await expect(ended).toContainText(text);
      // Something went wrong: the diagnostics can be copied right there.
      await expect(ended.getByRole("button", { name: "Copy diagnostics" })).toBeVisible();
      await page.getByRole("button", { name: "Leave" }).click();
      if ((reason as { kind: string }).kind === "relayError") {
        // The game stays saved: it can be returned to when the server is back.
        await expect(page.getByTestId("online-return")).toBeVisible();
        await page.getByTestId("online-return").getByRole("button", { name: "Leave it" }).click();
        await page
          .getByRole("dialog", { name: "Leave your online game?" })
          .getByRole("button", { name: "Leave it" })
          .click();
      }
      await expect(page.getByTestId("online-return")).toHaveCount(0);
    }
  });
});

test.describe("debugging and the rest of the app", () => {
  test("Copy diagnostics: the connection's facts, never a move or the code", async ({ page }) => {
    await openApp(page);
    const dialog = await openOnline(page);
    await dialog.getByRole("button", { name: "Create game" }).click();
    const code = await dialog.getByTestId("online-code-text").textContent();
    await friend(page, "friendJoins");
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await friend(page, "latency", 300);
    await page.getByRole("button", { name: "Online game menu" }).click();
    await page.getByRole("menuitem", { name: "Copy diagnostics" }).click();
    await expect(page.getByTestId("online-diagnostics-copied")).toHaveText("Diagnostics copied.");
    const [text] = await copied(page);
    expect(text).toContain("online protocol 2");
    expect(text).toContain("Connection: connected");
    expect(text).toMatch(/Latency: median \d+ ms, 90th percentile \d+ ms/);
    expect(text).toMatch(/Reconnects: \d+ · Resends: \d+ · Gaps: \d+/);
    for (const secret of [code ?? "", (code ?? "").replaceAll("-", ""), "e2e4", "e7e5", "e4", "e5"]) {
      expect(text, secret).not.toContain(secret);
    }
  });

  test("Analyse on the result card asks before it takes the place of your own moves (#185)", async ({
    page,
  }) => {
    await openApp(page);
    const menu = page.getByRole("navigation", { name: "Main" });
    const list = page.locator('[aria-label="Moves"]');
    await menu.getByText("Analysis").click();
    await clickMove(page, "d2", "d4");
    await expect(list).toContainText("d4");
    await menu.getByText("Play").click();
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendResigns");
    const analyse = page.getByTestId("game-over").getByRole("button", { name: "Analyse" });
    const question = page.getByRole("dialog", { name: "Replace your analysis?" });
    await analyse.click();
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    await expect(analyse).toBeVisible();
    await menu.getByText("Analysis").click();
    await expect(list).toContainText("d4");
    await expect(list).not.toContainText("e4");
    await menu.getByText("Online").click();
    await analyse.click();
    await question.getByRole("button", { name: "Replace" }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(list).toContainText("e4");
    await expect(list).not.toContainText("d4");
  });

  test("Games: the game as You against Friend, marked Online, analysed but not continued there", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page, "5+3", "Black");
    await friend(page, "friendMove", "e2e4");
    await play(page, "e7", "e5");
    await friend(page, "friendMove", "d1h5");
    await play(page, "b8", "c6");
    await friend(page, "friendMove", "f1c4");
    await play(page, "g8", "f6");
    await friend(page, "friendMove", "h5f7");
    await expect(page.getByTestId("game-over")).toContainText("Your friend won");
    await expect(page.getByTestId("game-over")).toContainText("Checkmate · 1-0");
    await page.getByRole("link", { name: "Games" }).click();
    const row = page.getByRole("row").filter({ hasText: "Friend" });
    await expect(row.getByRole("cell").nth(1)).toHaveText("Friend");
    await expect(row.getByRole("cell").nth(2)).toHaveText("You");
    await expect(row.getByTestId("games-online")).toHaveText("Online");
    await expect(row).toContainText("1-0");
    await expect(row.getByRole("button", { name: /^(Open|Continue)$/ })).toHaveCount(0);
    await row.getByRole("button", { name: /^Analyse the game/ }).click();
    await expect(page.getByRole("heading", { name: "Analysis" })).toBeVisible();
    await expect(page.locator('[aria-label="Moves"]')).toContainText("Qxf7#");
  });

  test("updates wait while an online game goes on: the window comes after it, and installing waits", async ({
    page,
  }) => {
    // The start-up check answers only once the game has started.
    await openApp(page, "/?update=available&updateCheck=held");
    await createAndStart(page);
    await page.evaluate(() => window.__eighthRankE2e?.releaseUpdateCheck());
    // Not on Play, not on another page.
    await page.getByRole("navigation", { name: "Main" }).getByText("Games").click();
    await expect(page.getByRole("heading", { name: "Games" })).toBeVisible();
    await page.waitForTimeout(300);
    const startup = page.getByRole("dialog", { name: "8th Rank 0.3.1 is available" });
    await expect(startup).toHaveCount(0);
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await expect(page.getByTestId("online-game")).toBeVisible();
    await expect(startup).toHaveCount(0);
    // The game is over: now it comes.
    await friend(page, "friendResigns");
    await expect(page.getByTestId("game-over")).toContainText("You won!");
    await expect(startup).toBeVisible();
    await startup.getByRole("button", { name: "Later" }).click();

    // In the rematch, Settings → Updates says installing waits.
    await page.getByTestId("game-over").getByRole("button", { name: "Rematch" }).click();
    await friend(page, "friendAnswersRematch", true);
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByRole("tab", { name: "Updates" }).click();
    await expect(page.getByTestId("update-waits")).toHaveText(
      "Installing waits until your online game is over.",
    );
    await expect(page.getByRole("button", { name: "Download and install" })).toBeDisabled();
    await friend(page, "friendResigns");
    const install = page.getByRole("button", { name: "Download and install" });
    await expect(install).toBeEnabled();
    await expect(page.getByTestId("update-waits")).toHaveCount(0);

    // Another rematch begins while the update downloads: nothing is installed under it.
    await page.evaluate(() => window.__eighthRankE2e?.holdInstall());
    await install.click();
    await expect(page.getByTestId("update-installing")).toBeVisible();
    await page.getByRole("navigation", { name: "Main" }).getByText("Play").click();
    await page.getByTestId("game-over").getByRole("button", { name: "Rematch" }).click();
    await friend(page, "friendAnswersRematch", true);
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await page.evaluate(() => window.__eighthRankE2e?.releaseInstall());
    await page.getByRole("navigation", { name: "App" }).getByText("Settings").click();
    await page.getByRole("tab", { name: "Updates" }).click();
    await expect(page.getByTestId("update-waits")).toHaveText(
      "Installing waits until your online game is over.",
    );
    await expect(install).toBeDisabled();
    await friend(page, "friendResigns");
    await install.click();
    await expect(page.getByText("Version 0.3.1 is installed")).toBeVisible();
  });

  test("an error report is not hidden by online play: its window comes over the online dialog", async ({
    page,
  }) => {
    await openApp(page);
    await page.waitForFunction(() => "__eighthRankTestErrors" in window);
    await friend(page, "nextJoin", "relayError");
    const dialog = await openOnline(page);
    await dialog.getByText("Join a game", { exact: true }).click();
    await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
    await dialog.getByRole("button", { name: "Find the game" }).click();
    await expect(dialog.getByTestId("online-join-ended")).toBeVisible();
    await page.evaluate(() =>
      (
        window as unknown as { __eighthRankTestErrors: { throwError(m: string): void } }
      ).__eighthRankTestErrors.throwError("an online failure (EIGHTH_RANK_TEST_ERRORS)"),
    );
    const report = page.getByRole("dialog", { name: /^Something went wrong/ });
    await expect(report).toBeVisible();
    await report.getByRole("button", { name: "Don't send" }).click();
    await expect(report).toBeHidden();
    await expect(dialog).toBeVisible();
  });
});

test.describe("chat (owner, 2026-12-12)", () => {
  const chat = (page: Page) => page.getByTestId("online-chat");
  const input = (page: Page) => page.getByTestId("online-chat-input");
  const lines = (page: Page) => page.getByTestId("online-chat-message");
  const counter = (page: Page) => page.getByTestId("online-chat-counter");
  const notice = (page: Page) => page.getByTestId("online-chat-notice");
  const chatPresses = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.chatPresses() ?? []);
  /** Invite to chat, and the friend accepts: the box is there. */
  const openChat = async (page: Page) => {
    await page.getByTestId("online-chat-invite").click();
    await expect(page.getByTestId("online-chat-waiting")).toHaveText("Waiting for your friend…");
    await friend(page, "friendAnswersChat", true);
    await expect(input(page)).toBeVisible();
  };

  test("chat asks first: Invite to chat, Cancel, a decline, no answer; accepted, then End chat for both", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    // Idle: the header and Invite to chat; nothing to type in, and nothing the friend says is shown.
    await expect(chat(page)).toHaveAttribute("data-phase", "idle");
    await expect(input(page)).toHaveCount(0);
    await friend(page, "friendChats", "nobody agreed to this");
    await page.waitForTimeout(100);
    await expect(lines(page)).toHaveCount(0);
    await page.getByTestId("online-chat-invite").click();
    await expect(page.getByTestId("online-chat-waiting")).toHaveText("Waiting for your friend…");
    await page.getByTestId("online-chat-cancel").click();
    await expect(page.getByTestId("online-chat-invite")).toBeVisible();
    await page.getByTestId("online-chat-invite").click();
    await friend(page, "friendAnswersChat", false);
    await expect(notice(page)).toHaveText("Your friend declined.");
    await page.getByTestId("online-chat-invite").click();
    await friend(page, "chatTimesOut");
    await expect(notice(page)).toHaveText("No answer.");
    await page.getByTestId("online-chat-dismiss").click();
    await expect(notice(page)).toHaveCount(0);
    await openChat(page);
    await input(page).fill("hello");
    await input(page).press("Enter");
    await friend(page, "friendChats", "hi");
    await expect(lines(page)).toHaveText(["Youhello", "Friendhi"]);
    await page.getByTestId("online-chat-end").click();
    await expect(notice(page)).toHaveText("Chat ended.");
    await expect(input(page)).toHaveCount(0);
    // The conversation stays in view; what the friend sends now is not shown.
    await friend(page, "friendChats", "after the end");
    await page.waitForTimeout(100);
    await expect(lines(page)).toHaveText(["Youhello", "Friendhi"]);
    expect(await chatPresses(page)).toEqual([
      "invite",
      "cancel",
      "invite",
      "invite",
      "dismiss",
      "invite",
      "end",
    ]);
    expect((await sent(page)).map((m) => (m.type === "chat" ? m.text : m.type))).toEqual(["hello"]);
  });

  test("the friend invites: Accept or Decline (with the keyboard too), even with the chat folded", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await page.getByTestId("online-chat-toggle").click();
    await friend(page, "friendInvitesChat");
    const invited = page.getByTestId("online-chat-invited");
    await expect(invited).toContainText("Your friend wants to chat.");
    await expect(invited).toHaveAttribute("role", "alertdialog");
    await page.getByTestId("online-chat-accept").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("online-chat-decline")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(invited).toHaveCount(0);
    await friend(page, "friendInvitesChat");
    await friend(page, "friendEndsChat");
    await expect(notice(page)).toHaveText("You missed an invitation to chat.");
    await friend(page, "friendInvitesChat");
    await page.getByTestId("online-chat-accept").focus();
    await page.keyboard.press("Space");
    // Open: unfolded for typing; the friend ends it, and it says so.
    await expect(page.getByTestId("online-chat-toggle")).toHaveAttribute("aria-expanded", "true");
    await expect(input(page)).toBeVisible();
    await friend(page, "friendEndsChat");
    await expect(notice(page)).toHaveText("Chat ended.");
    expect(await chatPresses(page)).toEqual(["decline", "accept"]);
  });

  test("both invite at once: one chat opens on both sides", async ({ page }) => {
    await openApp(page);
    await createAndStart(page);
    await page.getByTestId("online-chat-invite").click();
    await expect(page.getByTestId("online-chat-waiting")).toBeVisible();
    await friend(page, "friendInvitesChat");
    await expect(input(page)).toBeVisible();
    await expect(page.getByTestId("online-chat-end")).toBeVisible();
  });

  test("with an older friend's app chat is open without asking, and a line says so", async ({ page }) => {
    await openApp(page);
    await createAndStart(page);
    await friend(page, "chatAvailable", "friendOld");
    await expect(page.getByTestId("online-chat-older")).toHaveText(
      "Your friend's app is older, so chat is open without asking.",
    );
    await expect(page.getByTestId("online-chat-invite")).toHaveCount(0);
    await expect(page.getByTestId("online-chat-end")).toHaveCount(0);
    await friend(page, "friendChats", "hello from 0.6.0");
    await input(page).fill("hello back");
    await input(page).press("Enter");
    await expect(lines(page)).toHaveText(["Friendhello from 0.6.0", "Youhello back"]);
    expect(await chatPresses(page)).toEqual([]);
  });

  test("send with Enter or Send, receive through the friend's app; You and Friend; plain text, never markup or links", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await openChat(page);
    await expect(chat(page)).toContainText("Say hello. Chat is not saved: it goes when you leave.");
    await expect(page.getByTestId("online-chat-send")).toBeDisabled();
    await input(page).fill("<b>hello</b> https://example.org");
    await input(page).press("Enter");
    await expect(input(page)).toHaveValue("");
    await expect(lines(page)).toHaveCount(1);
    await expect(lines(page).first()).toHaveAttribute("data-from", "you");
    await expect(lines(page).first()).toContainText("You<b>hello</b> https://example.org");
    await friend(page, "friendChats", "<i>नमस्ते</i> 👋 <a href='https://evil.example'>click</a>");
    await expect(lines(page)).toHaveCount(2);
    await expect(lines(page).nth(1)).toHaveAttribute("data-from", "friend");
    await expect(lines(page).nth(1)).toContainText(
      "Friend<i>नमस्ते</i> 👋 <a href='https://evil.example'>click</a>",
    );
    // Shown as words: no element made from them, and nothing to click.
    expect(await chat(page).locator("b, i, a").count()).toBe(0);
    // Send, a second later; the game is untouched by any of it.
    await page.waitForTimeout(1_100);
    await input(page).fill("your move");
    await page.getByTestId("online-chat-send").click();
    await expect(lines(page)).toHaveCount(3);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    expect((await sent(page)).map((m) => m.type)).toEqual(["chat", "chat", "move"]);
    await expect(status(page)).toContainText("Your move");
  });

  test("the counter, and the box stops at 100 characters or 200 bytes, whichever comes first", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await openChat(page);
    await expect(counter(page)).toHaveText("100");
    await input(page).fill("a".repeat(130));
    await expect(input(page)).toHaveValue("a".repeat(100));
    await expect(counter(page)).toHaveText("0");
    // Hindi letters are three bytes: 66 of them (198 bytes) fit, a 67th does not.
    await input(page).fill("क".repeat(70));
    await expect(input(page)).toHaveValue("क".repeat(66));
    await expect(counter(page)).toHaveText("1");
    await input(page).press("End");
    await input(page).pressSequentially("कख");
    await expect(input(page)).toHaveValue("क".repeat(66));
    await input(page).fill("👋".repeat(60));
    await expect(input(page)).toHaveValue("👋".repeat(50));
    await input(page).press("Enter");
    await expect(lines(page)).toHaveCount(1);
    expect((await sent(page)).at(-1)).toEqual({ type: "chat", text: "👋".repeat(50) });
  });

  test("at most one message a second: too soon is said, the words stay, and they go a second later", async ({
    page,
  }) => {
    await page.clock.install();
    await openApp(page);
    await createAndStart(page);
    await openChat(page);
    await stopTime(page);
    await input(page).fill("one");
    await input(page).press("Enter");
    await expect(lines(page)).toHaveCount(1);
    await input(page).fill("two");
    await input(page).press("Enter");
    await expect(page.getByTestId("online-chat-error")).toHaveText("Wait a second between chat messages.");
    await expect(input(page)).toHaveValue("two");
    await page.clock.fastForward(1_000);
    await input(page).press("Enter");
    await expect(lines(page)).toHaveCount(2);
    await expect(page.getByTestId("online-chat-error")).toHaveCount(0);
    expect((await sent(page)).map((m) => (m.type === "chat" ? m.text : m.type))).toEqual(["one", "two"]);
  });

  test("folded away, new messages are counted; away from the game, the way back says so", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await openChat(page);
    const toggle = page.getByTestId("online-chat-toggle");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(input(page)).toHaveCount(0);
    // Folded, End chat is still at hand; there is no Mute any more.
    await expect(page.getByTestId("online-chat-end")).toBeVisible();
    await expect(page.getByTestId("online-chat-mute")).toHaveCount(0);
    await friend(page, "friendChats", "one");
    await friend(page, "friendChats", "two");
    await expect(page.getByTestId("online-chat-unread")).toHaveText("2");
    await toggle.click();
    await expect(page.getByTestId("online-chat-unread")).toHaveCount(0);
    await expect(lines(page)).toHaveText(["Friendone", "Friendtwo"]);
    // Left mid-game: the game goes on, and the way back says your friend wrote.
    await play(page, "e2", "e4");
    await page.getByTestId("play-panel").getByRole("button", { name: "Leave" }).click();
    await page.getByTestId("online-leave-confirm-button").click();
    await friend(page, "friendChats", "where did you go?");
    await expect(page.getByTestId("online-return-unread")).toHaveText("Your friend sent a chat message.");
    await page.getByRole("button", { name: "Return to your online game" }).click();
    await expect(lines(page)).toHaveText(["Friendone", "Friendtwo", "Friendwhere did you go?"]);
    await expect(page.getByTestId("online-chat-unread")).toHaveCount(0);
  });

  test("a message sent while the connection is down waits, then goes once; the conversation goes on in the rematch", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await openChat(page);
    await friend(page, "drop");
    await expect(line(page)).toHaveText("Reconnecting…");
    await input(page).fill("are you there?");
    await input(page).press("Enter");
    await expect(lines(page).first()).toHaveAttribute("data-state", "sending");
    await expect(lines(page).first()).toContainText("sending…");
    await friend(page, "reconnect");
    await expect(lines(page).first()).toHaveAttribute("data-state", "delivered");
    await expect(lines(page)).toHaveCount(1);
    await friend(page, "friendChats", "yes!");
    await friend(page, "friendResigns");
    await expect(page.getByTestId("game-over")).toContainText("You won!");
    await page.getByTestId("game-over").getByRole("button", { name: "Rematch" }).click();
    await friend(page, "friendAnswersRematch", true);
    await expect(page.getByTestId("game-over")).toHaveCount(0);
    await friend(page, "friendChats", "again, with Black");
    await expect(lines(page)).toHaveText(["Youare you there?", "Friendyes!", "Friendagain, with Black"]);
  });
});

test.describe("the board check (protocol 2: every move and sync carries the board)", () => {
  const stop = (page: Page) => page.getByTestId("online-mismatch");

  test("a friend's move claiming another board stops the game: said plainly, diagnostics at hand, no rematch", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendMove", "e7e5");
    await expect.poll(() => moves(page)).toEqual(["e4", "e5"]);
    await expect(stop(page)).toHaveCount(0);
    await play(page, "g1", "f3");
    await friend(page, "friendWrongBoard");
    await friend(page, "friendMove", "b8c6");
    await expect(stop(page)).toContainText("Your boards don't match: the game stops.");
    await expect(stop(page)).toContainText("This app found a different position after 4 moves.");
    await expect(stop(page).getByRole("button", { name: /Copy diagnostics/ })).toBeVisible();
    await expect(page.getByTestId("game-over")).toContainText("Your boards don't match: the game stops.");
    await expect(page.getByTestId("online-card-rematch")).toHaveCount(0);
    // The friend's app is told, once.
    expect((await sent(page)).filter((m) => m.type === "boardMismatch")).toEqual([
      { type: "boardMismatch", ply: 4, on: "move" },
    ]);
    // Every move this app sent carried its board.
    for (const m of (await sent(page)).filter((x) => x.type === "move")) {
      expect(m.type === "move" && /^[0-9a-f]{16}$/.test(m.board)).toBe(true);
    }
  });

  test("a sync stating another board stops it too; the friend's app finding it stops it here", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendSyncs", 1);
    await page.waitForTimeout(100);
    await expect(stop(page)).toHaveCount(0);
    await friend(page, "friendSyncs", 1, "0000000000000000");
    await expect(stop(page)).toContainText(
      "This app found a different position when the two apps compared the whole board after 1 move.",
    );
  });

  test("the friend's app found the boards differ: the game stops here as well", async ({ page }) => {
    await openApp(page);
    await createAndStart(page);
    await play(page, "e2", "e4");
    await friend(page, "friendFindsMismatch", "move");
    await expect(stop(page)).toContainText("Your friend's app found a different position after 1 move.");
    expect((await sent(page)).some((m) => m.type === "boardMismatch")).toBe(false);
  });
});

test.describe("layout", () => {
  for (const [width, height, fontScale] of [
    [900, 600, 1],
    [1280, 800, 1.3],
  ] as const) {
    test(`nothing overflows at ${width}×${height}, text ×${fontScale}: the dialog and the game`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page);
      const dialog = await openOnline(page);
      expect(await overflowIn(dialog), "Create").toEqual([]);
      await expect(dialog.getByRole("button", { name: "Create game" })).toBeInViewport({ ratio: 1 });
      await dialog.getByRole("button", { name: "Create game" }).click();
      await expect(dialog.getByTestId("online-code-text")).toBeVisible();
      await friend(page, "wrongCodeTried");
      await expect(dialog.getByTestId("online-new-code")).toBeVisible();
      expect(await overflowIn(dialog), "the code").toEqual([]);
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeInViewport({ ratio: 1 });
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await openOnline(page);
      await dialog.getByText("Join a game", { exact: true }).click();
      await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HB");
      expect(await overflowIn(dialog), "Join with a typing mistake").toEqual([]);
      await dialog.getByRole("textbox", { name: "Game code" }).fill("03RJ-0XDW-T5HA");
      await dialog.getByRole("button", { name: "Find the game" }).click();
      await expect(dialog.getByTestId("online-invitation")).toBeVisible();
      expect(await overflowIn(dialog), "the invitation").toEqual([]);
      await dialog.getByRole("button", { name: "Join" }).click();

      await friend(page, "friendMove", "e2e4");
      await friend(page, "friendOffersDraw");
      await friend(page, "latency", 1_234);
      await expect(page.getByTestId("online-draw-offer")).toBeVisible();
      await expect(line(page)).toHaveText("Slow connection · 1234 ms");
      expect(await overflowIn(page.getByTestId("play-panel")), "the panel").toEqual([]);
      for (const side of ["above", "below"] as const) {
        expect(await overflowIn(page.getByTestId(`board-${side}`)), `the clock ${side}`).toEqual([]);
      }
      await friend(page, "friendResigns");
      await expect(page.getByTestId("game-over")).toBeVisible();
      expect(await overflowIn(page.getByTestId("game-over")), "the game-over card").toEqual([]);
      await expect(page.getByTestId("game-over").getByRole("button", { name: "Leave" })).toBeInViewport({
        ratio: 1,
      });
    });
  }
});

test.describe("chat layout", () => {
  // The sizes the rest of online play is checked at (the layout tests above).
  for (const [width, height, fontScale] of [
    [900, 600, 1],
    [1280, 800, 1.3],
  ] as const) {
    test(`the chat fits at ${width}×${height}, text ×${fontScale}: long words, Hindi, emoji, folded, invited, Talk below`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((scale) => {
        document.addEventListener("DOMContentLoaded", () => {
          document.documentElement.style.fontSize = `${16 * scale}px`;
        });
      }, fontScale);
      await openApp(page);
      await createAndStart(page);
      const panel = page.getByTestId("play-panel");
      // Idle: Chat and Talk each a header with its one button; nothing overflows.
      await expect(page.getByTestId("online-chat-invite")).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId("online-call-talk")).toBeInViewport({ ratio: 1 });
      expect(await overflowIn(panel), "idle").toEqual([]);
      // The friend's invitation and ours waiting fit too.
      await friend(page, "friendInvitesChat");
      await expect(page.getByTestId("online-chat-accept")).toBeInViewport({ ratio: 1 });
      expect(await overflowIn(panel), "invited").toEqual([]);
      await page.getByTestId("online-chat-accept").click();
      await play(page, "e2", "e4");
      await friend(page, "friendMove", "e7e5");
      await friend(page, "friendOffersDraw");
      const said = [
        "W".repeat(100),
        "क".repeat(66),
        "👋".repeat(50),
        "<b>still words</b> and a rather long sentence that has to wrap onto the next line of the chat",
        "שלום, a right-to-left word in the middle",
      ];
      for (const text of said) await friend(page, "friendChats", text);
      await page.getByTestId("online-chat-input").fill("a short reply");
      await expect(page.getByTestId("online-chat-message")).toHaveCount(said.length);
      expect(await overflowIn(panel), "the panel with the chat").toEqual([]);
      // A full box scrolls inside itself; its counter and Send stay in view.
      await page.getByTestId("online-chat-input").fill("a".repeat(100));
      await expect(page.getByTestId("online-chat-counter")).toHaveText("0");
      await expect(page.getByTestId("online-chat-counter")).toBeInViewport({ ratio: 1 });
      await page.getByTestId("online-chat-input").fill("a short reply");
      for (const id of [
        "online-chat-input",
        "online-chat-send",
        "online-chat-end",
        "online-call-talk",
        "online-leave",
      ]) {
        await expect(page.getByTestId(id), id).toBeInViewport({ ratio: 1 });
      }
      // Talk is below Chat on screen too, and above the game's buttons.
      const chatBox = await page.getByTestId("online-chat").boundingBox();
      const talkBox = await page.getByTestId("online-call").boundingBox();
      const leaveBox = await page.getByTestId("online-leave").boundingBox();
      expect(talkBox?.y ?? 0).toBeGreaterThanOrEqual((chatBox?.y ?? 0) + (chatBox?.height ?? 0) - 1);
      expect(leaveBox?.y ?? 0).toBeGreaterThanOrEqual((talkBox?.y ?? 0) + (talkBox?.height ?? 0) - 1);
      // The move list keeps room of its own above the chat.
      const list = await page.getByRole("list", { name: "Moves" }).boundingBox();
      expect(list?.height ?? 0).toBeGreaterThan(30);
      // The newest message is in view in the chat's own scroll.
      await expect(page.getByTestId("online-chat-message").last()).toBeInViewport();
      // Rectangles, not pills: the unread count has small corners.
      await page.getByTestId("online-chat-toggle").click();
      await friend(page, "friendChats", "one more");
      const badge = page.getByTestId("online-chat-unread");
      await expect(badge).toHaveText("1");
      const radius = await badge.evaluate((e) => Number.parseFloat(getComputedStyle(e).borderTopLeftRadius));
      const box = await badge.boundingBox();
      expect(radius).toBeLessThan((box?.height ?? 0) / 3);
      expect(await overflowIn(panel), "folded").toEqual([]);
    });
  }

  test("idle at 1280×800 the panel has no scroll bar", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openApp(page);
    await createAndStart(page);
    await expect(page.getByTestId("online-call-talk")).toBeVisible();
    const scrolls = await page.getByTestId("play-panel").evaluate((panel) =>
      [panel, ...panel.querySelectorAll<HTMLElement>("*")]
        .filter((el) => {
          const style = getComputedStyle(el);
          return /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 1;
        })
        .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]}`),
    );
    expect(scrolls).toEqual([]);
  });
});

test.describe("the friend's name (0.8.4)", () => {
  test("once the friend's app sends a name it replaces Friend: by the board, on the turn and in chat", async ({
    page,
  }) => {
    await openApp(page);
    await createAndStart(page);
    const theirClock = page.getByTestId("clock-black");
    await expect(theirClock).toContainText("Friend");
    await play(page, "e2", "e4");
    await expect(status(page)).toContainText("Your friend's move");
    await friend(page, "friendNamed", "Asha");
    await expect(theirClock).toContainText("Asha");
    await expect(page.getByRole("timer", { name: "Asha's clock" })).toBeVisible();
    await expect(status(page)).toContainText("Asha's move");
    await friend(page, "chatOpens");
    await friend(page, "friendChats", "hello");
    const said = page.locator('[data-testid="online-chat-message"][data-from="friend"]');
    await expect(said).toHaveText("Ashahello");
    // Taken back: Friend again.
    await friend(page, "friendNamed", null);
    await expect(theirClock).toContainText("Friend");
    await expect(status(page)).toContainText("Your friend's move");
  });
});
