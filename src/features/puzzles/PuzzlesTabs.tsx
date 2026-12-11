/**
 * Puzzles has two tabs: the lichess puzzles, and your own (positions from
 * your games, made by the game review), with how many are due today.
 */
import { Badge, Tabs } from "@mantine/core";
import { MyPuzzlesSection } from "@/features/myPuzzles/MyPuzzlesSection";
import { type PuzzlesTab, useMyPuzzlesStore } from "@/features/myPuzzles/myPuzzlesStore";
import { PuzzlesPage } from "./PuzzlesPage";
import classes from "./PuzzlesPage.module.css";

function PuzzlesTabList() {
  const tab = useMyPuzzlesStore((s) => s.tab);
  const due = useMyPuzzlesStore((s) => s.dueCount);
  return (
    <Tabs value={tab} onChange={(value) => value && useMyPuzzlesStore.getState().setTab(value as PuzzlesTab)}>
      <Tabs.List aria-label="Puzzles" grow>
        <Tabs.Tab value="lichess" className={classes.tab}>
          Lichess puzzles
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
      </Tabs.List>
    </Tabs>
  );
}

/** The Puzzles page: the open tab's puzzles. */
export function PuzzlesSection({ seed }: { seed?: () => number }) {
  const tab = useMyPuzzlesStore((s) => s.tab);
  const tabs = <PuzzlesTabList />;
  return tab === "mine" ? <MyPuzzlesSection tabs={tabs} /> : <PuzzlesPage seed={seed} tabs={tabs} />;
}
