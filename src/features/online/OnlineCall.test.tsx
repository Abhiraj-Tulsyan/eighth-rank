import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithMantine } from "@/test/render";
import { type CallAction, type OnlineBackend, setOnlineBackend } from "./backend";
import { useCallStore } from "./callStore";
import { OnlineCall } from "./OnlineCall";

const X = "0000000000000000000000000000000a";
const Y = "0000000000000000000000000000000b";

afterEach(() => setOnlineBackend(undefined));

describe("the call bar", () => {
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
