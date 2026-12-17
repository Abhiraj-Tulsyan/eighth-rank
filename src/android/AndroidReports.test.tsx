import { act, fireEvent, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ErrorReportDialog } from "@/features/errors/ErrorReportDialog";
import { useErrorReportStore } from "@/features/errors/errorReportStore";
import { type ErrorReport, nativeErrorReports, setErrorReportBackend } from "@/features/errors/errorReports";
import { renderWithMantine } from "@/test/render";

const report: ErrorReport = {
  schema: 1,
  test: false,
  app: { version: "0.9.1", os: "android", osVersion: "16", arch: "aarch64", installKind: "other" },
  error: { kind: "js", module: "play", message: "Example error", stack: "", fingerprint: "0123456789abcdef" },
};

async function open(githubOnly = false) {
  const send = vi.fn<typeof nativeErrorReports.send>();
  setErrorReportBackend({
    ...nativeErrorReports,
    send,
    prepare: async () => report,
    pending: async () => [],
    onPending: async () => () => {},
  });
  renderWithMantine(<ErrorReportDialog githubOnly={githubOnly} />);
  await act(async () => useErrorReportStore.getState().capture("js", "play", new Error("Example error")));
  return send;
}

it("the Android report is public only after consent and a confirmed delivery", async () => {
  const send = await open();
  expect(screen.getByText(/Send a report to the developers/)).toBeVisible();
  expect(screen.getByText("This report will help us improve 8th Rank.")).toBeVisible();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(screen.getByText("What goes to GitHub"));
  expect(screen.getByRole("button", { name: "What goes to GitHub" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  expect(screen.getByTestId("error-report-json")).toHaveTextContent("Example error");
  expect(send).not.toHaveBeenCalled();
  send.mockRejectedValueOnce(new Error("Offline"));
  fireEvent.click(screen.getByText("Send report"));
  expect(await screen.findByTestId("error-report-failed")).toHaveTextContent("Offline");
  expect(screen.queryByTestId("error-report-sent")).toBeNull();
  type Receipt = Awaited<ReturnType<typeof nativeErrorReports.send>>;
  let confirm!: (receipt: Receipt) => void;
  send.mockReturnValueOnce(
    new Promise<Receipt>((resolve) => {
      confirm = resolve;
    }),
  );
  fireEvent.click(screen.getByText("Try again"));
  expect(screen.getByText("Sending…").closest("button")).toBeDisabled();
  expect(screen.getByText("Don't send").closest("button")).toBeDisabled();
  expect(send).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenLastCalledWith(report);
  await act(async () =>
    confirm({
      issue: 123,
      url: "https://github.com/Abhiraj-Tulsyan/eighth-rank/issues/123",
      repeat: false,
    }),
  );
  expect(screen.getByTestId("error-report-sent")).toHaveTextContent("#123");
  expect(screen.getByText("Report sent")).toBeVisible();
});

it("declining on Android dismisses the question without sending anything", async () => {
  const send = await open();
  fireEvent.click(screen.getByText("Don't send"));
  expect(send).not.toHaveBeenCalled();
  expect(useErrorReportStore.getState().status.kind).toBe("idle");
});

it("a preview offers a GitHub draft instead of calling a disabled send command", async () => {
  const send = await open(true);
  expect(screen.getByText("Review on GitHub")).toBeVisible();
  expect(screen.queryByText("Send report")).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
