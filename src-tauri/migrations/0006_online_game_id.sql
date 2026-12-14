-- Schema 6 (0.8.0): an online game's Games row carries the game's own id and its board's name.
--
-- online_game_id: for an online game, the id both apps derive from the secret
-- they share for that game (docs/online-play.md, "Keys": the HKDF label
-- `game <n> id`): 32 lowercase hex digits, the same on both players' computers
-- and different for every game, a rematch included. NULL for every other game.
-- Saving an online game finds its row by this id, so a game can never have two
-- rows (docs/database.md, schema 6).
ALTER TABLE games ADD COLUMN online_game_id TEXT;

-- Online games saved before 0.8.0 had no such id: each gets a placeholder of
-- its own, so it stays an online game (and no 0.8.0 id can ever equal one).
-- 0.8.0 never goes on with such a game, so its placeholder never changes.
UPDATE games
   SET online_game_id = 'legacy-' || id
 WHERE CASE WHEN json_valid(engine_setup)
            THEN json_extract(engine_setup, '$.opponent') = 'online'
            ELSE 0 END;

-- One row per online game. NULLs (every game that is not online) never clash.
CREATE UNIQUE INDEX games_by_online_game_id ON games (online_game_id);

-- An online game's board on this computer, which only this computer knows
-- (never sent to the relay or the friend). name: the board's name ("Tuesday
-- blitz"; the code's first group unless renamed), shown and searched in Games.
-- online_board: the board's own id (32 lowercase hex digits), the same for
-- every game played on it, a rematch included, so renaming the board renames
-- each of its games. NULL for every other game, and for one saved before 0.8.0.
ALTER TABLE games ADD COLUMN name TEXT;
ALTER TABLE games ADD COLUMN online_board TEXT;
CREATE INDEX games_by_online_board ON games (online_board);

-- The database itself refuses a row whose id and kind disagree: an online game
-- without its id, another game with one, or an id that is not 32 lowercase hex
-- digits (placeholders are made above only). CASE, not AND: json_extract on
-- text that is not JSON would fail with a confusing error before the table's
-- own json_valid check reports it.
CREATE TRIGGER games_online_game_id_on_insert
BEFORE INSERT ON games
WHEN (NEW.online_game_id IS NOT NULL)
     <> (CASE WHEN json_valid(NEW.engine_setup)
              THEN coalesce(json_extract(NEW.engine_setup, '$.opponent') = 'online', 0)
              ELSE 0 END)
  OR (NEW.online_game_id IS NOT NULL
      AND NOT (length(NEW.online_game_id) = 32 AND NEW.online_game_id NOT GLOB '*[^0-9a-f]*'))
BEGIN
  SELECT RAISE(ABORT, 'an online game must have its online_game_id (32 lowercase hex digits), and only an online game');
END;

-- The same rule after any change; and an online game's id never changes
-- (`IS NOT`, so a NULL on either side counts as a change).
CREATE TRIGGER games_online_game_id_on_update
BEFORE UPDATE OF online_game_id, engine_setup ON games
WHEN (NEW.online_game_id IS NOT NULL)
     <> (CASE WHEN json_valid(NEW.engine_setup)
              THEN coalesce(json_extract(NEW.engine_setup, '$.opponent') = 'online', 0)
              ELSE 0 END)
  OR NEW.online_game_id IS NOT OLD.online_game_id
BEGIN
  SELECT RAISE(ABORT, 'an online game keeps its online_game_id, and only an online game has one');
END;
