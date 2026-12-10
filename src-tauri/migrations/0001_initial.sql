-- 0001_initial: settings, engines, games.
--
-- FROZEN once merged into main: never edit, rename or delete this file.
-- Fix mistakes with a new migration. See docs/database.md.
-- Timestamps are INTEGER Unix milliseconds (UTC).

CREATE TABLE settings (
  key        TEXT PRIMARY KEY NOT NULL,              -- e.g. 'appearance.colorScheme'
  value      TEXT NOT NULL CHECK (json_valid(value)), -- JSON value
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE engines (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,                           -- 'Stockfish 19'
  path       TEXT NOT NULL UNIQUE,                    -- 'bundled:stockfish' or an absolute path
  is_bundled INTEGER NOT NULL DEFAULT 0 CHECK (is_bundled IN (0, 1)),
  options    TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(options)), -- only options the user changed
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE games (
  id           TEXT PRIMARY KEY NOT NULL,             -- UUID v7
  status       TEXT NOT NULL CHECK (status IN ('in_progress', 'finished')),
  mode         TEXT NOT NULL CHECK (mode IN ('vs_engine', 'two_player', 'analysis')),
  white        TEXT NOT NULL,
  black        TEXT NOT NULL,
  engine_setup TEXT CHECK (engine_setup IS NULL OR json_valid(engine_setup)),
  start_fen    TEXT,                                   -- NULL = standard starting position
  pgn          TEXT NOT NULL,
  result       TEXT NOT NULL DEFAULT '*' CHECK (result IN ('1-0', '0-1', '1/2-1/2', '*')),
  termination  TEXT,
  ply_count    INTEGER NOT NULL DEFAULT 0 CHECK (ply_count >= 0),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;

CREATE INDEX games_by_updated ON games (updated_at DESC);
