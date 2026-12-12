-- 0005_custom_puzzles: "Create your own puzzle". A puzzle you set up yourself:
-- a position, the solution you played on it (your moves and the replies), a
-- name and a note. Live lessons will load and send puzzles in this format, so
-- it holds only the puzzle itself, nothing about any screen. The format is
-- described in docs/database.md ("Puzzles you make").
--
-- FROZEN once merged into main: never edit, rename or delete this file.
-- Fix mistakes with a new migration. See docs/database.md.
-- Timestamps are INTEGER Unix milliseconds (UTC).

CREATE TABLE custom_puzzles (
  id         TEXT    PRIMARY KEY NOT NULL,                  -- UUID v7
  format     INTEGER NOT NULL DEFAULT 1 CHECK (format >= 1), -- the puzzle format (1); a later one may add to it
  name       TEXT    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60), -- not unique: two puzzles may share a name
  note       TEXT    CHECK (note IS NULL OR length(note) BETWEEN 1 AND 200), -- shown with the puzzle (a hint, where it is from)
  fen        TEXT    NOT NULL,                              -- the start position, the side to solve to move
  side       TEXT    NOT NULL CHECK (side IN ('white', 'black')), -- the side to solve: always the FEN's side to move
  -- {"v": 1, "line": ["h5f7", …]}: UCI moves, the solver's, the reply, the
  -- solver's…; later versions may add to the object (alternatives), never
  -- change what "line" means.
  solution   TEXT    NOT NULL CHECK (json_valid(solution) AND json_type(solution) = 'object'
                                     AND json_type(solution, '$.v') IS 'integer'
                                     AND json_type(solution, '$.line') IS 'array'
                                     AND json_array_length(solution, '$.line') >= 1),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL CHECK (updated_at >= created_at),
  CHECK (side IS CASE substr(fen, instr(fen, ' ') + 1, 1) WHEN 'w' THEN 'white' WHEN 'b' THEN 'black' END)
) STRICT;
