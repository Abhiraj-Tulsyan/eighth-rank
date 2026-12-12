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
    // The friend's audio not arriving for 10 s is said (Rust decides when).
    await friend(page, "friendHeard", false);
    await expect(page.getByTestId("online-call-not-hearing")).toHaveCount(0);
    await friend(page, "friendNotArriving", true);
    await expect(page.getByTestId("online-call-not-hearing")).toHaveText(
      "Your friend's voice is not arriving.",
    );
    await friend(page, "friendNotArriving", false);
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
      [
        "network",
        "Voice could not connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes on.",
      ],
      ["noAnswer", "No answer."],
      ["noMicrophone", "No microphone found."],
      ["noSpeaker", "No speaker found."],
      ["lost", "Voice was lost. Call again?"],
      ["friendFailed", "Your friend's network blocked the call. The game goes on."],
      ["dropped", "Call ended: your connection to the server dropped."],
      ["tooLong", "Call ended: it reached the longest a call can last."],
    ] as const) {
      await friend(page, "callFails", reason);
      await expect(notice(page)).toContainText(text);
    }
  });

  test("a network that blocks voice: both sides are told why, and the game goes on", async ({ page }) => {
    await startGame(page);
    await page.getByTestId("online-call-talk").click();
    await friend(page, "holdVoice");
    await friend(page, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-connecting")).toBeVisible();
    // Our side: no voice connection in 25 s.
    await friend(page, "callFails", "network");
    await expect(notice(page)).toHaveText(
      "Voice could not connect: this network may block calls (some office, college or hotel Wi-Fi do). The game goes on.",
    );
    await expect(bar(page)).toBeInViewport();
    await expect(page.getByTestId("online-call-talk")).toBeVisible();
    // The friend's side: its network blocked the call.
    await page.getByTestId("online-call-dismiss").click();
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", true);
    await friend(page, "callFails", "friendFailed");
    await expect(notice(page)).toHaveText("Your friend's network blocked the call. The game goes on.");
    // The game is untouched: the board and the clocks are there.
    await expect(page.getByTestId("online-game")).toBeVisible();
  });

  test("lost voice: Reconnecting voice…, back by itself, or Voice was lost and Talk again", async ({
    page,
  }) => {
    await startGame(page);
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    await friend(page, "voiceLost");
    await expect(bar(page)).toHaveAttribute("data-phase", "reconnecting");
    await expect(page.getByTestId("online-call-reconnecting")).toHaveText("Reconnecting voice…");
    // No new Accept; Mute and Hang up stay.
    await expect(page.getByTestId("online-call-accept")).toHaveCount(0);
    await expect(page.getByTestId("online-call-mute")).toBeVisible();
    await expect(page.getByTestId("online-call-hang-up")).toBeVisible();
    await expect(bar(page)).toBeInViewport();
    await friend(page, "voiceBack");
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    // Lost again, for good.
    await friend(page, "voiceLost");
    await expect(page.getByTestId("online-call-reconnecting")).toBeVisible();
    await friend(page, "voiceGone");
    await expect(notice(page)).toHaveText("Voice was lost. Call again?");
    await expect(page.getByTestId("online-call-talk")).toBeVisible();
    expect(await presses(page)).toEqual(["talk"]);
    // Hang up while reconnecting ends it.
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", true);
    await friend(page, "voiceLost");
    await page.getByTestId("online-call-hang-up").click();
    await expect(notice(page)).toHaveText("Call ended.");
  });

  test("Microphone and speaker: a popover with two lists, the default first; a choice is kept and passed on, before and during a call", async ({
    page,
  }) => {
    await startGame(page);
    const button = page.getByTestId("online-call-devices");
    await expect(button).toHaveAttribute("aria-label", "Microphone and speaker");
    await button.hover();
    await expect(page.getByRole("tooltip", { name: "Microphone and speaker" })).toBeVisible();
    await button.click();
    const popover = page.getByTestId("online-call-devices-popover");
    await expect(popover).toBeVisible();
    await expect(popover).toBeInViewport();
    const microphone = page.getByTestId("call-device-microphone");
    await expect(microphone).toHaveValue("Default (Laptop microphone)");
    await expect(page.getByTestId("call-device-speaker")).toHaveValue("Default (Laptop speakers)");
    await microphone.click();
    await expect(page.getByRole("option")).toHaveText([
      "Default (Laptop microphone)",
      "USB headset microphone",
    ]);
    await page.getByRole("option", { name: "USB headset microphone" }).click();
    await expect(microphone).toHaveValue("USB headset microphone");
    const choices = () => page.evaluate(() => window.__eighthRankE2e?.online.deviceChoices() ?? []);
    expect(await choices()).toEqual([["microphone", "mock:usb-headset-mic"]]);
    // Closed and opened again (and after a reload of the list): the choice is kept.
    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    await button.click();
    await expect(microphone).toHaveValue("USB headset microphone");
    // The headset is unplugged: the list says so, the default is used.
    await friend(page, "setDevices", {
      microphones: [{ id: "mock:laptop-mic", name: "Laptop microphone" }],
      speakers: [{ id: "mock:laptop-speakers", name: "Laptop speakers" }],
      defaultMicrophone: { id: "mock:laptop-mic", name: "Laptop microphone" },
      defaultSpeaker: { id: "mock:laptop-speakers", name: "Laptop speakers" },
    });
    await expect(page.getByTestId("call-device-microphone-missing")).toHaveText(
      "Your saved microphone is not connected: using the default one.",
    );
    await expect(microphone).toHaveValue("Your saved microphone (not connected)");
    await page.keyboard.press("Escape");
    // During a call: the button is in the call bar too; a switch is passed on at once.
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    await bar(page).getByTestId("online-call-devices").click();
    await page.getByTestId("call-device-speaker").click();
    await page.getByRole("option", { name: "Default (Laptop speakers)" }).click();
    expect(await choices()).toEqual([["microphone", "mock:usb-headset-mic"]]);
    await page.getByTestId("call-device-microphone").click();
    await page.getByRole("option", { name: "Default (Laptop microphone)" }).click();
    expect(await choices()).toEqual([
      ["microphone", "mock:usb-headset-mic"],
      ["microphone", null],
    ]);
    await page.keyboard.press("Escape");
    // Rust used the default speaker after the chosen one stopped working.
    await friend(page, "deviceNotice", "speaker", "lost");
    await expect(page.getByTestId("call-device-notice")).toHaveText(
      "Your speaker stopped working: using the default one.",
    );
    await expect(bar(page)).toBeInViewport();
    await page.getByTestId("call-device-notice").getByRole("button", { name: "Close this message" }).click();
    await expect(page.getByTestId("call-device-notice")).toHaveCount(0);
    await expect(page.getByTestId("online-call-on")).toBeVisible();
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
