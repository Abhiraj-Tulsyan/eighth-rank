import { afterEach, describe, expect, it } from "vitest";
import { currentModule, isReportable } from "./capture";

describe("catching errors", () => {
  afterEach(() => {
    window.location.hash = "";
  });

  it("names the page shown, which the app keeps after the #", () => {
    for (const [hash, module] of [
      ["", "play"],
      ["#/", "play"],
      ["#/analysis", "analysis"],
      ["#/learn/vision?drill=squares", "learn"],
      ["#/settings#about", "settings"],
    ] as const) {
      window.location.hash = hash;
      expect(currentModule(), hash).toBe(module);
    }
  });

  it("reports real errors, not expected conditions", () => {
    expect(isReportable(new TypeError("x is undefined"))).toBe(true);
    expect(isReportable("something broke")).toBe(true);
    // A failed Rust command is a value the screen handles, not a bug.
    expect(isReportable({ kind: "engine", message: "the engine was closed" })).toBe(false);
    // A cancelled request, the browser's harmless notice, and nothing at all.
    expect(isReportable(new DOMException("aborted", "AbortError"))).toBe(false);
    expect(isReportable(new Error("ResizeObserver loop completed with undelivered notifications."))).toBe(
      false,
    );
    expect(isReportable("Script error.")).toBe(false);
    expect(isReportable(undefined)).toBe(false);
  });
});
