/**
 * Puzzles has three tabs: the lichess puzzles; My puzzles (positions from
 * your games, made by the game review), with how many are due today; and
 * Made by you (puzzles you set up yourself, and "New puzzle").
 */
import { Badge, Tabs } from "@mantine/core";
import { CustomPuzzlesSection } from "@/features/customPuzzles/CustomPuzzlesSection";
import { MyPuzzlesSection } from "@/features/myPuzzles/MyPuzzlesSection";
import { type PuzzlesTab, useMyPuzzlesStore } from "@/features/myPuzzles/myPuzzlesStore";
import { PuzzlesPage } from "./PuzzlesPage";
import classes from "./PuzzlesPage.module.css";

export function PuzzlesTabList({ phone = false }: { phone?: boolean }) {
  const tab = useMyPuzzlesStore((s) => s.tab);
  const due = useMyPuzzlesStore((s) => s.dueCount);
  return (
    <Tabs value={tab} onChange={(value) => value && useMyPuzzlesStore.getState().setTab(value as PuzzlesTab)}>
      <Tabs.List aria-label="Puzzles" grow>
        <Tabs.Tab value="lichess" className={classes.tab}>
          {phone ? "Practice" : "Lichess puzzles"}
        </Tabs.Tab>
        <Tabs.Tab
          value="mine"
          className={classes.tab}
          rightSection={
            due ? (
              <Badge size="sm" circle data-testid="my-puzzles-due" aria-label={`${due} due today`}>
                {due}
              </Badge>
            ) : null
          }
        >
          My puzzles
        </Tabs.Tab>
        <Tabs.Tab value="made" className={classes.tab}>
          Made by you
        </Tabs.Tab>
      </Tabs.List>
    </Tabs>
  );
}

/** The Puzzles page: the open tab's puzzles. */
export function PuzzlesSection({ seed, phone = false }: { seed?: () => number; phone?: boolean }) {
  const tab = useMyPuzzlesStore((s) => s.tab);
  const tabs = phone ? null : <PuzzlesTabList />;
  if (tab === "mine") return <MyPuzzlesSection tabs={tabs} phone={phone} />;
  if (tab === "made") return <CustomPuzzlesSection tabs={tabs} phone={phone} />;
  return <PuzzlesPage phone={phone} seed={seed} tabs={tabs} />;
}
