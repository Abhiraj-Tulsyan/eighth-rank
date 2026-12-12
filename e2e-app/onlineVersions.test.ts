/**
 * Protocol 2 (the board check) against 0.6.0's protocol 1, with real apps: an
 * app built from v0.6.0 (ONLINE_APP_060: its online-test build, e.g.
 * `git worktree add <dir> v0.6.0`, then `pnpm online:build` there) and this
 * one, through the local relay. The relay serves protocol 2 only, so whatever
 * 0.6.0 tries must end in its "update" message, not a puzzling error.
 * Skipped without ONLINE_APP_060 (CI has no 0.6.0 build).
 */
import { afterEach, describe, expect, it } from "vitest";
import type { App } from "./driver";
import {
  chooseSegment,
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

describe.runIf(ONLINE && OLD)("0.6.0 (protocol 1) against a relay of protocol 2 only", () => {
  it("0.6.0 pressing Create is told to update; this app goes on as ever", async () => {
    online = await startOnline({ binaryA: OLD });
    const old = online.A.app;
    await openOnline(old);
    await chooseSegment(old, "Create or join", "Create a game");
    await clickTestId(old, "online-create");
    await waitForText(old, "online-create-ended", UPDATE, 30_000);
    expect(await exists(old, "online-code-text")).toBe(false);
    const code = await createGame(online.B.app);
    expect(code).toMatch(/^[0-9A-Z]{4}-/);
  }, 180_000);

  it("0.6.0 trying this app's code is told to update, and the code still waits for a friend", async () => {
    online = await startOnline({ binaryA: OLD });
    const { A, B } = online;
    const code = await createGame(B.app);
    await tryCode(A.app, code);
    await waitForTestId(A.app, "online-join-ended", 30_000);
    await waitForText(A.app, "online-join-ended", UPDATE, 30_000);
    expect(await exists(B.app, "online-code-text")).toBe(true);
  }, 180_000);
});
