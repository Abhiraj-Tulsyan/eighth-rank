-- Schema 7: games brought in from another site (Chess.com first; Lichess later)
-- carry where they came from, and the account they were brought in for.
--
-- source: 'chesscom' (or 'lichess'); NULL for a game played in 8th Rank.
-- source_id: the site's own id of the game (Chess.com: 'live/<number>' or
--   'daily/<number>', from the game's address), so bringing the same game in
--   again never makes a second row.
-- source_account: the account it was brought in for (Chess.com: the player id,
--   which never changes, even when the player renames), so disconnecting an
--   account can take out exactly its games.
ALTER TABLE games ADD COLUMN source TEXT;
ALTER TABLE games ADD COLUMN source_id TEXT;
ALTER TABLE games ADD COLUMN source_account TEXT;

-- One row per game of a site. NULLs (every game played in 8th Rank) never clash.
CREATE UNIQUE INDEX games_by_source_id ON games (source, source_id);
-- The Chess.com tab lists a source's games, newest first.
CREATE INDEX games_by_source ON games (source, updated_at DESC);

-- The three go together, for a known site, and never on an online game.
CREATE TRIGGER games_source_on_insert
BEFORE INSERT ON games
WHEN (NEW.source IS NULL) <> (NEW.source_id IS NULL)
  OR (NEW.source IS NULL) <> (NEW.source_account IS NULL)
  OR (NEW.source IS NOT NULL
      AND (NEW.source NOT IN ('chesscom', 'lichess')
           OR NEW.online_game_id IS NOT NULL
           OR length(NEW.source_id) NOT BETWEEN 1 AND 100
           OR length(NEW.source_account) NOT BETWEEN 1 AND 100))
BEGIN
  SELECT RAISE(ABORT, 'a game from another site has its site, its id there and its account (and an online game none of them)');
END;

-- Where a game came from never changes (`IS NOT`, so a NULL on either side counts as a change).
CREATE TRIGGER games_source_on_update
BEFORE UPDATE OF source, source_id, source_account ON games
WHEN NEW.source IS NOT OLD.source
  OR NEW.source_id IS NOT OLD.source_id
  OR NEW.source_account IS NOT OLD.source_account
BEGIN
  SELECT RAISE(ABORT, 'a game keeps where it came from');
END;

-- The account connected for a site (one per site): its id there (Chess.com's
-- player id, which never changes), its name as last seen, and the newest game
-- brought in for it, so the next sync asks only for games that ended after it.
CREATE TABLE game_accounts (
  source         TEXT    PRIMARY KEY CHECK (source IN ('chesscom', 'lichess')),
  account_id     TEXT    NOT NULL CHECK (length(account_id) BETWEEN 1 AND 100),
  username       TEXT    NOT NULL CHECK (length(username) BETWEEN 1 AND 100),
  last_end_time  INTEGER,
  last_game_id   TEXT,
  connected_at   INTEGER NOT NULL,
  synced_at      INTEGER
) STRICT;
