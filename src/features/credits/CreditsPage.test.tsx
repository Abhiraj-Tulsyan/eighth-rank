import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { setLinkOpener } from "@/lib/links";
import { renderWithMantine } from "@/test/render";
import { CreditsPage } from "./CreditsPage";
import { CREDIT_GROUPS } from "./credits";
import libraries from "./libraries.json";

describe("the Credits page", () => {
  it("lists every credit by group, each with its source and licence", () => {
    renderWithMantine(<CreditsPage />);
    expect(screen.getByRole("heading", { name: "Credits" })).toBeInTheDocument();
    for (const group of CREDIT_GROUPS) {
      const list = screen.getByRole("list", { name: group.title });
      expect(within(list).getAllByTestId("credit")).toHaveLength(group.credits.length);
    }
    const games = screen.getByRole("list", { name: "Games, puzzles and openings" });
    const broadcasts = within(games).getByText("lichess.org broadcasts").closest("li") as HTMLElement;
    expect(within(broadcasts).getByRole("link", { name: /lichess\.org\/broadcast/ })).toHaveAttribute(
      "href",
      "https://lichess.org/broadcast",
    );
    expect(within(broadcasts).getByTestId("credit-licence")).toHaveTextContent("Licence: CC BY-SA 4.0");
    expect(broadcasts).toHaveTextContent("8th Rank's copy of these games is also under CC BY-SA 4.0.");
    // A licence with no text to link to is plain text.
    const sounds = screen.getByText("Sounds").closest("li") as HTMLElement;
    expect(within(sounds).getByTestId("credit-licence")).toHaveTextContent(
      "Licence: Used with written permission held by the project owner",
    );
    expect(within(within(sounds).getByTestId("credit-licence")).queryByRole("link")).toBeNull();
  });

  it("opens a licence in the browser through the app's link check", async () => {
    const opened: string[] = [];
    setLinkOpener(async (url) => {
      opened.push(url);
    });
    renderWithMantine(<CreditsPage />);
    const games = screen.getByRole("list", { name: "Games, puzzles and openings" });
    const broadcasts = within(games).getByText("lichess.org broadcasts").closest("li") as HTMLElement;
    await userEvent.click(within(broadcasts).getByRole("link", { name: /CC BY-SA 4\.0/ }));
    expect(opened).toEqual(["https://creativecommons.org/licenses/by-sa/4.0/"]);
  });

  it("shows every open-source library once its list is opened", async () => {
    renderWithMantine(<CreditsPage />);
    expect(screen.queryByRole("table", { name: "Rust crates" })).toBeNull();
    await userEvent.click(screen.getByTestId("credits-libraries"));
    const rust = await screen.findByRole("table", { name: "Rust crates" });
    expect(within(rust).getAllByRole("row")).toHaveLength(libraries.rust.length + 1); // and the header
    const js = screen.getByRole("table", { name: "JavaScript packages" });
    const chessops = within(js).getByRole("cell", { name: "chessops" }).closest("tr") as HTMLElement;
    expect(
      within(chessops)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["chessops", "0.15.2", "GPL-3.0-or-later"]);
    expect(screen.getByRole("heading", { name: `Rust (${libraries.rust.length})` })).toBeInTheDocument();
  });
});
