import { ChildProcess } from "node:child_process";
import { afterEach, expect, it, vi } from "vitest";
import { watchAudio } from "./audioProcess";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function fakeAudio() {
  const child = new ChildProcess();
  const kill = vi.spyOn(child, "kill").mockReturnValue(true);
  return { child, kill, audio: watchAudio(child) };
}

it("reports an early recorder exit, even if it happened during the recording delay", async () => {
  const { child, kill, audio } = fakeAudio();
  child.emit("exit", 1, null);
  await expect(audio.finishRecording()).rejects.toThrow(/exited early.*1/);
  await audio.stop();
  expect(kill).not.toHaveBeenCalled();
});

it("remembers a missing audio tool without an uncaught process error", async () => {
  const { child, audio } = fakeAudio();
  child.emit("error", new Error("missing recorder"));
  await expect(audio.finishRecording()).rejects.toThrow("missing recorder");
  await audio.stop();
});

it("allows a recording to flush and leaves no timeout behind", async () => {
  vi.useFakeTimers();
  const { child, kill, audio } = fakeAudio();
  const done = audio.finishRecording();
  expect(kill).toHaveBeenCalledWith("SIGINT");
  child.emit("exit", 0, null);
  await done;
  await audio.stop();
  expect(kill).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("stops only the stuck test player and waits for its exit after escalation", async () => {
  vi.useFakeTimers();
  const { child, kill, audio } = fakeAudio();
  const done = audio.stop();
  await vi.advanceTimersByTimeAsync(2000);
  expect(kill.mock.calls).toEqual([["SIGINT"], ["SIGKILL"]]);
  child.emit("exit", null, "SIGKILL");
  await done;
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds the wait even when the player never emits exit", async () => {
  vi.useFakeTimers();
  const { audio } = fakeAudio();
  const failure = expect(audio.stop()).rejects.toThrow("did not exit");
  await vi.advanceTimersByTimeAsync(4000);
  await failure;
});
