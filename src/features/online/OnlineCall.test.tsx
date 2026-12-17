import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithMantine } from "@/test/render";
import { type CallAction, type OnlineBackend, setOnlineBackend } from "./backend";
import { useCallStore } from "./callStore";
import { OnlineCall } from "./OnlineCall";
import { useOnlineStore } from "./onlineStore";

const X = "0000000000000000000000000000000a";
const Y = "0000000000000000000000000000000b";

afterEach(() => setOnlineBackend(undefined));

describe("the call bar", () => {
  it.each([
    ["ringing", "Accept call", "accept"],
    ["ringing", "Decline call", "decline"],
    ["calling", "Cancel", "hangUp"],
  ] as const)("routes the phone control %s / %s to the displayed board", async (phase, label, action) => {
    const calls: [string, CallAction][] = [];
    setOnlineBackend({
      call: async (game: string, cmd: CallAction) => {
        calls.push([game, cmd]);
      },
    } as unknown as OnlineBackend);
    useCallStore.getState().take(X, {
      phase,
      available: "yes",
      paused: false,
      friendPaused: false,
      hearing: false,
      notArriving: false,
      notice: null,
    });
    renderWithMantine(<OnlineCall game={X} ended={false} back={<button type="button">Back</button>} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: label })));
    expect(calls).toEqual([[X, action]]);
  });

  it("the phone call warning uses the other board number when calling and talking", () => {
    const view = {
      available: "yes",
      paused: false,
      friendPaused: false,
      hearing: false,
      notArriving: false,
      notice: null,
    } as const;
    useOnlineStore.setState({ order: [X, Y] });
    useCallStore.getState().take(X, { ...view, phase: "idle" });
    useCallStore.getState().take(Y, { ...view, phase: "calling" });
    renderWithMantine(<OnlineCall game={X} ended={false} back={<button type="button">Back</button>} />);
    expect(screen.getByTestId("online-call-blocked")).toHaveTextContent("Cancel your call on Board 2 first.");
    act(() => useCallStore.getState().take(Y, { ...view, phase: "inCall" }));
    expect(screen.getByTestId("online-call-blocked")).toHaveTextContent("Turn off voice on Board 2 first.");
    expect(screen.getByTestId("online-call-talk")).toBeDisabled();
    act(() => useCallStore.getState().take(Y, { ...view, phase: "inCall", paused: true }));
    expect(screen.queryByTestId("online-call-blocked")).toBeNull();
  });

  it("on a phone the monthly limit replaces Invite with support until dismissed", () => {
    const idle = {
      available: "yes",
      phase: "idle",
      paused: false,
      friendPaused: false,
      hearing: false,
      notArriving: false,
    } as const;
    const take = (notice: "notThisMonth" | "notNow" | null) =>
      useCallStore.getState().take(X, { ...idle, notice });
    take("notThisMonth");
    const { rerender } = renderWithMantine(
      <OnlineCall game={X} ended={false} back={<button type="button">Back</button>} />,
    );
    expect(screen.getByTestId("online-call-notice")).toHaveTextContent("Voice hours are finished");
    expect(screen.getByTestId("online-call-support")).toBeVisible();
    expect(screen.queryByTestId("online-call-talk")).toBeNull();
    act(() => take(null));
    expect(screen.getByTestId("online-call-talk")).toBeEnabled();
    expect(screen.queryByTestId("online-call-support")).toBeNull();
    act(() => take("notNow"));
    expect(screen.getByTestId("online-call-talk")).toBeEnabled();
    expect(screen.queryByTestId("online-call-support")).toBeNull();
    act(() => take("notThisMonth"));
    rerender(<OnlineCall game={X} ended={false} />);
    expect(screen.getByTestId("online-call-talk")).toBeEnabled();
  });

  it("presses Talk on the game it is drawn for, and on the next game once the board changed", async () => {
    const calls: [string, CallAction][] = [];
    setOnlineBackend({
      call: async (game: string, action: CallAction) => {
        calls.push([game, action]);
      },
    } as unknown as OnlineBackend);
    const idle = {
      available: "yes",
      phase: "idle",
      paused: false,
      friendPaused: false,
      hearing: false,
      notArriving: false,
      notice: null,
    } as const;
    useCallStore.getState().take(X, idle);
    useCallStore.getState().take(Y, idle);
    const { rerender } = renderWithMantine(<OnlineCall game={X} ended={false} />);
    await act(async () => fireEvent.click(screen.getByTestId("online-call-talk")));
    // The board switches to another game: the bar is drawn for it, and a press goes there.
    rerender(<OnlineCall game={Y} ended={false} />);
    await act(async () => fireEvent.click(screen.getByTestId("online-call-talk")));
    expect(calls).toEqual([
      [X, "talk"],
      [Y, "talk"],
    ]);
  });
});
