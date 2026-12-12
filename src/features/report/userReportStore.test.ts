import { describe, expect, it } from "vitest";
import {
  reportProblems,
  USER_REPORT_STORES,
  useReportIssueStore,
  useRequestFeatureStore,
} from "./userReportStore";
import {
  setUserReportBackend,
  type UserReportBackend,
  type UserReportKind,
  type UserReportOutcome,
} from "./userReports";

const store = () => useReportIssueStore.getState();
const SENT: UserReportOutcome = {
  kind: "sent",
  issue: 321,
  url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321",
};

/** A fake Rust side: answers each send with the next of `answers`; records what was sent. */
function fake(answers: (UserReportOutcome | Error)[] = [SENT], parts: Partial<UserReportBackend> = {}) {
  const sent: { title: string; description: string; kind?: UserReportKind }[] = [];
  let abouts = 0;
  setUserReportBackend({
    about:
      parts.about ??
      (async () => {
        abouts += 1;
        return { version: "0.6.0", os: "linux", arch: "x86_64" };
      }),
    async send(title, description, kind) {
      sent.push({ title, description, kind });
      const answer = answers.shift() ?? SENT;
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  return { sent, abouts: () => abouts };
}

function write(title: string, description: string) {
  store().setTitle(title);
  store().setDescription(description);
}

describe("what stops a report", () => {
  it("empty texts only once Send was pressed; too long ones at once, counted in characters", () => {
    expect(reportProblems("", "", false)).toEqual({});
    expect(reportProblems(" ", "\n", true)).toEqual({
      title: "Please write a title.",
      description: "Please describe the problem.",
    });
    expect(reportProblems("🙂".repeat(100), "♞".repeat(2000), true)).toEqual({});
    expect(reportProblems("🙂".repeat(101), "♞".repeat(2001), false)).toEqual({
      title: "Please shorten the title to 100 characters.",
      description: "Please shorten the description to 2,000 characters.",
    });
  });
});

describe("what stops a feature request", () => {
  it("is said in Request a feature's own words, at the same limits", () => {
    expect(reportProblems(" ", "\n", true, "feature")).toEqual({
      title: "Please write your idea.",
      description: "Please say what it would help you do.",
    });
    expect(reportProblems("🙂".repeat(100), "♞".repeat(2000), true, "feature")).toEqual({});
    expect(reportProblems("🙂".repeat(101), "♞".repeat(2001), false, "feature")).toEqual({
      title: "Please shorten your idea to 100 characters.",
      description: "Please shorten this to 2,000 characters.",
    });
  });
});

describe("Report an issue", () => {
  it("opening asks Rust once what it adds; a send goes with exactly the words written", async () => {
    const backend = fake();
    store().open();
    await expect.poll(() => store().about).toEqual({ version: "0.6.0", os: "linux", arch: "x86_64" });
    store().close();
    store().open();
    expect(backend.abouts()).toBe(1);

    write("  Clock runs on ", "After the mate.\n");
    await store().send();
    expect(backend.sent).toEqual([
      { title: "  Clock runs on ", description: "After the mate.\n", kind: "issue" },
    ]);
    expect(store().status).toEqual(SENT);
  });

  it("Send with an empty field sends nothing and points the fields out", async () => {
    const backend = fake();
    store().open();
    write("", "something");
    await store().send();
    expect(backend.sent).toEqual([]);
    expect(store().tried).toBe(true);
    expect(store().status).toEqual({ kind: "writing" });
  });

  it.each<[string, UserReportOutcome | Error, unknown]>([
    ["offline", { kind: "offline" }, { kind: "offline" }],
    ["too many now", { kind: "tooMany", limit: "now" }, { kind: "tooMany", limit: "now" }],
    ["too many from you", { kind: "tooMany", limit: "you" }, { kind: "tooMany", limit: "you" }],
    ["too many today", { kind: "tooMany", limit: "today" }, { kind: "tooMany", limit: "today" }],
    [
      "refused",
      { kind: "refused", reason: "title is not valid" },
      { kind: "refused", reason: "title is not valid" },
    ],
    ["unavailable", { kind: "unavailable" }, { kind: "unavailable" }],
    [
      "an error before sending",
      Object.assign(new Error("the title must have 1 to 100 characters"), { kind: "invalidInput" }),
      { kind: "error", message: "the title must have 1 to 100 characters" },
    ],
  ])("not sent (%s): the words stay, and Try again sends them again", async (_, answer, why) => {
    const backend = fake([answer, SENT]);
    store().open();
    write("Clock", "Runs on");
    await store().send();
    expect(store().status).toEqual({ kind: "failed", why });
    expect([store().title, store().description]).toEqual(["Clock", "Runs on"]);

    await store().send();
    expect(store().status).toEqual(SENT);
    expect(backend.sent).toHaveLength(2);
  });

  it("closing keeps the words until they are sent; after sending, the next report starts empty", async () => {
    fake([{ kind: "offline" }]);
    store().open();
    write("Clock", "Runs on");
    await store().send();
    store().close();
    expect(store().opened).toBe(false);
    store().open();
    // The failure is not shown again, the words are.
    expect(store().status).toEqual({ kind: "writing" });
    expect([store().title, store().description]).toEqual(["Clock", "Runs on"]);

    await store().send();
    expect(store().status.kind).toBe("sent");
    await store().send(); // nothing more to send
    store().close();
    store().open();
    expect([store().title, store().description, store().tried]).toEqual(["", "", false]);
  });

  it("while sending it cannot be closed or sent twice", async () => {
    let answer: (outcome: UserReportOutcome) => void = () => undefined;
    const sent: string[] = [];
    setUserReportBackend({
      about: async () => ({ version: "0.6.0", os: "linux", arch: "x86_64" }),
      send: (title) => {
        sent.push(title);
        return new Promise((done) => {
          answer = done;
        });
      },
    });
    store().open();
    write("Clock", "Runs on");
    const sending = store().send();
    expect(store().status).toEqual({ kind: "sending" });
    store().close();
    await store().send();
    expect(store().opened).toBe(true);
    expect(sent).toEqual(["Clock"]);
    answer(SENT);
    await sending;
    expect(store().status).toEqual(SENT);
  });

  it("when Rust cannot say what it adds, the dialog still opens (and says nothing of it)", async () => {
    const warned: unknown[] = [];
    const original = console.warn;
    console.warn = (...args: unknown[]) => void warned.push(args);
    try {
      fake([], { about: () => Promise.reject(new Error("no")) });
      store().open();
      await expect.poll(() => warned.length).toBe(1);
      expect(store().opened).toBe(true);
      expect(store().about).toBeNull();
    } finally {
      console.warn = original;
    }
  });
});

describe("Request a feature", () => {
  const feature = () => useRequestFeatureStore.getState();

  it("is a store of its own: it sends as a feature, with its own words, status and about", async () => {
    const backend = fake([SENT, { ...SENT, issue: 322 }]);
    expect(USER_REPORT_STORES).toEqual({ issue: useReportIssueStore, feature: useRequestFeatureStore });
    expect([store().kind, feature().kind]).toEqual(["issue", "feature"]);

    feature().open();
    await expect.poll(() => feature().about).toEqual({ version: "0.6.0", os: "linux", arch: "x86_64" });
    feature().setTitle("Endgames on the clock");
    feature().setDescription("Practise them.");
    expect(store().opened).toBe(false);
    expect([store().title, store().description]).toEqual(["", ""]);

    await feature().send();
    expect(backend.sent).toEqual([
      { title: "Endgames on the clock", description: "Practise them.", kind: "feature" },
    ]);
    expect(feature().status).toEqual(SENT);
    expect(store().status).toEqual({ kind: "writing" });

    // Report an issue still sends as an issue.
    store().open();
    write("Clock", "Runs on");
    await store().send();
    expect(backend.sent.at(-1)).toEqual({ title: "Clock", description: "Runs on", kind: "issue" });
  });

  it("offline: the idea stays, and Try again sends it again as a feature", async () => {
    const backend = fake([{ kind: "offline" }, SENT]);
    feature().open();
    feature().setTitle("Endgames on the clock");
    feature().setDescription("Practise them.");
    await feature().send();
    expect(feature().status).toEqual({ kind: "failed", why: { kind: "offline" } });
    feature().close();
    feature().open();
    expect([feature().title, feature().description]).toEqual(["Endgames on the clock", "Practise them."]);
    await feature().send();
    expect(feature().status).toEqual(SENT);
    expect(backend.sent.map((s) => s.kind)).toEqual(["feature", "feature"]);
  });

  it("an empty idea is not sent, and its problems are in its own words", async () => {
    const backend = fake();
    feature().open();
    feature().setDescription("Practise them.");
    await feature().send();
    expect(backend.sent).toEqual([]);
    expect(feature().tried).toBe(true);
    expect(reportProblems(feature().title, feature().description, feature().tried, "feature")).toEqual({
      title: "Please write your idea.",
    });
  });
});
