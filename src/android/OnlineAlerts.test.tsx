// The phone's notices of online boards (OnlineAlerts.tsx): which one is shown, how long, and with one
// chime for one thing. What is news at all: src/features/online/news.test.ts.
import { act, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { setOnlineBackend } from "@/features/online/backend";
import { useOnlineStore } from "@/features/online/onlineStore";
import { setAudioBackend } from "@/features/sound/player";
import { mockCommands } from "@/lib/bindings";
import { installOnlineMock, type OnlineHooks } from "@/test/e2e/onlineMock";
import { renderWithMantine } from "@/test/render";
import { OnlineAlerts } from "./OnlineAlerts";

const store = () => useOnlineStore.getState();
const alert = () => screen.queryByTestId("phone-online-alert")?.textContent ?? null;
let hooks: OnlineHooks;
let played: string[];
const chimes = () => played.filter((kind) => kind === "chime").length;

beforeEach(() => {
  vi.useFakeTimers();
  mockCommands({ settingsSet: () => null, gamesSave: () => "row-1" });
  const mock = installOnlineMock(new URLSearchParams());
  hooks = mock.hooks;
  setOnlineBackend(mock.backend);
  played = [];
  setAudioBackend({ play: async ({ kind }) => void played.push(kind) });
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function friend(does: () => void) {
  await act(async () => does());
  await wait(10);
}
/** A code made and sent; it is a board of its own. */
async function code(color: "white" | "black") {
  store().openDialog();
  await wait(40);
  await store().createGame({ timeControl: { minutes: 5, increment: 3 }, color });
  await wait(10);
  store().keepWaiting();
}
async function move(from: string, to: string) {
  await act(async () => void store().tryMove(store().main as string, from as never, to as never));
  await wait(10);
}
const show = (playing: boolean) => renderWithMantine(<OnlineAlerts playing={playing} openPlay={() => {}} />);

it("a move takes the place of 'joined', not of a draw offer that is open", async () => {
  await code("black");
  show(false);
  await friend(() => hooks.friendJoins());
  expect(alert()).toMatch(/^Your friend joined/);
  await friend(() => hooks.friendMove("e2e4"));
  expect(alert()).toBe("Your move against your friend");
  await move("e7", "e5");
  await friend(() => hooks.friendOffersDraw());
  await friend(() => hooks.friendMove("g1f3"));
  expect(alert()).toBe("Your friend offers a draw");
  expect(chimes()).toBe(4);
});

it("a call covers a notice, whose time starts when the call is over; an offer gone by then is not said", async () => {
  await code("white");
  await friend(() => hooks.friendJoins());
  await move("e2", "e4");
  show(false);
  await friend(() => hooks.friendCalls());
  await friend(() => hooks.friendResigns());
  await wait(20_000);
  expect(alert()).toBe("Friend is calling");
  await friend(() => hooks.friendHangsUp());
  expect(alert()).toBe("You won! Your friend resigned · 1-0");
  await wait(4_000);
  expect(alert()).toBe("You won! Your friend resigned · 1-0");
  await wait(1_000);
  expect(alert()).toBeNull();

  await friend(() => hooks.friendCalls());
  await friend(() => hooks.friendOffersRematch());
  await friend(() => hooks.friendLeaves());
  await friend(() => hooks.friendHangsUp());
  expect(alert()).toBeNull();
});
