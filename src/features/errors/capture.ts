/**
 * Catches every error in the window that nothing else handled, and offers a
 * report of it (errorReportStore). The React error boundary (ErrorBoundary)
 * catches the errors that stop a screen being drawn; Rust's panic hook
 * catches Rust's (src-tauri/src/error_reports.rs). Expected conditions are not
 * errors and are left alone: a failed command from Rust (it says what went
 * wrong, and the screen that called it shows it), a cancelled request, and
 * the browser's harmless ResizeObserver notice.
 */
import { onTestReset } from "@/lib/resettable";
import { useErrorReportStore } from "./errorReportStore";

/**
 * The part of the app shown now. The app keeps its page after the "#"
 * (src/app/router.ts: "#/analysis" → "analysis"); the first page is Play.
 */
export function currentModule(): string {
  const path = window.location.hash.replace(/^#/, "").split(/[?#]/)[0] ?? "";
  const first = path.split("/").filter(Boolean)[0];
  return (
    first ?? document.querySelector<HTMLElement>("main[data-android-page]")?.dataset.androidPage ?? "play"
  );
}

/** Whether `error` is worth a report. */
export function isReportable(error: unknown): boolean {
  // A cancelled request (a DOMException, which is not an Error everywhere).
  if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError")
    return false;
  if (error instanceof Error) {
    if (/ResizeObserver loop/.test(error.message)) return false;
    return true;
  }
  // Rust's command errors are values the screen handles ({ kind, message }).
  if (typeof error === "object" && error !== null && "kind" in error && "message" in error) return false;
  if (typeof error === "string") return !/ResizeObserver loop/.test(error) && error !== "Script error.";
  return error !== undefined && error !== null;
}

let stop: (() => void) | null = null;

/** Starts catching (once); returns a function that stops it. */
export function installErrorCapture(): () => void {
  if (stop) return stop;
  const onError = (event: ErrorEvent) => {
    const error = event.error ?? event.message;
    if (isReportable(error)) void useErrorReportStore.getState().capture("js", currentModule(), error);
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    if (isReportable(event.reason))
      void useErrorReportStore.getState().capture("js", currentModule(), event.reason);
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  stop = () => {
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
    stop = null;
  };
  return stop;
}

onTestReset(() => stop?.());
