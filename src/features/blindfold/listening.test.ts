import { describe, expect, it } from "vitest";
import { listeningError, meterPercent } from "./listening";

describe("the microphone meter", () => {
  it("is a decibel scale: -60 dB is empty, full scale is full", () => {
    expect(meterPercent(null)).toBe(0);
    expect(meterPercent(0)).toBe(0);
    expect(meterPercent(0.0005)).toBe(0); // below -60 dB
    expect(meterPercent(0.001)).toBeCloseTo(0); // -60 dB
    expect(meterPercent(0.01)).toBeCloseTo(33.33, 1); // room hiss on a webcam mic
    expect(meterPercent(0.1)).toBeCloseTo(66.67, 1); // speaking
    expect(meterPercent(1)).toBeCloseTo(100);
    expect(meterPercent(2)).toBe(100);
  });
});

describe("listening errors", () => {
  it("are shown with the reason the app gave", () => {
    expect(listeningError({ kind: "speech", message: "no microphone was found" })).toBe(
      "Listening failed: no microphone was found",
    );
    expect(listeningError(new Error("stopped"))).toBe("Listening failed: stopped");
    expect(listeningError("odd")).toBe("Listening failed: odd");
  });
});
