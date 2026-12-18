import { expect, it, vi } from "vitest";
import { nativeOnline } from "@/features/online/backend";
import { phoneOnline } from "./phoneServices";

it("asks only to use the microphone and still allows decline, mute and hang up when denied", async () => {
  const call = vi.fn(async () => {});
  const mic = vi.fn().mockRejectedValueOnce(new Error("denied"));
  const api = phoneOnline({ ...nativeOnline, call }, mic);
  await expect(api.call("game", "talk")).rejects.toThrow("denied");
  expect(call).not.toHaveBeenCalled();
  for (const action of ["decline", "voiceOff", "hangUp", "dismiss"] as const) await api.call("game", action);
  expect(mic).toHaveBeenCalledTimes(1);
  for (const action of ["talk", "accept", "voiceOn"] as const) await api.call("game", action);
  expect(mic).toHaveBeenCalledTimes(4);
  expect(call).toHaveBeenCalledTimes(7);
});

it("checks availability again before installation and never interrupts a new game", async () => {
  const { requestUpdate } = await import("./phoneServices");
  let busy = false;
  const check = vi.fn(async (_install: boolean) => {
    busy = true;
    return "available" as const;
  });
  expect(await requestUpdate(true, () => busy, check)).toBe("available");
  expect(check.mock.calls).toEqual([[false]]);
  expect(await requestUpdate(true, () => busy, check)).toBe("available");
  expect(check).toHaveBeenCalledTimes(1);
});

it("only starts an available Android update after a deliberate request", async () => {
  const { requestUpdate } = await import("./phoneServices");
  const idle = () => false;
  for (const status of ["preview", "current", "available"] as const) {
    const query = vi.fn(async (_install: boolean) => status);
    expect(await requestUpdate(false, idle, query)).toBe(status);
    expect(query.mock.calls).toEqual([[false]]);
    query.mockClear();
    expect(await requestUpdate(true, idle, query)).toBe(status);
    expect(query.mock.calls).toEqual(status === "available" ? [[false], [true]] : [[false]]);
  }
  const failed = vi.fn().mockRejectedValue(new Error("offline"));
  await expect(requestUpdate(true, idle, failed)).rejects.toThrow("offline");
  expect(failed.mock.calls).toEqual([[false]]);
});

it("a locked phone can decline requests but cannot start, accept or send, even via an alert", async () => {
  const call = vi.fn(async () => {});
  const chat = vi.fn(async () => {});
  const send = vi.fn();
  const permission = vi.fn();
  const api = phoneOnline({ ...nativeOnline, call, chat, send }, permission, () => false);
  for (const action of ["talk", "accept", "voiceOn"] as const)
    await expect(api.call("game", action)).rejects.toThrow("Parent controls");
  for (const action of ["invite", "accept"] as const)
    await expect(api.chat("game", action)).rejects.toThrow("Parent controls");
  await expect(api.send("game", { type: "chat", text: "hello" })).rejects.toThrow("Parent controls");
  expect(send).not.toHaveBeenCalled();
  expect(permission).not.toHaveBeenCalled();
  await api.chat("game", "decline");
  await api.call("game", "decline");
  expect(call.mock.calls).toEqual([["game", "decline"]]);
  expect(chat.mock.calls).toEqual([["game", "decline"]]);
});
