import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithMantine } from "@/test/render";
import { PromotionDialog } from "./PromotionDialog";

describe("PromotionDialog", () => {
  it("offers all four pieces in the mover's colour and reports the choice", async () => {
    const onChoose = vi.fn();
    renderWithMantine(<PromotionDialog opened color="black" onChoose={onChoose} onCancel={vi.fn()} />);

    for (const name of ["queen", "rook", "bishop", "knight"]) {
      expect(screen.getByRole("button", { name: `Promote to ${name}` })).toBeInTheDocument();
    }
    expect(screen.getByText("♛")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Promote to knight" }));
    expect(onChoose).toHaveBeenCalledWith("knight");
  });

  it("can be cancelled with Escape", async () => {
    const onCancel = vi.fn();
    renderWithMantine(<PromotionDialog opened color="white" onChoose={vi.fn()} onCancel={onCancel} />);
    expect(screen.getByText("♕")).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalled();
  });

  it("starts on the queen, so Enter promotes to it; the arrow keys and Tab reach the others", async () => {
    const onChoose = vi.fn();
    const onCancel = vi.fn();
    renderWithMantine(<PromotionDialog opened color="white" onChoose={onChoose} onCancel={onCancel} />);
    const piece = (name: string) => screen.getByRole("button", { name: `Promote to ${name}` });
    await waitFor(() => expect(piece("queen")).toHaveFocus());
    await userEvent.keyboard("{Enter}");
    expect(onChoose).toHaveBeenLastCalledWith("queen");
    await userEvent.keyboard("{ArrowRight}");
    expect(piece("rook")).toHaveFocus();
    await userEvent.tab();
    expect(piece("bishop")).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}{ArrowLeft} ");
    expect(onChoose).toHaveBeenLastCalledWith("knight"); // round from the queen
    expect(onChoose).toHaveBeenCalledTimes(2);
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("renders nothing when closed", () => {
    renderWithMantine(<PromotionDialog opened={false} color="white" onChoose={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Promote/ })).not.toBeInTheDocument();
  });
});
