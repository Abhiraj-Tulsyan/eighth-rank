// Voice calls in an online game (docs/voice-channel-plan.md): the Talk section below the chat,
// Invite to talk, the friend's request with Accept and Decline, the in-call row (who speaks,
// Mute, Hang up: the same layout muted or not) and every message, with Rust's
// call machine stood in for by the mock (src/test/e2e/onlineMock.ts). The friend is played
// through window.__eighthRankE2e.online. No sound is made or recorded here: the audio itself is
// tested in Rust (crates/talk) and in the real-app tests.
import { expect, type Page } from "@playwright/test";
import { test } from "./fixtures";
import { openApp } from "./helpers";

type Hooks = NonNullable<Window["__eighthRankE2e"]>["online"];

async function friend<K extends keyof Hooks>(page: Page, name: K, ...args: Parameters<Hooks[K]>) {
  await page.evaluate(
    ([n, a]) => {
      const hooks = window.__eighthRankE2e?.online as unknown as Record<string, (...x: unknown[]) => unknown>;
      hooks[n as string]?.(...(a as unknown[]));
    },
    [name, args] as const,
  );
}

const presses = (page: Page) => page.evaluate(() => window.__eighthRankE2e?.online.callPresses() ?? []);
const bar = (page: Page) => page.getByTestId("online-call");
const notice = (page: Page) => page.getByTestId("online-call-notice");

/** Creates a game and has the friend join: the game opens, calls possible. */
async function startGame(page: Page) {
  await openApp(page);
  await page.getByRole("button", { name: /^Play a friend online/ }).click();
  const dialog = page.getByRole("dialog", { name: /^Play a friend online/ });
  await expect(dialog.getByText("Create a game", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Create game" }).click();
  await expect(dialog.getByTestId("online-code-text")).toBeVisible();
  await friend(page, "friendJoins");
  await expect(page.getByTestId("online-game")).toBeVisible();
  await expect(page.getByTestId("online-call-talk")).toBeVisible();
}

/** Where the in-call row and its buttons are, rounded to the pixel. */
async function rowLayout(page: Page) {
  const box = async (id: string) => {
    const b = await page.getByTestId(id).boundingBox();
    return b && { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  };
  return {
    row: await box("online-call-row"),
    mute: await box("online-call-mute"),
    hangUp: await box("online-call-hang-up"),
  };
}

/** In a call (we called, the friend accepted). */
async function inCall(page: Page) {
  await page.getByTestId("online-call-talk").click();
  await friend(page, "friendAnswersCall", true);
  await expect(page.getByTestId("online-call-on")).toBeVisible();
}

test.describe("voice calls", () => {
  test("Talk is its own section directly below Chat, with Invite to talk", async ({ page }) => {
    await startGame(page);
    const talk = bar(page);
    await expect(talk).toHaveAttribute("aria-label", "Talk");
    await expect(page.getByTestId("online-call-talk")).toHaveText("Invite to talk");
    // In the document: Chat, then Talk, then the game's buttons; on screen the same, top to bottom.
    const next = await page
      .getByTestId("online-chat")
      .evaluate((chat) => (chat.nextElementSibling as HTMLElement | null)?.dataset.testid ?? null);
    expect(next).toBe("online-call");
    await expect(page.getByTestId("game-status").getByTestId("online-call")).toHaveCount(0);
    const chat = await page.getByTestId("online-chat").boundingBox();
    const box = await talk.boundingBox();
    const draw = await page.getByTestId("online-offer-draw").boundingBox();
    expect(box?.y ?? 0).toBeGreaterThanOrEqual((chat?.y ?? 0) + (chat?.height ?? 0) - 1);
    expect(draw?.y ?? 0).toBeGreaterThanOrEqual((box?.y ?? 0) + (box?.height ?? 0) - 1);
    // Chat and Talk can both be open at once: neither takes the other away.
    await page.getByTestId("online-chat-invite").click();
    await friend(page, "friendAnswersChat", true);
    await inCall(page);
    await expect(page.getByTestId("online-chat-input")).toBeVisible();
    await page.getByTestId("online-chat-end").click();
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    await page.getByTestId("online-call-hang-up").click();
    await expect(page.getByTestId("online-chat-invite")).toBeVisible();
  });

  for (const [width, height] of [
    [1280, 800],
    [900, 600],
  ] as const) {
    test(`Mute and Unmute keep the in-call row as it was at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await startGame(page);
      await inCall(page);
      const before = await rowLayout(page);
      expect(before.row && before.mute && before.hangUp).toBeTruthy();
      // One row: Mute and Hang up side by side, level with each other.
      expect(before.mute?.y).toBe(before.hangUp?.y);
      expect(before.hangUp?.x ?? 0).toBeGreaterThan((before.mute?.x ?? 0) + (before.mute?.w ?? 0) - 1);
      await page.getByTestId("online-call-mute").click();
      await expect(page.getByTestId("online-call-mute")).toHaveText("Unmute");
      expect(await rowLayout(page), "muted").toEqual(before);
      await friend(page, "friendMutes", true);
      await expect(page.getByRole("img", { name: "Your friend: muted" })).toBeVisible();
      expect(await rowLayout(page), "both muted").toEqual(before);
      await page.getByTestId("online-call-mute").click();
      await expect(page.getByTestId("online-call-mute")).toHaveText("Mute");
      expect(await rowLayout(page), "unmuted").toEqual(before);
      // The row fits the panel.
      await expect(page.getByTestId("online-call-hang-up")).toBeInViewport({ ratio: 1 });
    });
  }

  test("Invite to talk calls the friend; in the call, who speaks, Mute and Hang up", async ({ page }) => {
    await startGame(page);
    await page.getByTestId("online-call-talk").click();
    await expect(page.getByTestId("online-call-calling")).toHaveText("Calling your friend…");
    await friend(page, "holdVoice");
    await friend(page, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-connecting")).toHaveText("Connecting voice…");
    await friend(page, "releaseVoice");
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    // Speaking lights.
    await friend(page, "callLevel", false, 70, true);
    await expect(page.getByRole("img", { name: "Your friend: speaking" })).toBeVisible();
    await expect(page.getByRole("img", { name: "You: quiet" })).toBeVisible();
    await friend(page, "callLevel", true, 40, true);
    await expect(page.getByRole("img", { name: "You: speaking" })).toBeVisible();
    // The friend's audio not arriving is said.
    await friend(page, "friendHeard", false);
    await expect(page.getByTestId("online-call-not-hearing")).toHaveText(
      "Your friend's voice is not arriving yet.",
    );
    await friend(page, "friendHeard", true);
    await expect(page.getByTestId("online-call-not-hearing")).toHaveCount(0);
    // Mute, then the friend mutes.
    await page.getByTestId("online-call-mute").click();
    await expect(page.getByTestId("online-call-mute")).toHaveText("Unmute");
    await expect(page.getByRole("img", { name: "You: muted" })).toBeVisible();
    await friend(page, "friendMutes", true);
    await expect(page.getByRole("img", { name: "Your friend: muted" })).toBeVisible();
    await page.getByTestId("online-call-mute").click();
    await expect(page.getByTestId("online-call-mute")).toHaveText("Mute");
    // The Talk section fits the panel.
    await expect(bar(page)).toBeInViewport();
    await page.getByTestId("online-call-hang-up").click();
    await expect(notice(page)).toContainText("Call ended.");
    expect(await presses(page)).toEqual(["talk", "mute", "unmute", "hangUp"]);
    // Close the message; Invite to talk is back.
    await page.getByTestId("online-call-dismiss").click();
    await expect(notice(page)).toHaveCount(0);
    await expect(page.getByTestId("online-call-talk")).toBeVisible();
  });

  test("the friend wants to talk: Accept or Decline, also with the keyboard", async ({ page }) => {
    await startGame(page);
    await friend(page, "friendCalls");
    const ringing = page.getByTestId("online-call-ringing");
    await expect(ringing).toContainText("Your friend wants to talk.");
    await expect(ringing).toHaveAttribute("role", "alertdialog");
    // Keyboard: focus reaches Accept and Decline; Enter answers.
    await page.getByTestId("online-call-accept").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("online-call-decline")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(ringing).toHaveCount(0);
    await friend(page, "friendCalls");
    await page.getByTestId("online-call-accept").focus();
    await page.keyboard.press("Space");
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    // The bar's buttons are reached with Tab too.
    await page.getByTestId("online-call-mute").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("online-call-mute")).toHaveText("Unmute");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("online-call-hang-up")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(notice(page)).toContainText("Call ended.");
    expect(await presses(page)).toEqual(["decline", "accept", "mute", "hangUp"]);
    // A call missed: the friend gave up.
    await friend(page, "friendCalls");
    await friend(page, "friendHangsUp");
    await expect(notice(page)).toContainText("You missed a call from your friend.");
  });

  test("every reason a call does not happen or ends is said in plain words", async ({ page }) => {
    await startGame(page);
    // Refused when Talk is pressed: nothing rings.
    await friend(page, "refuseNextCall", "notThisMonth");
    await page.getByTestId("online-call-talk").click();
    await expect(notice(page)).toContainText("Voice is not available this month.");
    await friend(page, "refuseNextCall", "notNow");
    await page.getByTestId("online-call-talk").click();
    await expect(notice(page)).toContainText("Voice is not available right now.");
    // The friend declines.
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", false);
    await expect(notice(page)).toContainText("Your friend declined.");
    for (const [reason, text] of [
      ["network", "Voice could not connect from this network."],
      ["noAnswer", "No answer."],
      ["noMicrophone", "No microphone found."],
      ["noSpeaker", "No speaker found."],
      ["lost", "Voice was lost. Call again?"],
      ["friendFailed", "Your friend's voice could not connect."],
      ["dropped", "Call ended: your connection to the server dropped."],
      ["tooLong", "Call ended: it reached the longest a call can last."],
    ] as const) {
      await friend(page, "callFails", reason);
      await expect(notice(page)).toContainText(text);
    }
  });

  test("no Talk with an old friend's app (it says so) or with calls off", async ({ page }) => {
    await startGame(page);
    await friend(page, "callAvailable", "friendTooOld");
    await expect(page.getByTestId("online-call-talk")).toHaveCount(0);
    await expect(page.getByTestId("online-call-too-old")).toHaveText(
      "Your friend's app is too old for calls.",
    );
    await friend(page, "callAvailable", "no");
    await expect(bar(page)).toHaveCount(0);
    // The friend leaves the room: no call.
    await friend(page, "callAvailable", "yes");
    await expect(page.getByTestId("online-call-talk")).toBeVisible();
    await friend(page, "friendLeaves");
    await expect(page.getByTestId("online-call-talk")).toHaveCount(0);
  });
});
