import { ScrollArea, Text } from "@mantine/core";
import { type ReactNode, useCallback, useEffect, useRef } from "react";
import { type MoveQuality, QUALITY_LABEL } from "./moveQuality";
import classes from "./TreeMoves.module.css";
import { type MoveTree, node, ROOT } from "./tree";

export interface TreeMovesProps {
  phone?: boolean;
  phoneAction?: ReactNode;
  tree: MoveTree;
  current: string;
  onSelect(id: string): void;
  /** How good the move to this node was, once judged (both sides' moves). */
  qualityOf?: (id: string) => MoveQuality | null;
  /** The coach's reason for one move (by node id), shown right after it, on its own line. */
  coach?: { id: string; text: string; key: string };
}

/** "12." before White's move, "12..." before Black's when it starts a line. */
function moveNumber(fenBefore: string, forceBlack: boolean): string | null {
  const [, turn, , , , full] = fenBefore.split(" ");
  if (turn === "w") return `${full}.`;
  return forceBlack ? `${full}...` : null;
}

/**
 * Scroll on selection changes, leaving manual scrolling alone between moves.
 * On a phone's one line, marks that come later make the moves wider and push
 * the selected one out, and so does turning the phone: it is put back, unless
 * the line was scrolled by hand.
 */
function useMoveViewport(selection: string | readonly string[], horizontal = false) {
  const viewport = useRef<HTMLDivElement>(null);
  const left = useRef(0); // where this put the line: anywhere else, a hand did
  const show = useCallback(() => {
    const el = viewport.current;
    if (!el) return;
    if (selection.length)
      el.querySelector("[data-current]")?.scrollIntoView?.({
        block: "nearest",
        inline: horizontal ? "center" : "nearest",
      });
    else if (horizontal) el.scrollLeft = 0;
    left.current = el.scrollLeft;
  }, [selection, horizontal]);
  useEffect(show, [show]);
  useEffect(() => {
    if (!horizontal) return;
    const putBack = () => {
      const el = viewport.current;
      if (!el) return;
      // A line that got longer, or whole, is moved back to its end by the browser itself: no hand did.
      const end = el.scrollWidth - el.clientWidth;
      const atNewEnd = el.scrollLeft < left.current && Math.abs(el.scrollLeft - end) <= 1;
      if (atNewEnd || el.scrollLeft === left.current) show();
    };
    putBack();
    window.addEventListener("resize", putBack); // the phone was turned
    return () => window.removeEventListener("resize", putBack);
  });
  return viewport;
}

/**
 * The moves as chess books print them: the main line, with side lines in
 * brackets after the move they replace, e.g. "1. e4 e5 (1... c5 2. Nf3) 2. Nf3".
 */
export function TreeMoves({ tree, current, onSelect, qualityOf, coach, phone, phoneAction }: TreeMovesProps) {
  const viewport = useMoveViewport(current, phone);

  const move = (id: string, numbered: boolean): ReactNode => {
    const n = node(tree, id);
    const parent = node(tree, n.parent ?? ROOT);
    const number = moveNumber(parent.fen, numbered);
    const quality = qualityOf?.(id) ?? null;
    // The number and its move stay on one row ("4." never ends a row without "O-O").
    return (
      <span key={id} className={classes.pair}>
        {number && <span className={classes.number}>{number}</span>}
        <button
          type="button"
          className={classes.move}
          aria-label={n.move?.san}
          aria-description={quality ? QUALITY_LABEL[quality].name : undefined}
          data-node={id}
          data-current={id === current || undefined}
          onClick={() => onSelect(id)}
        >
          {n.move?.san}
          {quality && (
            <span
              aria-hidden="true"
              className={classes.quality}
              style={{ color: QUALITY_LABEL[quality].color }}
              data-quality={quality}
              data-testid="move-quality"
              title={QUALITY_LABEL[quality].name}
            >
              {QUALITY_LABEL[quality].symbol}
            </span>
          )}
        </button>
      </span>
    );
  };

  /** A line starting with `first`, following first children; side lines are bracketed. */
  const line = (first: string, depth: number): ReactNode[] => {
    const out: ReactNode[] = [];
    let id: string | undefined = first;
    let numbered = true;
    while (id !== undefined) {
      const n = node(tree, id);
      out.push(move(id, numbered));
      numbered = false;
      if (!phone && coach && coach.id === id) {
        out.push(
          <span key={`c-${id}`} className={classes.coach} data-testid="coach" data-key={coach.key}>
            {coach.text}
          </span>,
        );
        numbered = true; // the line goes on after the comment with a move number, as books print it
      }
      const siblings = node(tree, n.parent ?? ROOT).children;
      // Side lines are shown after the main move they replace.
      if (siblings[0] === id && siblings.length > 1) {
        for (const alt of siblings.slice(1)) {
          out.push(
            <span key={`v-${alt}`} className={classes.variation} data-depth={depth + 1}>
              ({line(alt, depth + 1)})
            </span>,
          );
        }
        numbered = true; // the main line resumes with a move number
      }
      id = n.children[0];
    }
    return out;
  };

  const first = node(tree, ROOT).children[0];
  if (first === undefined) {
    if (phone) return null;
    return (
      <Text c="dimmed" size="sm" px="sm" py="sm">
        Move any piece to start. Click an engine line to add it.
      </Text>
    );
  }
  if (phone)
    return (
      <>
        <div className={classes.history}>
          <div className={classes.strip} ref={viewport}>
            <section aria-label="Moves">{line(first, 0)}</section>
          </div>
          {phoneAction}
        </div>
        {coach?.id === current && (
          <div className={classes.coach} data-testid="coach" data-key={coach.key} role="status">
            {coach.text}
          </div>
        )}
      </>
    );
  return (
    <ScrollArea viewportRef={viewport} type="auto" className={classes.scroll}>
      <section className={classes.moves} aria-label="Moves">
        {line(first, 0)}
      </section>
    </ScrollArea>
  );
}

/** Show a confirmed line from the starting position, with no navigation or side lines. */
export function ReadOnlyMoves({ moves }: { moves: readonly string[] }) {
  const viewport = useMoveViewport(moves);
  return (
    <ScrollArea viewportRef={viewport} type="auto" className={classes.scroll}>
      <section className={`${classes.moves} ${classes.line}`} aria-label="Moves">
        {moves.map((san, ply) => {
          const current = ply === moves.length - 1;
          return (
            // biome-ignore lint/suspicious/noArrayIndexKey: Move numbers are indexed by ply.
            <span key={ply} className={classes.pair}>
              {ply % 2 === 0 && <span className={classes.number}>{ply / 2 + 1}. </span>}
              <span
                className={classes.move}
                data-current={current || undefined}
                aria-current={current ? "step" : undefined}
              >
                {san}
              </span>{" "}
            </span>
          );
        })}
      </section>
    </ScrollArea>
  );
}
