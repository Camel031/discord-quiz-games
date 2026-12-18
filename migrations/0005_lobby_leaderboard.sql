ALTER TABLE guild_settings ADD COLUMN lobby INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_settings ADD COLUMN leaderboard INTEGER NOT NULL DEFAULT 0;
ALTER TABLE guild_settings ADD COLUMN guild_name TEXT;
CREATE TABLE profiles (
  user_id TEXT PRIMARY KEY,
  public INTEGER NOT NULL DEFAULT 0,
  display_name TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE global_scores (
  user_id TEXT NOT NULL,
  game TEXT NOT NULL,
  day TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, game, day)
);
CREATE TABLE lobby_rooms (
  code TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  guild_name TEXT NOT NULL,
  game TEXT NOT NULL,
  found INTEGER NOT NULL,
  total INTEGER NOT NULL,
  viewers INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX lobby_rooms_guild ON lobby_rooms (guild_id);
