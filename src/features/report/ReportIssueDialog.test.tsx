import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setLinkOpener } from "@/lib/links";
import { renderWithMantine } from "@/test/render";
import { newIssueUrl } from "./newIssueUrl";
import { notSentMessage, ReportIssueDialog } from "./ReportIssueDialog";
import { useReportIssueStore } from "./reportIssueStore";
import { setUserReportBackend, type UserReportOutcome } from "./userReports";

const ABOUT = { version: "0.6.0", os: "windows", arch: "x86_64" };
const SENT: UserReportOutcome = {
  kind: "sent",
  issue: 321,
  url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/321",
};

/** The dialog, opened, with a fake Rust side and browser. */
async function openDialog(answers: UserReportOutcome[] = [SENT]) {
  const sent: { title: string; description: string }[] = [];
  const opened: string[] = [];
  setUserReportBackend({
    about: async () => ABOUT,
    async send(title, description) {
      sent.push({ title, description });
      return answers.shift() ?? SENT;
    },
  });
  setLinkOpener(async (url) => void opened.push(url));
  renderWithMantine(<ReportIssueDialog />);
  useReportIssueStore.getState().open();
  const dialog = within(await screen.findByRole("dialog", { name: "Report an issue" }));
  await dialog.findByTestId("report-issue-about");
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
    expect(sent).toEqual([{ title: "Clock runs on", description: "After the mate\nit ran on." }]);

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
