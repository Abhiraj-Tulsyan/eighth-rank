import { useEffect, useRef, useState } from "react";
import { type Game, type PlayedMove, positionFromFen } from "@/features/game/game";
import classes from "./BlindfoldMoves.module.css";

/** Mount only over a hidden live position. A fast reply must not erase the first move. */
export function BlindfoldMoves({
  game,
  live = true,
  finished = false,
}: {
  game: Game;
  live?: boolean;
  finished?: boolean;
}) {
  const previous = useRef(game.moves);
  const [moves, setMoves] = useState<PlayedMove[]>([]);
  useEffect(() => {
    const before = previous.current;
    previous.current = game.moves;
    if (before === game.moves) return;
    const appended =
      game.moves.length > before.length &&
      (!before.length || game.moves[before.length - 1]?.fenAfter === before.at(-1)?.fenAfter);
    if (!appended) {
      setMoves([]);
      return;
    }
    setMoves((shown) => [...shown, ...game.moves.slice(before.length)]);
  }, [game.moves]);
  return (
    <div
      role="status"
      className={classes.cues}
      data-finished={finished || undefined}
      data-review={!live || undefined}
    >
      {moves.map((move) => (
        <MoveCue key={move.fenAfter} move={move} onExpire={setMoves} />
      ))}
    </div>
  );
}

function MoveCue({
  move,
  onExpire,
}: {
  move: PlayedMove;
  onExpire: React.Dispatch<React.SetStateAction<PlayedMove[]>>;
}) {
  useEffect(() => {
    const timer = setTimeout(() => onExpire((shown) => shown.filter((m) => m !== move)), 2500);
    return () => clearTimeout(timer);
  }, [move, onExpire]);
  const white = positionFromFen(move.fenAfter).turn === "black";
  return (
    <span data-testid="blindfold-move" data-side={white ? "white" : "black"}>
      {white ? "White" : "Black"} {move.san}
    </span>
  );
}
