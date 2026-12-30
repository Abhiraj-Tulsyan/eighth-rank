import { Alert, Loader } from "@mantine/core";
import {
  IconArrowLeft,
  IconBook,
  IconChartGridDots,
  IconChessKing,
  IconChessKnight,
  IconChessRook,
  IconChevronRight,
  IconEye,
  IconTrophy,
} from "@tabler/icons-react";
import { useEffect, useState } from "react";
import { useAppStore } from "@/app/appStore";
import { LEARN_SECTIONS, LearnPage } from "@/features/learn/LearnPage";
import { TouchLessons } from "@/features/learn/LearnShell";
import { PauseWhenHidden } from "@/features/learn/learnEngine";
import type { LearnSection } from "@/features/learn/learnStore";
import { commands } from "@/lib/bindings";
import classes from "./AndroidApp.module.css";

const icons = {
  basics: IconBook,
  tactics: IconChessKnight,
  vision: IconEye,
  openings: IconChartGridDots,
  endgames: IconChessKing,
  draws: IconChessRook,
  championships: IconTrophy,
};

export function PhoneLearn() {
  const [section, setSection] = useState<LearnSection | null>(null);
  const [failed, setFailed] = useState(false);
  const engines = useAppStore((s) => s.engines);
  const needsEngine = section === "endgames" || section === "draws";
  useEffect(() => {
    if (!needsEngine || engines.length) return;
    let active = true;
    void commands
      .enginesList()
      .then((list) => {
        if (!active) return;
        if (list.length) useAppStore.setState({ engines: list });
        else setFailed(true);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [needsEngine, engines.length]);
  if (!section)
    return (
      <div className={classes.directory}>
        <h2>Learn</h2>
        {LEARN_SECTIONS.map(({ id, label }) => {
          const Icon = icons[id];
          return (
            <button
              key={id}
              type="button"
              onClick={() => {
                setFailed(false);
                setSection(id);
              }}
            >
              <Icon size={24} />
              {label}
              <IconChevronRight size={19} />
            </button>
          );
        })}
      </div>
    );
  return (
    <div className={classes.course}>
      <button type="button" data-back aria-label="Back to Learn" onClick={() => setSection(null)}>
        <IconArrowLeft size={20} />
        {LEARN_SECTIONS.find((s) => s.id === section)?.label}
      </button>
      <TouchLessons.Provider value>
        {/* Endgames and Theoretical draws pause their Stockfish while the app is hidden. */}
        <PauseWhenHidden.Provider value>
          {needsEngine && !engines.length ? (
            failed ? (
              <Alert color="red">Stockfish could not start. Reopen the lesson to try again.</Alert>
            ) : (
              <Loader />
            )
          ) : (
            <LearnPage section={section} />
          )}
        </PauseWhenHidden.Provider>
      </TouchLessons.Provider>
    </div>
  );
}
