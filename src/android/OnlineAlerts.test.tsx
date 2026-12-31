// The phone's notices of online boards (OnlineAlerts.tsx): which one is shown, how long, and with one
// chime for one thing. What is news at all: src/features/online/news.test.ts.
import { act, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { type OnlineLogEntry, setOnlineBackend } from "@/features/online/backend";
import { boardOfFen } from "@/features/online/board";
import { PhoneBoards } from "@/features/online/OnlineBoards";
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
const phone = (playing: boolean) => (
  <>
    {playing && <PhoneBoards />}
    <OnlineAlerts playing={playing} openPlay={() => {}} />
  </>
);
const show = (playing: boolean) => renderWithMantine(phone(playing));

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

it("a notice seen on its own board while another board rings is not said again", async () => {
  await code("white");
  await friend(() => hooks.friendJoins());
  await move("e2", "e4");
  await code("white");
  await friend(() => hooks.friendJoins());
  const [first, second] = store().order as [string, string];
  const { rerender } = show(false);
  hooks.select(1);
  await friend(() => hooks.friendResigns());
  expect(alert()).toBe("You won! Your friend resigned · 1-0Board 1");
  hooks.select(2);
  await friend(() => hooks.friendCalls());
  act(() => store().show(first));
  rerender(phone(true));
  await wait(1_000);
  expect(alert()).toBe("Friend is callingBoard 2");
  act(() => store().show(second));
  await wait(10);
  expect(alert()).toBeNull();
  await friend(() => hooks.friendHangsUp());
  expect(alert()).toBeNull();
});

it("with the boards on the screen: one chime for one thing on another board, none for a friend who joins", async () => {
  // Board 1: Black mates with the next move. Board 2 is the main board.
  await code("white");
  await friend(() => hooks.friendJoins());
  await move("f2", "f3");
  await friend(() => hooks.friendMove("e7e5"));
  await move("g2", "g4");
  await code("black");
  show(true);
  await friend(() => hooks.friendJoins());
  expect(alert()).toMatch(/^Your friend joined/);
  expect(chimes()).toBe(0);
  const [first, second] = store().order as [string, string];
  act(() => store().show(second));
  hooks.select(1);
  await friend(() => hooks.friendMove("d8h4"));
  expect(alert()).toBe("Your friend won. Checkmate · 0-1Board 1");
  expect(chimes()).toBe(1);

  // A move, and an offer in the same log.
  act(() => store().show(first));
  hooks.select(2);
  const said = (seq: number, message: OnlineLogEntry["message"]): OnlineLogEntry => ({
    mine: false,
    seq,
    stamp: Date.now() + seq,
    delivered: true,
    message,
  });
  const board = boardOfFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  const entries = [
    said(1, { type: "move", ply: 0, uci: "e2e4", thinkMs: 0, board }),
    said(2, { type: "drawOffer", ply: 1 }),
  ];
  const event = { type: "log", game: 1, entries, settled: true, horizon: null, friendBoard: null } as const;
  const flow = store().boards[second]?.flow as number;
  await friend(() => store().take({ game: second, life: 1, event }, flow));
  expect(alert()).toBe("Your friend offers a drawBoard 2");
  expect(chimes()).toBe(2);
});
