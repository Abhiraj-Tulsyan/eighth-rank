// Voice calls in an online game (docs/voice-channel-plan.md): the Talk section below the chat,
// Invite to talk, the friend's request with Accept and Decline, the in-call row (who speaks,
// Voice off, Hang up: the same layout paused or not) and every message, with Rust's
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

/** Where the in-call row and its buttons (Voice off, Hang up) are, rounded to the pixel. */
async function rowLayout(page: Page) {
  const box = async (id: string) => {
    const b = await page.getByTestId(id).boundingBox();
    return b && { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) };
  };
  return {
    row: await box("online-call-row"),
    voice: await box("online-call-voice"),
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
    test(`Voice off and Voice on keep the in-call row as it was at ${width}×${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await startGame(page);
      // Before a call: Invite to talk fits (the microphone and speaker are chosen in Settings now).
      await expect(page.getByTestId("online-call-talk")).toBeInViewport({ ratio: 1 });
      await inCall(page);
      const before = await rowLayout(page);
      expect(before.row && before.voice && before.hangUp).toBeTruthy();
      // One row: Voice off and Hang up side by side, level with each other.
      expect(before.voice?.y).toBe(before.hangUp?.y);
      expect(before.hangUp?.x ?? 0).toBeGreaterThan((before.voice?.x ?? 0) + (before.voice?.w ?? 0) - 1);
      expect(before.row?.h ?? 0).toBeLessThan(2 * (before.voice?.h ?? 0));
      await page.getByTestId("online-call-voice").click();
      await expect(page.getByTestId("online-call-voice")).toHaveText("Voice on");
      expect(await rowLayout(page), "paused").toEqual(before);
      await friend(page, "friendPauses", true);
      await expect(page.getByTestId("online-call-paused")).toHaveText(
        "You paused this call. Your friend paused it too.",
      );
      expect(await rowLayout(page), "both paused").toEqual(before);
      await page.getByTestId("online-call-voice").click();
      await expect(page.getByTestId("online-call-voice")).toHaveText("Voice off");
      expect(await rowLayout(page), "on again").toEqual(before);
      // The row fits the panel.
      await expect(page.getByTestId("online-call-hang-up")).toBeInViewport({ ratio: 1 });
    });
  }

  test("Invite to talk calls the friend; in the call, who speaks, Voice off and Hang up", async ({
    page,
  }) => {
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
    // Voice off, then the friend pauses too.
    await page.getByTestId("online-call-voice").click();
    await expect(page.getByTestId("online-call-voice")).toHaveText("Voice on");
    await expect(page.getByTestId("online-call-paused")).toHaveText("You paused this call.");
    await friend(page, "friendPauses", true);
    await expect(page.getByTestId("online-call-paused")).toHaveText(
      "You paused this call. Your friend paused it too.",
    );
    await page.getByTestId("online-call-voice").click();
    await expect(page.getByTestId("online-call-voice")).toHaveText("Voice off");
    // The Talk section fits the panel.
    await expect(bar(page)).toBeInViewport();
    await page.getByTestId("online-call-hang-up").click();
    await expect(notice(page)).toContainText("Call ended.");
    expect(await presses(page)).toEqual(["talk", "voiceOff", "voiceOn", "hangUp"]);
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
    await page.getByTestId("online-call-voice").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("online-call-voice")).toHaveText("Voice on");
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("online-call-hang-up")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(notice(page)).toContainText("Call ended.");
    expect(await presses(page)).toEqual(["decline", "accept", "voiceOff", "hangUp"]);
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
    await expect(notice(page)).toContainText("Voice hours are finished for this month.");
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
    // No new Accept; Voice off and Hang up stay.
    await expect(page.getByTestId("online-call-accept")).toHaveCount(0);
    await expect(page.getByTestId("online-call-voice")).toBeVisible();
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

  test("Microphone and speaker: two lists in Settings, Voice, the default first; a choice is kept and passed on, before and during a call", async ({
    page,
  }) => {
    await startGame(page);
    // Chosen in Settings, Voice only (the call row has no button for them any more).
    const voiceSettings = async () => {
      await page.getByRole("link", { name: "Settings" }).click();
      await page.getByRole("tab", { name: "Voice" }).click();
      await expect(page.getByTestId("call-devices")).toBeVisible();
    };
    const backToTheGame = () => page.getByRole("link", { name: /^Online/ }).click();
    await voiceSettings();
    const panel = page.getByTestId("call-devices");
    await expect(panel).toBeInViewport();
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
    // Away and back (and after a reload of the list): the choice is kept.
    await backToTheGame();
    await voiceSettings();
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
    // During a call: a switch in Settings is passed on at once, and the call goes on.
    await backToTheGame();
    await page.getByTestId("online-call-talk").click();
    await friend(page, "friendAnswersCall", true);
    await expect(page.getByTestId("online-call-on")).toBeVisible();
    await voiceSettings();
    await page.getByTestId("call-device-speaker").click();
    await page.getByRole("option", { name: "Default (Laptop speakers)" }).click();
    expect(await choices()).toEqual([["microphone", "mock:usb-headset-mic"]]);
    await page.getByTestId("call-device-microphone").click();
    await page.getByRole("option", { name: "Default (Laptop microphone)" }).click();
    expect(await choices()).toEqual([
      ["microphone", "mock:usb-headset-mic"],
      ["microphone", null],
    ]);
    await backToTheGame();
    await expect(page.getByTestId("online-call-on")).toBeVisible();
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

  test("the month's voice hours used up: the note and Support 8th Rank fit the panel; the button opens the support page", async ({
    page,
  }) => {
    await startGame(page);
    await friend(page, "refuseNextCall", "notThisMonth");
    await page.getByTestId("online-call-talk").click();
    await expect(notice(page)).toContainText("Your donation helps us raise the limit for everyone.");
    const support = page.getByTestId("online-call-support");
    await expect(support).toHaveText("Support 8th Rank");
    await expect(support).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId("online-call-dismiss")).toBeInViewport({ ratio: 1 });
    await support.click();
    const opened = () =>
      page.evaluate(() =>
        (window as unknown as { __eighthRankE2e: { openedUrls(): string[] } }).__eighthRankE2e.openedUrls(),
      );
    await expect.poll(opened).toEqual(["https://buymeacoffee.com/abhiraj_tulsyan"]);
  });

  for (const [width, height] of [
    [1440, 900],
    [1100, 700],
  ] as const) {
    test(`the call row shows You and Friend in full at ${width}×${height} (no device button takes the room)`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await startGame(page);
      await inCall(page);
      await expect(page.getByTestId("online-call-level-friend")).toHaveText("Friend");
      const cut = await page
        .getByTestId("online-call-row")
        .evaluate((row) =>
          [row, ...row.querySelectorAll("*")]
            .filter((el) => el instanceof HTMLElement && el.scrollWidth > el.clientWidth + 1)
            .map((el) => (el as HTMLElement).dataset.testid ?? el.tagName),
        );
      expect(cut, "nothing in the row is cut off").toEqual([]);
      await expect(page.getByTestId("online-call-hang-up")).toBeInViewport({ ratio: 1 });
    });
  }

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
