import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FriendWords } from "./FriendWords";
import classes from "./Online.module.css";

describe("FriendWords", () => {
  it("puts a name that begins the words apart, so only the name is shortened; the words stay whole", () => {
    const { container } = render(
      <FriendWords words="Bartholomew Fitzgera won!" name="Bartholomew Fitzgera" />,
    );
    expect(container.textContent).toBe("Bartholomew Fitzgera won!");
    expect(container.querySelector(`.${classes.friendWordsName}`)?.textContent).toBe("Bartholomew Fitzgera");
    expect(container.querySelector(`.${classes.friendWordsRest}`)?.textContent).toBe(" won!");
  });

  it("shows other words as they are: no name, or words that do not begin with it", () => {
    for (const [words, name] of [
      ["Friend's move", null],
      ["Your move", "Asha"],
      ["Waiting for a friend", "Asha"],
    ] as const) {
      const { container, unmount } = render(<FriendWords words={words} name={name} />);
      expect(container.textContent).toBe(words);
      expect(container.querySelector(`.${classes.friendWordsName}`)).toBeNull();
      unmount();
    }
  });
});
