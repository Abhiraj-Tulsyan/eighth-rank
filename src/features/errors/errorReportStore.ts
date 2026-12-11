/**
 * What the error-report dialog shows (docs/error-reports.md).
 *
 * An error is turned into a report by Rust (scrubbed and fingerprinted) and
 * offered to the person, who sees exactly what would be sent and chooses.
 * With "Send error reports automatically" on, it is sent without asking and a
 * short notice says so. The same error is offered once per start (and Rust
 * offers it once per version); a few errors at once wait in line.
 */
import { create } from "zustand";
import { useSettingsStore } from "@/features/settings/settingsStore";
import { type ErrorReport, type ErrorReportKind, type ErrorReportSent, errorReports } from "./errorReports";

/** At most this many errors wait to be shown; more in one burst are dropped. */
export const MAX_WAITING = 5;

export type ErrorReportStatus =
  | { kind: "idle" }
  /** Offered: `waiting` is true for a panic kept by Rust (forgotten when declined). */
  | { kind: "offer"; report: ErrorReport; waiting: boolean }
  | { kind: "sending"; report: ErrorReport; waiting: boolean }
  | { kind: "sent"; report: ErrorReport; sent: ErrorReportSent }
  | { kind: "failed"; report: ErrorReport; waiting: boolean; message: string };

interface Offer {
  report: ErrorReport;
  waiting: boolean;
}

interface ErrorReportStore {
  status: ErrorReportStatus;
  /** Errors to offer after the one shown. */
  queue: Offer[];
  /** Fingerprints offered (or sent) in this start of the app. */
  seen: string[];
  /** The last report sent automatically, for the short notice. */
  autoSent: { report: ErrorReport; sent: ErrorReportSent } | null;
  /** An error happened in the window. */
  capture(kind: ErrorReportKind, module: string, error: unknown, extraStack?: string): Promise<void>;
  /** Offers the reports Rust kept (panics), at start and when one arrives. */
  loadWaiting(): Promise<void>;
  /** "Send report" (`always`: the person ticked "send automatically from now on"). */
  send(always?: boolean): Promise<void>;
  /** "Don't send", or "Close" after sending. */
  dismiss(): Promise<void>;
  dismissAutoSent(): void;
}

function text(error: unknown): { message: string; stack: string } {
  if (error instanceof Error) {
    const name = error.name && error.name !== "Error" ? `${error.name}: ` : "";
    const message = `${name}${error.message}`;
    // An engine's stack starts with the message again: keep only the frames.
    const frames = (error.stack ?? "")
      .split("\n")
      .filter((line) => /^\s*at\s|@/.test(line))
      .join("\n");
    return { message, stack: frames };
  }
  if (typeof error === "string") return { message: error, stack: "" };
  try {
    return { message: JSON.stringify(error) ?? String(error), stack: "" };
  } catch {
    return { message: String(error), stack: "" };
  }
}

function errorMessage(err: unknown): string {
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message);
  return String(err);
}

/** A failure while handling an error must never be reported again (no loop). */
let handling = 0;

export const useErrorReportStore = create<ErrorReportStore>()((set, get) => {
  function showNext(): void {
    const [next, ...rest] = get().queue;
    set({ status: next ? { kind: "offer", ...next } : { kind: "idle" }, queue: rest });
  }

  function offer(next: Offer): void {
    const { status, queue, seen } = get();
    if (seen.includes(next.report.error.fingerprint)) return;
    set({ seen: [...seen, next.report.error.fingerprint] });
    if (status.kind === "idle") set({ status: { kind: "offer", ...next } });
    else if (queue.length < MAX_WAITING) set({ queue: [...queue, next] });
  }

  async function sendQuietly(next: Offer): Promise<void> {
    const { seen } = get();
    if (seen.includes(next.report.error.fingerprint)) return;
    set({ seen: [...seen, next.report.error.fingerprint] });
    try {
      const sent = await errorReports().send(next.report);
      set({ autoSent: { report: next.report, sent } });
    } catch (err) {
      // Not sent (offline, say): offered by hand instead, nothing lost.
      console.warn("the error report could not be sent automatically:", errorMessage(err));
      set({ seen: get().seen.filter((f) => f !== next.report.error.fingerprint) });
      offer(next);
    }
  }

  return {
    status: { kind: "idle" },
    queue: [],
    seen: [],
    autoSent: null,

    async capture(kind, module, error, extraStack) {
      if (handling > 0) return;
      handling += 1;
      try {
        const { message, stack } = text(error);
        const report = await errorReports().prepare(
          kind,
          module,
          message,
          [stack, extraStack ?? ""].filter(Boolean).join("\n"),
        );
        if (!report) return; // already sent from this version
        if (useSettingsStore.getState().settings.errorReportsAutoSend)
          await sendQuietly({ report, waiting: false });
        else offer({ report, waiting: false });
      } catch (err) {
        console.warn("an error report could not be made:", errorMessage(err));
      } finally {
        handling -= 1;
      }
    },

    async loadWaiting() {
      try {
        const waiting = await errorReports().pending();
        for (const report of waiting) {
          if (useSettingsStore.getState().settings.errorReportsAutoSend)
            await sendQuietly({ report, waiting: true });
          else offer({ report, waiting: true });
        }
      } catch (err) {
        console.warn("the waiting error reports could not be read:", errorMessage(err));
      }
    },

    async send(always = false) {
      const status = get().status;
      if (status.kind !== "offer" && status.kind !== "failed") return;
      const { report, waiting } = status;
      set({ status: { kind: "sending", report, waiting } });
      if (always) await useSettingsStore.getState().update("errorReportsAutoSend", true);
      try {
        const sent = await errorReports().send(report);
        set({ status: { kind: "sent", report, sent } });
      } catch (err) {
        set({ status: { kind: "failed", report, waiting, message: errorMessage(err) } });
      }
    },

    async dismiss() {
      const status = get().status;
      if (status.kind === "sending" || status.kind === "idle") return;
      if ((status.kind === "offer" || status.kind === "failed") && status.waiting) {
        await errorReports()
          .forget(status.report.error.fingerprint)
          .catch((err) => console.warn("a waiting error report could not be removed:", errorMessage(err)));
      }
      showNext();
    },

    dismissAutoSent() {
      set({ autoSent: null });
    },
  };
});
