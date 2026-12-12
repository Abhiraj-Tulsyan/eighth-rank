import { useEffect } from "react";
import { BasicsSection } from "./basics/BasicsSection";
import { ChampionshipsSection } from "./ChampionshipsSection";
import { DrawsSection } from "./draws/DrawsSection";
import { EndgamesSection } from "./EndgamesSection";
import { type LearnSection, useLearnStore } from "./learnStore";
import { OpeningsSection } from "./OpeningsSection";
import { TacticsSection } from "./tactics/TacticsSection";
import { BoardVisionSection } from "./vision/BoardVisionSection";

/** The Learn sections in menu order, each at its own address. */
export const LEARN_SECTIONS = [
  { id: "basics", to: "/learn/basics", label: "Basics" },
  { id: "tactics", to: "/learn/tactics", label: "Tactics and mates" },
  { id: "vision", to: "/learn/vision", label: "Board vision" },
  { id: "openings", to: "/learn/openings", label: "Openings" },
  { id: "endgames", to: "/learn/endgames", label: "Endgames" },
  { id: "draws", to: "/learn/draws", label: "Theoretical draws" },
  { id: "championships", to: "/learn/championships", label: "Championships" },
] as const satisfies readonly { id: LearnSection; to: `/learn/${LearnSection}`; label: string }[];

/**
 * One Learn section: the basics, tactics and mates, board vision, openings,
 * endgames, theoretical draws, or championship games (the World Championship
 * matches, World Rapid and World Blitz). It is remembered as the one opened
 * last, so Learn in the menu comes back to it; each keeps its own state in its store.
 */
export function LearnPage({ section }: { section: LearnSection }) {
  useEffect(() => {
    useLearnStore.setState({ section });
  }, [section]);
  switch (section) {
    case "basics":
      return <BasicsSection />;
    case "tactics":
      return <TacticsSection />;
    case "vision":
      return <BoardVisionSection />;
    case "openings":
      return <OpeningsSection />;
    case "endgames":
      return <EndgamesSection />;
    case "draws":
      return <DrawsSection />;
    case "championships":
      return <ChampionshipsSection />;
  }
}
