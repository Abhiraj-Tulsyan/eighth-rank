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
  it("presses Talk on the game it is drawn for, and on the next game once the board changed", async () => {
    const calls: [string, CallAction][] = [];
    setOnlineBackend({
      call: async (game: string, action: CallAction) => {
        calls.push([game, action]);
      },
    } as unknown as OnlineBackend);
    useCallStore.getState().take({
      available: "yes",
      phase: "idle",
      muted: false,
      friendMuted: false,
      hearing: false,
      notArriving: false,
      notice: null,
    });
    useOnlineStore.setState({ gameId: X });
    renderWithMantine(<OnlineCall ended={false} />);
    await act(async () => fireEvent.click(screen.getByTestId("online-call-talk")));
    // The board switches to another game: the bar is drawn for it, and a press goes there.
    act(() => useOnlineStore.setState({ gameId: Y }));
    await act(async () => fireEvent.click(screen.getByTestId("online-call-talk")));
    expect(calls).toEqual([
      [X, "talk"],
      [Y, "talk"],
    ]);
  });
});
