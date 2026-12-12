/**
 * The two things a person can send from the menu, in one dialog
 * (docs/error-reports.md, "Report an issue" and "Request a feature"): what
 * each one says. Everything else (the limits, what is sent with the words,
 * how it is sent, the privacy line) is the same for both.
 */
import { MAX_DESCRIPTION, MAX_TITLE } from "./newIssueUrl";
import type { UserReportKind } from "./userReports";

export interface KindWords {
  /** The menu item and the dialog's heading. */
  name: string;
  /** The start of the dialog's test ids. */
  testId: string;
  intro: string;
  titleLabel: string;
  titlePlaceholder: string;
  descriptionLabel: string;
  descriptionPlaceholder: string;
  /** Shown when Send was pressed with a field empty. */
  writeTitle: string;
  writeDescription: string;
  /** Shown as soon as a field is too long. */
  shortenTitle: string;
  shortenDescription: string;
  /** After it was sent: what it became. */
  sent(issue: number): string;
  /** What the daily limits count (both kinds together, at the relay). */
  counted: string;
}

const most = (n: number) => n.toLocaleString("en");

export const KINDS: Record<UserReportKind, KindWords> = {
  issue: {
    name: "Report an issue",
    testId: "report-issue",
    intro: "Something not working, or not clear? Tell the people who make 8th Rank. No account needed.",
    titleLabel: "Title",
    titlePlaceholder: "For example: The clock keeps running after checkmate",
    descriptionLabel: "Description",
    descriptionPlaceholder: "What did you do, what did you expect, and what happened instead?",
    writeTitle: "Please write a title.",
    writeDescription: "Please describe the problem.",
    shortenTitle: `Please shorten the title to ${most(MAX_TITLE)} characters.`,
    shortenDescription: `Please shorten the description to ${most(MAX_DESCRIPTION)} characters.`,
    sent: (issue) =>
      `Your report is now issue #${issue} on GitHub. The people who work on 8th Rank will read it.`,
    counted: "reports",
  },
  // The words of GitHub's feature-request form (.github/ISSUE_TEMPLATE/feature_request.yml).
  feature: {
    name: "Request a feature",
    testId: "request-feature",
    intro:
      "Missing something, or have an idea that would help you learn? Tell the people who make 8th Rank. No account needed.",
    titleLabel: "Your idea",
    titlePlaceholder: "For example: Practise endgames against the clock",
    descriptionLabel: "What would it help you do?",
    descriptionPlaceholder: "Describe the problem or the learning goal, not only the solution.",
    writeTitle: "Please write your idea.",
    writeDescription: "Please say what it would help you do.",
    shortenTitle: `Please shorten your idea to ${most(MAX_TITLE)} characters.`,
    shortenDescription: `Please shorten this to ${most(MAX_DESCRIPTION)} characters.`,
    sent: (issue) =>
      `Your idea is now issue #${issue} on GitHub. The people who work on 8th Rank will read it.`,
    counted: "reports and ideas",
  },
};
