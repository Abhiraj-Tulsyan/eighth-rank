-- 0002_puzzle_progress: what you did with each puzzle you tried.
-- The puzzles themselves live in a separate file (puzzles.db), rebuilt from the
-- bundled set when an update ships a new one; progress stays here, with your games.
CREATE TABLE puzzle_progress (
  puzzle_id      TEXT    PRIMARY KEY,                   -- lichess puzzle id
  solved         INTEGER NOT NULL CHECK (solved IN (0, 1)), -- solved without a wrong move or the solution, at least once
  attempts       INTEGER NOT NULL CHECK (attempts >= 1),
  first_tried_at INTEGER NOT NULL,                      -- Unix ms
  last_tried_at  INTEGER NOT NULL                       -- Unix ms
) STRICT;
