/** Every limit of the public rooms in one place. Times are in milliseconds. */

export const ROOM_CODE_LENGTH = 10;
export const IDLE_MS = 30 * 60 * 1000;
export const LIFETIME_MS = 12 * 60 * 60 * 1000;
export const MAX_VIEWERS_PER_ROOM = 200;
export const MAX_ROOMS_PER_GUILD = 3;
export const MAX_ROOMS_TOTAL = 30;
// An open D1 row this young may belong to a /start that is still opening its room, so the
// commands do not treat it as an orphan yet. Longer than the 30 s a Worker's waitUntil may run.
export const ORPHAN_GRACE_MS = 60_000;
export const PLAYER_MESSAGE_LIMIT = 8;
export const PLAYER_MESSAGE_WINDOW_MS = 10_000;
export const REACTIONS_PER_SECOND = 1.5;
export const REACTION_BURST = 3;
export const REACTION_QUEUE_SIZE = 20;
export const REACTION_BLOCK_MS = 10 * 60 * 1000;
export const HOST_COMMANDS_PER_SECOND = 5;
export const RESYNC_MIN_MS = 2000;
export const RECENT_MESSAGE_IDS = 200;
export const GATEWAY_CHECK_MS = 15_000;
export const CLIENT_MESSAGE_MAX_CHARS = 4096;
export const SCORE_FLUSH_MS = 10_000;
export const SCORE_RETRY_MS = 60_000;
// A room's points count on the cross-server leaderboard once this many different players have
// answered correctly in it (design 10.2); the points from before then count too.
export const GLOBAL_MIN_PLAYERS = 3;
// Points one player can add to the cross-server leaderboard per game and day (owner decision Q10).
// The server's own board has no cap.
export const GLOBAL_DAILY_CAP_PER_GAME = 100;
// Leaderboard days start at midnight in Taipei (Q12); Asia/Taipei is UTC+8 all year, without DST.
export const GLOBAL_DAY_OFFSET_MS = 8 * 60 * 60 * 1000;
// A room whose end failed tries again this long after the first failure, twice as long after each
// further one, but never waits longer than the maximum. The runtime's own alarm retries stop after six.
export const ALARM_RETRY_BASE_MS = 60_000;
export const ALARM_RETRY_MAX_MS = 30 * 60_000;
export const RANK_SIZE = 10;
// The cross-server leaderboard (/api/leaderboard) is read from D1 at most this often per Worker isolate.
export const LEADERBOARD_CACHE_MS = 60_000;
// The public lobby (design 5.3). A listed room writes its row this long after its last write once
// something changed, and after the heartbeat when nothing did; a row not written for the stale time
// is not shown (its room stopped without taking it out), and the daily purge deletes it. /api/lobby
// is read from D1 at most once per cache time per Worker isolate.
export const LOBBY_REFRESH_MS = 30_000;
export const LOBBY_HEARTBEAT_MS = 2 * 60 * 1000;
export const LOBBY_STALE_MS = 5 * 60 * 1000;
export const LOBBY_CACHE_MS = 15_000;
// How often a Gateway checks its channels against their rooms, and a room checks itself
// against D1 and the Gateway.
export const RECONCILE_MS = 5 * 60 * 1000;
// Discord Identify calls a day, split evenly across the shards.
export const IDENTIFY_DAILY_BUDGET = 300;
// Extra wait before identifying again after the 1st, 2nd, ... invalid session in a row; the last repeats.
export const IDENTIFY_BACKOFF_MS = [0, 15_000, 60_000, 300_000, 900_000];
// The daily purge forgets score flush markers (score_flushes) this old, long after any retry of
// their batch, and lobby rows past LOBBY_STALE_MS. Ended rooms are kept for good (owner decision Q5).
export const SCORE_FLUSH_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
// Ended rooms erased per server removal run; the rest wait for a later READY cleanup.
export const ROOM_ERASE_BATCH = 40;
// Servers one READY cleanup removes; the rest wait for the next READY. The cleanup runs inside the
// Gateway's invocation: 3 list queries per run, then per server 7 D1 queries (privacy.js
// removeGuild) plus one closeRoom for each open row with no room behind it (at most
// MAX_ROOMS_PER_GUILD). Worst case 3 + 4 x (7 + 3) = 43, under the 50 D1 queries one invocation
// may make on the Free plan (Ruling P-B10).
export const CLEANUP_GUILDS_PER_RUN = 4;
// Open WebSockets of the whole site, and of one network (an IPv4 address or an IPv6 /64) over
// every room (owner decision Q7).
export const MAX_CONNECTIONS_TOTAL = 3000;
export const MAX_CONNECTIONS_PER_IP = 30;
export const CONNECTS_PER_IP_PER_MINUTE = 30;
// A connection that has not said hello by then is closed.
export const HELLO_TIMEOUT_MS = 10_000;
// Messages one connection may send per window. The browser's automatic pings do not count: the
// runtime answers them without waking the room.
export const CLIENT_MESSAGE_LIMIT = 20;
export const CLIENT_MESSAGE_WINDOW_MS = 10_000;
// A host page that proved its secret may send more in the same window (design section 11: hosts
// get an error reply above HOST_COMMANDS_PER_SECOND, not a disconnect).
export const HOST_MESSAGE_LIMIT = 100;
// How often the connection counter asks the rooms for their real numbers.
export const CONNECTION_SYNC_MS = 5 * 60 * 1000;
// A refusal on the open count brings the next sync forward, at most this often: the count may be
// one a restarted room left behind.
export const CONNECTION_EARLY_SYNC_MS = 30_000;
// The owner's admin page checks Cloudflare Access tokens with the team's public keys, kept this
// long; a token whose key ID is not among them fetches the keys again at most once a minute
// (Access rotates its signing key every 6 weeks).
export const ACCESS_CERTS_CACHE_MS = 60 * 60 * 1000;
export const ACCESS_CERTS_REFRESH_MIN_MS = 60_000;
// Rooms per page of the admin page's room history.
export const ADMIN_HISTORY_PAGE_SIZE = 50;
// The longest reason, in characters, the owner can give for a block.
export const ADMIN_REASON_MAX_CHARS = 200;
