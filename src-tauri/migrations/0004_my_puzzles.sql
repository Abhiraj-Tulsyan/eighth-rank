-- 0004_my_puzzles: "Your mistakes become your puzzles". After a game against
-- the computer, the review turns your worst moves into puzzles, which come back
-- at growing intervals (spaced repetition) until they are learned.
--
-- FROZEN once merged into main: never edit, rename or delete this file.
-- Fix mistakes with a new migration. See docs/database.md.
-- Timestamps are INTEGER Unix milliseconds (UTC). Days are the learner's own
-- calendar dates ('YYYY-MM-DD'), so "due today" follows their clock.

CREATE TABLE personal_puzzles (
  id                 TEXT    PRIMARY KEY NOT NULL,          -- UUID v7
  -- Where it came from. No foreign key on purpose: the puzzle holds its own
  -- position and outlives its game (deleted by hand or by the retention setting).
  game_id            TEXT,                                  -- the game (it may have been deleted since)
  game_started_at    INTEGER,                               -- when that game began
  opponent           TEXT    NOT NULL,                      -- 'Stockfish 19 · Level 3'
  ply                INTEGER NOT NULL CHECK (ply >= 0),     -- moves played in the game before yours
  -- The puzzle.
  fen                TEXT    NOT NULL,                      -- the position, you to move
  position           TEXT    NOT NULL,                      -- fen's first four fields: the same position at any move number
  last_move          TEXT,                                  -- the opponent's move just before (UCI), shown on the board
  last_move_san      TEXT,                                  -- the same in notation ('Nf6')
  played             TEXT    NOT NULL,                      -- your move in the game (UCI): never right here
  kind               TEXT    NOT NULL CHECK (kind IN ('win', 'safe')), -- find the win (one answer) / find a safe move (several)
  solution           TEXT    NOT NULL CHECK (json_valid(solution) AND json_type(solution) = 'array'), -- UCI: yours, theirs, yours…
  accepted           TEXT    NOT NULL CHECK (json_valid(accepted) AND json_type(accepted) = 'array'), -- first moves that count as right
  evals              TEXT    NOT NULL CHECK (json_valid(evals)), -- the engine's scores behind the puzzle
  wc_lost            REAL    NOT NULL CHECK (wc_lost >= 0 AND wc_lost <= 1), -- winning chances your move lost (0–1)
  material_lost      INTEGER NOT NULL,                      -- material your move lost for good (pawns)
  theme              TEXT    NOT NULL,                      -- 'mate', 'win', 'material' or 'position'
  explanation_key    TEXT    NOT NULL,                      -- which sentence: 'betterMove', 'missedMate'…
  explanation_params TEXT    NOT NULL CHECK (json_valid(explanation_params)), -- its words (JSON object)
  explanation_text   TEXT    NOT NULL,                      -- the sentence as first written
  engine             TEXT    NOT NULL,                      -- 'Stockfish 19'
  depth              INTEGER NOT NULL CHECK (depth > 0),    -- its search depth
  -- Spaced repetition: solved at the first try → back in 1, 3, 7, 16, 35 days,
  -- then learned; with a hint → tomorrow, same stage; missed → tomorrow, stage 0.
  stage              INTEGER NOT NULL DEFAULT 0 CHECK (stage BETWEEN 0 AND 6), -- solved in a row (6: learned)
  status             TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'learned')),
  due_on             TEXT    CHECK (due_on IS NULL OR date(due_on) IS due_on), -- NULL once learned
  lapses             INTEGER NOT NULL DEFAULT 0 CHECK (lapses >= 0), -- times missed (or the mistake made again)
  created_at         INTEGER NOT NULL,
  reviewed_at        INTEGER,                               -- the last try
  CHECK ((status = 'learned') = (due_on IS NULL)),
  CHECK ((status = 'learned') = (stage = 6)),
  UNIQUE (position, played)                                 -- the same mistake is kept once
) STRICT;

CREATE INDEX personal_puzzles_by_due ON personal_puzzles (status, due_on);

CREATE TABLE personal_puzzle_reviews (
  id           INTEGER PRIMARY KEY,
  puzzle_id    TEXT    NOT NULL REFERENCES personal_puzzles (id) ON DELETE CASCADE,
  reviewed_at  INTEGER NOT NULL,
  reviewed_on  TEXT    NOT NULL CHECK (date(reviewed_on) IS reviewed_on), -- the learner's day
  result       TEXT    NOT NULL CHECK (result IN ('first_try', 'with_hint', 'missed')),
  time_ms      INTEGER NOT NULL CHECK (time_ms >= 0),
  stage_before INTEGER NOT NULL CHECK (stage_before BETWEEN 0 AND 5),
  stage_after  INTEGER NOT NULL CHECK (stage_after BETWEEN 0 AND 6)
) STRICT;

CREATE INDEX personal_puzzle_reviews_by_puzzle ON personal_puzzle_reviews (puzzle_id, reviewed_at);
