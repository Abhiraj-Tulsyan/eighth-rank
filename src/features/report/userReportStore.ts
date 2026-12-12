/**
 * "Report an issue" and "Request a feature" (docs/error-reports.md): the
 * dialog's state, one store for each. What the person writes is kept, in
 * memory only, until it is sent: closing the dialog or a failed send never
 * loses it, and each keeps its own words.
 */
import { create } from "zustand";
import { KINDS } from "./kinds";
import { characters, MAX_DESCRIPTION, MAX_TITLE } from "./newIssueUrl";
import { type UserReportApp, type UserReportKind, type UserReportOutcome, userReports } from "./userReports";

/** Why a report was not sent: the relay's answer, or an error before it. */
export type NotSent = Exclude<UserReportOutcome, { kind: "sent" }> | { kind: "error"; message: string };

export type ReportStatus =
  | { kind: "writing" }
  | { kind: "sending" }
  | { kind: "sent"; issue: number; url: string }
  | { kind: "failed"; why: NotSent };

export interface ReportProblems {
  title?: string;
  description?: string;
}

/**
 * What stops the report being sent. Texts that are too long always show;
 * empty ones only once the person pressed Send (`tried`).
 */
export function reportProblems(
  title: string,
  description: string,
  tried: boolean,
  kind: UserReportKind = "issue",
): ReportProblems {
  const words = KINDS[kind];
  const problems: ReportProblems = {};
  if (characters(title) > MAX_TITLE) problems.title = words.shortenTitle;
  else if (tried && title.trim() === "") problems.title = words.writeTitle;
  if (characters(description) > MAX_DESCRIPTION) problems.description = words.shortenDescription;
  else if (tried && description.trim() === "") problems.description = words.writeDescription;
  return problems;
}

export interface UserReportStore {
  /** Which button the dialog belongs to. */
  kind: UserReportKind;
  opened: boolean;
  title: string;
  description: string;
  /** What is sent with the words (asked from Rust when the dialog first opens). */
  about: UserReportApp | null;
  status: ReportStatus;
  /** Send was pressed: empty fields are pointed out from now on. */
  tried: boolean;
  open(): void;
  close(): void;
  setTitle(title: string): void;
  setDescription(description: string): void;
  send(): Promise<void>;
}

function errorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

function createUserReportStore(kind: UserReportKind) {
  return create<UserReportStore>()((set, get) => ({
    kind,
    opened: false,
    title: "",
    description: "",
    about: null,
    status: { kind: "writing" },
    tried: false,

    open() {
      // After a report was sent, the next one starts empty.
      if (get().status.kind === "sent") set({ title: "", description: "", tried: false });
      if (get().status.kind !== "sending") set({ status: { kind: "writing" } });
      set({ opened: true });
      if (!get().about) {
        userReports()
          .about()
          .then((about) => set({ about }))
          .catch((err) => console.warn("what a report adds could not be read:", errorMessage(err)));
      }
    },

    close() {
      const { status } = get();
      if (status.kind === "sending") return;
      if (status.kind === "sent") set({ title: "", description: "", tried: false });
      set({ opened: false, status: { kind: "writing" } });
    },

    setTitle(title) {
      set({ title });
    },

    setDescription(description) {
      set({ description });
    },

    async send() {
      const { title, description, status } = get();
      if (status.kind === "sending" || status.kind === "sent") return;
      set({ tried: true });
      const problems = reportProblems(title, description, true, kind);
      if (problems.title || problems.description) return;
      set({ status: { kind: "sending" } });
      try {
        const outcome = await userReports().send(title, description, kind);
        set({ status: outcome.kind === "sent" ? { ...outcome } : { kind: "failed", why: outcome } });
      } catch (err) {
        set({ status: { kind: "failed", why: { kind: "error", message: errorMessage(err) } } });
      }
    },
  }));
}

/** "Report an issue". */
export const useReportIssueStore = createUserReportStore("issue");
/** "Request a feature". */
export const useRequestFeatureStore = createUserReportStore("feature");

/** Each kind's store. */
export const USER_REPORT_STORES = {
  issue: useReportIssueStore,
  feature: useRequestFeatureStore,
} as const satisfies Record<UserReportKind, unknown>;
