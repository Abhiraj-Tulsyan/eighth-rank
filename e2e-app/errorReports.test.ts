/**
 * Error reports in the real app (docs/error-reports.md): the built app, its
 * real webview and its Rust side. Errors are caused on purpose
 * (EIGHTH_RANK_TEST_ERRORS) and reports go to a local stand-in for the relay
 * (EIGHTH_RANK_ERROR_REPORTS_URL), which records what arrives.
 *
 * With E2E_APP_LIVE_ERROR_REPORTS=1 and GH_TOKEN set, one more test sends a
 * report to the real relay: it becomes a real issue, which the test closes.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type App, appDataDir, closeApp, freshDataHome, launchApp, restartApp } from "./driver";

type Report = {
  schema: number;
  app: { version: string; os: string };
  error: { kind: string; module: string; message: string; stack: string; fingerprint: string };
  test: boolean;
};

let app: App | undefined;
let relay: Server | undefined;

afterEach(async () => {
  await closeApp(app);
  app = undefined;
  await new Promise<void>((done) => (relay ? relay.close(() => done()) : done()));
  relay = undefined;
});

/** A stand-in relay: records each report and answers like the real one. */
async function startRelay(): Promise<{ url: string; received: Report[] }> {
  const received: Report[] = [];
  relay = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.writeHead(201, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issue: 4242,
          url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/4242",
          repeat: false,
        }),
      );
    });
  });
  await new Promise<void>((done) => relay?.listen(0, "127.0.0.1", () => done()));
  const { port } = relay.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/report`, received };
}

async function openWithTestErrors(relayUrl: string, home = freshDataHome()): Promise<App> {
  const opened = await launchApp(home, true, {
    EIGHTH_RANK_TEST_ERRORS: "1",
    EIGHTH_RANK_ERROR_REPORTS_URL: relayUrl,
  });
  await opened.waitUntil(async () => opened.execute(() => "__eighthRankTestErrors" in window), {
    timeout: 10_000,
    timeoutMsg: "the tests' error hooks did not appear",
  });
  return opened;
}

const dialogText = (a: App) => a.execute(() => document.querySelector('[role="dialog"]')?.textContent ?? "");

/**
 * Clicks a button in the dialog once it has stopped moving: "What will be
 * sent" opens with an animation that moves the buttons below it, and a click
 * sent meanwhile lands where the button was (on a busy machine it missed).
 */
async function clickInDialog(a: App, name: string): Promise<void> {
  const button = await a.$(`//*[@role="dialog"]//button[normalize-space(.)="${name}"]`);
  await button.waitForClickable({ timeout: 10_000 });
  const where = async () => JSON.stringify(await button.getLocation());
  await a.waitUntil(
    async () => {
      const before = await where();
      await new Promise((r) => setTimeout(r, 150));
      return before === (await where());
    },
    { timeout: 10_000, timeoutMsg: `the "${name}" button kept moving` },
  );
  await button.click();
}

/** Waits for `text` in the dialog; on a timeout, says what the dialog showed instead. */
async function dialogSays(a: App, text: string, timeout: number): Promise<void> {
  try {
    await a.waitUntil(async () => (await dialogText(a)).includes(text), { timeout });
  } catch {
    throw new Error(`the dialog never said "${text}"; it said: ${await dialogText(a)}`);
  }
}

describe("error reports in the real app", () => {
  it("an error in the window is offered, and the report sent is exactly the one shown", async () => {
    const stand = await startRelay();
    app = await openWithTestErrors(stand.url);
    const a = app;
    await a.execute(() =>
      (
        window as unknown as { __eighthRankTestErrors: { throwError(m: string): void } }
      ).__eighthRankTestErrors.throwError("a real-app test error"),
    );
    await a.waitUntil(async () => (await dialogText(a)).includes("Something went wrong in Play"), {
      timeout: 10_000,
      timeoutMsg: "no error-report dialog",
    });
    await (await a.$('//*[@role="dialog"]//button[contains(., "What will be sent")]')).click();
    // The panel draws the report on its next frame: wait for its text.
    const reportText = () =>
      a.execute(() => document.querySelector('[data-testid="error-report-json"]')?.textContent ?? "");
    await a.waitUntil(async () => (await reportText()).trim().endsWith("}"), {
      timeout: 10_000,
      timeoutMsg: "the report was not shown",
    });
    const shown = await reportText();
    await clickInDialog(a, "Send report");
    await dialogSays(a, "Your report became issue #4242.", 15_000);

    expect(stand.received).toHaveLength(1);
    const sent = stand.received[0] as Report;
    expect(sent).toEqual(JSON.parse(shown)); // exactly what was shown
    expect(sent.schema).toBe(1);
    expect(sent.test).toBe(true);
    expect(sent.error.kind).toBe("js");
    expect(sent.error.module).toBe("play");
    expect(sent.error.message).toContain("a real-app test error");
    expect(sent.error.fingerprint).toMatch(/^[0-9a-f]{16}$/);
    // Nothing of this computer's folders, only the app's own files. Searched in
    // every value as sent, not only in the JSON: JSON doubles each "\" of a Windows path.
    const home = process.env.HOME ?? process.env.USERPROFILE ?? "/nowhere";
    const values = (v: unknown): string[] =>
      typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(values) : [];
    for (const text of [JSON.stringify(sent), values(sent).join("\n")]) {
      expect(text).not.toContain(home);
      expect(text).not.toContain(appDataDir());
    }
  });

  it("a Rust panic is kept: offered at once, and gone for good after Don't send", async () => {
    const stand = await startRelay();
    app = await openWithTestErrors(stand.url);
    const a = app;
    await a.execute(() =>
      (
        window as unknown as { __eighthRankTestErrors: { panic(): Promise<void> } }
      ).__eighthRankTestErrors.panic(),
    );
    await a.waitUntil(async () => (await dialogText(a)).includes("Part of 8th Rank stopped unexpectedly."), {
      timeout: 15_000,
      timeoutMsg: "the panic was not offered",
    });
    expect(await dialogText(a)).toContain("Something went wrong in Commands");
    await clickInDialog(a, "Don't send");
    expect(stand.received).toEqual([]);

    // Declined: not offered again at the next start.
    app = await restartApp(a);
    await new Promise((r) => setTimeout(r, 2_000));
    expect(await dialogText(app)).toBe("");
  });

  it.skipIf(!process.env.E2E_APP_LIVE_ERROR_REPORTS || !process.env.GH_TOKEN)(
    "live: a report sent from the real app becomes a real issue, which the test closes",
    async () => {
      // The relay built into the app (EIGHTH_RANK_ERROR_REPORTS_URL left empty).
      app = await openWithTestErrors("");
      const a = app;
      const marker = `live real-app test ${Date.now()}`;
      await a.execute(
        (m) =>
          (
            window as unknown as { __eighthRankTestErrors: { throwError(m: string): void } }
          ).__eighthRankTestErrors.throwError(m),
        marker,
      );
      await a.waitUntil(async () => (await dialogText(a)).includes("Something went wrong"), {
        timeout: 10_000,
      });
      await clickInDialog(a, "Send report");
      await a.waitUntil(async () => /issue #\d+/.test(await dialogText(a)), {
        timeout: 30_000,
        timeoutMsg: "the real relay did not answer",
      });
      const issue = Number((await dialogText(a)).match(/issue #(\d+)/)?.[1]);
      const api = `https://api.github.com/repos/Abhiraj-Tulsyan/eighth-rank/issues/${issue}`;
      const headers = {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${process.env.GH_TOKEN}`,
        "User-Agent": "eighth-rank-live-test",
      };
      const found = await (await fetch(api, { headers })).json();
      expect(found.title).toContain(marker);
      expect(found.labels.map((l: { name: string }) => l.name).sort()).toEqual(["error report", "test"]);
      const closed = await fetch(api, {
        method: "PATCH",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ state: "closed", state_reason: "completed" }),
      });
      expect((await closed.json()).state).toBe("closed");
    },
  );
});
