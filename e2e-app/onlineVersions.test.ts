/**
 * Protocol 2 (the board check) against 0.6.0's protocol 1, with real apps: an
 * app built from v0.6.0 (ONLINE_APP_060: its online-test build, e.g.
 * `git worktree add <dir> v0.6.0`, then `pnpm online:build` there) and this
 * one, through the local relay. What 0.6.0 shows when the relay no longer
 * serves its protocol must be its "update" message, not a puzzling error; a
 * code of the other protocol is refused with words that say whose app is old.
 * Skipped without ONLINE_APP_060 (CI has no 0.6.0 build).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "./driver";
import {
  chooseSegment,
  clickStill,
  clickTestId,
  createGame,
  exists,
  type Online,
  openOnline,
  startOnline,
  waitForTestId,
  waitForText,
} from "./online";

/** Opens Join a game, types a code and presses Find (no invitation expected). */
async function tryCode(app: App, code: string): Promise<void> {
  await openOnline(app);
  await chooseSegment(app, "Create or join", "Join a game");
  const input = await app.$('[data-testid="online-code-input"]');
  await input.waitForDisplayed({ timeout: 10_000 });
  await input.setValue(code);
  await clickTestId(app, "online-find");
}

const ONLINE = process.env.E2E_APP_ONLINE === "1";
const OLD = process.env.ONLINE_APP_060;
const UPDATE = "Update to play online: both of you need the newest version of 8th Rank.";

let online: Online | undefined;

afterEach(async () => {
  const running = online;
  online = undefined;
  await running?.stop();
}, 120_000);

describe.runIf(ONLINE && OLD)("0.6.0 (protocol 1) and this app (protocol 2)", () => {
  it("after PROTOCOL_1_UNTIL, 0.6.0 pressing Create is told to update", async () => {
    online = await startOnline({ binaryA: OLD, protocol1Until: "2020-01-01T00:00:00Z" });
    const old = online.A.app;
    await openOnline(old);
    await chooseSegment(old, "Create or join", "Create a game");
    await clickTestId(old, "online-create");
    await waitForText(old, "online-create-ended", UPDATE, 30_000);
    expect(await exists(old, "online-code-text")).toBe(false);
    // This app goes on as ever.
    const code = await createGame(online.B.app);
    expect(code).toMatch(/^[0-9A-Z]{4}-/);
  }, 180_000);

  it("before it, a 0.6.0 code refuses this app (the friend must update), and this app's code refuses 0.6.0", async () => {
    online = await startOnline({ binaryA: OLD });
    const { A, B } = online;
    // 0.6.0 makes a code; this app tries it.
    const oldCode = await createGame(A.app);
    await tryCode(B.app, oldCode);
    await waitForText(
      B.app,
      "online-join-ended",
      "This code was made by an older 8th Rank. Ask your friend to update, then make a new code.",
      30_000,
    );
    // 0.6.0's code still waits for a friend of its own version.
    expect(await exists(A.app, "online-code-text")).toBe(true);
    // This app closes the dialog (its × button), then makes a code of its own.
    await clickStill(B.app, ".mantine-Modal-close", "the dialog's close button");
    // This app makes a code; 0.6.0 tries it: the update message.
    const code = await createGame(B.app);
    // 0.6.0 gives up its own code (Cancel closes its dialog), then tries this one.
    await clickStill(A.app, '//button[normalize-space(.)="Cancel"]', "0.6.0's Cancel");
    await tryCode(A.app, code);
    await waitForTestId(A.app, "online-join-ended", 30_000);
    await waitForText(A.app, "online-join-ended", UPDATE, 30_000);
  }, 240_000);
});
