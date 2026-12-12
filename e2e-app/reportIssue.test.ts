/**
 * Report an issue and Request a feature in the real app (docs/error-reports.md,
 * "Report an issue" and "Request a feature"): the built app, its real webview
 * and its Rust side, sending to a local stand-in for the relay
 * (EIGHTH_RANK_ERROR_REPORTS_URL; the app posts to its `/issue`), which records
 * what arrives. EIGHTH_RANK_TEST_ERRORS marks the report as a test, as the
 * live test does.
 */
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { type App, closeApp, freshDataHome, launchApp, waitUntilStill } from "./driver";

let app: App | undefined;
let relay: Server | undefined;

afterEach(async () => {
  await closeApp(app);
  app = undefined;
  await new Promise<void>((done) => (relay ? relay.close(() => done()) : done()));
  relay = undefined;
});

interface Received {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

/** A stand-in relay: records each request and answers `status` with `answer`. */
async function startRelay(
  status = 201,
  answer: unknown = { issue: 4243, url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/4243" },
) {
  const received: Received[] = [];
  relay = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      received.push({
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: JSON.parse(body),
      });
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  await new Promise<void>((done) => relay?.listen(0, "127.0.0.1", () => done()));
  const { port } = relay.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/report`, received };
}

async function openReport(relayUrl: string, item = "Report an issue"): Promise<App> {
  const opened = await launchApp(freshDataHome(), true, {
    EIGHTH_RANK_TEST_ERRORS: "1",
    EIGHTH_RANK_ERROR_REPORTS_URL: relayUrl,
  });
  const button = await opened.$(`//nav[@aria-label="App"]//button[normalize-space(.)="${item}"]`);
  await button.waitForClickable({ timeout: 10_000 });
  await button.click();
  await opened.waitUntil(async () => (await dialogText(opened)).includes("Also sent: 8th Rank"), {
    timeout: 10_000,
    timeoutMsg: `the ${item} dialog did not open`,
  });
  return opened;
}

const dialogText = (a: App) => a.execute(() => document.querySelector('[role="dialog"]')?.textContent ?? "");

/** Writes into the dialog whose test ids start with `prefix` (report-issue or request-feature). */
async function write(a: App, title: string, description: string, prefix = "report-issue"): Promise<void> {
  await (await a.$(`[data-testid="${prefix}-title"]`)).setValue(title);
  // Typed line by line: a line break is the Enter key (WebDriver types "\n" as nothing).
  const box = await a.$(`[data-testid="${prefix}-description"]`);
  const [first = "", ...rest] = description.split("\n");
  await box.setValue(first);
  for (const line of rest) {
    await a.keys("Enter");
    await box.addValue(line);
  }
}

async function clickInDialog(a: App, name: string): Promise<void> {
  const button = await a.$(`//*[@role="dialog"]//button[normalize-space(.)="${name}"]`);
  await button.waitForClickable({ timeout: 10_000 });
  await waitUntilStill(a, button, `the "${name}" button`);
  await button.click();
}

/** Waits for `text` in the dialog; on a timeout, says what the dialog showed instead. */
async function dialogSays(a: App, text: string, timeout = 15_000): Promise<void> {
  try {
    await a.waitUntil(async () => (await dialogText(a)).includes(text), { timeout });
  } catch {
    throw new Error(`the dialog never said "${text}"; it said: ${await dialogText(a)}`);
  }
}

describe("Report an issue in the real app", () => {
  it("what is written reaches the relay's /issue with only the version, system and processor; the issue comes back", async () => {
    const stand = await startRelay();
    app = await openReport(stand.url);
    const a = app;
    const shown = await dialogText(a);
    const about = /Also sent: 8th Rank (\S+) · (Windows|macOS|Linux) · (x86_64|aarch64)/.exec(shown);
    expect(about, shown).not.toBeNull();
    const [, version, system, arch] = about ?? [];

    await write(
      a,
      "The clock keeps running après le mat",
      "I played a friend here.\nThe clock ran on: शतरंज ♞",
    );
    await clickInDialog(a, "Send");
    await dialogSays(a, "Your report is now issue #4243 on GitHub.");

    expect(stand.received).toHaveLength(1);
    const [request] = stand.received;
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/issue");
    expect(request?.body).toEqual({
      schema: 1,
      app: { version, os: { Windows: "windows", macOS: "macos", Linux: "linux" }[system ?? ""], arch },
      title: "The clock keeps running après le mat",
      description: "I played a friend here.\nThe clock ran on: शतरंज ♞",
      test: true,
    });
    // Nothing else about the computer: the only header that says anything is the app's version.
    expect(request?.headers["user-agent"]).toBe(`8th-Rank/${version}`);
    expect(Object.keys(request?.headers ?? {}).sort()).toEqual(
      expect.arrayContaining(["content-length", "content-type", "host", "user-agent"]),
    );
    for (const name of Object.keys(request?.headers ?? {})) {
      expect(["accept", "accept-encoding", "content-length", "content-type", "host", "user-agent"]).toContain(
        name,
      );
    }
  });

  it("Request a feature: the idea reaches the relay's /issue marked as a feature, with nothing more about the computer", async () => {
    const stand = await startRelay(201, {
      issue: 4244,
      url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/4244",
    });
    app = await openReport(stand.url, "Request a feature");
    const a = app;
    const shown = await dialogText(a);
    expect(shown).toContain("Your idea");
    expect(shown).toContain("What would it help you do?");
    const about = /Also sent: 8th Rank (\S+) · (Windows|macOS|Linux) · (x86_64|aarch64)/.exec(shown);
    expect(about, shown).not.toBeNull();
    const [, version, system, arch] = about ?? [];

    await write(
      a,
      "Practise endgames against the clock",
      "I lose won endgames when time runs low.\nशतरंज ♞",
      "request-feature",
    );
    await clickInDialog(a, "Send");
    await dialogSays(a, "Your idea is now issue #4244 on GitHub.");

    expect(stand.received).toHaveLength(1);
    const [request] = stand.received;
    expect(request?.method).toBe("POST");
    expect(request?.path).toBe("/issue");
    expect(request?.body).toEqual({
      schema: 1,
      kind: "feature",
      app: { version, os: { Windows: "windows", macOS: "macos", Linux: "linux" }[system ?? ""], arch },
      title: "Practise endgames against the clock",
      description: "I lose won endgames when time runs low.\nशतरंज ♞",
      test: true,
    });
    expect(request?.headers["user-agent"]).toBe(`8th-Rank/${version}`);
  });

  it("the relay's limit for the day is said in plain words, and what was written stays", async () => {
    const stand = await startRelay(429, { error: "too many reports from you today", limit: "sender" });
    app = await openReport(stand.url);
    const a = app;
    await write(a, "Clock", "Runs on");
    await clickInDialog(a, "Send");
    await dialogSays(a, "You have already sent the most reports allowed in one day.");
    expect(await dialogText(a)).toContain("What you wrote is still here.");
    const value = (selector: string) =>
      a.execute((s) => (document.querySelector(s) as HTMLInputElement | null)?.value ?? "", selector);
    expect(await value('[data-testid="report-issue-title"]')).toBe("Clock");
    expect(await value('[data-testid="report-issue-description"]')).toBe("Runs on");
    expect(stand.received).toHaveLength(1);
  });
});
