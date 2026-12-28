import type { Channel } from "@tauri-apps/api/core";
import { mockIPC } from "@tauri-apps/api/mocks";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { nativeOnline, setOnlineBackend } from "@/features/online/backend";
import { OnlineDialog } from "@/features/online/OnlineDialog";
import { useOnlineStore } from "@/features/online/onlineStore";
import { useClassroom } from "@/features/sessions/classroom";
import { SessionsPage } from "@/features/sessions/SessionsPage";
import { setLinkOpener } from "@/lib/links";
import { renderWithMantine } from "@/test/render";
import { PhoneUpdate, updatePhone } from "./PhoneUpdate";

type Install = { percent: (n: number) => void; fail: (code: string) => void; done: () => void };

/** Android and Rust: a newer version is there, and each install waits for the test. */
function android(others: Record<string, () => unknown> = {}) {
  const calls: string[] = [];
  const installs: Install[] = [];
  mockIPC((command, args) => {
    if (command === "android_update_cancel") return void calls.push("cancel");
    if (command !== "android_update") return others[command]?.();
    const { install, onProgress } = args as { install: boolean; onProgress: Channel<number> };
    calls.push(install ? "install" : "check");
    if (!install) return "available";
    return new Promise((resolve, reject) => {
      installs.push({
        percent: (n) => onProgress.onmessage(n),
        fail: reject,
        done: () => resolve("available"),
      });
    });
  });
  return { calls, installs };
}
const update = () => screen.findByRole("dialog", { name: "Update 8th Rank" });
/** The dialog fades in. */
const sees = (text: string | RegExp) => waitFor(() => expect(screen.getByText(text)).toBeVisible());
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

describe("updating the GitHub copy", () => {
  it("shows the download, then that Android installs it and closes the app", async () => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    expect(screen.queryByRole("dialog")).toBeNull();
    act(() => void updatePhone());
    const dialog = await update();
    await sees("Looking for the newest version…");
    await waitFor(() => expect(installs).toHaveLength(1));
    expect(calls).toEqual(["check", "install"]);
    act(() => installs[0]?.percent(42));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Downloading, 42%. It is about 200 MB, so Wi-Fi is best.",
    );
    expect(within(dialog).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    act(() => installs[0]?.percent(100));
    expect(within(dialog).getByRole("status")).toHaveTextContent(
      "Android is installing it, and may ask you first. 8th Rank closes when it is done: open it again.",
    );
    // Too late to cancel: Android has the file.
    expect(within(dialog).queryByRole("button", { name: "Cancel" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await closed();
    expect(calls).toEqual(["check", "install"]);
  });

  it("Android's refusal stays, also when it comes before the end of the download is told", async () => {
    const { installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(99));
    act(() => installs[0]?.fail("failed"));
    await sees("Android did not install the update.");
    act(() => installs[0]?.percent(100));
    expect(screen.getByRole("alert")).toHaveTextContent("Android did not install the update.");
    expect(screen.queryByText(/^Android is installing it/)).toBeNull();
  });

  it("Cancel stops the download, and what still comes of it shows nothing", async () => {
    const { calls, installs } = android();
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    act(() => installs[0]?.percent(7));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await closed();
    expect(calls).toEqual(["check", "install", "cancel"]);
    act(() => installs[0]?.percent(8));
    expect(screen.queryByRole("dialog")).toBeNull();
    // A second update is running when the first one's end arrives.
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(2));
    act(() => installs[1]?.percent(3));
    await act(async () => installs[0]?.fail("cancelled"));
    await sees(/^Downloading, 3%/);
  });

  it.each([
    ["network", "The download stopped. Check your connection."],
    ["space", "There is not enough free space on this phone for the update."],
    ["failed", "Android did not install the update."],
    ["Could not identify the installer.", "Could not identify the installer."],
  ])("%s: says why, and Try again starts over", async (code, reason) => {
    const { installs } = android();
    const open = vi.fn(async () => {});
    setLinkOpener(open);
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await waitFor(() => expect(installs).toHaveLength(1));
    await act(async () => installs[0]?.fail(code));
    await sees(reason);
    fireEvent.click(screen.getByText("Download it from GitHub instead"));
    expect(open).toHaveBeenCalledWith("https://github.com/Abhiraj-Tulsyan/eighth-rank/releases");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(installs).toHaveLength(2));
    expect(screen.queryByText(reason)).toBeNull();
  });

  it.each(["cancelled", "done"])(
    "Android's question answered No, or Google Play opened: %s closes it",
    async (end) => {
      const { installs } = android();
      renderWithMantine(<PhoneUpdate />);
      act(() => void updatePhone());
      await update();
      await waitFor(() => expect(installs).toHaveLength(1));
      await act(async () => (end === "done" ? installs[0]?.done() : installs[0]?.fail(end)));
      await closed();
    },
  );

  it("never interrupts a session: it says what to finish first", async () => {
    const { calls } = android();
    useClassroom.setState({ phase: "live" });
    renderWithMantine(<PhoneUpdate />);
    act(() => void updatePhone());
    await sees("Finish your online game, call or session before updating.");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await closed();
  });
});

describe("an old copy that wants to go online", () => {
  function openDialog(gate: () => Promise<object>) {
    setOnlineBackend({ ...nativeOnline, gate: gate as never });
    renderWithMantine(
      <>
        <OnlineDialog phone onUpdate={updatePhone} />
        <PhoneUpdate />
      </>,
    );
    act(() => useOnlineStore.getState().openDialog());
  }

  it("Online: Update closes the question and starts the update", async () => {
    const { calls } = android();
    openDialog(async () => ({
      kind: "updateNeeded",
      update: { version: "0.9.9", currentVersion: "0.9.8" },
    }));
    await sees("Online play needs the newest 8th Rank (0.9.9). You have 0.9.8.");
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await update();
    expect(useOnlineStore.getState().dialogOpen).toBe(false);
    await waitFor(() => expect(calls).toEqual(["check", "install"]));
  });

  it("Online: a check that failed has Retry, which asks again, and no Update", async () => {
    const reason = "Could not check the latest 8th Rank release. Check your connection and try again.";
    const gate = vi
      .fn<() => Promise<object>>()
      .mockResolvedValueOnce({ kind: "checkFailed", reason })
      .mockResolvedValueOnce({ kind: "ok", version: "0.9.8" });
    openDialog(gate);
    await sees(reason);
    expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await sees("Create a game");
    expect(gate).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["update", "Going online needs the newest 8th Rank (0.9.9). You have 0.9.8."],
    ["online", "Could not check the latest 8th Rank release. Check your connection and try again."],
  ])("Sessions: a refusal of the kind %s", async (kind, message) => {
    const { calls } = android({ classroom_open: () => Promise.reject({ kind, message }) });
    renderWithMantine(
      <>
        <SessionsPage studentOnly onUpdate={updatePhone} />
        <PhoneUpdate />
      </>,
    );
    fireEvent.change(screen.getByTestId("session-code-input"), { target: { value: "7KQ2-M9XA-3FD8" } });
    fireEvent.click(screen.getByTestId("session-join"));
    expect(await screen.findByTestId("session-error")).toHaveTextContent(message);
    if (kind !== "update") return void expect(screen.queryByRole("button", { name: "Update" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    await update();
    await waitFor(() => expect(calls).toEqual(["check", "install"]));
  });
});
