# 公開版第三階段 3b（大廳、跨伺服器總榜與開放邀請）實作計畫

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Goal：完成設計文件第 13 節步驟 11。伺服器管理員可以把房間列在公開大廳（`/lobby/`）、讓伺服器的分數算進跨伺服器總榜；玩家用 `/profile public` 選擇以名稱上榜；總榜顯示在 `/rank global` 與公開網頁 `/leaderboard/`。最後設定正式環境並開放邀請。

Architecture：總榜沿用 3a 的批次寫入。Room DO 記下房間裡答對過的不同玩家；房間有 3 位以上時，每次取一批分數就同時算出還沒計入總榜的差額，連同伺服器分數放在同一個 D1 batch（同一個 `score_flushes` 防重送）。每位玩家每個遊戲每天計入總榜的分數用 SQL 的 `MIN()` 封頂。大廳的資料由列在大廳的 Room DO 每 30 秒（有變化時）寫進 D1 的 `lobby_rooms`，Worker 的 `/api/lobby` 讀它；總榜的 `/api/leaderboard` 直接查 `global_scores` 加 `profiles`。兩個 API 在每個 isolate 的記憶體裡快取，網頁每 30 秒重新抓一次。

Tech Stack：同 3a。

Spec：`docs/2026-12-09-public-multiroom-design.md` 第 5.3、10.2、12 節與第 13 節步驟 11。前置：`docs/2026-12-10-public-phase3-plan.md`（3a）的程式部分已經合併；封測可以同時進行，但正式環境（Task 5）要等封測通過（3a Task 12 的通過標準）。

和設計文件不同或設計文件沒寫的地方（實作者的判斷，擁有者可推翻）：
- 總榜只記選擇公開的玩家（`/profile public` 當下已公開），沒有公開的玩家的分數不存進總榜；之後才公開的人從那時起算（擁有者決定 Q11）。
- 每日上限的單位是「每位玩家、每個遊戲、每天 100 分」，日界是台灣時間（UTC+8）午夜（擁有者決定 Q10、Q12）。這個上限只限制加進總榜的分數，伺服器排行不設上限。
- 總榜顯示的名稱是 `/profile public` 當下的 Discord 全域顯示名稱（`global_name`，沒有時用 `username`），不是伺服器暱稱；改名後再執行一次 `/profile public` 更新（擁有者決定 Q11）。
- 伺服器關閉總榜（`/settings leaderboard enabled:false`）期間的分數不會在之後補算；房間是否計入，看每次取一批分數當下的設定。
- `/profile private` 只是不顯示，總榜分數保留；`/profile delete` 才刪除。
- 大廳的伺服器名稱在 `/settings lobby enabled:true` 與之後每次 `/start` 時用 Discord REST 取得並存在 D1；取不到時沿用存著的名稱。
- 大廳的「進度」是目前遊戲的解鎖數與總數；「開場時間」以台灣時間顯示（擁有者決定 Q13）。
- `/settings lobby` 關閉時，這個伺服器開著的房間立刻從大廳消失；打開時只影響之後開的房間（開場公告要寫明會公開暱稱，已經開場的房間沒有寫）。
- 被封鎖的伺服器（`blocked_guilds` 有那一列）一律不列在大廳，不論 `no_start`。
- 正式環境用 wrangler 的 `env.production`，和測試環境各自一套 Worker、D1、Durable Objects 與 Discord application（設計文件 9.3）。網址是 `https://game.camel0311.dev`（Workers Custom Domain，擁有者決定 Q2）；正式環境的管理頁 `game.camel0311.dev/admin` 另建一個 Access 應用程式，`ACCESS_AUD` 和測試環境不同。

擁有者決定（2026-12-10 已全部回答；當初的選項與答案在 3a 計畫的「附錄 B」）：

| 編號 | 決定 | 落在 | 擁有者的答案 |
|---|---|---|---|
| Q9 | 正式環境什麼時候上線 | Task 5 | 3b 做完才上線 |
| Q10 | 總榜每日上限的數值與單位 | Task 2 | 每位玩家每個遊戲每天 100 分，只限制加進總榜的分數 |
| Q11 | 總榜顯示哪個名稱、是否只記公開玩家 | Task 1、Task 2 | 全域顯示名稱（名稱 A）；只記選擇公開的玩家 |
| Q12 | 每日上限的日界 | Task 2 | 台灣時間午夜 |
| Q13 | 大廳顯示的欄位與伺服器名稱的來源 | Task 4 | 設計文件 5.3 的五個欄位；進度是解鎖數/總數；名稱用 REST 取得（名稱 A） |
| Q1 | 隱私權政策與服務條款 | Task 5 | 大廳與總榜的段落由執行者起草、擁有者確認；是否加英文版在本 task 上線前決定 |
| Q2 | 正式環境的網域 | Task 5 | `game.camel0311.dev`，Workers Custom Domain |
| Q6 | 花費上限 | Task 5 | 方案是 Workers Paid 時，3a Task 12 已設定；方案是 Free 時那一項略過（Ruling T12-2）。上限是整個帳號的產品層級，正式環境上線後和測試環境一起算 |
| Q8 | 管理頁 | Task 5 | 正式環境也有 `/admin`，另建 Access 應用程式 |

## Global Constraints

- 3a 的 Global Constraints 全部適用（工具鏈與指令、檢查點、單機模式不能壞、要先問擁有者的動作、Secret 與個人資料、不用 `setTimeout`、Discord REST 只經過 `worker/discord.js`、D1 規則、close code、文字規則、四態、commit 規則）。
- 本計畫新增的 `worker/limits.js` 常數：

```js
export const GLOBAL_MIN_PLAYERS = 3;                 // Task 2, design 10.2
export const GLOBAL_DAILY_CAP_PER_GAME = 100;        // Task 2, Q10
export const GLOBAL_DAY_OFFSET_MS = 8 * 60 * 60 * 1000; // Task 2, Q12: Asia/Taipei has no DST
export const LEADERBOARD_CACHE_MS = 60_000;          // Task 3
export const LOBBY_REFRESH_MS = 30_000;              // Task 4, design 5.3
export const LOBBY_HEARTBEAT_MS = 2 * 60 * 1000;     // Task 4
export const LOBBY_STALE_MS = 5 * 60 * 1000;         // Task 4
export const LOBBY_CACHE_MS = 15_000;                // Task 4
```

- 公開網頁（`/lobby/`、`/leaderboard/`）只顯示：選擇公開的玩家名稱（總榜）、列在大廳的伺服器名稱與房間資訊。不顯示 Discord 使用者 ID、伺服器 ID、頻道 ID（設計文件第 2 節反目標）。

## Review Focus

1. 房間到第 3 位玩家答對才達到門檻：之前已經寫進伺服器分數的那些分數，要在下一批計入總榜，而且只計一次（Task 2 `points before the room qualified count once it does`）。
2. 同一批分數重送（D1 已寫入、DO 沒清掉）：總榜的部分也不能加兩次（Task 2 `a retried batch adds global points once`）。
3. 房間開著時關閉 `/settings lobby`：這個房間不能在下一次寫入時又出現在大廳（Task 4 `turning the lobby off hides open rooms for good`）。
4. 被封鎖的伺服器打開大廳：它的房間一律不出現在 `/api/lobby`（Task 4 `blocked servers never reach the lobby`）。
5. 玩家改成 `/profile private` 或 `/profile delete`：快取過期後，名稱就不在 `/api/leaderboard` 與 `/rank global`（Task 3 `private players drop off the board`、Task 1 `profile delete removes global data`）。

---

### Task 1：總榜與大廳的設定

Files:
- Create: `migrations/0005_lobby_leaderboard.sql`、`worker/profiles.js`、`worker/lobby.js`、`tests/worker/profiles.test.js`
- Modify: `worker/guilds.js`、`worker/guildcommands.js`、`worker/commands.js`、`worker/privacy.js`、`worker/interactions.js`、`worker/room.js`、`tests/worker/guilds.test.js`、`tests/worker/privacy.test.js`

Interfaces:
- Consumes: 3a 的 `getGuildSettings`、`settingsCommand`、`profileCommand`、`forgetUserEverywhere`、`removeGuild`、`discord.getGuild`。
- Produces: `migrations/0005_lobby_leaderboard.sql`：

```sql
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
```

- Produces: `worker/guilds.js`：`getGuildSettings` 回 `{ hostRoleId, lobby, leaderboard, guildName }`（兩個開關是 boolean）；`setLobbySetting(db, guildId, on, guildName, now)`；`setLeaderboard(db, guildId, on, now)`；`setGuildName(db, guildId, guildName, now)`。
- Produces: `worker/profiles.js`：`setProfile(db, userId, { isPublic, displayName }, now)`（upsert）；`getPublicUserIds(db, userIds)` → `Set`（每 90 個 ID 一句 `IN (...)`）；`deleteProfileData(db, userId)`（刪 `profiles` 與 `global_scores` 的這位玩家）。
- Produces: `worker/lobby.js` 先只有 `deleteLobbyRoomsOfGuild(db, guildId)`（Task 4 補上其餘函式）。
- Produces: `RoomDO` 的 RPC `setLobby(on)`：本 task 只把 `meta.lobby` 設成 `on` 並存檔（舊資料沒有這個欄位時視為 `false`）；Task 4 再加上寫入與刪除大廳資料。
- Produces: `worker/commands.js`：`settings` 加子指令 `lobby` 與 `leaderboard`，各有必填的 boolean 選項 `enabled`（type 5）；`profile` 加子指令 `public`、`private`。
- Produces: `settingsCommand` 的新子指令（都是 type 4、flags 64，權限同 3a）：
  - `lobby enabled:true`：`discord.getGuild(guildId)` 取得名稱（失敗時回 `Could not read this server's name. Please try again.` 並記 log，不改設定），`setLobbySetting(..., true, name)`，回 `Rooms opened from now on are listed in the public lobby at <origin>/lobby/. Players' nicknames will be shown there.`。
  - `lobby enabled:false`：`setLobbySetting(..., false)`，`deleteLobbyRoomsOfGuild`，並對這個伺服器開著的房間呼叫 Room DO 的 `setLobby(false)`（失敗時記 log，回覆後面加 ` A running room may stay listed for a few minutes.`），回 `Rooms in this server are no longer listed in the lobby.`。
  - `leaderboard enabled:true|false`：回 `Scores from this server now count toward the cross-server leaderboard, for players who chose /profile public.` 或 `Scores from this server no longer count toward the cross-server leaderboard.`。
  - `show` 多兩行 `Lobby: on|off`、`Cross-server leaderboard: on|off`。
- Produces: `profileCommand` 的新子指令（type 4、flags 64，私訊也能用）：`public` 用 `user.global_name || user.username` 存成公開，回 `You will appear on the cross-server leaderboard as <name>. Use /profile private to hide your name.`；`private` 回 `Your name is hidden from the cross-server leaderboard.`。
- Produces: `forgetUserEverywhere` 也呼叫 `deleteProfileData`；`removeGuild` 也刪 `lobby_rooms` 裡這個伺服器的列。`/help` 列出新的子指令。

- [ ] Step 1：寫失敗的測試。`tests/worker/profiles.test.js`：`public and private profiles`（`getPublicUserIds` 只回公開的）；`more than 90 ids are checked in chunks`（200 個 ID）。`tests/worker/guilds.test.js`：`lobby on stores the server name`（`devRecorder.respondWith('getGuild', ...)` 回 `{ name: 'Test Server' }`，`getGuildSettings` 的 `guildName` 是它）；`lobby on fails cleanly when the name cannot be read`（`getGuild` 回 `ok: false`，設定不變，回覆是上面的文字）；`lobby off removes the server's lobby rows`；`leaderboard on and off`；`show lists every setting`。`tests/worker/privacy.test.js`：`profile public uses the global name`；`profile delete removes global data`（`profiles` 與 `global_scores` 都沒有這位玩家）；`a removed guild leaves the lobby`。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：Commit：`git add migrations/0005_lobby_leaderboard.sql worker tests/worker`，message `Add the lobby, leaderboard and profile settings`。

### Task 2：總榜計分

Files:
- Create: `worker/globalcredit.js`、`tests/js/globalcredit.test.js`
- Modify: `worker/scorebuffer.js`、`worker/scores.js`、`worker/room.js`、`worker/roomstore.js`、`worker/limits.js`、`tests/js/scorebuffer.test.js`、`tests/worker/scores.test.js`、`tests/worker/room.test.js`

Interfaces:
- Consumes: 3a 的 `takeBatch`、`applyScoreBatch`、`#flushScores`；Task 1 的 `getGuildSettings`、`getPublicUserIds`。
- Produces: `worker/globalcredit.js`（純函式）：
  - `globalDay(now)` → `'YYYY-MM-DD'`，取 `new Date(now + GLOBAL_DAY_OFFSET_MS)` 的 UTC 日期。
  - `newGlobalState()` → `{ players: [], credited: {} }`；`credited` 是 `{ <game>: { <userId>: { points, correct } } }`。
  - `notePlayer(state, userId)`：答對時把玩家加進 `players`（不重複）。
  - `globalRows({ state, tally, eligible, publicIds })` → `{ rows, credited }`：`players.length < GLOBAL_MIN_PLAYERS` 時 `rows: []`、`credited` 不變。否則對 `tally` 的每個 (game, userId) 算 `points` 與 `correct` 減去已計入的差額；差額大於 0 而且 `eligible` 為真、`userId` 在 `publicIds` 裡時放進 `rows`（`{ userId, game, points, correct }`）；不論有沒有放進 `rows`，新的 `credited` 都推進到目前的值（不公開或伺服器沒開總榜的分數不會之後補算）。
- Produces: `takeBatch(buffer, extra = {})`：把 `extra` 的欄位併進新建立的 `inflight`（已有 `inflight` 時忽略 `extra`，重送用原本的內容）。
- Produces: `applyScoreBatch(db, { roomCode, guildId, seq, games, globalRows = [], day = null, now })`：在同一個 batch 的伺服器分數之後，每個 `globalRows` 加一句（8 個 bound parameter）：

```sql
INSERT INTO global_scores (user_id, game, day, points, correct, updated_at)
VALUES (?, ?, ?, MIN(?, ?), ?, ?)
ON CONFLICT (user_id, game, day) DO UPDATE SET
  points = MIN(?, points + excluded.points),
  correct = correct + excluded.correct,
  updated_at = excluded.updated_at
```

  （兩個 `MIN` 的第一個參數都是 `GLOBAL_DAILY_CAP_PER_GAME`。）
- Produces: `RoomDO`：
  - 新的儲存部分 `global`（`worker/roomstore.js` 的 key 放在 `scores` 之後、`summary` 之前），`#load` 沒有時用 `newGlobalState()`；`open` 時重設。
  - `chatMessage`：結果是 `correct` 時 `notePlayer(this.global, authorId)`。
  - `#flushScores`：沒有 `inflight` 而且 `pending` 不是空的時，先讀 `getGuildSettings(env.DB, guildId).leaderboard` 與 `getPublicUserIds(env.DB, <tally 裡的玩家>)`（讀取失敗算這一次寫入失敗，走 `batchFailed`），用 `globalRows` 算出 `rows` 與新的 `credited`，`takeBatch(this.scores, { globalRows: rows, day: globalDay(now) })`，同時把 `this.global.credited` 換成新的並存檔。之後照 3a 寫入。
  - `forgetUser(userId)` 也從 `global.players` 與 `credited` 刪掉這位玩家。
- Produces: `worker/limits.js` 加 `GLOBAL_MIN_PLAYERS`、`GLOBAL_DAILY_CAP_PER_GAME`、`GLOBAL_DAY_OFFSET_MS`。

- [ ] Step 1：寫失敗的純邏輯測試 `tests/js/globalcredit.test.js`：`globalDay uses Taipei midnight`（`Date.UTC(2026, 11, 10, 15, 59)` 是 `'2026-12-10'`，`Date.UTC(2026, 11, 10, 16, 0)` 是 `'2026-12-11'`）；`fewer than three players give no rows`；`the third player releases every earlier point once`；`private players and closed servers are skipped and not credited later`；`a later call only adds the new points`。`tests/js/scorebuffer.test.js`：`takeBatch keeps extra fields with the inflight batch`。`tests/worker/scores.test.js`：`global points are capped per player, game and day`（同一天兩批各 70 分，結果 100；隔天另算）。
- [ ] Step 2：寫失敗的 DO 測試（`tests/worker/room.test.js`；伺服器的 `leaderboard` 打開，三位玩家都 `/profile public`，或直接用 `setProfile` 寫入）：
  - `points before the room qualified count once it does`（Review Focus 1）：u1、u2 各答對一題並寫入（`global_scores` 沒有資料）；u3 答對後再寫入，三人各有 1 分；再寫入一次，仍是各 1 分。
  - `a retried batch adds global points once`（Review Focus 2）：三人答對後 `takeBatch` 並直接 `applyScoreBatch` 同一批，再讓 alarm 寫入，總榜仍是各 1 分。
  - `a server without the leaderboard adds nothing`。
  - `host guesses never count`：主持人頁作答不進 `global_scores`。
- [ ] Step 3：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker tests/js/globalcredit.test.js tests/js/scorebuffer.test.js tests/worker/scores.test.js tests/worker/room.test.js`，message `Credit qualified rooms to the cross-server leaderboard`。

### Task 3：`/rank global` 與 `/leaderboard/` 頁

Files:
- Create: `worker/leaderboard.js`、`games/leaderboard/index.html`、`games/leaderboard/leaderboard.js`、`games/leaderboard/board.js`、`games/leaderboard/leaderboard.css`、`tests/worker/leaderboard.test.js`、`tests/js/board.test.js`
- Modify: `worker/scores.js`、`worker/scorecommands.js`、`worker/commands.js`、`worker/texts.js`、`worker/index.js`、`worker/limits.js`、`wrangler.jsonc`、`tests/js/texts.test.js`

Interfaces:
- Produces: `worker/scores.js` 的 `topGlobalScores(db, game, n)`（`game` 是 `null` 時是所有遊戲加總）→ `[{ name, points, correct }]`：`global_scores` JOIN `profiles`（`public = 1`），依 `user_id` 加總，`points > 0`，`ORDER BY points DESC, correct DESC, user_id LIMIT ?`；名稱用 `profiles.display_name`，不回 `user_id`。
- Produces: `worker/texts.js` 的 `globalLeaderboardMessages(boards)`：`boards` 是 `[{ header, rows }]`，第一個是 `Cross-server leaderboard: all games`，之後每個遊戲 `Cross-server leaderboard: <GAME_LABELS 的名稱>`；每列 `` `${序號}. ${safeName(name)}  ${points} pts  (${correct} correct)` ``，放在 code block 裡；沒有列時 `No one is on the board yet.`。全部放得進 2000 字就一則，否則每個 board 一則（同 `roomSummaryMessages`）。
- Produces: `/rank` 的 choices 加 `{ name: 'Cross-server leaderboard', value: 'global' }`；`/rank global` 的第一則用 editOriginal，其餘用 `followUp`。
- Produces: `worker/leaderboard.js` 的 `leaderboardData(db, now)` → `{ updatedAt, total, games: [{ key, title, rows }] }`（每個 board 取 `RANK_SIZE` 名），以及模組層級的快取 `cachedLeaderboard(db, now)`（`LEADERBOARD_CACHE_MS` 內回同一份）。
- Produces: `GET /api/leaderboard` 回上面的 JSON，`Cache-Control: no-store`；`wrangler.jsonc` 的 `run_worker_first` 與 `worker/index.js` 的 `WORKER_FIRST` 加 `/api/*`；其他 `/api/` 路徑回 404。
- Produces: `/leaderboard/` 頁：`board.js` 是純函式 `boardView(data)` → `{ state: 'empty' | 'ready', sections: [{ title, rows: [{ rank, name, points, correct }] }] }`；`leaderboard.js` 負責抓資料與畫面，四態：載入中（`載入中…`）、錯誤（`載入失敗，請稍後重新整理頁面。` 加一個「重試」按鈕，`console.error`）、空的（`還沒有人上榜。`）、成功（總分榜在前，之後每個遊戲一個榜）；每 30 秒重新抓，已有資料時不再顯示載入中；頁尾連到 `/about/` 三頁與 `/lobby/`；375px 寬不出現橫向捲動。

- [ ] Step 1：寫失敗的測試。`tests/js/board.test.js`：`empty data is empty`；`sections keep the order and ranks`。`tests/js/texts.test.js`：`global leaderboard text`（有列與沒有列各一個逐字比對）；`a long global leaderboard is split per board`。`tests/worker/leaderboard.test.js`：
  - `only public players are listed, without ids`：公開與不公開的玩家各一位，`/api/leaderboard` 只有公開的那位，JSON 字串裡找不到任何一位的 user ID。
  - `private players drop off the board`（Review Focus 5）：`/profile private` 之後，略過快取（`leaderboardData` 直接呼叫）時名稱不在。
  - `rank global replies with the boards`：`/rank game:global` 的 editOriginal 以 `Cross-server leaderboard: all games` 開頭。
  - `other api paths are 404`。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：手動檢查：`npm run dev`（`wrangler dev --infer-origin-from-routes=false`）下用 dev 路徑與 `applyScoreBatch` 準備資料（或在測試伺服器實際玩），`/leaderboard/` 四種狀態都看過一次（錯誤狀態用開發者工具擋掉 `/api/leaderboard`），375px 寬沒有橫向捲動。結果寫進 report。
- [ ] Step 6：Commit：`git add worker games/leaderboard wrangler.jsonc tests/js/board.test.js tests/js/texts.test.js tests/worker/leaderboard.test.js`，message `Add the cross-server leaderboard command and page`。

### Task 4：大廳

Files:
- Create: `games/lobby/index.html`、`games/lobby/lobby.js`、`games/lobby/lobbyview.js`、`games/lobby/lobby.css`、`tests/worker/lobby.test.js`、`tests/js/lobbyview.test.js`
- Modify: `worker/lobby.js`、`worker/room.js`、`worker/interactions.js`、`worker/index.js`、`worker/limits.js`、`tests/worker/room.test.js`

Interfaces:
- Consumes: Task 1 的 `getGuildSettings`、`setGuildName`、`lobby_rooms`；3a 的 `isStartBlocked`、`discord.getGuild`、`blocked_guilds`。
- Produces: `worker/lobby.js` 補上：`upsertLobbyRoom(db, row)`（row 欄位同 `lobby_rooms`）、`deleteLobbyRoom(db, code)`、`listLobbyRooms(db, now)` → `[{ code, guildName, game, found, total, viewers, createdAt }]`（排除 `blocked_guilds` 裡的伺服器與 `updated_at < now - LOBBY_STALE_MS` 的列，依 `created_at` 由新到舊）、`cachedLobby(db, now)`（`LOBBY_CACHE_MS` 的 isolate 快取）。
- Produces: `/start`：伺服器的 `lobby` 打開而且沒有被封鎖時，先 `discord.getGuild` 更新 `guild_name`（失敗時沿用存著的，記 log），`open` 多傳 `lobby: true, guildName`；開場公告的最後加一行 `This room is listed in the public lobby, so your nickname will appear on a public web page.`（設計文件 5.3、第 12 節）。
- Produces: `RoomDO`：
  - `meta.lobby`、`meta.guildName`、`meta.lobbyAt`（上次寫入大廳的時間）；記憶體的 `lobbyDirty`，在 `found`、`switch`、`reset` 事件與觀眾連上、離開時設成 `true`。
  - 列在大廳時，`#scheduleAlarm` 的候選時間加上 `lobbyDirty ? lobbyAt + LOBBY_REFRESH_MS : lobbyAt + LOBBY_HEARTBEAT_MS`；alarm 到了時 `upsertLobbyRoom`（`game` 是目前遊戲、`found` 與 `total` 是目前遊戲的、`viewers` 是觀眾數），成功後 `lobbyDirty = false`、`lobbyAt = now`；失敗記 log，下一次 alarm 再試。`open` 時立刻寫一次。
  - `setLobby(on)`：沿用 Task 1，`on` 為 `false` 時另外 `deleteLobbyRoom`。`/settings lobby enabled:true` 不呼叫它，所以已經開場的房間不會被加進大廳（它們的開場公告沒有寫明會公開暱稱）。
  - `#finish` 在 `closeRoom` 之前 `deleteLobbyRoom`（D1 步驟，失敗時跟著 half-ended 重試）。
- Produces: `GET /api/lobby` → `{ rooms: [{ guildName, game, gameTitle, found, total, viewers, createdAt, url }] }`，`url` 是 `/r/<code>`，`Cache-Control: no-store`。
- Produces: `/lobby/` 頁：`lobbyview.js` 是純函式 `lobbyView(data, now)` → `{ state: 'empty' | 'ready', rows: [{ guildName, gameTitle, progress: '<found>/<total>', viewers, openedAt: <台灣時間 HH:mm>, url }] }`；`lobby.js` 負責抓資料與畫面，四態：載入中、錯誤（`載入失敗，請稍後重新整理頁面。` 加「重試」按鈕）、空的（`目前沒有公開的房間。`）、成功（欄位：伺服器、遊戲、進度、觀眾、開場時間；整列是連到房間的連結）；每 30 秒重新抓；頁尾連到 `/about/` 三頁與 `/leaderboard/`；375px 寬改成卡片排列，不出現橫向捲動。

- [ ] Step 1：寫失敗的測試。`tests/js/lobbyview.test.js`：`empty`；`rows show progress and Taipei time`（`createdAt` 是 `Date.UTC(2026, 11, 10, 12, 5)` 時 `openedAt === '20:05'`）。`tests/worker/lobby.test.js`：
  - `a lobby room is listed without ids`：`lobby` 打開的伺服器 `/start` 之後，`/api/lobby` 有那個房間，`url` 是 `/r/<code>`，JSON 裡沒有伺服器 ID 與頻道 ID；開場公告含上面那一行。
  - `servers without the lobby are not listed`。
  - `blocked servers never reach the lobby`（Review Focus 4）：`blocked_guilds` 有這個伺服器（`no_start = 0`）時，`lobby` 打開也不在 `/api/lobby`。
  - `turning the lobby off hides open rooms for good`（Review Focus 3）：房間列在大廳後 `/settings lobby enabled:false`，`listLobbyRooms` 沒有它；之後答對一題並跑 alarm，仍然沒有。
  - `an ended room leaves the lobby`、`a row that stopped updating is hidden`（`updated_at` 改到 6 分鐘前）。
  `tests/worker/room.test.js`：`lobby rows follow the room`：答對一題、跑 alarm 後 `found` 加 1；連上一個觀眾後 `viewers` 是 1。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：手動檢查：`npm run dev`（`wrangler dev --infer-origin-from-routes=false`）下開兩個列在大廳的房間（dev 路徑或測試伺服器），`/lobby/` 列出兩個、點進去是觀眾頁；結束一個後 30 秒內消失；四態都看過；375px 寬沒有橫向捲動。結果寫進 report。
- [ ] Step 6：Commit：`git add worker games/lobby tests/js/lobbyview.test.js tests/worker/lobby.test.js tests/worker/room.test.js`，message `Add the public lobby`。

### Task 5：隱私權政策更新、正式環境與開放邀請

Files:
- Modify: `games/about/privacy.html`、`games/about/terms.html`、`tests/js/about-pages.test.js`、`wrangler.jsonc`、`tools/register_commands.mjs`、`tests/js/register-commands.test.js`、`.gitignore`、`README.md`
- Create: `docs/2026-12-10-public-launch-checklist.md`

Interfaces:
- Produces: `privacy.html` 加 `#lobby`（列在大廳時陌生人看得到伺服器名稱、玩家暱稱與作答）與 `#leaderboard`（只有伺服器打開、而且玩家自己 `/profile public` 才上榜；顯示的名稱；每日上限；`/profile private` 與 `/profile delete` 的差別）；`terms.html` 的 `#rules` 加「不得用分身刷總榜」；兩頁最上方再放「草稿，尚未生效」，擁有者確認後才拿掉（Q1）。網址寫 `https://game.camel0311.dev`。
- Produces: `wrangler.jsonc` 的 `env.production`：`routes`（`[{ "pattern": "game.camel0311.dev", "custom_domain": true }]`，一定要寫，`routes` 會從最上層繼承，不寫就會搶測試網域，見 3a 計畫附錄 A）、`vars`（`GATEWAY_SHARDS`、`ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`，後兩個先留空字串，擁有者在 Step 7 填）、`d1_databases`（`database_name: "quiz-rooms-prod"`，`database_id` 是全 0 的占位值）、`durable_objects.bindings`（`ROOM`、`GATEWAY`、`CONNECTIONS`）都在 `env.production` 裡重寫一次（這三個不會從最上層繼承）；`triggers`、`assets`、`exports` 會繼承，不必重寫，`triggers` 只有要不同排程時才在 `env.production` 另寫（見本計畫附錄）。Worker 名稱會是 `discord-quiz-games-production`。
- Produces: `tools/register_commands.mjs` 的 `--vars <路徑>`：改讀另一個 vars 檔（正式 application 的值），預設仍是 `.dev.vars`。`.gitignore` 加 `.dev.vars*`。
- Produces: 開放邀請 checklist（擁有者依序執行；帳號資源的 `cf` 指令先加 `--dry-run`，寫法同 3a Task 12 的 checklist）：
  1. 建立正式 application（打開 Message Content Intent、Public Bot）。
  2. 確認 `game.camel0311.dev` 沒有既有的 CNAME：`cf dns records list --zone camel0311.dev --name game.camel0311.dev`。
  3. `npx wrangler d1 create quiz-rooms-prod` 並把 ID 填進 `env.production`；`npx wrangler d1 migrations apply quiz-rooms-prod --env production --remote`；三個 secret 用 `npx wrangler secret put <名稱> --env production`；`npx wrangler deploy --env production`。
  4. 儀表板 Workers & Pages 確認：`discord-quiz-games-production` 的網域只有 `game.camel0311.dev`，`discord-quiz-games` 的網域仍是 `game-beta.camel0311.dev`。
  5. 正式環境的 Access：照 3a Task 12 第 2 項建立 `game admin (production)`（`destinations` 是 `game.camel0311.dev/admin` 與 `game.camel0311.dev/admin/*`）與只允許擁有者的 policy，把 `aud` 填進 `env.production` 的 `ACCESS_AUD`（team domain 相同），再 `npx wrangler deploy --env production`。
  6. Discord：Interactions Endpoint URL `https://game.camel0311.dev/interactions`、Privacy Policy URL `https://game.camel0311.dev/about/privacy.html`、Terms of Service URL `https://game.camel0311.dev/about/terms.html`；`node tools/register_commands.mjs --global --vars .dev.vars.production`。
  7. 花費上限：方案是 Workers Paid 時，3a Task 12 設的是整個帳號的 Workers 與 Durable Objects 上限，確認 Spend Management 的金額把兩個環境一起算進去之後仍合理。方案是 Free 時，3a 略過了這一項（Ruling T12-2），這裡記「略過（Free）」，並確認封測 checklist「3b 正式環境之前」已經記下方案的決定。
  8. 部署後確認表：`/dev/rooms` 404、`answers.json` 404、`/lobby/`、`/leaderboard/`、`/about/` 三頁 200；沒登入時 `/admin/api/rooms` 不是 200，登入 Access 後 `/admin/` 能打開；workers.dev 網址不再提供服務。
  9. 邀請網址放在哪裡由擁有者決定；上線後第一週每天看一次 `wrangler tail --env production` 與花費。

- [ ] Step 1：寫失敗的測試：`tests/js/about-pages.test.js` 檢查新的兩個段落 id；`tests/js/register-commands.test.js`：`--vars reads another file`。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"`，預期 FAIL；實作；再跑 PASS；`npx vitest run`、pytest 全過；`npx wrangler deploy --env production --dry-run` 沒有設定錯誤（不需要登入；需要登入時略過並在 report 說明）。
- [ ] Step 3：寫 checklist 與 README「正式環境」一節。
- [ ] Step 4：Commit：`git add games/about tests/js/about-pages.test.js tests/js/register-commands.test.js wrangler.jsonc tools/register_commands.mjs .gitignore README.md docs/2026-12-10-public-launch-checklist.md`，message `Add the lobby and leaderboard policy drafts and the production environment`。

擁有者在場（Q1、Q9）：
- [ ] Step 5：把兩頁的新段落交給擁有者確認，並請擁有者決定是否在上線前加英文版（擁有者決定 Q1：上線前決定）。照確認的文字修改、拿掉「草稿，尚未生效」，`pages are no longer drafts` 測試照舊通過，commit：message `Publish the lobby and leaderboard policy sections`。要英文版時，上線前另加一個 task 起草英文頁（同樣的段落 id，擁有者確認後才公開），Step 7 順延到英文頁完成。
- [ ] Step 6：先在測試環境部署 3b（`npx wrangler d1 migrations apply quiz-rooms --remote` 套用 0005、`npx wrangler deploy`），在封測伺服器試 `/settings lobby`、`/settings leaderboard`、`/profile public`、`/rank global`、`/lobby/`、`/leaderboard/`，結果寫進 checklist。
- [ ] Step 7：確認 3a 的封測已通過（擁有者決定 Q9：3b 做完才上線），並問擁有者是否現在上線；同意後陪擁有者照開放邀請 checklist 操作，第 5 項填好的 `ACCESS_AUD` 與結果一起 commit。

---

## 附錄：查證紀錄（2026-12-10）

3a 計畫附錄 A 與第二階段附錄的事實照舊有效。本計畫另外用到：

- wrangler 環境：Worker 名稱是 `<最上層 name>-<環境名稱>`；綁定與環境變數屬於不繼承的設定，每個環境要自己寫；secret 用 `wrangler secret put <KEY> --env <環境>` 分開設定；本機開發可用 `.dev.vars.<環境名稱>`（developers.cloudflare.com/workers/wrangler/environments/）。設定文件（developers.cloudflare.com/workers/wrangler/configuration/）列 `vars`、`durable_objects` 為不繼承，`triggers`、`migrations`、`assets` 為可繼承；`d1_databases` 文件沒逐項列，但 wrangler 4.172 原始碼把它與 `vars`、`durable_objects` 同樣當成不繼承，`exports` 則是可繼承（2026-12-10 查證）。所以 `env.production` 要重寫 `vars`、`d1_databases`、`durable_objects`，其餘繼承；仍用 `--dry-run` 檢查。例外是 `routes`：它也是可繼承的設定（3a 計畫附錄 A），最上層已經是測試網域，`env.production` 不寫自己的 `routes` 就會沿用測試網域，所以一定要寫。不同環境的 Durable Object 是否是不同的 namespace，那一頁沒寫；依 Worker 名稱不同推得是分開的（未確認）。
- SQLite 的 `ALTER TABLE ... ADD COLUMN` 可以加 `NOT NULL DEFAULT <常數>` 的欄位，一句只加一欄（sqlite.org/lang_altertable.html）。D1 跑的是 SQLite，`applySchema` 以 `;` 切開後逐句執行。
- 純量函式 `MIN(X, Y, ...)` 回傳最小值（sqlite.org/lang_corefunc.html#min_scalar），用在總榜的每日上限。
