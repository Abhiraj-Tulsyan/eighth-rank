import { act, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { renderWithMantine } from "@/test/render";
import { ClockBar } from "./ClockBar";
import { newClock, pressClock } from "./clock";

describe("ClockBar", () => {
  it("shows the side and its time; a clock that is not running never redraws", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onFlag = vi.fn();
    renderWithMantine(
      <ClockBar color="white" clock={newClock({ minutes: 5, increment: 3 })} toMove onFlag={onFlag} />,
    );
    expect(screen.getByTestId("clock-white")).toHaveTextContent("White5:00");
    expect(screen.getByRole("timer", { name: "White's clock" })).toHaveTextContent("5:00");
    expect(screen.getByTestId("clock-white")).toHaveAttribute("data-to-move");
    expect(screen.getByTestId("clock-white")).not.toHaveAttribute("data-running");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(screen.getByRole("timer")).toHaveTextContent("5:00");
    expect(onFlag).not.toHaveBeenCalled();
  });

  it("the running clock counts down, in tenths under ten seconds, and calls the flag once at zero", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const onFlag = vi.fn();
    const clock = pressClock(newClock({ minutes: 1, increment: 0 }), "white", 0); // Black's runs
    renderWithMantine(<ClockBar color="black" clock={clock} toMove onFlag={onFlag} />);
    const time = screen.getByRole("timer", { name: "Black's clock" });
    expect(time).toHaveTextContent("1:00");
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(time).toHaveTextContent("0:59");
    await act(() => vi.advanceTimersByTimeAsync(49_000));
    expect(time).toHaveTextContent("0:10");
    expect(screen.getByTestId("clock-black")).not.toHaveAttribute("data-low");
    await act(() => vi.advanceTimersByTimeAsync(5_501)); // 5.498 s left
    expect(time).toHaveTextContent("0:05.4");
    expect(screen.getByTestId("clock-black")).toHaveAttribute("data-low");
    await act(() => vi.advanceTimersByTimeAsync(5_497)); // 1 ms left
    expect(time).toHaveTextContent("0:00.0");
    expect(screen.getByTestId("clock-black")).not.toHaveAttribute("data-out");
    expect(onFlag).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(2));
    expect(screen.getByTestId("clock-black")).toHaveAttribute("data-out");
    expect(onFlag).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(onFlag).toHaveBeenCalledTimes(1);
  });

  it("shows the right time at once when the window comes back (timers wait while it is hidden)", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const clock = pressClock(newClock({ minutes: 5, increment: 0 }), "black", 0); // White's runs
    renderWithMantine(<ClockBar color="white" clock={clock} toMove onFlag={vi.fn()} />);
    // Half a minute passes and no timer fires (as in a window in the background).
    vi.setSystemTime(30_000);
    expect(screen.getByRole("timer")).toHaveTextContent("5:00");
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(screen.getByRole("timer")).toHaveTextContent("4:30");
  });

  it("names the players when asked (an online game: you and your friend)", () => {
    const clock = newClock({ minutes: 5, increment: 3 });
    renderWithMantine(
      <ClockBar
        color="black"
        clock={clock}
        toMove={false}
        onFlag={vi.fn()}
        name="Friend"
        timerLabel="Your friend's clock"
      />,
    );
    expect(screen.getByTestId("clock-black")).toHaveTextContent("Friend");
    expect(screen.getByRole("timer", { name: "Your friend's clock" })).toHaveTextContent("5:00");
  });

  it("reports a clock at zero once, however often the page around it is drawn again", () => {
    vi.useFakeTimers();
    vi.setSystemTime(61_000);
    const onFlag = vi.fn();
    const clock = pressClock(newClock({ minutes: 1, increment: 0 }), "white", 0); // Black's ran out at 60 s
    const { rerender } = renderWithMantine(<ClockBar color="black" clock={clock} toMove onFlag={onFlag} />);
    expect(onFlag).toHaveBeenCalledTimes(1);
    // The page is drawn again (another clock, a store) while the game waits for the flag to be settled.
    for (const toMove of [false, true, true]) {
      rerender(<ClockBar color="black" clock={clock} toMove={toMove} onFlag={onFlag} />);
    }
    expect(onFlag).toHaveBeenCalledTimes(1);
    // The same clock run, as a new object with the same values: still once.
    rerender(
      <ClockBar
        color="black"
        clock={{ ...clock, running: clock.running && { ...clock.running } }}
        toMove
        onFlag={onFlag}
      />,
    );
    expect(onFlag).toHaveBeenCalledTimes(1);
    // A new run of that clock that runs out again is reported again.
    const again = pressClock(pressClock(clock, "black", 61_000), "white", 62_000);
    vi.setSystemTime(200_000);
    rerender(<ClockBar color="black" clock={again} toMove onFlag={onFlag} />);
    expect(onFlag).toHaveBeenCalledTimes(2);
  });
});
