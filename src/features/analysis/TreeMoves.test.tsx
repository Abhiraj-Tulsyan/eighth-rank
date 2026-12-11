import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { renderWithMantine } from "@/test/render";
import { TreeMoves } from "./TreeMoves";
import { newTree, play, playLine, ROOT } from "./tree";

/** The list as words, e.g. "1. e4 e5 (1... c5) 2. Nf3". */
function words() {
  const out: string[] = [];
  const walk = document.createTreeWalker(screen.getByLabelText("Moves"), NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const t = walk.currentNode.textContent?.trim();
    if (t) out.push(t);
  }
  return out.join(" ").replace(/\( /g, "(").replace(/ \)/g, ")");
}

function exampleTree() {
  let { tree } = playLine(newTree(), ROOT, ["e2e4", "e7e5", "g1f3"]);
  tree = (play(tree, "e2e4", "c7c5") ?? { tree }).tree;
  tree = (play(tree, "e2e4 c7c5", "g1f3") ?? { tree }).tree;
  return tree;
}

describe("TreeMoves", () => {
  it("says how to start when there are no moves", () => {
    renderWithMantine(<TreeMoves tree={newTree()} current={ROOT} onSelect={() => undefined} />);
    expect(screen.getByText(/Move any piece to start/)).toBeInTheDocument();
  });

  it("prints side lines in brackets after the move they replace, with move numbers", () => {
    renderWithMantine(<TreeMoves tree={exampleTree()} current={ROOT} onSelect={() => undefined} />);
    const list = screen.getByLabelText("Moves");
    const sans = within(list)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(sans).toEqual(["e4", "e5", "c5", "Nf3", "Nf3"]);
    expect(words()).toBe("1. e4 e5 (1... c5 2. Nf3) 2. Nf3");
  });

  it("marks the current move and reports clicks", async () => {
    const onSelect = vi.fn();
    renderWithMantine(<TreeMoves tree={exampleTree()} current="e2e4 c7c5" onSelect={onSelect} />);
    const marked = screen.getByLabelText("Moves").querySelector("[data-current]");
    expect(marked?.getAttribute("data-node")).toBe("e2e4 c7c5");
    await userEvent.click(screen.getAllByRole("button", { name: "Nf3" })[1] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("e2e4 e7e5 g1f3");
  });

  it("shows each move's mark right after it, for both sides", () => {
    const marks: Record<string, "best" | "blunder"> = { e2e4: "best", "e2e4 c7c5": "blunder" };
    renderWithMantine(
      <TreeMoves
        tree={exampleTree()}
        current={ROOT}
        onSelect={() => undefined}
        qualityOf={(id) => marks[id] ?? null}
      />,
    );
    const shown = screen
      .getAllByTestId("move-quality")
      .map((m) => [m.previousElementSibling?.textContent, m.textContent]);
    expect(shown).toEqual([
      ["e4", "★"],
      ["c5", "??"],
    ]);
  });
});

describe("TreeMoves with the coach", () => {
  it("puts the coach's sentence right after the move it explains, and numbers the next move again", () => {
    renderWithMantine(
      <TreeMoves
        tree={exampleTree()}
        current="e2e4 e7e5"
        onSelect={() => undefined}
        coach={{
          id: "e2e4 e7e5",
          text: "Nf3 was better: your winning chances went from 50% to 44%.",
          key: "better",
        }}
      />,
    );
    const coach = screen.getByTestId("coach");
    expect(coach).toHaveAttribute("data-key", "better");
    expect(words()).toBe(
      "1. e4 e5 Nf3 was better: your winning chances went from 50% to 44%. (1... c5 2. Nf3) 2. Nf3",
    );
  });

  it("shows nothing without a sentence", () => {
    renderWithMantine(<TreeMoves tree={exampleTree()} current="e2e4 e7e5" onSelect={() => undefined} />);
    expect(screen.queryByTestId("coach")).toBeNull();
  });
});
