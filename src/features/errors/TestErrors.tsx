/**
 * Tests only: ways to cause each kind of error on purpose, so the tests can
 * see the whole path (the error caught, the report offered, sent, filed).
 * Present only when Rust says the tests' mode is on (EIGHTH_RANK_TEST_ERRORS)
 * or in the browser test build; otherwise nothing here does anything.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { errorReports } from "./errorReports";

/** The page throws while drawing when this is set (a "render" error). */
const useBreakPage = create<{ broken: boolean }>()(() => ({ broken: false }));

export interface TestErrors {
  /** An uncaught error in the window ("js"). */
  throwError(message?: string): void;
  /** A promise rejected with nobody to handle it ("js"). */
  rejectPromise(message?: string): void;
  /** The page shown now fails while drawing ("render"). */
  breakPage(): void;
  /** A Rust panic ("panic"). */
  panic(): Promise<void>;
}

declare global {
  interface Window {
    __eighthRankTestErrors?: TestErrors;
  }
}

/** In every error caused on purpose, so the tests can tell them from real ones. */
export const TEST_ERROR_MARKER = "(EIGHTH_RANK_TEST_ERRORS)";

const hooks: TestErrors = {
  throwError(message = "a test error") {
    setTimeout(() => {
      throw new Error(`${message} ${TEST_ERROR_MARKER}`);
    }, 0);
  },
  rejectPromise(message = "a test rejection") {
    void Promise.reject(new Error(`${message} ${TEST_ERROR_MARKER}`));
  },
  breakPage() {
    useBreakPage.setState({ broken: true });
  },
  panic: () => errorReports().testPanic(),
};

/**
 * Fails while drawing after `breakPage()`, until the page's error is caught
 * (`pageErrorCaught`): React tries a failed page once more before showing the
 * error, so it must fail both times.
 */
export function PageBreaker() {
  const broken = useBreakPage((s) => s.broken);
  if (broken) throw new Error(`a test page error ${TEST_ERROR_MARKER}`);
  return null;
}

/** The page's error was caught and shown: the next drawing of it works again. */
export function pageErrorCaught(): void {
  if (useBreakPage.getState().broken) useBreakPage.setState({ broken: false });
}

/** Puts the hooks on `window` when the tests' mode is on. */
export function TestErrorHooks() {
  useEffect(() => {
    let gone = false;
    void errorReports()
      .testMode()
      .then((on) => {
        if (on && !gone) window.__eighthRankTestErrors = hooks;
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      delete window.__eighthRankTestErrors;
    };
  }, []);
  return null;
}
