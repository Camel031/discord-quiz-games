CREATE TABLE rooms (
  code TEXT PRIMARY KEY,
  guild_id TEXT NOT NULL,
  channel_id TEXT NOT NULL,
  host_user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  ended_at INTEGER
);
CREATE UNIQUE INDEX rooms_open_channel ON rooms (guild_id, channel_id) WHERE ended_at IS NULL;
CREATE INDEX rooms_open_guild ON rooms (guild_id) WHERE ended_at IS NULL;
