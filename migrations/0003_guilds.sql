CREATE TABLE guild_settings (
  guild_id TEXT PRIMARY KEY,
  host_role_id TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE blocked_guilds (
  guild_id TEXT PRIMARY KEY,
  no_start INTEGER NOT NULL DEFAULT 1,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE blocked_users (
  user_id TEXT PRIMARY KEY,
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
