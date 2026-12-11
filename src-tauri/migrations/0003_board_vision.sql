-- 0003_board_vision: the Board vision drills on the Learn page. One row per
-- session and one per answer, so accuracy, times and per-square heat maps can
-- be worked out again later in other ways.
--
-- FROZEN once merged into main: never edit, rename or delete this file.
-- Fix mistakes with a new migration. See docs/database.md.
-- Timestamps are INTEGER Unix milliseconds (UTC).

CREATE TABLE vision_sessions (
  id                TEXT    PRIMARY KEY NOT NULL,          -- UUID v7
  drill             TEXT    NOT NULL,                      -- e.g. 'find-square' (the list lives in the app)
  variant           TEXT    NOT NULL DEFAULT '',           -- the drill's own choice, e.g. the piece: 'knight', 'all'
  side              TEXT    NOT NULL CHECK (side IN ('white', 'black', 'random')), -- the setting; 'random': a side drawn for each question
  coordinates       TEXT    NOT NULL,                      -- 'edges', 'squares' or 'hidden'
  planned_questions INTEGER CHECK (planned_questions > 0), -- a session of so many questions…
  sprint_seconds    INTEGER CHECK (sprint_seconds > 0),    -- …or a sprint against the clock
  started_at        INTEGER NOT NULL,
  ended_at          INTEGER NOT NULL,
  completed         INTEGER NOT NULL CHECK (completed IN (0, 1)), -- 0: stopped before the end
  CHECK ((planned_questions IS NULL) <> (sprint_seconds IS NULL)),
  CHECK (ended_at >= started_at)
) STRICT;

CREATE INDEX vision_sessions_by_drill ON vision_sessions (drill, ended_at);

CREATE TABLE vision_answers (
  session_id TEXT    NOT NULL REFERENCES vision_sessions (id) ON DELETE CASCADE,
  ordinal    INTEGER NOT NULL CHECK (ordinal >= 0),        -- 0, 1, 2… in the order asked
  side       TEXT    NOT NULL CHECK (side IN ('white', 'black')), -- the board was seen from this side for this question
  target     TEXT    NOT NULL,                             -- what was asked about: a square ('e4') or a diagonal ('b1-h7')
  prompt     TEXT    NOT NULL,                             -- the question in short form: 'e4', 'Nb1-c3', 'b2 f6'
  given      TEXT    NOT NULL,                             -- the first answer given
  correct    INTEGER NOT NULL CHECK (correct IN (0, 1)),   -- right at the first try
  review     INTEGER NOT NULL CHECK (review IN (0, 1)),    -- asked again as a weak item
  ms         INTEGER NOT NULL CHECK (ms >= 0),             -- time to the first answer
  PRIMARY KEY (session_id, ordinal)
) STRICT;
