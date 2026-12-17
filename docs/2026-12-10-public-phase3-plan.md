# 公開版第三階段 3a（分數、指令、上限、隱私、管理頁與封測）實作計畫

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Goal：完成設計文件第 13 節步驟 8–10，並收掉第二階段留下的項目。做完時，伺服器分數寫進 D1，`/rank`、`/reset`、`/settings`、`/profile delete` 可用；第 11 節其餘的上限都有作用；隱私權政策、服務條款與資料來源頁上線；擁有者有自己的管理頁 `/admin`（Cloudflare Access 保護）；Gateway 不會在沒有房間時一直連著；接著用測試網域 `game-beta.camel0311.dev` 與測試 bot 在幾個朋友的伺服器封測。單機模式照常能玩。

Architecture：Room DO 把每則作答同時記進本場統計（tally）與一份待寫入的差額（score buffer），每 10 秒、換遊戲、交卷與房間結束時，用一個 D1 batch 把差額加進 `scores` 表；batch 的第一句寫入 `score_flushes(room_code, seq)`，同一批重送時整批失敗，因此每批只會算一次。新的 slash command 放在 `worker/scorecommands.js` 與 `worker/guildcommands.js`，資料存取在 `worker/scores.js`、`worker/guilds.js`，刪除流程集中在 `worker/privacy.js`。WebSocket 的全站與每個 IP 上限由新的 `ConnectionsDO`（全站一個）計數，Room DO 是自己連線數的唯一來源，`ConnectionsDO` 定期向各房間對帳。Gateway DO 定期問各房間是否還開著，Room DO 定期問 D1 自己的那一筆是否還在，兩邊各自修正不一致。管理頁的頁面與 API 都在 `/admin` 底下，先由 Cloudflare Access 擋在前面，Worker 再驗證每個請求的 Access JWT（`worker/access.js`），沒有或驗不過一律回 404。

Tech Stack：沿用第二階段：Cloudflare Workers、Durable Objects（SQLite 儲存、WebSocket Hibernation、alarm）、Workers Static Assets、D1、Cron Triggers（本階段新增）；wrangler 4；Vitest 4 加 `@cloudflare/vitest-plugin`；`node:test`；Discord API v10。單機部分 Python 3.11、pytest。

Spec：`docs/2026-12-09-public-multiroom-design.md`（第 5、8、10、11、12、13、14、15 節），加上第二階段交接的項目（見下方「第二階段留下的項目」）。格式與已查證的事實沿用 `docs/2026-12-09-public-phase2-plan.md`。

計畫拆分（writing-plans 的 Scope Check）：步驟 8–11 拆成兩份計畫。
- 本計畫（3a）：步驟 8、9、10 與第二階段留下的項目，最後一個 task 是封測。
- `docs/2026-12-10-public-phase3b-plan.md`（3b）：步驟 11，大廳、跨伺服器總榜，以及正式環境與開放邀請。
- 理由：設計文件的順序是封測（步驟 10）通過才開放邀請，大廳與總榜（步驟 11）是開放之後才有意義的公開功能。3a 做完就是一個可以封測的完整版本（分數、指令、上限、隱私、資料刪除都在）；3b 建立在 3a 的 D1 分數與批次寫入上，只加總榜的部分與大廳，各自都能單獨測試與部署。兩份合成一份會有 17 個 task，而且封測的回饋可能改變 3b 的細節。

第二階段留下的項目與負責的 task：
- Gateway 與房間的對帳（Gateway 定期檢查每個頻道的 Room DO，沒有開著的房間就取消註冊；反方向是 Room DO 開著但 D1 那一筆已經關閉）：Task 5。
- 每日 Identify 計數存在儲存裡，op 9 且 d 為 false 時逐次拉長等待：Task 5。
- `canShowImage` 每張圖都查 D1 並複製整份房間狀態：Task 7。
- `/rooms` 列出呼叫者看不到的頻道：Task 8（擁有者決定 Q3）。
- 公開版的三個遊戲頁載入失敗時，文字仍要人確認 bot 有沒有在跑：Task 10。
- Gateway 收到 READY 時清掉已離開的伺服器的資料：Task 6。
- 未登入的 WebSocket 上限（每個 IP 30 條、全站 3,000 條、不送 hello 的連線逾時、resync 洗版）：Task 9。
- 不做：live house 地圖在公布解答後變空白、公布解答後沒有重新開始按鈕（擁有者決定先不做）。

和設計文件不同或設計文件沒寫的地方（實作者的判斷，擁有者可推翻）：
- 分數每 10 秒寫一次 D1（設計文件 10.1 寫「每隔幾秒」）；寫入失敗 60 秒後重試，房間結束前一定寫完才關閉。
- `/rank` 沒給遊戲時，看這個頻道的房間目前的遊戲，沒有房間就用 `all`；回覆所有人都看得到，和 `!rank` 一樣。
- `/reset` 的遊戲選項改成必填（遊戲代號或 `all`）：公開版一個伺服器可能同時有好幾個房間，沒有「目前的遊戲」可以預設。回覆所有人都看得到。
- `/settings` 用子指令：`show`、`host-role`（不帶角色就是清除）。大廳與總榜的開關在 3b 加。
- `/profile` 本計畫只做 `delete`；`public`、`private` 在 3b 加。`/profile` 與 `/help` 也能在 bot 的私訊裡用（全域指令才有，Task 12）。
- `/start`、`/end`、`/game`、`/host` 拿掉 `default_member_permissions`，所有成員都看得到，由伺服器端判斷主持資格。否則有主持人角色、沒有管理頻道權限的人在指令選單裡看不到這幾個指令（擁有者決定 Q4）。
- 結束的房間紀錄永久保存（擁有者決定 Q5）：D1 的 `rooms` 那一筆（伺服器、頻道、房間碼、開場者的 Discord ID、開始與結束時間）是管理頁房間歷史的來源，也用來追查問題。Room DO 結束後留下的成績摘要也不刪，但結束時從 DO 的 `meta` 拿掉開場者 ID 與主持人密鑰的雜湊。只有兩種情況會刪：`/profile delete` 把這位玩家的 ID 從所有房間紀錄拿掉；bot 被移出伺服器時刪除該伺服器的房間紀錄（D1 那一筆與 Room DO 的儲存）。每日 Cron Trigger 只清超過 7 天的 `score_flushes`。
- 每個 IP 的計算方式：IPv4 用完整位址，IPv6 用前 64 位元（同一個家用網路通常拿到同一個 /64）；只存它的 SHA-256 前 16 個 hex 字元，不存原始 IP。另外加一條設計文件沒有的上限：每個 IP 每分鐘最多建立 30 條連線，避免斷了又連的洗版。
- 每個 IP 超過上限時以新的 close code 4029 關閉，頁面顯示「這個網路的連線數已達上限，稍後自動重試」；全站滿了沿用 4001（人數已滿）。
- 每條連線每 10 秒最多送 20 則訊息（ping 由 auto-response 處理，不算在內），超過以 1008 關閉；連上後 10 秒內沒送 hello 也以 1008 關閉。
- 每日 Identify 預算 300 次（Discord 的上限是全 bot 每天 1,000 次），平均分給各 shard；用完就停到下一個 UTC 日。op 9 且 d 為 false 連續發生時，在原本 1–5 秒之外再加上 0、15 秒、1 分、5 分、15 分。
- 音樂祭手環圖片的網址多帶 Room DO 的 ID（`&r=<64 個 hex>`），Worker 直接用 `idFromString` 找到房間，不查 D1；Room DO 用記憶體裡的 `Set` 回答，不再複製整份狀態。
- `/rooms` 依呼叫者在各頻道的權限過濾，權限用 Discord REST 算（擁有者決定 Q3）。
- 封鎖名單分成伺服器與使用者兩種，由擁有者在管理頁 `/admin` 新增與移除（Task 11，擁有者決定 Q8）。被封鎖的伺服器不列在大廳，`no_start` 時也不能開場；被封鎖的使用者不能開場，也不能用 `/end`、`/game`、`/host`（Task 4 的檢查）。
- 管理頁 `/admin` 只給擁有者用：Cloudflare Access 的 self-hosted 應用程式擋在前面（擁有者用 email 一次性密碼或 GitHub 登入），Worker 另外驗證 `Cf-Access-Jwt-Assertion`（RS256、team domain 的公鑰、`aud`、`iss`、`exp`、`nbf`），沒有或驗不過一律回 404，所以從 workers.dev 或 Access 沒設好時都看不到。設計文件第 2 節的「不做網站帳號系統」不受影響：沒有註冊與帳號資料，登入由 Cloudflare Access 處理。
- 網域（擁有者決定 Q2）：測試環境 `https://game-beta.camel0311.dev`（Task 12），正式環境 `https://game.camel0311.dev`（3b Task 5），都用 Workers Custom Domain（`routes` 加 `custom_domain: true`），只用一層子網域。設了 `routes` 之後 `workers_dev` 預設變成 false，workers.dev 網址不再提供服務。
- 收到 READY 時，只有在伺服器清單看起來完整時才刪資料：清單是空的，或這個 shard 有註冊的頻道而它們的伺服器一個都不在清單裡，就整個略過並記 log。
- 公開頁放在 `/about/`：`/about/privacy.html`、`/about/terms.html`、`/about/credits.html`。

擁有者決定（2026-12-10 回答全部 13 項；當初的選項與答案記在本計畫最後的「附錄 B」，3a 與 3b 共用）。下表是 3a 用到的決定落在哪個 task：

| 編號 | 決定 | 落在 | 擁有者的答案 |
|---|---|---|---|
| Q1 | 隱私權政策與服務條款的內容 | Task 10（文字）、Task 12（Email Routing） | 營運者 Camel；聯絡信箱 `contact@camel0311.dev`（Cloudflare Email Routing 轉寄到擁有者信箱，擁有者設定）；封測只有繁體中文，是否加英文在正式上線前（3b Task 5）決定；不寫準據法或管轄法院條款 |
| Q2 | 封測的範圍、網域與通過標準 | Task 12 | 3–5 個伺服器、至少兩週、通過標準照 Task 12；測試網域 `game-beta.camel0311.dev`（Workers Custom Domain） |
| Q3 | `/rooms` 是否依頻道權限過濾 | Task 8 | A：過濾，看不到的列出 `(+N more in channels you cannot see)` |
| Q4 | 指令對所有成員顯示，由伺服器端判斷主持資格 | Task 4 | A |
| Q5 | 結束的房間紀錄保留多久 | Task 6、Task 10、Task 11 | 永久保存，含開場者的 Discord ID；隱私權政策寫明永久保存與用途；`/profile delete` 與移除 bot 時照樣刪 |
| Q6 | Cloudflare 花費上限 | Task 12 擁有者步驟 | C：Workers 與 Durable Objects 各自設定，USD 10 寄信、USD 30 停止（每個帳期） |
| Q7 | 每個 IP 同時的連線數 | Task 9 | 30 |
| Q8 | 封鎖名單怎麼維護 | Task 4、Task 11 | 改成擁有者專用的管理頁 `/admin`（Cloudflare Access 加上 Worker 驗 JWT），封鎖伺服器 ID 與使用者 ID |
| Q9 | 正式環境什麼時候上線 | 3b Task 5 | 3b 做完才上線 |

## Global Constraints

- 工具鏈（沿用第二階段，README「公開版開發（Cloudflare）」有說明）：
  - WSL Ubuntu 20.04 跑不了 workerd。Node、vitest、wrangler 一律用 Windows 的 Node v24，從 W: 磁碟機執行（W: 對應 `\\wsl.localhost\Ubuntu-20.04`）。W: 不存在時用 `net use W: \\wsl.localhost\Ubuntu-20.04 /persistent:no` 對應（README「公開版開發（Cloudflare）」有這個步驟；失敗就停下回報）。
  - PowerShell，工作目錄 `W:\home\camel0311\code\Game`：`npx vitest run`（Worker 與 DO 測試）、`node --test "tests/js/*.test.js"`（純 JS 測試）。單一檔案：`npx vitest run tests/worker/scores.test.js`、`node --test tests/js/scorebuffer.test.js`。
  - pytest 與 git 在 WSL：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && .venv/bin/python -m pytest -q'`，`wsl -d Ubuntu-20.04 -- git -C /home/camel0311/code/Game status`。
  - 在 worktree 分支上執行時，以上路徑一律換成 worktree 的位置（WSL 路徑與對應的 W: 路徑）。
  - 檔案一律 LF。
- 每個 task 的檢查點：pytest 全過、`node --test` 全過、`npx vitest run` 全過。
- 單機模式不能壞：不修改 `bot.py`、`bridge.py`、`dc-bridge.user.js`、`webserver.py`、`scores.py`；bridge 訊息格式不變；shell 在 `/` 的行為不變；遊戲頁在單機模式的文字不變。
- 這些動作要先問擁有者、得到同意才做，而且集中在該 task 最後的「擁有者在場」步驟：`wrangler login`、`wrangler deploy`、`wrangler d1 migrations apply --remote`、`wrangler d1 execute --remote`、`wrangler secret put`、在 Discord Developer Portal 建立或修改 application、註冊指令、在 Cloudflare 設定花費上限、Custom Domain、Email Routing、Access 應用程式與 policy、邀請 bot 進別人的伺服器、公開隱私權政策與服務條款。安裝新的 npm 套件也要先問（本計畫不需要新套件）。執行者不輸入、不讀出任何 token，由擁有者自己貼。
- 帳號資源用的工具：wrangler 照舊負責 dev、deploy、d1 migrations、secret 與 tail，專案不改用 cf。擁有者步驟裡的帳號資源（Access 應用程式與 policy、Email Routing、花費上限、Custom Domain 的 DNS 檢查）先給 `cf` 0.15 的指令加 `--dry-run`，擁有者看過輸出再拿掉 `--dry-run` 執行；cf 0.15 沒有對應指令的（花費上限）寫儀表板路徑。執行者只能跑 `cf <group> --help` 這類唯讀指令確認參數。
- Secret 與個人資料：不開啟、不讀取 `.env`、`.dev.vars`、`scores.json`；讀 `.dev.vars` 的工具不印出任何值。vitest 的 `DISCORD_TOKEN` 固定是空字串。log 不印 Discord 使用者 ID、訊息內容與 IP。Discord ID 只在管理頁顯示給擁有者看。
- 新的 wrangler vars（不是 secret，Task 11）：`ACCESS_TEAM_DOMAIN`（例如 `https://<team>.cloudflareaccess.com`）與 `ACCESS_AUD`（Access 應用程式的 AUD tag）。兩個都沒設時 `/admin` 一律回 404。
- `worker/` 裡不使用 `setTimeout`、`setInterval`（`tests/js/worker-guards.test.js` 會掃到新檔案）。期限一律用 DO alarm 或 Cron Trigger。
- 所有 Discord REST 呼叫只經過 `worker/discord.js`；新的方法也要加進 `createRecorder` 的方法清單。
- D1：migration 只新增檔案（`0001_rooms.sql` 不改）；每一句 SQL 的 bound parameter 不超過 100 個；同一次要一起成功的多筆寫入放在同一個 `db.batch`（D1 的 batch 是一個 transaction）。`tests/worker/helpers.js` 的 `applySchema` 以 `;` 切語句，所以 SQL 裡不能有含 `;` 的字串。
- 數字一律放在 `worker/limits.js`。本計畫新增：

```js
export const SCORE_FLUSH_MS = 10_000;                 // Task 2
export const SCORE_RETRY_MS = 60_000;                 // Task 2
export const RANK_SIZE = 10;                          // Task 3
export const RECONCILE_MS = 5 * 60 * 1000;            // Task 5
export const IDENTIFY_DAILY_BUDGET = 300;             // Task 5, split across shards
export const IDENTIFY_BACKOFF_MS = [0, 15_000, 60_000, 300_000, 900_000]; // Task 5
export const SCORE_FLUSH_KEEP_MS = 7 * 24 * 60 * 60 * 1000; // Task 6, score_flushes only
export const ROOM_ERASE_BATCH = 100;                  // Task 6, ended rooms erased per guild removal run
export const MAX_CONNECTIONS_TOTAL = 3000;            // Task 9
export const MAX_CONNECTIONS_PER_IP = 30;             // Task 9, owner decision Q7
export const CONNECTS_PER_IP_PER_MINUTE = 30;         // Task 9
export const HELLO_TIMEOUT_MS = 10_000;               // Task 9
export const CLIENT_MESSAGE_LIMIT = 20;               // Task 9
export const CLIENT_MESSAGE_WINDOW_MS = 10_000;       // Task 9
export const CONNECTION_SYNC_MS = 5 * 60 * 1000;      // Task 9
export const ACCESS_CERTS_CACHE_MS = 60 * 60 * 1000;  // Task 11
export const ACCESS_CERTS_REFRESH_MIN_MS = 60_000;    // Task 11, unknown kid refetch at most once a minute
export const ADMIN_HISTORY_PAGE_SIZE = 50;            // Task 11
```

- WebSocket close code：沿用 4001、4003、4004、1008，新增 4029（這個網路的連線太多）。close reason 是 123 位元組以內的英文。
- Discord 訊息與 slash command 的回覆用英文（沿用第二階段）；送出的訊息與回覆一律 `allowed_mentions: { parse: [] }`。網頁文字繁體中文、零簡體字（`~/.claude/rules/zh-style.md` 的 A 表 grep 0 筆），不用中文破折號，不新增 emoji。
- 頁面處理 loading、error、empty、success 四態，錯誤要有畫面說明並 `console.error`；鍵盤焦點可見；375px 寬不出現橫向捲動。伺服器端的錯誤不能默默吞掉：記 log，而且能讓使用者知道的就要回覆。
- commit：每個 task 最後 commit（有擁有者步驟的 task 可能有第二個 commit），英文 message，不加 Co-Authored-By 或任何 AI 署名；push 另外問。不 commit `.env`、`.dev.vars` 或任何含 token 的內容。

## Review Focus

1. 一批分數已經寫進 D1，但 Room DO 在清掉 inflight 之前被重啟：重試時同一批不能再加一次（Task 2 `a flush that reached D1 but was not cleared counts once`）。
2. `/reset` 時有房間開著，房間還沒寫進 D1 的分數在下一次寫入時又出現：清除之後，那些分數不能再回來（Task 3 `reset drops the scores a running room has not written yet`）。
3. READY 的伺服器清單是空的或不完整（例如 Discord 端暫時異常）：不能因此刪掉所有伺服器的分數（Task 6 `a suspicious READY list deletes nothing`）。
4. Gateway 的定期檢查問 Room DO 失敗，或 Gateway 誤把開著的房間取消註冊：房間不能從此收不到答案（Task 5 `a room check that fails keeps the channel`、`an open room registers its channel again`）。
5. Room DO 被重啟時它的 WebSocket 全斷，但 `ConnectionsDO` 沒收到關閉通知：同一個 IP 的觀眾不能因為殘留的計數被擋在外面超過一次對帳間隔（Task 9 `stale counts are corrected from the rooms`）。

---

### Task 1：分數資料表與 D1 存取

Files:
- Create: `migrations/0002_scores.sql`、`worker/scores.js`、`tests/worker/scores.test.js`
- Modify: `worker/tally.js`、`tests/js/tally.test.js`

Interfaces:
- Produces: `migrations/0002_scores.sql`：

```sql
CREATE TABLE scores (
  guild_id TEXT NOT NULL,
  game TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL DEFAULT 0,
  repeats INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (guild_id, game, user_id)
);
CREATE INDEX scores_user ON scores (user_id);
CREATE TABLE score_flushes (
  room_code TEXT NOT NULL,
  seq INTEGER NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (room_code, seq)
);
CREATE INDEX score_flushes_applied ON score_flushes (applied_at);
```

- Produces: `worker/scores.js`。`Row` 是 `{ userId, name, points, correct, attempts, repeats }`；`games` 和 tally 同形狀 `{ <game>: { <userId>: { name, points, correct, attempts, repeats } } }`。
  - `async applyScoreBatch(db, { roomCode, guildId, seq, games, now })` → `'applied' | 'duplicate'`。`games` 沒有任何玩家時什麼都不寫，回 `'applied'`。否則一個 `db.batch`：第一句 `INSERT INTO score_flushes (room_code, seq, applied_at) VALUES (?, ?, ?)`，之後每個 (game, userId) 一句：

```sql
INSERT INTO scores (guild_id, game, user_id, name, points, correct, attempts, repeats, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (guild_id, game, user_id) DO UPDATE SET
  name = excluded.name,
  points = points + excluded.points,
  correct = correct + excluded.correct,
  attempts = attempts + excluded.attempts,
  repeats = repeats + excluded.repeats,
  updated_at = excluded.updated_at
```

    batch 丟錯時查 `SELECT 1 FROM score_flushes WHERE room_code = ? AND seq = ?`：查得到回 `'duplicate'`（這一批之前已經寫入），查不到就把原本的錯丟出。
  - `async topScores(db, guildId, game, n)` → `Row[]`：`points > 0`，`ORDER BY points DESC, correct DESC, attempts ASC, user_id LIMIT ?`（`scores.py` 的 `_rank`，最後用 `user_id` 讓順序固定）。
  - `async topRepeatScores(db, guildId, game, n)` → `Row[]`：`repeats > 0`，`ORDER BY repeats DESC, user_id LIMIT ?`。
  - `async topAllScores(db, guildId, n)` → `Row[]`：所有遊戲加總，名稱取最近一次更新的那一列（SQLite 的 bare column 搭配 `MAX()`，見附錄 A）：

```sql
SELECT user_id, name, MAX(updated_at) AS last_update,
  SUM(points) AS points, SUM(correct) AS correct, SUM(attempts) AS attempts, SUM(repeats) AS repeats
FROM scores WHERE guild_id = ? GROUP BY user_id HAVING SUM(points) > 0
ORDER BY points DESC, correct DESC, attempts ASC, user_id LIMIT ?
```

  - `async resetScores(db, guildId, game = null)` → 刪掉的列數（`meta.changes`）；`game` 是 `null` 時清這個伺服器的所有遊戲。
  - `async deleteUserScores(db, userId)`、`async deleteGuildScores(db, guildId)`、`async purgeScoreFlushes(db, before)`（刪 `applied_at < before`）。
- Produces: `worker/tally.js` 新增：
  - `mergeTally(into, from)`：四個數字欄位相加，`name` 取 `from` 的；回傳 `into`。
  - `isEmptyTally(tally)`：沒有任何玩家時為 `true`。
  - `dropFromTally(tally, { game = null, userId = null })`：只給 `game` 時刪整個遊戲，只給 `userId` 時刪這個玩家在所有遊戲的紀錄，兩個都給時只刪那一格，兩個都是 `null` 時清空；回傳 `tally`。

- [ ] Step 1：寫失敗的測試。`tests/js/tally.test.js` 加：`mergeTally adds the counts and keeps the newer name`、`isEmptyTally`（`{}` 與 `{ universities: {} }` 都是 true）、`dropFromTally by game, by user and both`。`tests/worker/scores.test.js`（`beforeAll(() => applySchema(env.DB))`，每個測試用不同的 guild 與 room code）：
  - `a batch adds to the stored totals`：seq 1 給 u1 `{ name: 'A', points: 2, correct: 2, attempts: 3, repeats: 1 }`，seq 2 給 u1 `{ name: 'A2', points: 1, correct: 1, attempts: 1, repeats: 0 }`；`topScores` 得到 `[{ userId: 'u1', name: 'A2', points: 3, correct: 3, attempts: 4, repeats: 1 }]`。
  - `a batch applied twice counts once`：同一個 seq 送兩次，第二次回 `'duplicate'`，分數不變。
  - `a failed batch writes nothing`：其中一列的 `name` 是 `null`，`applyScoreBatch` 丟錯；`score_flushes` 沒有這個 seq，`scores` 沒有任何一列。
  - `scores are kept per server`：同一位玩家在 guild A 與 B 各有分數，`topScores(A)` 只有 A 的。
  - `top lists follow the scores.py order`：points 相同時 correct 多的在前，再相同時 attempts 少的在前；0 分的不列出；`n` 生效。
  - `repeat list`：依 repeats 由多到少，0 次的不列出。
  - `all games totals`：u1 在兩個遊戲的分數相加，名稱取 `updated_at` 較新的那一列。
  - `reset clears one game or all, in one server only`：`resetScores(A, 'universities')` 只刪 A 的 universities；`resetScores(A, null)` 刪 A 的全部；B 不變；回傳值等於刪掉的列數。
  - `deleting a user or a server`：`deleteUserScores('u1')` 刪掉 u1 在每個伺服器的列；`deleteGuildScores(B)` 刪掉 B 的所有列。
  - `old flush records are purged`：`purgeScoreFlushes(db, t)` 只刪 `applied_at < t` 的。
  - `a batch of 150 players fits`：150 位玩家一批成功（每句 9 個 bound parameter）。
- [ ] Step 2：跑 `npx vitest run tests/worker/scores.test.js` 與 `node --test tests/js/tally.test.js`，預期新測試 FAIL。
- [ ] Step 3：實作 migration、`worker/scores.js` 與 tally 的三個函式。
- [ ] Step 4：跑完整的 `npx vitest run`、`node --test "tests/js/*.test.js"`、pytest，全部 PASS。
- [ ] Step 5：Commit：`git add migrations/0002_scores.sql worker/scores.js worker/tally.js tests/worker/scores.test.js tests/js/tally.test.js`，message `Add the D1 score tables and their queries`。

### Task 2：Room DO 批次寫入分數

Files:
- Create: `worker/scorebuffer.js`、`tests/js/scorebuffer.test.js`
- Modify: `worker/room.js`、`worker/roomstore.js`、`worker/limits.js`、`tests/worker/room.test.js`、`tests/js/roomstore.test.js`

Interfaces:
- Consumes: Task 1 的 `applyScoreBatch`、`mergeTally`、`isEmptyTally`、`dropFromTally`；`recordGuess`（`worker/tally.js`）。
- Produces: `worker/scorebuffer.js`（純函式，會改動傳入的 buffer，可以 JSON 化）：
  - `newScoreBuffer()` → `{ nextSeq: 1, pending: {}, inflight: null, dueAt: null, retryAt: null }`。
  - `recordPending(buffer, game, userId, name, result, now)`：用 `recordGuess` 記進 `pending`；`dueAt` 是 `null` 時設成 `now + SCORE_FLUSH_MS`。
  - `takeBatch(buffer)` → `{ seq, games } | null`：有 `inflight` 就回它；否則 `pending` 不是空的時候，把它移成 `inflight = { seq: nextSeq, games: pending }`、`nextSeq += 1`、`pending = {}`、`dueAt = null`，回 `inflight`；都沒有時回 `null`。
  - `batchApplied(buffer)`：`inflight = null`、`retryAt = null`。
  - `batchFailed(buffer, now)`：`retryAt = now + SCORE_RETRY_MS`。
  - `dropScores(buffer, { game = null, userId = null })`：對 `pending` 與 `inflight.games` 各做一次 `dropFromTally`；`inflight` 因此變空時設成 `null`。
  - `nextFlushAt(buffer)` → `retryAt`、`dueAt` 裡非 `null` 的最小值，都沒有時 `null`。
- Produces: `worker/roomstore.js` 的 key 依序是 `meta`、`room`、`tally`、`recent`、`announced`、`reactions`、`scores`、`summary`。
- Produces: `RoomDO` 的變化：
  - `scores` 是新的儲存部分（`OPEN_PARTS` 加上它），`#load` 時沒有就用 `newScoreBuffer()`；房間結束到一半（half-ended）時也要接回 `scores`。
  - `chatMessage`：每個結果除了 `recordGuess(this.tally, ...)`，也 `recordPending(this.scores, result.game, authorId, name, result, now)`。主持人作答不記（照舊）。
  - `#flushScores(now, { strict = false } = {})`：同時只跑一個（進行中時回同一個 promise）。`takeBatch` 是 `null` 就結束；否則先存 `scores`，再 `applyScoreBatch(this.env.DB, { roomCode: meta.code, guildId: meta.guildId, seq, games, now })`，成功或 `'duplicate'` 時 `batchApplied`；失敗時 `console.error('[room] writing scores failed', err.message)`、`batchFailed`，`strict` 時再把錯丟出。每次改動後都存 `scores`。
  - 寫入時機：alarm 時 `nextFlushAt(this.scores) <= now`；`#runCommand` 執行 `switch` 或 `finish` 之後（設計文件 10.1）；房間結束時。`#scheduleAlarm` 的候選時間加上 `nextFlushAt`。
  - 結束：`#announceEnd` 不清掉 `scores`，存檔時一起寫 `{ meta, summary, scores }`；`#finish` 在 `closeRoom` 之前以 `strict: true` 反覆 `#flushScores`，直到 `takeBatch` 回 `null`（最多 3 次）。失敗時 `#finish` 丟錯，沿用第二階段的 half-ended 流程由 alarm 重試；`deleteAll` 之後 `scores` 跟著消失。
  - RPC `dropPendingScores(game)`（`game` 是遊戲代號或 `null`）：`dropScores(this.scores, { game })` 後存檔。房間開著或結束到一半時都能用；其他狀態直接回傳。
- Produces: `worker/limits.js` 加 `SCORE_FLUSH_MS`、`SCORE_RETRY_MS`（值見 Global Constraints）。

- [ ] Step 1：寫失敗的純邏輯測試 `tests/js/scorebuffer.test.js`：`recordPending sets dueAt once`（t=0 與 t=5000 各記一次，`dueAt === 10000`）；`takeBatch moves pending to inflight`（`seq === 1`、`nextSeq === 2`、`pending` 變空、`dueAt === null`）；`takeBatch returns the same inflight until it is applied`；`batchFailed sets retryAt`（`now + 60000`）；`dropScores removes a game or a user from pending and inflight`；`nextFlushAt picks the earliest`。`tests/js/roomstore.test.js` 的 round trip 加上 `scores`。
- [ ] Step 2：寫失敗的 DO 測試（`tests/worker/room.test.js`，沿用 `openTestRoom`；需要立刻寫入時，用 `runInDurableObject` 把 `instance.scores.dueAt` 改成過去的時間並存回，再 `runDurableObjectAlarm(stub)`；查 D1 用 Task 1 的 `topScores`）：
  - `chat scores reach D1 after the flush`：u1 答對一題、主持人在主持人頁答對一題；寫入後 `topScores(guild, 'universities', 10)` 只有 u1，`points === 1`。
  - `switching games writes the scores at once`：u1 答對後 `hostCommand({ action: 'switch', game: 'livehouses' })`，不跑 alarm，D1 已經有 u1。
  - `a flush that reached D1 but was not cleared counts once`：u1 答對；`runInDurableObject` 裡呼叫 `takeBatch(instance.scores)` 並存回，再用同樣的 seq 與 games 直接 `applyScoreBatch`；之後讓 alarm 寫入，D1 的 `points` 仍是 1，`instance.scores.inflight` 是 `null`。
  - `a failed flush keeps the scores and tries again`：把 `instance.env` 換成 `DB.batch` 會丟錯的副本（`prepare` 仍用真的 D1），alarm 之後 D1 沒有資料、`scores.retryAt` 有值；換回真的 env、把 `retryAt` 改到過去，再跑 alarm，D1 有 u1。
  - `ending a room writes its last scores`：u1 答對後立刻 `end('command')`，D1 有 u1。
  - `an end whose flush fails is finished by the retry`：用丟錯的 `DB.batch` 執行 `end('command')`（丟錯），`info().ending === true`；換回真的 env 後 `runDurableObjectAlarm`，房間結束、D1 有 u1。
  - `scores survive eviction`：u1 答對、`evictDurableObject(stub)`、讓 alarm 寫入，D1 有 u1。
- [ ] Step 3：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期新測試 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS（舊的 room 測試不改也要通過）；pytest 全過。
- [ ] Step 6：Commit：`git add worker/scorebuffer.js worker/room.js worker/roomstore.js worker/limits.js tests/js/scorebuffer.test.js tests/js/roomstore.test.js tests/worker/room.test.js`，message `Write room scores to D1 in batches that count once`。

### Task 3：`/rank` 與 `/reset`

Files:
- Create: `worker/scorecommands.js`、`tests/worker/scorecommands.test.js`
- Modify: `worker/commands.js`、`worker/interactions.js`、`worker/texts.js`、`worker/limits.js`、`tests/js/texts.test.js`、`tests/worker/interactions.test.js`

Interfaces:
- Consumes: Task 1 的 `topScores`、`topRepeatScores`、`topAllScores`、`resetScores`；Task 2 的 `dropPendingScores`；`listOpenRooms`、`findOpenRoomInChannel`（`worker/registry.js`）。
- Produces: `worker/texts.js`：
  - `leaderboardFromRows(game, top, repeats, progress = null)`：`leaderboardText` 的內容改由它產生（`leaderboardText` 用 `topPlayers` 與 `topRepeats` 取出列後呼叫它），兩者對同樣的資料輸出相同字串。
  - `allGamesLeaderboardText(rows)` → `rankingText('All games leaderboard', rows)`（`bot.py` 的 `leaderboard_all_text`）。
- Produces: `worker/commands.js`：
  - `PERMISSIONS.MANAGE_GUILD = 32n`。
  - `rank`：選填的 string 選項 `game`（description `Which game, or all`），choices 是 `GAMES` 的 `{ name: title, value: key }` 再加 `{ name: 'All games', value: 'all' }`；不設 `default_member_permissions`。
  - `reset`：必填的 `game` 選項，choices 同上；`default_member_permissions: '32'`。
- Produces: `worker/scorecommands.js`：`rankCommand(context)`、`resetCommand(context)`；`context` 沿用 `interactions.js` 的 `{ env, discord, interaction, origin, name, hostUserId, privileged }`，另加 `memberBits`（`member.permissions` 解析後的 BigInt）。
  - `/rank`：回 type 5（不帶 flags，所有人看得到），之後 editOriginal。遊戲是 `all` 時用 `allGamesLeaderboardText(topAllScores(..., RANK_SIZE))`；是遊戲代號時用 `leaderboardFromRows(game, topScores(...), topRepeatScores(...))`；沒給時，這個頻道有房間就用 `info().current`，否則用 `all`。
  - `/reset`：`memberBits` 沒有 `MANAGE_GUILD` 也沒有 `ADMINISTRATOR` 時，立刻回 type 4、flags 64：`Only members with Manage Server permission can reset scores.`（`bot.py` 的措辭）。通過時回 type 5（所有人看得到），之後依序：`resetScores(env.DB, guildId, game === 'all' ? null : game)`；對 `listOpenRooms(env.DB, guildId)` 的每個房間呼叫 `dropPendingScores(同一個值)`；editOriginal `Scores for every game have been reset.` 或 `Scores for <GAME_LABELS 的名稱> have been reset.`。任何一個房間的 `dropPendingScores` 失敗時記 log，文字後面加 ` A running room may still add a few points from before the reset.`。
- Produces: `interactions.js` 的 `/help` 列出 `/rank [game|all]` 與 `/reset <game|all>`。
- Produces: `worker/limits.js` 加 `RANK_SIZE`。

- [ ] Step 1：寫失敗的測試。`tests/js/texts.test.js`：`leaderboardFromRows matches leaderboardText`（同一份 tally 取出的列，兩者字串相同，含 repeats 段落）；`allGamesLeaderboardText` 的標題是 `All games leaderboard`，沒有列時是 `All games leaderboard\nNo correct answers yet.`。`tests/worker/scorecommands.test.js`（沿用 `interactions.test.js` 的簽章與 `command()` 寫法；分數用 `applyScoreBatch` 直接寫進 D1）：
  - `rank shows this server's board`：guild A 與 B 各有玩家，`/rank game:universities`（guild A）回 type 5、`data.flags` 不是 64；editOriginal 等於 `leaderboardFromRows('universities', <A 的 top>, <A 的 repeats>)`，不含 B 的玩家名稱。
  - `rank all adds up the games`：editOriginal 以 `All games leaderboard` 開頭，u1 的分數是兩個遊戲的和。
  - `rank without a game uses this channel's room, or all`：頻道有開著 livehouses 的房間時標題是 `Taiwan live houses leaderboard`；沒有房間的頻道是 `All games leaderboard`。
  - `rank with no scores says so`：內容含 `No correct answers yet.`。
  - `reset needs manage server`：`permissions: '16'` 得到 type 4、flags 64 與上面的文字，D1 不變。
  - `reset clears one game in this server only`：`permissions: '32'`，`/reset game:universities` 後 A 的 universities 沒了、A 的 livehouses 與 B 的資料還在，editOriginal 是 `Scores for Taiwan universities have been reset.`。
  - `reset drops the scores a running room has not written yet`（Review Focus 2）：A 有開著的房間，u1 在頻道答對（還沒寫入），`/reset game:all`，接著讓房間的 alarm 寫入；`topAllScores(A)` 是空的。
- [ ] Step 2：跑 `npx vitest run` 與 `node --test "tests/js/*.test.js"`，預期 FAIL。
- [ ] Step 3：實作。`interactions.js` 只負責分派到 `scorecommands.js`，`help names the games` 測試補上 `/rank`、`/reset` 的斷言。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：Commit：`git add worker/scorecommands.js worker/commands.js worker/interactions.js worker/texts.js worker/limits.js tests/worker/scorecommands.test.js tests/worker/interactions.test.js tests/js/texts.test.js`，message `Add the rank and reset commands backed by D1`。

### Task 4：`/settings` 主持人角色與封鎖名單

Files:
- Create: `migrations/0003_guilds.sql`、`worker/guilds.js`、`worker/blocklist.js`、`worker/guildcommands.js`、`tests/worker/guilds.test.js`
- Modify: `worker/commands.js`、`worker/interactions.js`、`tests/worker/interactions.test.js`

Interfaces:
- Produces: `migrations/0003_guilds.sql`：

```sql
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
```

  `blocked_guilds` 的一列表示這個伺服器不列在大廳（3b 才用到）；`no_start = 1` 時也不能開場。`blocked_users` 的一列表示這位使用者不能開場與主持。兩張表都由管理頁（Task 11）維護；`/profile delete` 與移除 bot 都不刪封鎖名單（否則被封鎖的人可以自己解除）。
- Produces: `worker/guilds.js`：
  - `async getGuildSettings(db, guildId)` → `{ hostRoleId: string | null }`（沒有那一列時 `hostRoleId: null`）。
  - `async setHostRole(db, guildId, roleId, now)`：`roleId` 是 `null` 時清除；用 upsert。
  - `async deleteGuildSettings(db, guildId)`。
  - `canHost({ memberBits, memberRoles, hostRoleId })` → `boolean`：`MANAGE_CHANNELS` 或 `ADMINISTRATOR`，或 `hostRoleId` 不是 `null` 而且在 `memberRoles` 裡。
- Produces: `worker/blocklist.js`（Task 11 再加寫入與列出的函式）：
  - `async isStartBlocked(db, guildId)` → `boolean`（`no_start = 1` 的那一列存在）。
  - `async isUserBlocked(db, userId)` → `boolean`。
- Produces: `worker/commands.js`：
  - `start`、`end`、`game`、`host` 拿掉 `default_member_permissions`（擁有者決定 Q4）。
  - `settings`：`default_member_permissions: '32'`，兩個子指令（option type 1）：`show`（description `Show this server's quiz settings`）、`host-role`（description `Set or clear the role that may host`，選填的 role 選項 `role`，type 8）。
- Produces: `worker/guildcommands.js` 的 `settingsCommand(context)`，`context` 另加 `memberRoles`（`member.roles`，沒有時是 `[]`）。
  - 沒有 `MANAGE_GUILD` 也沒有 `ADMINISTRATOR`：type 4、flags 64，`Only members with Manage Server permission can change the settings.`。
  - `show`：type 4、flags 64，`Host role: <@&id>` 或 `Host role: none (members with Manage Channels can host)`。
  - `host-role` 帶角色：`Host role set to <@&id>. Members with this role or Manage Channels can host.`；不帶：`Host role cleared. Members with Manage Channels can host.`。都是 type 4、flags 64。D1 失敗時回 `Something went wrong. Please try again.` 並記 log。
- Produces: `interactions.js` 的主持資格改用 `canHost`：
  - `/start`：成員沒有 `MANAGE_CHANNELS` 與 `ADMINISTRATOR` 時，在回覆之前先 `await getGuildSettings`（D1 單筆查詢，遠低於 3 秒）。不通過時回 type 4、flags 64，`You need the Manage Channels permission or the host role to host here.`（原本的 `NEED_MANAGE` 文字跟著改，兩個既有測試的斷言一起改）。
  - `/end`、`/game`、`/host`：在 deferred 之後判斷，房間的 `hostUserId` 照舊也可以。
  - `startRoom` 在 `openRoom` 之前檢查 `isUserBlocked`（是的話 editOriginal `You cannot host quiz rooms.`）與 `isStartBlocked`（是的話 editOriginal `This server cannot open quiz rooms.`）。
  - `/end`、`/game`、`/host`：在 deferred 之後先檢查 `isUserBlocked`，是的話 editOriginal `You cannot host quiz rooms.`，即使是這個房間的開場者也一樣。
  - `/help` 列出 `/settings show` 與 `/settings host-role [role]`。

- [ ] Step 1：寫失敗的測試 `tests/worker/guilds.test.js`（簽章請求的寫法同 `interactions.test.js`；`member.roles` 由 `command()` 的新參數帶入）：
  - `settings needs manage server`：`permissions: '16'` 得到上面的文字。
  - `settings sets, shows and clears the host role`：`host-role role:r1` 後 `show` 的內容含 `<@&r1>`，回覆的 `allowed_mentions` 是 `{ parse: [] }`；不帶角色後 `show` 是 `Host role: none (members with Manage Channels can host)`。
  - `a host role member may start, end, switch and rotate`：設好 `r1` 後，`permissions: '0'`、`roles: ['r1']` 的成員 `/start` 開出房間，`/game`、`/host`、`/end` 都成功。
  - `without the role or manage channels start is refused`：`permissions: '0'`、`roles: ['r2']` 得到新的 `NEED_MANAGE` 文字，D1 沒有新房間。
  - `a blocked server cannot start`：插入 `blocked_guilds`（`no_start = 1`）後 `/start` 的 editOriginal 是 `This server cannot open quiz rooms.`；`no_start = 0` 時照常開房。
  - `a blocked user cannot start or host`：u1 用 `permissions: '16'` 開房後插入 `blocked_users`（u1），u1 的 `/end`、`/game`、`/host` 都得到 `You cannot host quiz rooms.`、房間照常開著；u1 在另一個頻道 `/start` 得到同樣的文字，D1 沒有新房間；其他有管理頻道權限的成員仍能 `/end`。
  - `host commands are visible to every member`：`COMMANDS` 裡 `start`、`end`、`game`、`host` 都沒有 `default_member_permissions`；`settings` 與 `reset` 是 `'32'`。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：Commit：`git add migrations/0003_guilds.sql worker/guilds.js worker/blocklist.js worker/guildcommands.js worker/commands.js worker/interactions.js tests/worker/guilds.test.js tests/worker/interactions.test.js`，message `Add the host role setting and the server and user blocklists`。

### Task 5：Gateway 與房間的對帳、每日 Identify 上限

Files:
- Modify: `worker/gatewaycore.js`、`worker/gateway.js`、`worker/room.js`、`worker/limits.js`、`README.md`（「部署測試環境」一節的 log 行清單）
- Modify: `tests/js/gatewaycore.test.js`、`tests/worker/gateway.test.js`、`tests/worker/room.test.js`

Interfaces:
- Consumes: Room DO 的 `info()`（`{ open, ending, ... }`）；`findOpenRoom`（`worker/registry.js`）。
- Produces: `worker/gatewaycore.js`：
  - `newSession(saved)` 的結果多一個 `invalidStreak: 0`。`handlePayload`：op 9 且 `d` 不是 `true` 時 `invalidStreak + 1`（其他行為不變）；`READY` 時 `invalidStreak = 0`。
  - `identifyDelayMs(session, random)` → `1000 + random() * 4000 + IDENTIFY_BACKOFF_MS[min(max(invalidStreak - 1, 0), 4)]`。
  - `utcDay(now)` → `'YYYY-MM-DD'`（UTC）；`nextUtcDayAt(now)` → 下一個 UTC 午夜的毫秒時間。
  - `countIdentify(counter, now, cap)` → `{ counter, allowed }`：`counter` 是 `{ day, count }` 或 `null`；換日時從 0 算；`count < cap` 時 `allowed: true` 並把 `count + 1`，否則 `allowed: false` 且 `counter` 不變。
- Produces: `GatewayDO`：
  - 儲存加上 `identify`（`{ day, count }`）與 `reconciledAt`。
  - Hello 到了而且要 Identify（沒有 `sessionId`）時，先用 `countIdentify(stored, now, Math.floor(IDENTIFY_DAILY_BUDGET / shardCount))`。不允許時：不送 Identify，以 1000 關閉 socket，`stopped = 'identify-cap'`，`console.error('[gateway] daily identify cap reached; waiting until <ISO 時間>')`，印 `{"gateway":<shard>,"event":"identify-cap","count":N}`，alarm 排在 `nextUtcDayAt(now)`。那個 alarm 到了時清掉 `stopped`，照常連線。允許時先存 `identify` 再送出。
  - op 9 且 `d` 不是 `true` 的重連改用 `identifyDelayMs(this.session, this.random)` 排 alarm（取代原本固定的 1–5 秒）。
  - `alarm()` 在有 channels 時，若 `now >= reconciledAt + RECONCILE_MS`，先執行 `#reconcile(now)`：對每個 channel 呼叫 `env.ROOM.getByName(name).info()`，`!open && !ending` 的從 channels 刪掉；呼叫丟錯的保留並記 log；有刪掉時印 `{"gateway":<shard>,"event":"reconcile","dropped":N,"kept":N}`；存 `channels` 與 `reconciledAt`。刪到沒有 channel 時，照 `unregister` 最後一個頻道的做法關閉連線、清掉 session、刪除 alarm。
  - `status()` 多回 `identifiesToday`。
- Produces: `RoomDO`：
  - `meta.checkedAt`（`open` 時設成 `now`；舊資料沒有這個欄位時視為 `createdAt`）。`#scheduleAlarm` 的候選時間加上 `checkedAt + RECONCILE_MS`。
  - `alarm()` 在房間開著而且 `now >= checkedAt + RECONCILE_MS` 時執行 `#check(now)`：`findOpenRoom(env.DB, meta.code)` 回 `null`，或回傳的 guild 與頻道和 `meta` 不同時，`end('orphaned')`；否則 `#gatewayCall(meta.guildId, 'register', meta.guildId, meta.channelId)`（重複註冊沒有副作用，讓被誤刪的頻道回來）。成功或失敗都把 `checkedAt` 設成 `now` 並存 `meta`；失敗時記 log。
- Produces: `worker/limits.js` 加 `RECONCILE_MS`、`IDENTIFY_DAILY_BUDGET`、`IDENTIFY_BACKOFF_MS`。
- Produces: README 的 log 行清單加上 `reconcile` 與 `identify-cap` 兩種 event，以及 `[gateway] daily identify cap reached` 這行錯誤需要擁有者處理（先查是什麼造成反覆 Identify）。

- [ ] Step 1：寫失敗的純邏輯測試（`tests/js/gatewaycore.test.js`）：`utcDay` 與 `nextUtcDayAt`（`Date.UTC(2026, 11, 10, 23, 59)` 得到 `'2026-12-10'` 與 `Date.UTC(2026, 11, 11)`）；`countIdentify` 同一天累加到 cap 後 `allowed: false`、隔天從 1 開始；`invalid sessions in a row raise the streak and READY clears it`；`identifyDelayMs`（`random: () => 0`，streak 1 是 1000、streak 2 是 16000、streak 9 是 901000）。
- [ ] Step 2：寫失敗的 DO 測試。`tests/worker/gateway.test.js`（沿用 `useFakeSockets`、`hello`、`ready`）：
  - `channels without an open room are dropped by the periodic check`：註冊兩個頻道，其中一個先用 Room DO `open` 開房；把 `reconciledAt` 改成 0 後跑 alarm，`status().channels === 1`。
  - `a room check that fails keeps the channel`（Review Focus 4）：`runInDurableObject` 把 `instance.env.ROOM` 換成 `info()` 會丟錯的假 namespace，跑檢查後 channel 還在。
  - `the last dropped channel disconnects`：唯一的頻道沒有房間，檢查後假的 socket 以 1000 關閉、`getAlarm()` 為 `null`。
  - `the daily identify cap stops identifying until the next UTC day`：把儲存的 `identify` 設成今天、`count` 等於 cap，`register` 後觸發 Hello，假的 socket 沒有收到 op 2、以 1000 關閉，`getAlarm()` 等於 `nextUtcDayAt(Date.now())`。
  - `repeated invalid sessions wait longer each time`：`instance.random = () => 0`，連續兩次 op 9（`d: false`），第二次排的 alarm 約在 16 秒後（容許 1 秒誤差）。
  `tests/worker/room.test.js`：
  - `a room whose D1 row was closed ends itself`：`closeRoom(env.DB, code, Date.now())` 後把 `meta.checkedAt` 改成 6 分鐘前，`runDurableObjectAlarm` 之後 `info().open === false`，`devRecorder.calls` 有 `Room ended. Results:` 的 `postMessage`。
  - `an open room registers its channel again`（Review Focus 4）：用 `gateway.test.js` 的 `wiredRoom` 寫法換上假的 `GATEWAY`，開房後清空呼叫紀錄，把 `checkedAt` 改到 6 分鐘前跑 alarm，假的 `GATEWAY` 收到一次 `register`。
- [ ] Step 3：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 4：實作；README 補上兩種 log event。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker/gatewaycore.js worker/gateway.js worker/room.js worker/limits.js README.md tests/js/gatewaycore.test.js tests/worker/gateway.test.js tests/worker/room.test.js`，message `Reconcile the gateway with its rooms and cap daily identifies`。

### Task 6：資料刪除（`/profile delete`、伺服器移除）與每日清除

Files:
- Create: `worker/privacy.js`、`tests/worker/privacy.test.js`
- Modify: `worker/registry.js`、`worker/room.js`、`worker/gateway.js`、`worker/gatewaycore.js`、`worker/guildcommands.js`、`worker/commands.js`、`worker/interactions.js`、`worker/index.js`、`worker/limits.js`、`wrangler.jsonc`
- Modify: `tests/js/gatewaycore.test.js`、`tests/worker/gateway.test.js`、`tests/worker/room.test.js`

Interfaces:
- Consumes: Task 1 的 `deleteUserScores`、`deleteGuildScores`、`purgeScoreFlushes`；Task 2 的 `dropScores`；Task 4 的 `deleteGuildSettings`；`shardOf`。
- Produces: `worker/registry.js`：
  - `listAllOpenRooms(db)`：所有伺服器的開著的房間，最多 30 筆。
  - `clearHostUser(db, userId)`：所有房間（開著的與已結束的）把這位使用者的 `host_user_id` 改成空字串。
  - `listEndedRoomCodes(db, guildId, limit)` → `string[]`：這個伺服器已結束的房間碼，依 `ended_at` 由舊到新。
  - `deleteRooms(db, codes)`：每 90 個房間碼一句 `DELETE ... WHERE code IN (...)`。
  - `listRoomGuildIds(db)` → `string[]`：`rooms` 裡出現過的所有伺服器 ID（開著的與已結束的）。
- Produces: `RoomDO`：
  - RPC `forgetUser(userId)`：從 `tally` 刪掉這位玩家、`dropScores(this.scores, { userId })`；`meta.hostUserId` 等於 `userId` 時改成空字串；存檔。房間不是開著也不是結束到一半時直接回傳。畫面上的即時作答與已解鎖名單只有暱稱，房間結束時一起刪除，這裡不動。
  - `#finish` 存結束的 `meta` 時拿掉 `hostUserId` 與 `hostHash`，只留房間碼、伺服器、頻道、時間與 `endedAt`；`summary` 照舊保存，不排刪除的 alarm（房間紀錄永久保存，擁有者決定 Q5）。
  - RPC `erase()` → `boolean`：房間已經結束（不是開著、也不是結束到一半）時 `deleteAll()`、把記憶體裡的欄位清回初始值並回 `true`；否則什麼都不做並回 `false`。
- Produces: `worker/privacy.js`：
  - `async forgetUserEverywhere(env, userId)`：`deleteUserScores`、`clearHostUser`，再對 `listAllOpenRooms` 的每個房間呼叫 `forgetUser`（全部試完；有失敗時最後丟出一個列出失敗數量的錯）。
  - `async removeGuild(env, guildId, { batch = ROOM_ERASE_BATCH } = {})` → `{ erased, remaining }`：先對這個伺服器每個開著的房間呼叫 `end('removed')`，再 `deleteGuildScores`、`deleteGuildSettings`；接著取 `listEndedRoomCodes(db, guildId, batch)`，對每個房間的 Room DO 呼叫 `erase()`，只把回 `true` 的用 `deleteRooms` 從 D1 刪掉（呼叫丟錯的記 log、留到下一次）。還有剩下的房間時 `remaining > 0`，之後的 READY 清理會再處理（那個伺服器還在 `rooms` 裡）。`blocked_guilds` 與 `blocked_users` 保留。
  - `async cleanupGuilds(env, { shard, shardCount, presentIds, registeredGuildIds })` → `{ removed: string[], skipped: string | null }`：`presentIds` 是空的時 `skipped: 'empty list'`；`registeredGuildIds` 不是空的而且沒有一個在 `presentIds` 裡時 `skipped: 'registered guilds missing'`。否則從 `scores`、`guild_settings` 與 `listRoomGuildIds` 取出所有伺服器 ID，留下 `shardOf(id, shardCount) === shard` 而且不在 `presentIds` 裡的，逐一 `removeGuild`。
  - `async purgeExpired(db, now)`：只有 `purgeScoreFlushes(db, now - SCORE_FLUSH_KEEP_MS)`。結束的房間紀錄不在這裡刪。
- Produces: `worker/gatewaycore.js`：`READY` 的 payload 有 `d.guilds` 陣列時，多回一個 action `{ type: 'guilds', ids: d.guilds.map((g) => g.id) }`；`GUILD_DELETE` 回 `{ type: 'dispatch', event: 'GUILD_DELETE', d }`。
- Produces: `GatewayDO`：`#apply` 依 action 的 `event` 分派。`guilds` → 背景執行 `cleanupGuilds(env, { shard, shardCount, presentIds: ids, registeredGuildIds: <channels 的 guild 部分> })`，印 `{"gateway":<shard>,"event":"cleanup","removed":N,"skipped":<原因或 null>}`。`GUILD_DELETE` 而且 `d.unavailable !== true` → 背景執行 `removeGuild(env, d.id)`。錯誤用 `console.error` 記下。
- Produces: `worker/commands.js` 的 `profile`：一個子指令 `delete`（description `Delete your quiz scores in every server`）。`worker/guildcommands.js` 的 `profileCommand(context)`：使用者 ID 取 `interaction.member?.user?.id ?? interaction.user?.id`；回 type 5、flags 64，`forgetUserEverywhere` 成功後 editOriginal `Your quiz scores in every server were deleted.`，失敗時 `Some of your data could not be deleted. Please try again later.` 並記 log。`interactions.js` 在檢查 `guild_id` 之前處理 `profile`（私訊也能用）。`/help` 列出 `/profile delete`。
- Produces: `worker/index.js` 預設匯出加上 `scheduled(controller, env, ctx)`：`ctx.waitUntil(purgeExpired(env.DB, Date.now()))`，失敗時記 log。`wrangler.jsonc` 加 `"triggers": { "crons": ["17 19 * * *"] }`（每天 UTC 19:17，台灣時間 03:17）。
- Produces: `worker/limits.js` 加 `SCORE_FLUSH_KEEP_MS`、`ROOM_ERASE_BATCH`。

- [ ] Step 1：寫失敗的純邏輯測試（`tests/js/gatewaycore.test.js`）：`READY lists the guild ids`（action 裡有 `{ type: 'guilds', ids: ['1', '2'] }`）；`READY without guilds has no guilds action`；`GUILD_DELETE is dispatched`。
- [ ] Step 2：寫失敗的 DO 測試 `tests/worker/privacy.test.js`：
  - `profile delete removes a player everywhere`：u1 在 guild A、B 都有 D1 分數，在 A 的開著的房間還有沒寫入的分數，而且是某個已結束房間與一個開著的房間的 `host_user_id`；`/profile delete` 之後兩個伺服器都沒有 u1，讓房間寫入後仍沒有 u1，兩個房間的 `host_user_id` 都是空字串；回覆是 type 5、flags 64，editOriginal 是上面的成功文字。
  - `profile delete works in a direct message`：只有 `user`、沒有 `guild_id` 與 `member` 的 interaction 也成功。
  - `a removed guild loses its data`：guild A 有分數、設定、一個開著的房間與一個已結束的房間；`removeGuild(env, A)` 之後房間結束、`scores`、`guild_settings`、`rooms` 都沒有 A，兩個房間的 Room DO `info().code === null`；`blocked_guilds` 的 A 還在；B 不受影響。
  - `a guild with many ended rooms is erased over several runs`：A 有 3 個已結束的房間；`removeGuild(env, A, { batch: 2 })` 第一次回 `{ erased: 2, remaining: 1 }`，第二次回 `{ erased: 1, remaining: 0 }`，之後 `rooms` 沒有 A。
  - `ended rooms are kept`：一個 30 天前結束的房間，跑每日清除之後 D1 那一筆與 Room DO 的 `summary` 都還在。
  - `cleanup removes guilds missing from READY`：`shardCount: 1`，D1 有 A、B，`presentIds: [B]`、`registeredGuildIds: [B]` → `removed: [A]`。
  - `a suspicious READY list deletes nothing`（Review Focus 3）：`presentIds: []` → `skipped: 'empty list'`；`presentIds: [C]`、`registeredGuildIds: [B]` → `skipped: 'registered guilds missing'`；兩種情況 A、B 的資料都還在。
  - `cleanup only looks at its own shard`：`shardCount: 2`，不屬於這個 shard 的伺服器即使不在清單裡也不刪。
  - `the daily purge removes old flush records only`：`score_flushes` 8 天前與 1 天前各一筆、`ended_at` 8 天前的房間一筆；`worker.scheduled(createScheduledController(), env, ctx)` 加 `waitOnExecutionContext(ctx)` 之後 `score_flushes` 只剩 1 天前的那筆，房間還在。
  `tests/worker/gateway.test.js`：
  - `a guild delete removes the guild`：`GUILD_DELETE` 的 `d: { id: A }` 之後等到 A 的分數消失；`d: { id: B, unavailable: true }` 之後 B 還在。
  - `READY triggers the cleanup`：READY 的 `guilds` 只有註冊頻道所屬的伺服器，另一個有分數的伺服器（同 shard）之後被刪掉。
  `tests/worker/room.test.js`：
  - `an ended room keeps its summary but not the host`：結束後儲存的 `meta` 沒有 `hostUserId` 與 `hostHash`，`summary` 還在，`getAlarm()` 為 `null`。
  - `erase only removes an ended room`：開著的房間 `erase()` 回 `false` 且照常開著；結束後 `erase()` 回 `true`，`info().code === null`。
- [ ] Step 3：跑 `npx vitest run` 與 `node --test "tests/js/*.test.js"`，預期 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker tests/worker/privacy.test.js tests/worker/gateway.test.js tests/worker/room.test.js tests/js/gatewaycore.test.js wrangler.jsonc`，message `Delete player and server data on request and on removal`。

### Task 7：音樂祭圖片不再查 D1

Files:
- Modify: `worker/room.js`、`worker/index.js`、`tests/worker/room.test.js`、`tests/worker/routes.test.js`

Interfaces:
- Produces: `RoomDO`：
  - `this.visibleImages`（`Set` of festivals 項目 ID）：`#buildRoom` 加上 `restore` 之後從 festivals 的 `found` 與 `revealed ? missed : []` 建一次；`#onRoomEvent` 在 festivals 的 `found` 時加入 `entry.item.id`、`reveal` 時加入 `missed` 的每個 ID、`reset` 時清空。
  - `#revealItem` 的 festivals 圖片網址改成 `img/<id>.webp?room=<code>&r=<this.ctx.id.toString()>`。
  - `canShowImage(code, gameKey, id)` → `this.#isOpen() && this.meta.code === code && gameKey === 'festivals' && this.visibleImages.has(id)`。不再呼叫 `exportState()`。
- Produces: `worker/index.js` 的 `festivalImage`：`room` 符合 `/^[a-z0-9]{10}$/`、`r` 符合 `/^[0-9a-f]{64}$/`，`env.ROOM.idFromString(r)` 沒有丟錯（丟錯回 404），而且 `env.ROOM.get(id).canShowImage(room, 'festivals', id)` 為真時才送出圖片。不查 D1。其餘（`Cache-Control: private, max-age=3600`、圖片不存在回 404）不變。

- [ ] Step 1：寫失敗的測試。`tests/worker/room.test.js` 的 `festival images unlock with the item` 改用新簽章，並加：
  - `image urls carry the room object id`：答對後快照裡該項目的 `image` 符合 `/^img\/FE-[\w-]+\.webp\?room=[a-z0-9]{10}&r=[0-9a-f]{64}$/`。
  - `a reset hides the images again and a reveal shows the missed ones`：重新開始之後 `canShowImage` 為 `false`；公布解答之後沒答出的項目為 `true`。
  - `visible images survive eviction`：答對後 `evictDurableObject`，`canShowImage` 仍為 `true`。
  - `the wrong room code shows nothing`：別的房間碼回 `false`。
  `tests/worker/routes.test.js`：
  - `festival images need an unlocked item` 改成用快照裡的網址；並加 `festival images do not touch D1`：用 `worker.fetch(request, { ...env, DB: <每個方法都丟錯的物件> }, ctx)` 取已解鎖的圖片，回 200。
  - `a forged room object id gets 404`：`r` 是 64 個 `0`，或格式不對，或是另一個房間的 ID，都回 404（不是 500）。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：Commit：`git add worker/room.js worker/index.js tests/worker/room.test.js tests/worker/routes.test.js`，message `Serve festival images without a D1 lookup or a state copy`。

### Task 8：`/rooms` 只列看得到的頻道

Files:
- Create: `worker/visibility.js`、`tests/js/visibility.test.js`
- Modify: `worker/discord.js`、`worker/interactions.js`、`tests/js/discord.test.js`、`tests/worker/interactions.test.js`

Interfaces:
- Produces: `worker/discord.js`：
  - 新方法 `getGuild(guildId)`（`GET /guilds/{guild}`）、`getChannel(channelId)`（`GET /channels/{channel}`）、`getThreadMember(channelId, userId)`（`GET /channels/{channel}/thread-members/{user}`），回傳格式同其他方法。
  - `createRecorder()` 加上這三個方法，以及 `respondWith(method, handler)`：之後呼叫 `method` 時改回 `await handler(...args)`；`clear()` 也清掉所有 `respondWith`。
- Produces: `worker/visibility.js`（權限位元用 BigInt；依附錄 A 的 Discord 權限演算法）：
  - `VIEW_CHANNEL = 1024n`、`MANAGE_THREADS = 1n << 34n`、`ADMINISTRATOR = 8n`、`THREAD_TYPES = [10, 11, 12]`、`PRIVATE_THREAD = 12`。
  - `basePermissions({ userId, memberRoles, guild })` → BigInt：`guild` 是 `GET /guilds` 的結果（`id`、`owner_id`、`roles[].{ id, permissions }`）；owner 或含 `ADMINISTRATOR` 時回所有位元（`~0n` 取 64 位元）。
  - `channelPermissions(base, { userId, memberRoles, guildId, overwrites })` → BigInt：base 含 `ADMINISTRATOR` 時原樣回傳；否則依序套用 @everyone（id 等於 guildId）、所有角色（deny 合併後 allow 合併）、成員自己的 overwrite。
  - `async visibleRooms({ discord, interaction, rooms })` → `{ visible, hidden }`：`interaction.channel_id` 的房間一定看得到；`member.permissions` 含 `ADMINISTRATOR` 時全部看得到；其他房間取一次 `getGuild`，每個房間 `getChannel`，討論串改用 `parent_id` 的頻道的 overwrites（再 `getChannel` 一次）；沒有 `VIEW_CHANNEL` 就看不到；私人討論串另外要有 `MANAGE_THREADS`，或 `getThreadMember` 回 `ok: true`。任何一個 REST 呼叫失敗時，那個房間算看不到（擁有者決定 Q3：A）。
- Produces: `/rooms` 只列 `visible`；`hidden > 0` 時最後加一行 `(+<hidden> more in channels you cannot see)`；`visible` 是空的時第一行改成 `No rooms you can see are running in this server.`。

- [ ] Step 1：寫失敗的純邏輯測試 `tests/js/visibility.test.js`：`the owner sees everything`；`an administrator role sees everything`；`@everyone denied but a role allowed can view`；`a member overwrite deny hides the channel`；`role allows beat role denies`（同一層 allow 在 deny 之後套用）；`threads use the parent channel`；`a private thread needs manage threads or membership`。`tests/js/discord.test.js`：三個新方法的 URL 與 method；`respondWith` 改變回傳值，`clear()` 之後恢復。
- [ ] Step 2：寫失敗的 interaction 測試（`tests/worker/interactions.test.js`，用 `devRecorder.respondWith` 給 `getGuild` 與 `getChannel` 的假資料）：
  - `rooms hides rooms in channels the caller cannot see`：三個房間，其中一個頻道對 @everyone deny `VIEW_CHANNEL`；一般成員看到兩行，最後一行是 `(+1 more in channels you cannot see)`。
  - `administrators see every room`：`permissions` 含 `8` 時三個都列出，沒有呼叫 `getGuild`。
  - `a channel that cannot be checked is hidden`：那個頻道的 `getChannel` 回 `{ ok: false, status: 403 }`，它被算進 hidden。
  - 既有的 `rooms lists the open rooms` 照樣通過（呼叫者就在房間頻道裡，或給足夠的假資料）。
- [ ] Step 3：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker/visibility.js worker/discord.js worker/interactions.js tests/js/visibility.test.js tests/js/discord.test.js tests/worker/interactions.test.js`，message `List only the rooms a member can see`。

### Task 9：WebSocket 連線上限

Files:
- Create: `worker/clientkey.js`、`worker/connections.js`、`tests/js/clientkey.test.js`、`tests/worker/connections.test.js`
- Modify: `worker/index.js`、`worker/room.js`、`worker/limits.js`、`wrangler.jsonc`、`games/shared/remoteroom.js`、`tests/js/remoteroom.test.js`、`tests/worker/room.test.js`、`tests/worker/routes.test.js`

Interfaces:
- Produces: `worker/clientkey.js` 的 `async clientKey(request)` → `string | null`：讀 `CF-Connecting-IP`；沒有時回 `null`。IPv4 用整個位址；IPv6 展開 `::` 後取前四段（/64）；結果取 SHA-256 hex 的前 16 個字元。
- Produces: `wrangler.jsonc` 的 `durable_objects.bindings` 加 `{ "name": "CONNECTIONS", "class_name": "ConnectionsDO" }`，`exports` 加 `"ConnectionsDO": { "type": "durable-object", "storage": "sqlite" }`；`worker/index.js` 加 `export { ConnectionsDO } from './connections.js'`。
- Produces: `ConnectionsDO`（`worker/connections.js`，Worker 與 Room DO 用 `env.CONNECTIONS.getByName('connections')` 取得）：
  - 記憶體：每個 roomName 一個 `Map<key, count>`（`key` 是 `null` 時記在 `''`）與全站總數；`this.limits = { total: MAX_CONNECTIONS_TOTAL, perIp: MAX_CONNECTIONS_PER_IP, perMinute: CONNECTS_PER_IP_PER_MINUTE }`（測試可以改）；每個 key 的建立次數用 `createWindowLimiter({ limit: perMinute, windowMs: 60_000 })`。
  - 儲存（`ctx.storage.kv`）：`rooms`（目前有連線的 roomName 陣列）。建構時若有 `rooms`，把 alarm 排在現在，讓重啟後的計數由對帳補回。
  - `admit(roomName, key)` → `'ok' | 'site' | 'ip'`：全站總數 ≥ `total` 回 `'site'`；`key` 不是 `null` 時，這個 key 的總數 ≥ `perIp` 回 `'ip'`，最後才問每分鐘的 limiter（只有前面都通過的連線才算進去），已滿也回 `'ip'`；都通過時加一、記下 roomName、確保 alarm 不晚於 `now + CONNECTION_SYNC_MS`，回 `'ok'`。
  - `release(roomName, key)`：減一，不低於 0。`dropRoom(roomName)`：清掉這個房間的所有計數。
  - `status()` → `{ total, rooms: <房間數> }`。
  - `alarm()`：對 `rooms` 裡每個房間呼叫 `env.ROOM.getByName(name).connectionCounts()`，用結果取代記憶體裡的計數（丟錯時保留舊值並記 log），把沒有連線的房間移出 `rooms`；還有房間時再排 `now + CONNECTION_SYNC_MS`。
- Produces: `worker/index.js` 的 `roomSocket` 在轉給 Room DO 之前算 `clientKey(request)`，用新的 `Request` 帶上 header `X-Quiz-Client: <key>`（`key` 是 `null` 時不帶），並刪掉瀏覽器自己送來的同名 header。如果改過 header 的 `Request` 讓 upgrade 失敗，改用網址參數 `client=<key>`，在 report 寫明用哪一種。
- Produces: `RoomDO`：
  - `fetch`：通過原本的檢查後 `await` `admit(roomName, key)`（呼叫丟錯時當作 `'ok'` 並記 log，上限是軟性的）。`'site'`：接受後以 4001 關閉（`service is full`）；`'ip'`：接受後以 4029 關閉（`too many connections`）。接受的連線 attachment 是 `{ role: 'pending', key, at: now, id: crypto.randomUUID() }`，並讓 alarm 不晚於 `now + HELLO_TIMEOUT_MS`。
  - `webSocketClose`、`webSocketError`：呼叫 `release(roomName, key)`；同一個 `id` 在同一個 instance 裡只放一次（記在記憶體的 `Set`）。`#announceEnd` 關閉所有連線後呼叫 `dropRoom(roomName)`。這些呼叫的錯誤只記 log。
  - `connectionCounts()` → `{ <key 或 ''>: n }`，只算 `readyState` 是 OPEN 的連線。
  - `alarm()` 把 `pending` 而且 `now >= at + HELLO_TIMEOUT_MS` 的連線以 1008 關閉（`hello timeout`）；`#scheduleAlarm` 的候選時間加上最早的那個期限。
  - `webSocketMessage` 用記憶體裡的 `createWindowLimiter({ limit: CLIENT_MESSAGE_LIMIT, windowMs: CLIENT_MESSAGE_WINDOW_MS })`，以 attachment 的 `id` 當 key；超過時以 1008 關閉（`too many messages`）。
- Produces: `games/shared/remoteroom.js`：`CLOSE_TOO_MANY = 4029`，狀態文字 `這個網路的連線數已達上限，稍後自動重試`（kind `off`），和 4001 一樣 30000 毫秒後重試。
- Produces: `worker/limits.js` 加 Global Constraints 列出的 Task 9 常數。

- [ ] Step 1：寫失敗的純邏輯測試。`tests/js/clientkey.test.js`：`same IPv4 same key`；`IPv6 addresses in one /64 share a key`（`2001:db8:1:2::5` 與 `2001:db8:1:2:aaaa::1`）；`another /64 gets another key`；`the key is 16 hex characters and not the address`；`no header gives null`。`tests/js/remoteroom.test.js`：`too many connections from one network waits and retries`（4029 後狀態文字如上、`schedule` 收到 30000）。
- [ ] Step 2：寫失敗的 DO 測試。`tests/worker/connections.test.js`：
  - `admit counts per network and in total`：`runInDurableObject` 把 `limits` 改成 `{ total: 3, perIp: 2, perMinute: 30 }`；同一個 key 第三次回 `'ip'`；另一個 key 一次後再一個 key 回 `'site'`；`release` 之後又能進。
  - `connections per minute are limited per network`：`perMinute: 3`，同一個 key admit 加 release 三次後第四次回 `'ip'`。
  - `stale counts are corrected from the rooms`（Review Focus 5）：admit 同一個 key 兩次（`perIp: 2`），該房間沒有任何連線；跑 alarm 後同一個 key 又能 admit。
  - `a restarted counter rebuilds from the rooms`：開一個房間並連上一個觀眾後 `evictDurableObject(counter)`，跑 alarm，`status().total === 1`。
  `tests/worker/room.test.js`：
  - `a socket that never says hello is closed`：連上後不送 hello，把 attachment 的 `at` 改成 11 秒前，跑 alarm，連線以 1008 關閉。
  - `a flooding connection is closed`：hello 也算一則；viewer hello 之後在 10 秒內再送 20 則 resync（第 21 則訊息），連線以 1008 關閉；只送 19 則 resync 時連線還開著。
  - `the counter's verdict closes the socket`：把 counter 的 `limits.perIp` 改成 0，帶 `X-Quiz-Client` 的連線以 4029 關閉；`limits.total` 改成 0 時以 4001 關閉。
  - `ending a room drops its count`：結束後 `status().total === 0`。
  `tests/worker/routes.test.js`：`the worker passes the client key`：帶 `CF-Connecting-IP: 203.0.113.9` 的 upgrade，Room DO 的 `connectionCounts()` 的 key 等於 `clientKey` 算出的值；瀏覽器自己送的 `X-Quiz-Client` 被蓋掉。
- [ ] Step 3：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker wrangler.jsonc games/shared/remoteroom.js tests/js/clientkey.test.js tests/js/remoteroom.test.js tests/worker/connections.test.js tests/worker/room.test.js tests/worker/routes.test.js`，message `Limit sockets per network and in total, and close idle or flooding ones`。

### Task 10：隱私權政策、服務條款、資料來源頁與公開版的載入錯誤文字

Files:
- Create: `games/shared/publicmode.js`、`games/about/privacy.html`、`games/about/terms.html`、`games/about/credits.html`、`games/about/about.css`、`tests/js/publicmode.test.js`、`tests/js/about-pages.test.js`
- Modify: `games/shell/shell.js`、`games/shell/index.html`、`games/shell/shell.css`、`games/universities/game.js`、`games/festivals/game.js`、`games/livehouses/game.js`、`tests/worker/assets.test.js`

Interfaces:
- Produces: `games/shared/publicmode.js`（ES module，瀏覽器與 Node 都能 import）：
  - `PUBLIC_PATH = /^\/r\/([a-z0-9]{10})\/?$/`、`PUBLIC_LOAD_ERROR = '載入失敗，請稍後重新整理頁面。'`、`LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]']`。
  - `isPublicSite(win = window)` → `boolean`：`win.location.pathname` 或（`win.parent !== win` 時）`win.parent.location.pathname` 符合 `PUBLIC_PATH`，或 `win.location.hostname` 不在 `LOCAL_HOSTS`。讀 `parent.location` 丟錯（跨來源）時當作 `false`。
  - `loadErrorText(err, win = window)`：`isPublicSite(win)` 時回 `PUBLIC_LOAD_ERROR`，否則回單機模式原本的文字 `` `載入失敗：${err.message}。請確認 bot 正在執行，並透過 http://127.0.0.1:8766/ 開啟這個頁面。` ``。
- Produces: 三個 `game.js` 的 `showLoadError`（universities 約第 748 行、festivals 約第 1083 行、livehouses 約第 1033 行）改用 `loadErrorText(err)`；`shell.js` 的 `PUBLIC_PATH` 與 `PUBLIC_LOAD_ERROR` 改從 `publicmode.js` import（單機模式的行為不變）。
- Produces: 三個公開頁，只有繁體中文（擁有者決定 Q1），`lang="zh-Hant"`，共用 `about.css`，頁首有回到其他兩頁的連結。每頁內容依下面的段落 id 寫，文字由執行者依設計文件第 12 節、本計畫的資料清單與擁有者的答案起草；營運者是「Camel」，聯絡信箱是 `contact@camel0311.dev`；不寫準據法或管轄法院條款。頁面最上方放一行「草稿，尚未生效」，擁有者確認全文後才拿掉：
  - `privacy.html`：`#operator`（營運者 Camel 與聯絡信箱）、`#data`（保存的資料：Discord 使用者 ID、伺服器暱稱、各伺服器分數的四個欄位、伺服器設定、房間紀錄的伺服器 ID、頻道 ID 與開場者 ID、房間進行中的作答內容、封鎖名單；連線時的 IP 只以雜湊在連線期間使用，不保存；Cloudflare 與 Discord 各自的處理）、`#visibility`（同頻道的人與拿到觀眾網址的人看得到暱稱與作答）、`#retention`（分數保留到 `/reset`、`/profile delete` 或 bot 被移出伺服器；結束的房間紀錄永久保存，用途是營運者管理頁的房間歷史與追查問題；房間進行中的資料在房間結束時刪除，只留成績摘要）、`#deletion`（`/profile delete` 刪除自己的分數，並把自己的 ID 從房間紀錄拿掉；伺服器管理員 `/reset`；移除 bot 時刪除該伺服器的分數、設定與房間紀錄；寫信到聯絡信箱）、`#third-parties`（Discord、Cloudflare）、`#changes`（變更方式與生效日期，日期留給擁有者在 Step 7 填）。
  - `terms.html`：`#service`、`#rules`（不得洗頻、不得用程式自動作答、不得用名稱冒犯他人）、`#blocking`（營運者可以讓伺服器或使用者不能開場與主持）、`#availability`（不保證服務不中斷，資料可能遺失）、`#content`（資料來源與授權見資料來源頁；手環圖片著作權屬各音樂祭與主辦單位）、`#liability`、`#changes`、`#contact`（聯絡信箱）。
  - `credits.html`：README「全台大專校院大挑戰」「全台音樂祭」兩節的「資料來源與授權」原樣整理，加上手環圖片的著作權說明（設計文件第 14 節）。
- Produces: shell 在公開版模式顯示頁尾 `#publicFooter`（`index.html` 裡預設 `hidden`），三個連結：隱私權政策、服務條款、資料來源。單機模式不顯示。

- [ ] Step 1：寫失敗的測試。`tests/js/publicmode.test.js`（假的 `win` 物件）：`a page in a public room is public`；`the shell itself at /r/<code> is public`；`a page on 127.0.0.1 outside a room is local`；`a page served from another host is public`；`a parent that cannot be read counts as not public`；`loadErrorText picks the right text`（兩種文字逐字比對）。`tests/js/about-pages.test.js`：三個 HTML 都有 `lang="zh-Hant"` 與上面列出的每個段落 id；`privacy.html` 與 `terms.html` 含 `contact@camel0311.dev`，`privacy.html` 的 `#retention` 含「永久」；三頁都不含「準據法」「管轄」；三個檔案比對 `~/.claude/rules/zh-style.md` A 表的字元類別，沒有任何一個字（測試檔裡把那些字寫成 `\u` 跳脫，不直接寫出簡體字）；不含中文破折號（連續兩個 U+2014）。`tests/worker/assets.test.js`：三頁都回 200 且有 `X-Frame-Options: SAMEORIGIN`；`shell has the public footer links`（`/shell/` 的內容含三個 `href="/about/…"`）。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作 `publicmode.js`、改三個遊戲頁與 shell、起草三個頁面。
- [ ] Step 4：再跑，全部 PASS；pytest 全過（含 `tests/test_webserver.py`）。
- [ ] Step 5：手動檢查：照 README「本機試玩公開房間」起 `wrangler dev`，觀眾頁頁尾有三個連結且 375px 寬不出現橫向捲動；在開發者工具把某個遊戲的 `public.json` 請求擋掉後重新整理，遊戲頁顯示 `載入失敗，請稍後重新整理頁面。`；單機模式（`tools/dev_server.py`）擋掉同樣的請求時，仍顯示原本的文字。結果寫進 report。
- [ ] Step 6：Commit（草稿）：`git add games/shared/publicmode.js games/about games/shell games/universities/game.js games/festivals/game.js games/livehouses/game.js tests/js/publicmode.test.js tests/js/about-pages.test.js tests/worker/assets.test.js`，message `Add draft privacy, terms and credits pages and the public load error text`。

擁有者在場（Q1）：
- [ ] Step 7：把三個頁面的草稿交給擁有者確認全文，並請擁有者填生效日期（營運者、聯絡信箱、語言與永久保存已在 2026-12-10 決定）。擁有者沒確認的文字不公開。
- [ ] Step 8：照擁有者確認的文字修改，拿掉「草稿，尚未生效」那一行，`tests/js/about-pages.test.js` 加一條 `pages are no longer drafts`（不含「草稿」二字）。全部測試 PASS 後 commit：message `Publish the privacy, terms and credits pages`。

### Task 11：擁有者的管理頁 `/admin`

Files:
- Create: `worker/access.js`、`worker/admin.js`、`games/admin/index.html`、`games/admin/admin.js`、`games/admin/adminview.js`、`games/admin/admin.css`、`tests/worker/access.test.js`、`tests/worker/admin.test.js`、`tests/js/adminview.test.js`
- Modify: `worker/index.js`、`worker/blocklist.js`、`worker/registry.js`、`worker/limits.js`、`wrangler.jsonc`、`vitest.config.js`、`README.md`

Interfaces:
- Consumes: Task 4 的 `blocked_guilds`、`blocked_users` 與 `worker/blocklist.js`；Task 5 的 `GatewayDO.status()`（含 `identifiesToday`）；Task 6 永久保存的 `rooms`；`listAllOpenRooms`；Room DO 的 `info()` 與 `end(reason)`。
- Produces: `worker/access.js`（依附錄 A 的 Access JWT 規則）：
  - `async verifyAccessJwt(token, { teamDomain, aud, keys, now })` → `{ ok: true, email } | { ok: false, reason }`，`reason` 是 `'missing'`、`'malformed'`、`'alg'`、`'kid'`、`'signature'`、`'iss'`、`'aud'`、`'exp'`、`'nbf'` 之一。header 的 `alg` 必須是 `RS256`；用 `kid` 在 `keys`（certs 回應的 `keys` 陣列，JWK）找公鑰，以 `crypto.subtle` 的 RSASSA-PKCS1-v1_5 加 SHA-256 驗簽章；`iss` 必須完全等於 `teamDomain`；`aud` 是陣列或字串，必須含 `aud`；`exp` 晚於現在；有 `nbf` 時不能晚於現在。檢查順序照上面的 reason 順序，簽章通過之前不信任 payload 的任何欄位。
  - `async accessKeys(teamDomain, now, { refresh = false } = {})` → JWK 陣列：抓 `<teamDomain>/cdn-cgi/access/certs`，在 isolate 的記憶體快取 `ACCESS_CERTS_CACHE_MS`；`refresh` 時重抓，但同一個 isolate 每 `ACCESS_CERTS_REFRESH_MIN_MS` 最多一次。抓取失敗時丟錯。
  - `async requireAccess(request, env, now)` → `{ email } | null`：`ACCESS_TEAM_DOMAIN` 或 `ACCESS_AUD` 是空的、沒有 `Cf-Access-Jwt-Assertion`、驗不過、或取公鑰失敗時回 `null`；`reason` 是 `'kid'` 時用 `refresh: true` 再驗一次。每次失敗 `console.warn('[admin] access denied', reason)`，不印 token 與 email。
- Produces: `worker/admin.js` 的 `async handleAdmin(request, env, ctx)` → `Response`。`worker/index.js` 對 `/admin` 與 `/admin/` 開頭的路徑一律交給它；`wrangler.jsonc` 的 `run_worker_first` 與 `WORKER_FIRST` 加 `"/admin"`、`"/admin/*"`；`vars` 加 `"ACCESS_TEAM_DOMAIN": ""`、`"ACCESS_AUD": ""`（Task 12 由擁有者填入）。
  - 先 `requireAccess`，`null` 時回和其他找不到的路徑一樣的 404。
  - 頁面：`/admin` 與 `/admin/` 回 `env.ASSETS` 的 `/admin/index.html`，其他 `/admin/<檔名>` 回對應的靜態檔；都加 `Cache-Control: no-store` 與現有的 frame header。
  - API（JSON，`Cache-Control: no-store`）：
    - `GET /admin/api/rooms` → `{ rooms: [{ code, guildId, channelId, game, viewers, openedAt }] }`：`listAllOpenRooms` 加上每個 Room DO 的 `info()`；`info()` 丟錯的那一筆 `game` 與 `viewers` 是 `null`、另加 `error: true`。
    - `POST /admin/api/rooms/<code>/end` → 房間開著時呼叫 Room DO 的 `end('admin')`，回 `{ ok: true }`；房間不存在或已結束回 404 `{ error: 'not open' }`。
    - `GET /admin/api/blocklist` → `{ guilds: [{ guildId, noStart, reason, createdAt }], users: [{ userId, reason, createdAt }] }`。
    - `POST /admin/api/blocklist/guilds`（body `{ guildId, noStart, reason }`）、`DELETE /admin/api/blocklist/guilds/<id>`、`POST /admin/api/blocklist/users`（body `{ userId, reason }`）、`DELETE /admin/api/blocklist/users/<id>`。ID 必須符合 `/^\d{17,20}$/`，`reason` 最多 200 字，不符合回 400 `{ error: 'invalid input' }`。
    - `GET /admin/api/history?before=<created_at>` → `{ rooms: [{ code, guildId, channelId, hostUserId, createdAt, endedAt }], next }`：所有房間（開著與結束的）依 `created_at` 由新到舊，每頁 `ADMIN_HISTORY_PAGE_SIZE` 筆，`next` 是下一頁的 `before` 或 `null`。
    - `GET /admin/api/usage` → `{ roomsToday, openRooms, gateway: [{ shard, connected, channels, identifiesToday, stopped }] }`：`roomsToday` 是台灣時間今天 0 點之後建立的房間數；`gateway` 對 `0` 到 `GATEWAY_SHARDS - 1` 的每個 `gateway:<shard>` 呼叫 `status()`，丟錯的那一筆是 `{ shard, error: true }`。
    - `POST` 與 `DELETE` 要求 `Origin` 等於請求自己的 origin，`POST` 另外要求 `Content-Type: application/json`，不符合回 403。其他 `/admin/api/` 路徑回 404。
    - 每個修改動作印一行 `{"admin":"<動作>"}`（例如 `end-room`、`block-guild`），不印 ID。
- Produces: `worker/blocklist.js` 加 `listBlocklist(db)`、`blockGuild(db, guildId, { noStart, reason }, now)`（upsert）、`unblockGuild(db, guildId)`、`blockUser(db, userId, reason, now)`（upsert）、`unblockUser(db, userId)`。
- Produces: `worker/registry.js` 加 `listRoomHistory(db, { before = null, limit })`、`countRoomsSince(db, since)`。
- Produces: `vitest.config.js` 的 miniflare bindings 加 `ACCESS_TEAM_DOMAIN: 'https://test.cloudflareaccess.com'`、`ACCESS_AUD: 'test-aud'`。
- Produces: `/admin/` 頁（繁體中文）：`adminview.js` 是純函式 `roomsView(data)`、`blocklistView(data)`、`historyView(data)`、`usageView(data)`，各回 `{ state: 'empty' | 'ready', ... }`，時間以台灣時間 `YYYY-MM-DD HH:mm` 顯示。`admin.js` 負責抓資料與畫面，四個區塊（開著的房間、封鎖名單、房間歷史、用量）各自處理四態：載入中（`載入中…`，只在還沒有資料時顯示）、錯誤（`載入失敗，請稍後再試。` 加「重試」按鈕，`console.error`）、空的（`目前沒有開著的房間。`、`封鎖名單是空的。`、`還沒有房間紀錄。`）、成功。開著的房間與用量每 30 秒重新抓。「強制結束」按鈕先 `confirm('確定要結束房間 <房間碼>？觀眾會立刻斷線，成績照常貼到 Discord。')`；移除封鎖也要先確認；新增封鎖是表單，ID 格式不對時在欄位旁顯示錯誤、不送出。請求進行中按鈕 disabled 並顯示處理中；失敗時在該區塊顯示錯誤並 `console.error`。
- Produces: README「管理頁」一節：網址、需要先在 Task 12 設定 Access、看不到時回 404 是正常的。

- [ ] Step 1：寫失敗的測試。測試金鑰在測試裡用 `crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])` 產生，公鑰匯出成 JWK 並加上 `kid: 'test-kid'`；`signJwt(payload, { key, kid, alg = 'RS256' })` 是測試檔裡的 helper。`tests/worker/access.test.js`：
  - `a valid token passes`：`{ iss: 'https://test.cloudflareaccess.com', aud: ['test-aud'], exp: 現在 + 600, nbf: 現在 - 10, email: 'owner@example.com' }` 得到 `{ ok: true, email: 'owner@example.com' }`。
  - `a wrong aud is refused`：`aud: ['other-aud']` 得到 `reason: 'aud'`。
  - `an expired token is refused`：`exp: 現在 - 1` 得到 `'exp'`。
  - `a missing token is refused`：`null` 與空字串都得到 `'missing'`。
  - `a bad signature is refused`：用另一把金鑰簽、`kid` 相同，得到 `'signature'`；改掉 payload 一個字元也得到 `'signature'`。
  - `a token from another team is refused`：`iss: 'https://other.cloudflareaccess.com'` 得到 `'iss'`。
  - `only RS256 is accepted`：`alg: 'none'` 與 `alg: 'HS256'` 都得到 `'alg'`。
  - `a token that is not valid yet is refused`：`nbf: 現在 + 600` 得到 `'nbf'`。
  - `an unknown kid refreshes the keys at most once a minute`：`vi.spyOn(globalThis, 'fetch')` 回測試的 certs；用未知 `kid` 的 token 連續驗兩次，certs 網址只多抓一次。
  `tests/worker/admin.test.js`（直接呼叫 `worker.fetch`，`vi.spyOn(globalThis, 'fetch')` 對 `https://test.cloudflareaccess.com/cdn-cgi/access/certs` 回測試的 certs）：
  - `admin is 404 without a valid token`：沒有 header、`aud` 錯、過期、簽章錯四種，對 `/admin/`、`/admin/admin.js`、`/admin/api/rooms`、`POST /admin/api/rooms/<code>/end` 都回 404，內容和 `/no-such-page` 的 404 相同，房間沒有被結束。
  - `admin is 404 when access is not configured`：env 的 `ACCESS_AUD` 是空字串時，合法的 token 也回 404。
  - `the page is served with a valid token`：`/admin/` 回 200、`Cache-Control: no-store`、內容是 `games/admin/index.html`。
  - `open rooms are listed and can be ended`：開一個房間，`GET /admin/api/rooms` 有它的 `code`、`guildId`、`channelId`、`game`、`viewers`、`openedAt`；帶同源 `Origin` 的 `POST .../end` 回 200，D1 那一筆有 `ended_at`，`devRecorder.calls` 有 `Room ended. Results:` 的 `postMessage`。
  - `changes need the same origin`：沒有 `Origin`、或 `Origin` 是別的網站的 `POST`，回 403，房間還開著。
  - `the blocklist can be edited and is used by start`：`POST` 封鎖伺服器（`noStart: true`）後那個伺服器的 `/start` 得到 `This server cannot open quiz rooms.`，`DELETE` 之後能開房；`POST` 封鎖使用者後他的 `/start` 得到 `You cannot host quiz rooms.`；ID 是 `abc` 時回 400。
  - `history pages through every room`：60 個房間，第一頁 50 筆且 `next` 不是 `null`，第二頁 10 筆、`next` 是 `null`，順序由新到舊，含 `hostUserId`。
  - `usage counts today's rooms in Taipei time and reports the gateway`：一個房間建立在台灣時間昨天 23:59、一個在今天 00:01，`roomsToday === 1`；`gateway[0]` 有 `identifiesToday`。
  `tests/js/adminview.test.js`：四個 view 的 `empty` 與 `ready`；`Date.UTC(2026, 11, 10, 16, 5)` 顯示成 `2026-12-11 00:05`。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"` 與 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：Commit：`git add worker games/admin wrangler.jsonc vitest.config.js README.md tests/worker/access.test.js tests/worker/admin.test.js tests/js/adminview.test.js`，message `Add the owner admin page behind Cloudflare Access`。

管理頁的畫面要等 Task 12 設好 Access 之後才能在測試環境實際打開，畫面檢查放在 Task 12 的擁有者步驟。

### Task 12：測試網域、全域指令註冊與封測

Files:
- Modify: `worker/commands.js`、`tools/register_commands.mjs`、`tests/js/register-commands.test.js`、`wrangler.jsonc`、`README.md`
- Create: `docs/2026-12-10-public-phase3-beta-checklist.md`

Interfaces:
- Produces: `COMMANDS` 每個指令都加 `integration_types: [0]`；`contexts` 是 `[0]`，`help` 與 `profile` 是 `[0, 1]`（只對全域指令有作用）。
- Produces: `tools/register_commands.mjs`：
  - `buildRegisterRequest({ appId, guildId, token, commands })`：`guildId` 是 `null` 時改成全域的 `PUT /applications/<appId>/commands`。
  - 參數：沒有參數時照舊註冊在 `DISCORD_GUILD_ID`；`--global` 註冊成全域指令（不需要 `DISCORD_GUILD_ID`）；`--clear-guild` 對 `DISCORD_GUILD_ID` 送空陣列，清掉測試伺服器上的 guild 指令（同時有全域與 guild 指令時，選單會出現兩份）。成功時只印指令名稱或 `cleared`，失敗時只印 HTTP status。
- Produces: `wrangler.jsonc` 最上層加 `"routes": [{ "pattern": "game-beta.camel0311.dev", "custom_domain": true }]`（擁有者決定 Q2）。設了 `routes` 之後 `workers_dev` 預設是 false，不另外寫；3b Task 5 的 `env.production` 必須寫自己的 `routes`，因為 `routes` 會被環境繼承（附錄 A）。
- Produces: 封測 checklist（擁有者依序執行，格式比照第二階段的 checklist；帳號資源的 `cf` 指令先加 `--dry-run` 看輸出，確認後再拿掉；參數以 `cf <指令> --help` 為準）：
  1. 網域與部署：
     - 先確認 `game-beta.camel0311.dev` 沒有既有的 CNAME（有的話 Custom Domain 建不起來）：`cf dns records list --zone camel0311.dev --name game-beta.camel0311.dev`。
     - `npx wrangler d1 migrations apply quiz-rooms --remote`（套用 0002、0003）；`npx wrangler deploy`（會建立 Custom Domain 與它的 DNS 紀錄、憑證）；確認 Cron Trigger 出現在儀表板；再跑一次上面的 `cf dns records list` 看到新的紀錄。
  2. Cloudflare Access（管理頁）：
     - team domain：`cf zero-trust organizations list` 的 `auth_domain`（`<team>.cloudflareaccess.com`）；還沒有 Zero Trust organization 時，在儀表板 Zero Trust 依指示建立。
     - 登入方式：儀表板 Zero Trust > Settings > Authentication 打開 One-time PIN；要用 GitHub 時在同一頁新增 GitHub（需要在 GitHub 建一個 OAuth App，依儀表板的說明填）。
     - 建立應用程式：`cf zero-trust access applications create --dry-run --body '{"name":"game admin (beta)","type":"self_hosted","domain":"game-beta.camel0311.dev/admin","destinations":[{"type":"public","uri":"game-beta.camel0311.dev/admin"},{"type":"public","uri":"game-beta.camel0311.dev/admin/*"}],"session_duration":"24h"}'`，看過輸出再拿掉 `--dry-run`，記下回應的 `id` 與 `aud`。`/admin` 與 `/admin/*` 都要列，因為 Access 的路徑不會自動包含子路徑（附錄 A）。
     - 只允許擁有者：`cf zero-trust access applications policies create <app-id> --dry-run --body '{"name":"owner only","decision":"allow","include":[{"email":{"email":"<擁有者登入用的 email>"}}]}'`，確認後拿掉 `--dry-run`。
     - 把 `https://<team>.cloudflareaccess.com` 與 `aud` 填進 `wrangler.jsonc` 的 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD`（不是 secret，可以 commit），`npx wrangler deploy`。
  3. Email Routing（隱私權政策的聯絡信箱，擁有者決定 Q1）：已完成。擁有者 2026-12-10 在儀表板設好 `contact@camel0311.dev` 轉寄到擁有者信箱，狀態 Active（另外開了 Catch-all）。這一步只剩從別的信箱寄一封信到 `contact@camel0311.dev`，確認收得到。
  4. 花費上限（擁有者決定 Q6：USD 10 寄信、USD 30 停止，Workers 與 Durable Objects 各自設定，每個帳期）：cf 0.15 的 `cf billing` 沒有花費上限的指令（只有 addresses、profiles、rate-plans、usage），所以用儀表板：
     - Billing > Spend Management，在 Workers 與 Durable Objects 兩列各按 Edit the spending limit，Monthly limit 填 30，Save limit。儀表板建立的上限沒有收件人，要用 cf CLI 的 `notification_email` 補上（cf 0.15 沒有這個指令，cf 1.0 需要 Node 24.22 以上，見附錄 A）；補上之前，到 30 時只會停止、不會寄信。
     - USD 10 寄信：每個產品各一條只寄信的 policy 也要用 cf CLI 建立（同上）；在那之前用 Manage Account > Billing > Billable Usage > Create budget alert 設 USD 10、收件人是擁有者。budget alert 算的是整個帳號的用量，不是分產品。
     - 這兩個上限是整個帳號共用的，3b 的正式環境上線後，測試與正式的 Worker 一起算。
  5. Discord：Developer Portal 的 General Information 把 Interactions Endpoint URL 改成 `https://game-beta.camel0311.dev/interactions`，Privacy Policy URL 與 Terms of Service URL 填 `https://game-beta.camel0311.dev/about/privacy.html`、`https://game-beta.camel0311.dev/about/terms.html`；Installation 或 Bot 頁打開 Public Bot（朋友才能邀請；邀請網址不公開）；`node tools/register_commands.mjs --global`，再 `--clear-guild`。
  6. 部署後確認表：`/dev/rooms` 404；`/universities/answers.json` 404；三個 `/about/` 頁 200；workers.dev 網址不再提供服務；沒登入時 `curl -i https://game-beta.camel0311.dev/admin/api/rooms` 不是 200（Access 會回登入頁或拒絕）；在瀏覽器登入 Access 後 `/admin/` 能打開，四個區塊各看一次載入中、空的與成功（錯誤狀態用開發者工具擋掉 `/admin/api/usage`），強制結束與移除封鎖都會先跳確認，375px 寬沒有橫向捲動；`/settings host-role`、`/rank`、`/reset`、`/profile delete` 在測試伺服器各試一次；寄到 `contact@camel0311.dev` 的信收得到。
  7. 邀請 3–5 個朋友的伺服器（擁有者聯絡；只給邀請網址，不給任何 token），說明封測期間資料可能被清除。
  8. 觀察表（每晚一列）：伺服器數、房間數、最多同時觀眾、斷線與 Resume（沿用第二階段 checklist 的整理方式，加上 `reconcile`、`identify-cap`、`cleanup` 三種 event）、429 與 403 的次數、4029 的次數（每個 IP 30 條的上限是否太低）、D1 錯誤、Spend Management 的金額、玩家回報的問題。
  9. 通過標準（擁有者決定 Q2）：3–5 個伺服器、至少兩週、至少 5 場活動；沒有資料跨伺服器外洩；Resume 失敗與重連的判斷標準同第二階段；沒有 `identify-cap`；月費推估不超過 USD 10；玩家回報的阻斷性問題都已修好。通過後才進行 3b。
- Produces: README：新增「公開版的 Discord 指令」（每個指令一行，誰能用）、「封鎖名單」（在 `/admin` 管理，指向「管理頁」一節）、「資料保存與刪除」（指向 `/about/privacy.html`，寫明房間紀錄永久保存）；「部署測試環境」一節改成測試網域 `https://game-beta.camel0311.dev`，並指向封測 checklist。

- [ ] Step 1：寫失敗的測試（`tests/js/register-commands.test.js`）：`global registration has no guild in the url`；`clear-guild sends an empty list to the guild`；`global mode does not need DISCORD_GUILD_ID`；`only help and profile work in direct messages`（檢查 `COMMANDS` 的 `contexts`）。
- [ ] Step 2：跑 `node --test tests/js/register-commands.test.js`，預期 FAIL；實作（含 `wrangler.jsonc` 的 `routes`）；再跑 PASS；`npx vitest run`、pytest 全過；`npx wrangler deploy --dry-run` 沒有設定錯誤（需要登入時略過並在 report 說明）。
- [ ] Step 3：寫 checklist 與 README 各節。
- [ ] Step 4：Commit：`git add worker/commands.js tools/register_commands.mjs tests/js/register-commands.test.js wrangler.jsonc README.md docs/2026-12-10-public-phase3-beta-checklist.md`，message `Serve the beta on its own domain, register commands globally and add the beta checklist`。

擁有者在場（Q1、Q2、Q6）：
- [ ] Step 5：問擁有者是否現在開始封測；同意後陪擁有者照 checklist 第 1–6 項操作，結果填進 checklist。第 2 項填好的 `ACCESS_TEAM_DOMAIN` 與 `ACCESS_AUD` 連同 checklist 一起 commit：message `Fill in the beta access settings and checklist results`。
- [ ] Step 6：第 7–9 項由擁有者在封測期間自己記錄，結束後補進 checklist 再 commit。

---

## 附錄 A：查證紀錄（2026-12-10）

第二階段計畫附錄的事實照舊有效。以下是本階段新查的，計畫裡的設定與常數以此為準；標「未確認」的在對應 task 裡有替代做法。

- D1 的 `db.batch()` 是一個 transaction：「If a statement fails or D1 cannot commit the transaction, none of the changes in the batch take effect」；`UPDATE` 沒有對到任何列不算失敗。沒有使用 Sessions API 時所有查詢都在主資料庫上，寫完立刻讀得到（developers.cloudflare.com/d1/worker-api/d1-database/）。
- D1 上限：每句 bound parameter 100 個；每句 SQL 100 KB；每次 Worker 呼叫 1,000 次查詢（Workers Paid）、50 次（Free），一個 `batch()` 算一次查詢；文件沒寫 batch 的語句數上限（範例是 2,000 句）；單列 2 MB；資料庫 10 GB（Paid）（developers.cloudflare.com/d1/platform/limits/）。
- SQLite 的 bare column：聚合查詢裡用 `max()` 時，其他沒有聚合的欄位取自同一列（sqlite.org/lang_select.html，「Bare columns in an aggregate query」）。`topAllScores` 的名稱靠這個規則。
- Durable Objects 的 `idFromString`：「throws an exception if the ID is invalid, for example, if the ID was not created from the same DurableObjectNamespace」（developers.cloudflare.com/durable-objects/api/namespace/）。`toString()` 回傳 64 位數的十六進位字串（developers.cloudflare.com/durable-objects/api/id/，2026-12-10 查證），所以用 64 個 hex 字元比對成立；Task 7 的測試仍直接用 `ctx.id.toString()` 的結果。
- Cron Triggers：`"triggers": { "crons": [...] }`；handler 是 `scheduled(controller, env, ctx)`；以 UTC 執行；變更最多 15 分鐘生效；本機不會自動執行，可以打 `/cdn-cgi/local/scheduled`（developers.cloudflare.com/workers/configuration/cron-triggers/）。
- Vitest：`cloudflare:test` 有 `createScheduledController({ scheduledTime, cron })`、`createExecutionContext`、`waitOnExecutionContext`；`evictDurableObject` 的 `webSockets` 選項是 `"close"` 或 `"hibernate"`（預設）（developers.cloudflare.com/workers/testing/vitest-integration/test-apis/）。
- Discord Identify：上限是全 bot 跨所有 shard 每 24 小時 1,000 次（Resume 不算）；達到上限時所有連線被終止、bot token 被重設、擁有者收到 email。`session_start_limit` 有 `total`、`remaining`、`reset_after`（毫秒）、`max_concurrency`（每 5 秒）。op 9 且 d 為 false 時要斷線並重新 Identify；這一頁沒寫要等多久（第二階段的 1–5 秒沿用舊文件的建議，未確認）（docs.discord.com/developers/events/gateway）。Task 5 也可以改成 Identify 前查 `GET /gateway/bot` 的 `remaining`，本計畫先只用自己的計數。
- Discord READY 的 `guilds`：「Guilds the user is in. When sharding is used they are filtered to that shard」，一開始都是 unavailable。GUILD_DELETE 在伺服器因故障不可用、或使用者離開或被移出時送出，`unavailable` 為 true 表示目前不可用；文件只定義 true 的情況，沒有寫欄位不存在代表什麼，「沒有 `unavailable` 就是被移出」仍是由描述推得（未確認，2026-12-10 再查過），計畫的 `d.unavailable !== true` 是依這個推論，並保守地只在確定被移出時刪資料（docs.discord.com/developers/events/gateway-events）。
- Discord 權限：owner 擁有所有權限；@everyone 加上各角色的權限，含 ADMINISTRATOR 就是全部；overwrite 依序是 @everyone、所有角色（先 deny 再 allow）、成員自己；討論串繼承上層頻道（SEND_MESSAGES 除外），私人討論串只有被邀請的成員與有 MANAGE_THREADS 的人看得到；VIEW_CHANNEL `1 << 10`、MANAGE_GUILD `1 << 5`、MANAGE_THREADS `1 << 34`、ADMINISTRATOR `1 << 3`（docs.discord.com/developers/topics/permissions、/resources/channel）。
- Discord REST：`GET /guilds/{guild.id}` 的回應含 `owner_id` 與 `roles`（role 的 `permissions` 是字串）；`GET /channels/{channel.id}` 有 `permission_overwrites`（`id`、`type` 0 角色或 1 成員、`allow`、`deny` 字串）與討論串的 `parent_id`；頻道類型 GUILD_TEXT 0、ANNOUNCEMENT_THREAD 10、PUBLIC_THREAD 11、PRIVATE_THREAD 12；`GET /channels/{channel.id}/thread-members/{user.id}` 不需要 GUILD_MEMBERS intent（只有列出全部成員才需要）（docs.discord.com/developers/resources/guild、/resources/channel）。
- Interaction 的 `member.permissions`：「total permissions of the member in the channel, including overwrites, returned when in the interaction object」，只代表下指令的那個頻道，所以 `/rooms` 要另外算別的頻道；`member.roles` 是角色 ID 陣列；私訊裡的 interaction 帶 `user` 而不是 `member`（docs.discord.com/developers/resources/guild、/interactions/receiving-and-responding）。
- Application commands：全域指令 `PUT /applications/{application.id}/commands`；guild 指令立即生效（「available in the guild immediately」），全域指令文件只說有 read-repair，沒有寫多久傳到所有伺服器，interactions overview 也沒寫（未確認，2026-12-10 再查過；計畫的備案是註冊後在封測伺服器實測，不把某個時間寫死）；option type SUB_COMMAND 1、STRING 3、BOOLEAN 5、ROLE 8；`default_member_permissions` 沒有權限的人在選單裡看不到指令，管理員看得到全部；`contexts` 是 GUILD 0、BOT_DM 1、PRIVATE_CHANNEL 2，`integration_types` 只對全域指令有效；每個伺服器每天最多建立 200 次指令（docs.discord.com/developers/interactions/application-commands）。
- Discord 開發者條款要求在 Developer Portal 放公開的隱私權政策連結，並能從 app 連到；App Directory 要求隱私權政策與服務條款都公開（support-dev.discord.com 的 Discord Developer Terms of Service 第 5 節、App Directory FAQ；Application 物件有 `terms_of_service_url`、`privacy_policy_url`）。
- Cloudflare 花費管理（2026-11 起的 Billing > Spend Management）：Workers 與 Durable Objects 可以各自設上限（Monthly limit, USD），到上限時擋下該產品支援的操作直到下個帳期；週期跟著訂閱的續約日，不是日曆月的 1 號；也可以只寄 email 通知、不擋，通知在 80% 與 100% 時寄出；儀表板建立的上限沒有預設收件人，要用 cf CLI 加 `notification_email`；D1 不在支援清單，頁面寫「more products will be supported later」（developers.cloudflare.com/billing/manage/spend-management/；developers.cloudflare.com/changelog/post/2026-11-13-spend-management/，2026-11-13 發布，2026-12-10 查證）。這比設計文件 9.8 寫的「沒有花費上限」多了一個選項，見 Q6。補查（2026-12-10）：上限不能只針對某個 Worker 或某個 DO namespace，是整個帳號的產品層級；到上限時 Workers 擋下新的呼叫、Durable Objects 暫停，儲存照樣計費、資料不刪；儀表板只能設會停止的上限，只寄信的 policy 要用 cf CLI 建立，頁面沒有寫出確切指令；另一個選擇是 Budget alert（Manage Account > Billing > Billable Usage > Create budget alert），它算整個帳號所有用量、只寄信不擋、可以填多個收件人（developers.cloudflare.com/billing/manage/budget-alerts/）。本機的 cf 0.15.0 的 `cf billing --help` 只列出 addresses、profiles、rate-plans、usage，沒有花費上限的指令（2026-12-10 在 PowerShell 執行 `--help` 確認）。
- `CF-Connecting-IP` 是連到 Cloudflare 的用戶端 IP；Pseudo IPv4 設成覆寫時，真正的 IPv6 在 `CF-Connecting-IPv6`（developers.cloudflare.com/fundamentals/reference/http-headers/）。那一頁沒寫 Worker 收到的請求是否一定帶這個 header（未確認），反而寫了開啟 Managed Transform「Remove visitor IP headers」就不會收到，所以不能假設一定有；沒有時 `clientKey` 回 `null`，只算全站總數。本機 `wrangler dev`：依安裝的 miniflare 原始碼，請求沒帶這個 header 且有連線來源位址時，會用該位址補上（通常是 `127.0.0.1` 或 `::1`，所以本機所有連線共用同一個 key）；Vitest 或沒有來源位址時則沒有這個 header（developers.cloudflare.com/fundamentals/reference/http-headers/；node_modules/miniflare/dist/src/workers/core/entry.worker.js，2026-12-10 查證）。
- Custom Domain：`"routes": [{ "pattern": "<網域>", "custom_domain": true }]`，`pattern` 只能是主機名稱（不能有路徑或萬用字元）；需要一個在 Cloudflare 上而且是自己的 active zone；已經有 CNAME 的主機名稱不能建立；Cloudflare 會自動建立 DNS 紀錄並為這個主機名稱發一張 Advanced Certificate，多層子網域也涵蓋（擁有者仍選一層子網域）（developers.cloudflare.com/workers/configuration/routing/custom-domains/，2026-12-10 查證）。
- wrangler 設定：`workers_dev` 在設定檔沒有 `route` 或 `routes` 時預設 true，有的時候預設 false，所以加了 Custom Domain 之後 workers.dev 網址就不再提供服務；`routes`、`workers_dev`、`triggers` 屬於會被環境繼承的設定，`vars`、`durable_objects` 與其他綁定不繼承（developers.cloudflare.com/workers/wrangler/configuration/，2026-12-10 查證）。因此 3b 的 `env.production` 一定要寫自己的 `routes`，否則會繼承測試網域。
- Cloudflare Access 的 JWT：送到後端的 header 是 `Cf-Access-Jwt-Assertion`（瀏覽器另有 `CF_Authorization` cookie，但文件建議驗 header，因為 cookie 不保證會送到）；公鑰在 `https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`，用 JWT header 的 `kid` 對 `public_certs` 或 `keys` 裡的那一把，不要寫死公鑰；演算法 RS256；要檢查 `iss` 等於 `https://<team>.cloudflareaccess.com`、`aud` 含應用程式的 AUD tag、`exp` 在未來、`nbf` 不在未來，「簽章正確」本身不代表這個 token 是給這個應用程式的；簽章金鑰預設每 6 週輪替，舊的在輪替後 7 天內仍有效；AUD tag 在 Zero Trust > Access controls > Applications 編輯應用程式的 Additional settings（developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/，2026-12-10 查證）。同一頁也提到 Worker 在 Access 後面時可以用 `ctx.access` 確認、不必自己解析 JWT，但要先看它對 Static Assets 的限制；擁有者指定自己驗 JWT，計畫照做，不用 `ctx.access`。`aud` 是否一定是陣列，那一頁沒寫，`verifyAccessJwt` 兩種都接受。
- Access 應用程式的路徑：self-hosted 應用程式可以用 `cf zero-trust access applications create` 建立，`destinations` 可以寫 `<主機>/admin` 這種帶路徑的項目；路徑結尾的 `*` 涵蓋底下的路徑但不含父路徑本身（`example.com/alpha/*` 不含 `example.com/alpha`），沒有萬用字元的路徑是否涵蓋子路徑沒有明寫，多條規則時越具體的優先；所以 Task 12 同時列 `/admin` 與 `/admin/*`（developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/、/cloudflare-one/access-controls/policies/app-paths/，2026-12-10 查證）。應用程式 body 的欄位名稱（`type`、`domain`、`destinations`、`session_duration`）與 policy 的 `include` 格式是依 Access API 的慣例寫的，沒有在這兩頁逐一核對（未確認）；Task 12 一律先用 `--dry-run` 看 cf 的輸出。
- cf 0.15.0（擁有者已安裝，2026-12-10 在 PowerShell 執行 `--help` 確認）：`cf zero-trust access applications create` 與 `cf zero-trust access applications policies create <app-id>` 都有 `--dry-run` 與 `--body`；`cf zero-trust organizations list` 列出 Zero Trust organization；`cf email-routing enable`、`cf email-routing addresses create`、`cf email-routing rules create`（`--matchers`、`--actions` 是 JSON）都有 `--dry-run`；`cf dns records list` 有 `--name`；`cf billing` 沒有花費上限的指令。Email Routing 規則的 `matchers`（`type: "literal"`、`field: "to"`）與 `actions`（`type: "forward"`）格式依 Email Routing API 的慣例寫，沒有逐一核對（未確認），一樣先用 `--dry-run` 看輸出。
- 本 repo 的 `wrangler.jsonc` 用 `exports`（`RoomDO`、`GatewayDO` 各一條 `type: "durable-object"`、`storage: "sqlite"`），沒有 `migrations`。新增 `ConnectionsDO` 只要在 `exports` 加一條同樣的項目並加 binding，不需要 `new_sqlite_classes`；而且 wrangler 規定 `migrations` 與 `exports` 不能同時有 Durable Object 設定，加了 `migrations` 會報錯（developers.cloudflare.com/durable-objects/reference/durable-objects-migrations/；wrangler 4.172 的 `errorIfMigrationsAndExportsBothSet`，2026-12-10 查證）。部署前仍用 `npx wrangler deploy --dry-run` 檢查。

## 附錄 B：擁有者決定事項（3a 與 3b 共用，2026-12-10 已全部回答）

編號和上面的表格、3b 計畫的表格一致，依當初的重要程度排列。每一項保留當初的選項、影響與建議，最後一行是擁有者的答案；計畫內文已照答案修改。

### Q1 隱私權政策與服務條款的內容（3a Task 10、3b Task 5）

問題：公開頁要寫營運者是誰、怎麼聯絡、用什麼語言、何時生效。Discord 的開發者條款要求在 Developer Portal 放公開的隱私權政策連結（附錄 A）。這些內容只有擁有者能決定，執行者只起草。

要決定的項目：
1. 營運者名稱：真名、暱稱，或專案名稱。
2. 聯絡方式：專案專用的 email、Discord 伺服器，或 GitHub issue。資料刪除的申請會寄到這裡。
3. 語言：
   - 只有繁體中文：封測對象都是台灣的朋友，最省事；之後若申請上架 App Directory 或需要給外國使用者看，還要補英文。
   - 中文加英文：一次做完，之後改內容要改兩份。
4. 生效日期，以及要不要加上準據法或管轄法院的條款（這是法律判斷，計畫不提供建議；需要時請另外諮詢）。
5. 保存期間是否照 Q5。

建議：聯絡方式用專案專用的 email，不用個人信箱；封測時只放中文，正式上線前（3b Task 5）再決定要不要補英文版。

擁有者的答案（2026-12-10）：營運者 Camel；聯絡信箱 `contact@camel0311.dev`（Cloudflare Email Routing 轉寄到擁有者信箱，擁有者在 3a Task 12 設定）；封測只有繁體中文，是否加英文在正式上線前（3b Task 5）決定；不寫準據法或管轄法院條款；生效日期由擁有者在 3a Task 10 Step 7 填。

### Q2 封測的範圍、網域與通過標準（3a Task 12）

問題：設計文件第 13 節步驟 10 只寫用測試網域與測試 bot 在幾個朋友的伺服器試玩、通過後才開放邀請，沒有寫幾個伺服器、多久、怎樣算通過。

選項與影響：
1. 規模：
   - 2–3 個伺服器、一週：快，但不一定遇得到多個房間同時進行。
   - 3–5 個伺服器、至少兩週、至少 5 場活動：看得到多房間、Gateway 長時間連線與花費的實際數字。
2. 網域：
   - workers.dev：不用花錢，馬上能用；之後換成自己的網域時，隱私權政策與服務條款的網址、Developer Portal 的欄位、玩家收藏的連結都要跟著換。
   - 自己的網域：要先買網域並加進 Cloudflare（active zone），`wrangler.jsonc` 加 `routes` 的 `custom_domain`；正式環境可以用同一個網域的子網域，網址不用再換。
3. 通過標準（Task 12 目前寫的）：沒有資料跨伺服器外洩；Resume 失敗與重連沿用第二階段 checklist 的標準；沒有出現 `identify-cap`；月費推估不超過 USD 10；玩家回報的阻斷性問題都修好。
4. 招募：由擁有者聯絡朋友，只給邀請網址，事先說明封測期間資料可能被清除。

建議：3–5 個伺服器、至少兩週；如果確定會買網域，封測前就買，避免網址換兩次；通過標準照上面。

擁有者的答案（2026-12-10）：3–5 個伺服器、至少兩週，通過標準照上面。擁有者已買 `camel0311.dev`，已是 Cloudflare 上的 active zone；測試環境 `game-beta.camel0311.dev`、正式環境 `game.camel0311.dev`，都用 Workers Custom Domain，只用一層子網域（Universal SSL 只涵蓋一層）。

### Q9 正式環境什麼時候上線（3b Task 5）

問題：設計文件的順序是封測通過才開放邀請，大廳與總榜（步驟 11）排在後面。正式環境（另一個 Discord application、另一套 Worker 與 D1）要在 3a 封測通過後馬上上線，還是等 3b 也做完。

選項與影響：
- 等 3b 做完才上線：照設計文件的順序；上線時功能完整，隱私權政策只要定稿一次。缺點是真正的使用者晚一點進來。
- 封測通過就上線（只有 3a 的功能），3b 之後再部署：早一點有真實使用者；但隱私權政策要改兩次，而且 3b 的 migration 要在有真實資料的資料庫上執行。

建議：等 3b 做完。3b 的 task 比 3a 少，而且上線前把總榜與大廳的公開範圍一次寫進隱私權政策，比上線後再改單純。

擁有者的答案（2026-12-10）：3b 做完才上線。

### Q3 `/rooms` 是否依呼叫者的頻道權限過濾（3a Task 8）

問題：`/rooms` 現在列出這個伺服器所有房間的頻道與觀眾網址，包括呼叫者看不到的私人頻道。觀眾網址不需要登入就能看，所以私人頻道的房間網址會外流。interaction 裡的 `member.permissions` 只代表下指令的那個頻道，別的頻道的權限要另外向 Discord 查。

選項與影響：
- A 依權限過濾（用 Discord REST 取伺服器的角色與各頻道的權限設定來算），看不到的只列出數量 `(+N more in channels you cannot see)`：最安全；每次 `/rooms` 多 2–5 個 REST 請求（每個伺服器最多 3 個房間）；程式約一個 task。查不到權限的頻道一律算看不到。
- A' 同 A，但不列出看不到的數量：連有幾個房間都不透露；但 `/start` 回「這個伺服器已經有 3 個房間」時，使用者在 `/rooms` 看不到那些房間，會覺得奇怪。
- B 只有這個頻道的房間給網址，其他房間只列頻道提及與遊戲：程式最少；但看得到的頻道也拿不到網址，`/rooms` 變得不太有用。
- C 維持現狀：不用改；私人頻道的房間網址會外流。
- D `/rooms` 只給有管理頻道權限的人用：簡單；但一般玩家不能用 `/rooms`，而且有管理頻道權限不代表看得到所有頻道。

建議：A（含數量那一行）。回覆本來就只有呼叫者看得到（ephemeral），數量只透露有幾個，不透露在哪裡。

擁有者的答案（2026-12-10）：A，含 `(+N more in channels you cannot see)` 那一行。

### Q4 主持人角色與指令的顯示方式（3a Task 4）

問題：設計文件要用 `/settings` 指定主持人角色。但 `/start`、`/end`、`/game`、`/host` 目前設了 `default_member_permissions: '16'`（管理頻道），沒有這個權限的人在指令選單裡看不到這幾個指令，主持人角色就沒有用。

選項與影響：
- A 拿掉這四個指令的 `default_member_permissions`，所有人都看得到，由伺服器端判斷（管理頻道、管理員，或主持人角色）：符合設計文件；沒有資格的人執行時會收到需要權限的回覆。缺點是一般成員的指令選單多了四個用不到的指令。
- B 保留 `'16'`，請伺服器管理員另外到「伺服器設定 > 整合」把指令開放給主持人角色：要設定兩個地方，容易漏掉。
- C 不做主持人角色，完全依 Discord 內建的指令權限（管理員在「整合」裡開放給任何角色）：程式最少，也是 Discord 原生的做法；但管理員要知道有「整合」這個設定，而且和設計文件不同。

建議：A。可以從 `/settings` 直接發現，和設計文件一致。偏好少寫程式時，C 也合理。

擁有者的答案（2026-12-10）：A。

### Q11 總榜顯示的名稱，以及是否只記公開玩家（3b Task 1、Task 2）

問題：設計文件說玩家自己選擇公開才以 Discord 名稱出現在總榜，沒有說用哪個名稱，也沒有說沒公開的玩家的分數要不要先記下來。

選項與影響（名稱）：
- A 執行 `/profile public` 當下的 Discord 全域顯示名稱（沒有時用 username）：跨伺服器一致；改名後要再執行一次才更新。
- B username：一定唯一，但很多人的 username 不是平常用的名字。
- C 伺服器暱稱：每個伺服器不同，而且會透露玩家在哪個伺服器。

選項與影響（沒公開的玩家）：
- A 只記已公開的玩家：存的資料最少，刪除也單純；之後才公開的人從那時起算。
- B 每個人都記，只顯示公開的：公開時會出現過去的分數；但等於替沒同意的人保存總榜資料。

建議：名稱 A；只記已公開的玩家。

擁有者的答案（2026-12-10）：名稱 A；只記選擇公開的玩家。

### Q10 總榜每日上限的數值與單位（3b Task 2）

問題：設計文件 10.2 要求每位玩家每天計入總榜的分數設上限，沒有給數字。三個遊戲各約 106–143 個項目；上限主要是擋分身刷分。

選項與影響：
- 每位玩家、每個遊戲、每天 100 分：用一句 SQL 就能精確封頂；一個人一天在三個遊戲最多 300 分。
- 每位玩家、每天所有遊戲合計 200 分：比較嚴格；多個房間同時寫入時要先讀再寫，可能稍微超過。
- 不設上限：最簡單，但刷分的成本最低。

建議：每位玩家每個遊戲每天 100 分，封測或上線後看實際分布再調。

擁有者的答案（2026-12-10）：每位玩家每個遊戲每天 100 分。這個上限只限制加進總榜的分數，伺服器排行不設上限。

### Q6 Cloudflare 花費上限：只寄信，或到上限就停（3a Task 12、3b Task 5）

問題：設計文件 9.8 寫的是 Workers Paid 沒有花費上限，設用量通知，由擁有者手動調降。2026-11 起 Cloudflare 的 Billing > Spend Management 可以替 Workers 與 Durable Objects 各自設上限，到上限時擋下該產品支援的操作直到下個帳期（週期跟著訂閱續約日）；也可以只寄 email、不擋。D1 不在支援範圍（附錄 A）。

選項與影響：
- A 只寄信（80% 與 100% 各一封）：服務不會因為花費突然停掉，和設計文件一致；超支要靠擁有者看到信再處理。
- B 到上限就停（例如 USD 20）：花費有硬上限；但到上限時所有房間會在遊戲途中停止。
- C 兩個都設：USD 10 寄信、USD 30 停止。

建議：C。平常靠寄信，另外設一個遠高於目標的硬上限，防止程式錯誤造成失控的費用。更在意遊戲之夜不中斷時選 A。

擁有者的答案（2026-12-10）：C。Workers 與 Durable Objects 各自設定，USD 10 寄信、USD 30 停止，以帳期計算。cf 0.15 沒有花費上限的指令，做法見 3a Task 12 checklist 第 4 項。

### Q5 結束的房間紀錄保留多久（3a Task 6、Task 10、Task 11）

問題：房間結束後，D1 的 `rooms` 留著那一筆（含開場者的 Discord ID），Room DO 也留著成績摘要（只有暱稱）。設計文件沒有寫保留多久，隱私權政策需要一個數字。

選項與影響：
- 1 天：存得最少；但有人隔幾天回報問題時已經查不到。
- 7 天：可以查一週內的問題。
- 30 天：方便追查，但存得比較久。
- 留到同一個頻道開下一個房間為止：時間不固定，隱私權政策很難寫清楚。

建議：7 天。

擁有者的答案（2026-12-10）：永久保存結束的房間紀錄，含開場者的 Discord ID。隱私權政策寫明永久保存與用途（管理頁的房間歷史、追查問題）。`/profile delete` 仍會把這位玩家的 ID 從房間紀錄拿掉；bot 被移出伺服器時仍刪除該伺服器的資料，包括房間紀錄。`ENDED_ROOM_KEEP_MS` 與結束房間的定期刪除拿掉，`score_flushes` 的清除保留（3a Task 6）。

### Q7 每個 IP 同時 10 條連線是否太低（3a Task 9）

問題：設計文件第 11 節的預設值是每個 IP 同時 10 條。行動網路常用電信商級 NAT（很多手機共用同一個公開 IPv4），學校與宿舍網路也類似，同一個 IP 背後可能有很多互不相識的觀眾。IPv6 已經改用前 64 位元計算，比較不受影響。

選項與影響：
- 10（設計文件）：擋得最緊；同一個 NAT 後面第 11 個觀眾會看到「這個網路的連線數已達上限」。
- 30：大多數 NAT 的情況夠用，單一來源仍然開不了上百條連線（全站另有 3,000 條與每房 200 人的上限）。
- 50 以上：幾乎不會誤擋，但對單一來源的限制變弱。

建議：30，封測時記錄 4029 的次數再調。

擁有者的答案（2026-12-10）：30。

### Q12 總榜每日上限的日界（3b Task 2）

選項與影響：
- 台灣時間午夜：玩家看得懂「今天」；台灣沒有日光節約時間，固定是 UTC+8。
- UTC 午夜：是台灣早上 8 點，晚上的活動不會跨日，但對玩家來說不直覺。

建議：台灣時間。

擁有者的答案（2026-12-10）：台灣時間午夜。

### Q8 封鎖名單怎麼維護（3a Task 4、Task 11）

問題：設計文件說服務擁有者有一份封鎖名單（不列在大廳；嚴重時不能開場），沒有說怎麼操作。

選項與影響：
- A 用 `npx wrangler d1 execute quiz-rooms --remote --command "..."` 直接改 D1：不用寫程式；每次要開 PowerShell 打指令（README 會附寫法）。
- B 只有擁有者能用的 slash command（只註冊在擁有者的伺服器，另外設一個 `OWNER_USER_ID` secret 比對）：用 Discord 就能操作；多一個指令與權限檢查要維護。
- C 管理網頁：需要登入機制，和設計文件不做網站帳號的方向衝突，不建議。

建議：A，封鎖的需求很少；真的常用再做 B。

擁有者的答案（2026-12-10）：以上都不選，改成擁有者專用的管理頁 `/admin`，放在同一個網域（`game.camel0311.dev/admin`、`game-beta.camel0311.dev/admin`），由 Cloudflare Access 的 self-hosted 應用程式保護（email 一次性密碼或 GitHub 登入，擁有者設定），Worker 也驗證每個 `/admin` 請求的 Access JWT，沒有或驗不過回 404。第一版有開著的房間與強制結束、封鎖名單（伺服器 ID 與使用者 ID）、房間歷史、用量，見 3a Task 11。

### Q13 大廳的欄位與伺服器名稱的來源（3b Task 4）

問題：設計文件 5.3 列了五個欄位（伺服器名稱、目前遊戲、進度、觀眾數、開場時間），沒有說伺服器名稱從哪裡來、改名後多久更新、進度指什麼。

選項與影響（名稱來源）：
- A 在 `/settings lobby enabled:true` 與之後每次 `/start` 時用 Discord REST 取得並存起來：每次開場多一個 REST 請求；伺服器改名後，下一次開場才更新。
- B 從 Gateway 的 GUILD_CREATE 與 GUILD_UPDATE 事件更新：改名比較即時；但 Gateway 只在有房間時連線，而且每次連線都要處理所有伺服器的事件。

進度的定義：目前遊戲的解鎖數與總數（例如 42/143）。

建議：名稱 A；進度照上面。

擁有者的答案（2026-12-10）：名稱 A；進度是解鎖數/總數；五個欄位照設計文件。
