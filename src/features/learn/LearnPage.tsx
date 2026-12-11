import { Tabs } from "@mantine/core";
import { BasicsSection } from "./basics/BasicsSection";
import { ChampionshipsSection } from "./ChampionshipsSection";
import { EndgamesSection } from "./EndgamesSection";
import classes from "./LearnPage.module.css";
import { type LearnTab, useLearnStore } from "./learnStore";
import { OpeningsSection } from "./OpeningsSection";
import { BoardVisionSection } from "./vision/BoardVisionSection";

const TABS: { value: LearnTab; label: string }[] = [
  { value: "basics", label: "Basics" },
  { value: "vision", label: "Board vision" },
  { value: "openings", label: "Openings" },
  { value: "endgames", label: "Endgames" },
  { value: "championships", label: "World Championships" },
];

/** Learn: the basics, board vision, openings, endgames, and World Championship games. */
export function LearnPage() {
  const tab = useLearnStore((s) => s.tab);
  const tabs = (
    <Tabs value={tab} onChange={(value) => value && useLearnStore.setState({ tab: value as LearnTab })}>
      <Tabs.List aria-label="Learn" className={classes.tabList}>
        {TABS.map((t) => (
          <Tabs.Tab key={t.value} value={t.value} px={6} className={classes.tab}>
            {t.label}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs>
  );
  switch (tab) {
    case "basics":
      return <BasicsSection tabs={tabs} />;
    case "vision":
      return <BoardVisionSection tabs={tabs} />;
    case "openings":
      return <OpeningsSection tabs={tabs} />;
    case "endgames":
      return <EndgamesSection tabs={tabs} />;
    case "championships":
      return <ChampionshipsSection tabs={tabs} />;
  }
}
