import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setLinkOpener } from "@/lib/links";
import { renderWithMantine } from "@/test/render";
import { FEATURE_REQUEST_FORM, newIssueUrl } from "./newIssueUrl";
import { notSentMessage, UserReportDialog } from "./UserReportDialog";
import { useReportIssueStore, useRequestFeatureStore } from "./userReportStore";
import { setUserReportBackend, type UserReportKind, type UserReportOutcome } from "./userReports";

const ABOUT = { version: "0.6.0", os: "windows", arch: "x86_64" };
const SENT: UserReportOutcome = {
  kind: "sent",
  issue: 321,
  url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321",
};

/** Both dialogs, as the app mounts them, with a fake Rust side and browser; one of them opened. */
async function openDialog(answers: UserReportOutcome[] = [SENT], kind: UserReportKind = "issue") {
  const sent: { title: string; description: string; kind: UserReportKind }[] = [];
  const opened: string[] = [];
  setUserReportBackend({
    about: async () => ABOUT,
    async send(title, description, kind) {
      sent.push({ title, description, kind });
      return answers.shift() ?? SENT;
    },
  });
  setLinkOpener(async (url) => void opened.push(url));
  renderWithMantine(
    <>
      <UserReportDialog kind="issue" />
      <UserReportDialog kind="feature" />
    </>,
  );
  (kind === "feature" ? useRequestFeatureStore : useReportIssueStore).getState().open();
  const name = kind === "feature" ? "Request a feature" : "Report an issue";
  const dialog = within(await screen.findByRole("dialog", { name }));
  await dialog.findByTestId(kind === "feature" ? "request-feature-about" : "report-issue-about");
  return { dialog, sent, opened };
}

const title = (d: ReturnType<typeof within>) => d.getByRole("textbox", { name: "Title" });
const description = (d: ReturnType<typeof within>) => d.getByRole("textbox", { name: "Description" });

describe("the Report an issue dialog", () => {
  it("asks for a title and a description, and shows exactly what else is sent and that it is public", async () => {
    const { dialog } = await openDialog();
    expect(title(dialog)).toHaveFocus();
    expect(dialog.getByTestId("report-issue-about")).toHaveTextContent(
      "Also sent: 8th Rank 0.6.0 · Windows · x86_64",
    );
    expect(dialog.getByTestId("report-issue-public")).toHaveTextContent(
      "This becomes a public issue on GitHub. Please don't write personal details.",
    );
    expect(dialog.getByTestId("report-issue-github")).toHaveTextContent(
      "Want to add screenshots? Open it on GitHub instead (needs a GitHub account).",
    );
    // No other field: no name, no e-mail.
    expect(dialog.getAllByRole("textbox")).toHaveLength(2);
    expect(dialog.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(dialog.getByRole("button", { name: "Cancel" })).toBeEnabled();
    expect(dialog.queryByTestId("report-issue-title-count")).toBeNull();
  });

  it("Send with empty fields sends nothing and says what is missing", async () => {
    const { dialog, sent } = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(dialog.getByText("Please write a title.")).toBeInTheDocument();
    expect(dialog.getByText("Please describe the problem.")).toBeInTheDocument();
    await userEvent.type(title(dialog), "Clock");
    expect(dialog.queryByText("Please write a title.")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("counts characters near the limits (an emoji is one) and stops text that is too long", async () => {
    const { dialog, sent } = await openDialog();
    await userEvent.click(title(dialog));
    await userEvent.paste("🙂".repeat(79));
    expect(dialog.queryByTestId("report-issue-title-count")).toBeNull();
    await userEvent.paste("🙂");
    expect(dialog.getByTestId("report-issue-title-count")).toHaveTextContent("80 / 100");
    await userEvent.paste("🙂".repeat(21));
    expect(dialog.getByTestId("report-issue-title-count")).toHaveTextContent("101 / 100");
    expect(dialog.getByText("Please shorten the title to 100 characters.")).toBeInTheDocument();

    await userEvent.click(description(dialog));
    await userEvent.paste("a".repeat(1599));
    expect(dialog.queryByTestId("report-issue-description-count")).toBeNull();
    await userEvent.paste("a");
    expect(dialog.getByTestId("report-issue-description-count")).toHaveTextContent("1,600 / 2,000");
    await userEvent.paste("a".repeat(401));
    expect(dialog.getByTestId("report-issue-description-count")).toHaveTextContent("2,001 / 2,000");
    expect(dialog.getByText("Please shorten the description to 2,000 characters.")).toBeInTheDocument();

    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([]);
  });

  it("sends what was written; then says thank you with the issue, which opens in the browser", async () => {
    const { dialog, sent, opened } = await openDialog();
    await userEvent.type(title(dialog), "Clock runs on");
    await userEvent.type(description(dialog), "After the mate{Enter}it ran on.");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([
      { title: "Clock runs on", description: "After the mate\nit ran on.", kind: "issue" },
    ]);

    const done = within(await screen.findByRole("dialog", { name: "Sent, thank you" }));
    expect(done.getByTestId("report-issue-sent")).toHaveTextContent(
      "Your report is now issue #321 on GitHub. The people who work on 8th Rank will read it.",
    );
    await userEvent.click(done.getByTestId("report-issue-link"));
    expect(opened).toEqual([SENT.kind === "sent" ? SENT.url : ""]);
    await userEvent.click(done.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it.each<[string, UserReportOutcome, string]>([
    ["offline", { kind: "offline" }, "Check your internet connection and try again."],
    ["too many just now", { kind: "tooMany", limit: "now" }, "Please wait a minute and try again."],
    ["too many from you today", { kind: "tooMany", limit: "you" }, "the most reports allowed in one day"],
    ["too many today", { kind: "tooMany", limit: "today" }, "more than can be taken in one day"],
    ["refused", { kind: "refused", reason: "title is not valid" }, "did not accept it (title is not valid)"],
    ["unavailable", { kind: "unavailable" }, "is not working just now"],
  ])(
    "not sent (%s): it says why, keeps the words, and offers Try again and GitHub",
    async (_, answer, says) => {
      const { dialog, sent, opened } = await openDialog([answer, SENT]);
      await userEvent.type(title(dialog), "Clock");
      await userEvent.type(description(dialog), "Runs on");
      await userEvent.click(dialog.getByRole("button", { name: "Send" }));

      const failed = await dialog.findByTestId("report-issue-failed");
      expect(failed).toHaveTextContent(says);
      expect(failed).toHaveTextContent("What you wrote is still here.");
      expect(title(dialog)).toHaveValue("Clock");
      expect(description(dialog)).toHaveValue("Runs on");

      await userEvent.click(dialog.getByRole("button", { name: "Open on GitHub" }));
      expect(opened).toEqual([newIssueUrl("Clock", "Runs on", ABOUT).url]);

      await userEvent.click(dialog.getByRole("button", { name: "Try again" }));
      expect(await screen.findByTestId("report-issue-sent")).toBeInTheDocument();
      expect(sent).toHaveLength(2);
    },
  );

  it("every way of not sending has its own words", () => {
    const messages = [
      notSentMessage({ kind: "offline" }),
      notSentMessage({ kind: "tooMany", limit: "now" }),
      notSentMessage({ kind: "tooMany", limit: "you" }),
      notSentMessage({ kind: "tooMany", limit: "today" }),
      notSentMessage({ kind: "refused", reason: "x" }),
      notSentMessage({ kind: "unavailable" }),
      notSentMessage({ kind: "error", message: "the title must have 1 to 100 characters" }),
    ];
    expect(new Set(messages).size).toBe(messages.length);
    expect(messages.at(-1)).toBe("It could not be sent (the title must have 1 to 100 characters).");
  });

  it("the day's limits count reports and ideas together, and Request a feature says so", () => {
    expect(notSentMessage({ kind: "tooMany", limit: "you" }, "feature")).toBe(
      "You have already sent the most reports and ideas allowed in one day. Please try again tomorrow, or open it on GitHub.",
    );
    expect(notSentMessage({ kind: "tooMany", limit: "today" }, "feature")).toBe(
      "Many reports and ideas were sent today, more than can be taken in one day. Please try again tomorrow, or open it on GitHub.",
    );
    expect(notSentMessage({ kind: "tooMany", limit: "now" }, "feature")).toBe(
      "You sent several reports and ideas just now. Please wait a minute and try again.",
    );
    // The rest is said the same way for both.
    for (const why of [
      { kind: "offline" },
      { kind: "refused", reason: "x" },
      { kind: "unavailable" },
      { kind: "error", message: "m" },
    ] as const) {
      expect(notSentMessage(why, "feature")).toBe(notSentMessage(why, "issue"));
    }
  });

  it("Open it on GitHub opens the form filled in with the words so far, long text in other scripts too", async () => {
    const { dialog, opened, sent } = await openDialog();
    const long = "शतरंज की घड़ी 🙂 ".repeat(130).trim(); // 1,949 characters, far past the address limit
    await userEvent.click(title(dialog));
    await userEvent.paste("घड़ी रुकती नहीं");
    await userEvent.click(description(dialog));
    await userEvent.paste(long);
    expect(dialog.getByTestId("report-issue-github")).toHaveTextContent(
      "Your text is long: GitHub gets only its start, so paste the rest there.",
    );
    await userEvent.click(dialog.getByRole("button", { name: "Open it on GitHub instead" }));
    const expected = newIssueUrl("घड़ी रुकती नहीं", long, ABOUT);
    expect(expected.shortened).toBe(true);
    expect(opened).toEqual([expected.url]);
    expect(sent).toEqual([]); // nothing went to the relay
  });

  it("a browser that cannot be opened is said, and the dialog stays", async () => {
    const { dialog } = await openDialog();
    setLinkOpener(() => Promise.reject(new Error("xdg-open ended with exit status: 4")));
    await userEvent.click(dialog.getByRole("button", { name: "Open it on GitHub instead" }));
    expect(await dialog.findByRole("status")).toHaveTextContent(
      "The browser could not be opened (xdg-open ended with exit status: 4).",
    );
  });

  it("Cancel closes it; the words are there when it opens again", async () => {
    const { dialog } = await openDialog();
    await userEvent.type(title(dialog), "Clock");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    useReportIssueStore.getState().open();
    const again = within(await screen.findByRole("dialog", { name: "Report an issue" }));
    expect(title(again)).toHaveValue("Clock");
  });
});

describe("the Request a feature dialog", () => {
  const idea = (d: ReturnType<typeof within>) => d.getByRole("textbox", { name: "Your idea" });
  const helps = (d: ReturnType<typeof within>) =>
    d.getByRole("textbox", { name: "What would it help you do?" });
  const SENT_IDEA: UserReportOutcome = {
    kind: "sent",
    issue: 322,
    url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/322",
  };

  it("asks for your idea and what it would help you do, with the same line of what else is sent", async () => {
    const { dialog } = await openDialog([SENT_IDEA], "feature");
    expect(idea(dialog)).toHaveFocus();
    expect(idea(dialog)).toHaveAttribute("placeholder", "For example: Practise endgames against the clock");
    expect(helps(dialog)).toHaveAttribute(
      "placeholder",
      "Describe the problem or the learning goal, not only the solution.",
    );
    expect(
      dialog.getByText(/^Missing something, or have an idea that would help you learn\?/),
    ).toBeInTheDocument();
    expect(dialog.getByTestId("request-feature-about")).toHaveTextContent(
      "Also sent: 8th Rank 0.6.0 · Windows · x86_64",
    );
    expect(dialog.getByTestId("request-feature-public")).toHaveTextContent(
      "This becomes a public issue on GitHub. Please don't write personal details.",
    );
    expect(dialog.getByTestId("request-feature-github")).toHaveTextContent(
      "Want to add screenshots? Open it on GitHub instead (needs a GitHub account).",
    );
    expect(dialog.getAllByRole("textbox")).toHaveLength(2);
    // Only this dialog is open.
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("says what is missing or too long in its own words, and sends nothing then", async () => {
    const { dialog, sent } = await openDialog([SENT_IDEA], "feature");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(dialog.getByText("Please write your idea.")).toBeInTheDocument();
    expect(dialog.getByText("Please say what it would help you do.")).toBeInTheDocument();
    await userEvent.click(idea(dialog));
    await userEvent.paste("♞".repeat(101));
    expect(dialog.getByTestId("request-feature-title-count")).toHaveTextContent("101 / 100");
    expect(dialog.getByText("Please shorten your idea to 100 characters.")).toBeInTheDocument();
    await userEvent.click(helps(dialog));
    await userEvent.paste("a".repeat(2001));
    expect(dialog.getByTestId("request-feature-description-count")).toHaveTextContent("2,001 / 2,000");
    expect(dialog.getByText("Please shorten this to 2,000 characters.")).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([]);
  });

  it("sends the idea as a feature request; then says thank you with its issue", async () => {
    const { dialog, sent, opened } = await openDialog([SENT_IDEA], "feature");
    await userEvent.type(idea(dialog), "Endgames on the clock");
    await userEvent.type(helps(dialog), "I lose won endgames{Enter}when time runs low.");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    expect(sent).toEqual([
      {
        title: "Endgames on the clock",
        description: "I lose won endgames\nwhen time runs low.",
        kind: "feature",
      },
    ]);
    const done = within(await screen.findByRole("dialog", { name: "Sent, thank you" }));
    expect(done.getByTestId("request-feature-sent")).toHaveTextContent(
      "Your idea is now issue #322 on GitHub. The people who work on 8th Rank will read it.",
    );
    await userEvent.click(done.getByTestId("request-feature-link"));
    expect(opened).toEqual(["https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/322"]);
  });

  it("not sent: says why, keeps the words; Open on GitHub opens the feature form; Try again sends", async () => {
    const { dialog, sent, opened } = await openDialog(
      [{ kind: "tooMany", limit: "you" }, SENT_IDEA],
      "feature",
    );
    await userEvent.type(idea(dialog), "Endgames on the clock");
    await userEvent.type(helps(dialog), "Practise them");
    await userEvent.click(dialog.getByRole("button", { name: "Send" }));
    const failed = await dialog.findByTestId("request-feature-failed");
    expect(failed).toHaveTextContent("You have already sent the most reports and ideas allowed in one day.");
    expect(failed).toHaveTextContent("What you wrote is still here.");
    expect(idea(dialog)).toHaveValue("Endgames on the clock");

    await userEvent.click(dialog.getByRole("button", { name: "Open on GitHub" }));
    expect(opened).toEqual([newIssueUrl("Endgames on the clock", "Practise them", ABOUT, "feature").url]);
    expect(opened[0]?.startsWith(`${FEATURE_REQUEST_FORM}&`)).toBe(true);

    await userEvent.click(dialog.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("request-feature-sent")).toBeInTheDocument();
    expect(sent.map((s) => s.kind)).toEqual(["feature", "feature"]);
  });

  it("Open it on GitHub instead opens the feature form filled in, and sends nothing", async () => {
    const { dialog, sent, opened } = await openDialog([SENT_IDEA], "feature");
    await userEvent.type(idea(dialog), "Endgames on the clock");
    await userEvent.type(helps(dialog), "Practise them");
    await userEvent.click(dialog.getByRole("button", { name: "Open it on GitHub instead" }));
    expect(opened).toEqual([newIssueUrl("Endgames on the clock", "Practise them", ABOUT, "feature").url]);
    expect(sent).toEqual([]);
  });

  it("each dialog keeps its own words: an idea never turns up in Report an issue, nor the other way", async () => {
    const { dialog } = await openDialog([SENT_IDEA], "feature");
    await userEvent.type(idea(dialog), "Endgames on the clock");
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    useReportIssueStore.getState().open();
    const issue = within(await screen.findByRole("dialog", { name: "Report an issue" }));
    expect(title(issue)).toHaveValue("");
    await userEvent.type(title(issue), "Clock");
    await userEvent.click(issue.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    useRequestFeatureStore.getState().open();
    const again = within(await screen.findByRole("dialog", { name: "Request a feature" }));
    expect(idea(again)).toHaveValue("Endgames on the clock");
    expect(useReportIssueStore.getState().title).toBe("Clock");
  });
});
