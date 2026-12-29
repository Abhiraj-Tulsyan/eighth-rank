import "@testing-library/jest-dom/vitest";
import { notifications } from "@mantine/notifications";
import { clearMocks } from "@tauri-apps/api/mocks";
import { cleanup, configure } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, onTestFinished, vi } from "vitest";
// No app modules are imported here: a test file must be able to replace their
// dependencies (vi.mock) before they load. Modules register their own resets.
import { resetModuleState } from "@/lib/resettable";
import { runningEngines, stopEnginesLeftRunning } from "@/test/nodeStockfish";

// Every store is remembered with its starting state (see __mocks__/zustand.ts).
vi.mock("zustand");
const { resetAllStores } = (await import("zustand")) as unknown as { resetAllStores: () => void };

// A wait ends as soon as what it waits for is there. One second was too short for a page with a long
// table or a large file on a computer that also compiles.
configure({ asyncUtilTimeout: 5_000 });

/**
 * Every test starts from, and leaves behind, a fresh app: no test can pass or
 * fail because of what another test did (docs/testing.md, "Every test stands
 * alone"). Runs before and after each test, in every test file.
 */
export function isolate(): void {
  cleanup(); // unmount what a test rendered: its effects and listeners go with it
  notifications.clean(); // Mantine retains both visible and queued messages after unmount.
  resetAllStores();
  resetModuleState(); // swappable backends back to the real ones, caches emptied
  clearMocks(); // the Tauri IPC mocks a test installed
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
}

beforeEach(isolate);
afterEach(isolate);

// A real Stockfish (nodeStockfish.ts) is closed by the test that starts it, and
// one a file starts before its tests (beforeAll) after them. One left running
// is stopped, and the test or the file fails. Registered before a test file's
// own hooks, these checks run after its onTestFinished and afterAll ones.
beforeEach(() => {
  const before = runningEngines();
  onTestFinished(() => stopEnginesLeftRunning(before, "This test"));
});
afterAll(() => stopEnginesLeftRunning(new Set(), "This file"));

// jsdom lacks a few browser APIs that Mantine and chessground use.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

const globals = globalThis as { ResizeObserver?: unknown };
if (globals.ResizeObserver === undefined) {
  globals.ResizeObserver = class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// Mantine's growing textarea listens for fonts loading; jsdom has no document.fonts.
if (!("fonts" in document)) {
  Object.defineProperty(document, "fonts", { value: new EventTarget() });
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => undefined;
}

if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = () => undefined;
}

// jsdom has window.scrollTo, but only to print "Not implemented" (the router
// scrolls to the top on every page change): nothing scrolls in jsdom anyway.
window.scrollTo = (() => undefined) as typeof window.scrollTo;
