// Voice calls in an online game (docs/voice-channel-plan.md): Talk, the friend's request with
// Accept and Decline, the in-call bar (who speaks, Mute, Hang up) and every message, with Rust's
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

test.describe("voice calls", () => {
  test("Talk calls the friend; in the call, who speaks, Mute and Hang up", async ({ page }) => {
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
    // The call bar fits the panel.
    await expect(bar(page)).toBeInViewport();
    await page.getByTestId("online-call-hang-up").click();
    await expect(notice(page)).toContainText("Call ended.");
    expect(await presses(page)).toEqual(["talk", "mute", "unmute", "hangUp"]);
    // Close the message; Talk is back.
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
