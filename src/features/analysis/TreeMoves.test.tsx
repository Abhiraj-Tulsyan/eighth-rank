import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, onTestFinished, vi } from "vitest";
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

  it.each([true, false])(
    "groups every grade with its move, including side lines (phone %s)",
    async (phone) => {
      const onSelect = vi.fn();
      const marks = [
        ["e2e4", "e4", "best", "★"],
        ["e2e4 e7e5", "e5", "excellent", "!"],
        ["e2e4 c7c5", "c5", "blunder", "??"],
        ["e2e4 c7c5 g1f3", "Nf3", "good", "✓"],
      ] as const;
      renderWithMantine(
        <TreeMoves
          phone={phone}
          tree={exampleTree()}
          current="e2e4"
          onSelect={onSelect}
          qualityOf={(id) => marks.find(([key]) => id === key)?.[2] ?? null}
        />,
      );
      expect(screen.getAllByTestId("move-quality")).toHaveLength(marks.length);
      for (const [id, san, , symbol] of marks) {
        const move = screen.getAllByRole("button", { name: san }).find((el) => el.dataset.node === id);
        const grade = within(move as HTMLElement).getByTestId("move-quality");
        expect(grade).toHaveTextContent(symbol);
        await userEvent.click(grade);
        expect(onSelect).toHaveBeenLastCalledWith(id);
      }
    },
  );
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

it("keeps the selected phone explanation separate from the scrollable moves and clears it on navigation", () => {
  const tree = exampleTree();
  const props = {
    phone: true,
    tree,
    onSelect: vi.fn(),
    coach: { id: "e2e4 e7e5", text: "d4 was better.", key: "better" },
  };
  const { rerender } = renderWithMantine(<TreeMoves {...props} current={props.coach.id} />);
  expect(screen.getByTestId("coach")).toHaveTextContent("d4 was better.");
  expect(screen.getByLabelText("Moves")).not.toContainElement(screen.getByTestId("coach"));
  expect(screen.getByText("c5")).toBeEnabled();
  rerender(<TreeMoves {...props} current="e2e4" />);
  expect(screen.queryByTestId("coach")).toBeNull();
});

it("keeps the shown move in view in the phone's line when marks widen it, but not once it was scrolled by hand", () => {
  // jsdom lays nothing out: each scroll to the move is counted, and moves the line a little further.
  const strip = () => screen.getByLabelText("Moves").parentElement as HTMLElement;
  const toMove = vi.fn(() => {
    strip().scrollLeft += 100;
  });
  HTMLElement.prototype.scrollIntoView = toMove;
  onTestFinished(() => void Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView"));
  const marked = (n: number) => (id: string) => (id.split(" ").length <= n ? ("good" as const) : null);
  const props = { phone: true, tree: exampleTree(), onSelect: vi.fn() };
  const { rerender } = renderWithMantine(<TreeMoves {...props} current="e2e4 e7e5" qualityOf={marked(0)} />);
  toMove.mockClear();
  rerender(<TreeMoves {...props} current="e2e4 e7e5" qualityOf={marked(1)} />);
  expect(toMove).toHaveBeenCalled(); // a mark came: the move is put back in view
  strip().scrollLeft = 20; // by hand
  toMove.mockClear();
  rerender(<TreeMoves {...props} current="e2e4 e7e5" qualityOf={marked(2)} />);
  expect(toMove).not.toHaveBeenCalled();
  expect(strip().scrollLeft).toBe(20);
  rerender(<TreeMoves {...props} current="e2e4" qualityOf={marked(2)} />);
  expect(toMove).toHaveBeenCalled(); // another move is shown: it comes into view as ever
});
