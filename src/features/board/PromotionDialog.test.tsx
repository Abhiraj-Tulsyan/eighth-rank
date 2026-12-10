import { screen } from "@testing-library/react";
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

  it("renders nothing when closed", () => {
    renderWithMantine(<PromotionDialog opened={false} color="white" onChoose={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.queryByRole("button", { name: /Promote/ })).not.toBeInTheDocument();
  });
});
