# 公開版第二階段（Cloudflare 與 Discord）實作計畫

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Goal：完成設計文件第 13 節步驟 5–7。在 Cloudflare Workers 上跑出公開版的房間（Worker、Room DO、D1 的房間對照），接上測試用 Discord application 的 slash command，並用 Gateway DO 收頻道裡的答案。做完時可以在測試用 Discord 伺服器開一場、在頻道打答案、用觀眾網址看即時畫面；單機模式照常能玩。

Architecture：伺服器端程式放在新的 `worker/` 目錄，和瀏覽器共用 `games/shared/` 的 `localroom.js`、`guesswords.js` 與各遊戲的 `rules.js`。Room DO 包住一個 `LocalRoom`，每次狀態改變就把 `exportState()` 寫進 DO 的 SQLite 儲存，被移出記憶體後用 `restore()` 接回。shell 依網址分成兩種模式：`/` 是單機模式（本機房間加 bridge，行為不變），`/r/<房間碼>` 是公開版（透過 `remoteroom.js` 連 `/ws/<房間碼>`，用共用的 `applyEvent` 把事件套進快照）。slash command 從 Worker 的 `/interactions` 進來；聊天答案由每個 shard 一個的 Gateway DO 收下，轉給該頻道的 Room DO。

Tech Stack：Cloudflare Workers、Durable Objects（SQLite 儲存、WebSocket Hibernation、alarm）、Workers Static Assets、D1；wrangler 4（Node 22.12 以上）；純邏輯用 Node 內建 `node:test` 測試，Worker 與 DO 用 Vitest 4 加 `@cloudflare/vitest-plugin`（在 workerd 裡跑）；Discord API v10（Interactions、Gateway、REST）。單機部分沿用第一階段：Python 3.11、pytest。

Spec：`docs/2026-12-09-public-multiroom-design.md`，第 4.3、5–9、11 節與第 13 節步驟 5–7。步驟 8–11（分數資料庫、`/rank` `/settings` `/profile` `/reset`、其餘上限、隱私權政策與服務條款、封測、大廳、總榜）在本計畫完成後另寫第三階段計畫，因為它們建立在本階段定下的模組與 DO 介面上。

和設計文件不同的地方（實作者的判斷）：
- D1 提前到本階段，但只有 `rooms` 一張表（房間碼對照、每個伺服器與全站的房間數）。Worker 從第 5 步起就要用房間碼找到頻道。
- 主持資格本階段只看「管理頻道」或「管理員」權限；伺服器指定的主持人角色等第三階段的 `/settings`。
- 指令本階段只做 `/start`、`/end`、`/game`、`/host`、`/rooms`、`/help`；需要資料庫的 `/rank`、`/settings`、`/profile`、`/reset` 留到第三階段。
- 本場排行沿用單機模式，以顯示名稱計分。Room DO 另外以 Discord 使用者 ID 記一份 `scores.py` 欄位的統計（points、correct、attempts、repeats），本階段用在結束時貼的成績，第三階段批次寫進 D1。
- 主持人在主持人頁作答時，本場排行顯示「主持人」（設計文件 6.1、第 2 節非目標），由 `createLocalRoom` 的 `hostName` 選項設定；單機模式仍是「本機」。主持人的作答不記進上面那份統計。
- 快照訊息一次帶所有遊戲：`{ type: 'snapshot', seq, room, games: { <key>: <該遊戲的快照> } }`，不是設計文件 6.5 的單一 `game`。shell 為每個遊戲開一個 iframe，主持人換遊戲時其他 iframe 也要有最新狀態。每份遊戲快照多一個 `seq` 欄位。
- 觀眾頁的 `gameView.load(snapshot, host)` 收到 `host === null`：頁面藏起作答欄、交卷、公布解答、重新開始，點地圖不要求提示。
- 音樂祭手環圖片：Room DO 透過 `createLocalRoom` 的 `revealItem` 把項目的 `image` 改成 `img/<id>.webp?room=<房間碼>`；Worker 對 `/festivals/img/*` 先問 Room DO 該項目是否已解鎖或已公布，才送出圖片（設計文件 6.3 的 `run_worker_first` 做法）。
- 每個 IP 10 條、全站 3,000 條 WebSocket 的上限需要跨 DO 的計數器，留到第三階段；本階段只做每房 200 人。
- Gateway 收到 `READY` 時比對伺服器清單、刪除已離開伺服器的資料（設計文件 4.3），留到第三階段：本階段還沒有以伺服器為單位存的資料。
- 「每位玩家每 10 秒 8 則訊息」的計數只放在 Room DO 的記憶體，DO 被移出記憶體時歸零。
- Discord 訊息（slash command 回覆、頻道公告、排行）沿用 `bot.py` 的英文措辭與格式；網頁文字仍是繁體中文。
- `/start` 先回 ephemeral 的 deferred 回應，成功後由 bot 在頻道另外貼公開的觀眾網址，再把 ephemeral 回應改成主持人網址。這樣查資料庫後才知道的錯誤（頻道已有房間、達到上限）只有執行者看得到。
- Gateway 協定自己寫精簡版，不用社群套件；心跳也用 alarm 排程。
- 本機開發的 slash command 走 `cloudflared` quick tunnel（設計文件 9.7 的第一個選項）。
- 開發用的假 Discord 輸入是 Worker 的 `/dev/*` 路徑，只在 `env.DEV_MODE === '1'` 時存在（只寫在 `.dev.vars`，部署環境不設）。沒有 `DISCORD_TOKEN` 時，所有 Discord REST 呼叫改由記錄器記下，不送出。

## Global Constraints

- 工具鏈（Task 1 確認並寫進 README）：
  - 開發機的 WSL 是 Ubuntu 20.04（glibc 2.31），跑不了 `workerd`（需要 glibc 2.35 以上；workerd#3411、#4053 已確定不支援）。wrangler 與 vitest 一律用 Windows 的 Node（v24.13.0；wrangler 要求 22.12 以上）執行。
  - Windows 端透過暫時對應的磁碟機代號操作 repo：`net use W: \\wsl.localhost\Ubuntu-20.04 /persistent:no`，repo 在 `W:\home\camel0311\code\Game`。cmd.exe 不接受 UNC 工作目錄，npm 的 lifecycle script 因此需要磁碟機代號。
  - 指令（PowerShell，工作目錄 `W:\home\camel0311\code\Game`）：純邏輯測試 `node --test "tests/js/*.test.js"`；Worker 與 DO 測試 `npx vitest run`；本機伺服器 `npx wrangler dev`（http://127.0.0.1:8787）。
  - Python 指令照舊在 WSL：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && .venv/bin/python -m pytest -q'`。
- 每個 task 的檢查點：pytest 全過、`node --test` 全過；Task 1 之後 `npx vitest run` 也全過。
- 單機模式不能壞：不修改 `bot.py`、`bridge.py`、`dc-bridge.user.js`、`webserver.py`；bridge 訊息格式不變；shell 在 `/` 的行為與第一階段相同。
- 這些動作要先問擁有者、得到同意才做：安裝 npm 套件或 `cloudflared`（會下載檔案）、對應磁碟機代號、`wrangler login`、`wrangler deploy`、`wrangler d1 create`、`wrangler secret put`、在 Discord Developer Portal 建立或修改 application。執行者不輸入、不讀出任何 token，由擁有者自己貼。
- Secret：
  - `.dev.vars` 加進 `.gitignore`，而且第一次跑 `wrangler dev` 或 `vitest` 之前就要存在（內容至少 `DEV_MODE=1`）。沒有 `.dev.vars` 時 wrangler 會讀 `.env`，而 `.env` 是單機 bot 的 token。
  - 不開啟、不讀取 `.env` 與 `scores.json`。讀 `.dev.vars` 的工具不印出任何值。
  - vitest 的設定把 `DISCORD_TOKEN` 固定成空字串，測試永遠不會用到真的 token（Task 1 的 `env.test.js` 檢查）。
- `worker/` 裡不使用 `setTimeout`、`setInterval`（設計文件 9.4）；期限、reaction 排隊、Gateway 心跳都用 DO alarm。由 `tests/js/worker-guards.test.js` 檢查。瀏覽器端與 `tools/` 不受此限。
- 答案資料不出現在公開網址：`games/.assetsignore` 排除 `answers.json`；`/festivals/img/*` 一律先經過 Worker。
- 所有 Discord REST 呼叫只經過 `worker/discord.js`：base URL `https://discord.com/api/v10`，帶 `Authorization: Bot <token>` 與 `User-Agent: DiscordBot (https://github.com/Camel031/discord-quiz-games, 0.2.0)`；送出的訊息一律 `allowed_mentions: { parse: [] }`。
- 數字一律取自 `worker/limits.js`（設計文件第 11 節，Task 4 建立）：房間碼 10 個 `[a-z0-9]` 字元；主持人密鑰是 32 個隨機位元組的 base64url（43 字元），DO 只存 SHA-256 雜湊（hex）；閒置 30 分鐘；最長 12 小時；每房觀眾 200；每個伺服器同時 3 房；全站 30 房；每位玩家每 10 秒 8 則訊息；每房 reaction 每秒 1.5 個、最多累積 3 個、佇列 20 筆；主持人指令每秒 5 個；Gateway 檢查間隔 15 秒。
- WebSocket close code：4001 房間人數已滿、4003 主持人密鑰不對或已換新、4004 房間已結束或不存在、1008 不合規定的訊息。close reason 用 123 位元組以內的英文。
- 新的 JS 檔都是 ES module，彼此用相對路徑 import；`worker/` 可以 import `games/` 底下的模組與 JSON。
- commit：每個 task 最後 commit 一次，英文 message，不加任何 AI 署名（不加 Co-Authored-By）；push 另外問。
- 網頁文字繁體中文、零簡體字（`~/.claude/rules/zh-style.md` A 表 grep 0 筆），不用中文破折號，不新增 emoji。Discord 訊息用英文；`bot.py` 的 `REACTIONS`（✅、😭、❌）照用。
- 頁面處理 loading、error、empty、success 四態，錯誤要有畫面說明並 `console.error`；鍵盤焦點可見；375px 寬不出現橫向捲動。

## Review Focus

1. Room DO 被移出記憶體（hibernation 或重啟）後再收到答案或連線：狀態、`seq`、計時與移出前完全相同（Task 2 `restore` 測試、Task 7 `evictDurableObject` 測試）。
2. Gateway Resume 後 Discord 重送同一則訊息：不重複計分、不重複加 reaction（Task 7 訊息 ID 去重測試）。
3. 同一個頻道幾乎同時執行兩次 `/start`：只開出一個房間，另一次拿到既有房間（Task 6 並行測試）。
4. 觀眾的連線漏收事件或伺服器重啟：頁面發現 `seq` 跳號就要新快照，斷線後自動重連並重畫（Task 9 測試）。
5. 主持人用 `/host` 換新密鑰：舊密鑰的主持人分頁被關閉，舊密鑰再也連不上主持人；觀眾連線送指令會被關閉（Task 7、Task 11 測試）。

---

### Task 1：工具鏈、wrangler 設定與靜態檔

Files:
- Modify: `package.json`、`.gitignore`、`README.md`（新增「公開版開發（Cloudflare）」一節）
- Create: `package-lock.json`（npm 產生）、`wrangler.jsonc`、`vitest.config.js`、`.dev.vars`（不 commit）
- Create: `worker/index.js`、`worker/room.js`、`worker/gateway.js`（兩個 DO 先是空的 class，Task 7、Task 14 補上）
- Create: `games/.assetsignore`、`games/_headers`
- Create: `tests/worker/assets.test.js`、`tests/worker/env.test.js`、`tests/js/worker-guards.test.js`

Interfaces:
- Produces: `wrangler.jsonc`，內容如下。如果安裝的 wrangler 不認得 `exports`，改用舊寫法 `"migrations": [{ "tag": "v1", "new_sqlite_classes": ["RoomDO", "GatewayDO"] }]`，兩種不能同時寫。

```jsonc
{
  "name": "discord-quiz-games",
  "main": "worker/index.js",
  "compatibility_date": "2026-10-01",
  "assets": {
    "directory": "./games",
    "binding": "ASSETS",
    "run_worker_first": ["/r/*", "/ws/*", "/interactions", "/dev/*", "/festivals/img/*"],
    "not_found_handling": "none"
  },
  "durable_objects": {
    "bindings": [
      { "name": "ROOM", "class_name": "RoomDO" },
      { "name": "GATEWAY", "class_name": "GatewayDO" }
    ]
  },
  "exports": {
    "RoomDO": { "type": "durable-object", "storage": "sqlite" },
    "GatewayDO": { "type": "durable-object", "storage": "sqlite" }
  },
  "d1_databases": [
    { "binding": "DB", "database_name": "quiz-rooms", "database_id": "00000000-0000-0000-0000-000000000000", "migrations_dir": "migrations" }
  ],
  "vars": { "GATEWAY_SHARDS": "1" }
}
```

- Produces: `vitest.config.js`：

```js
import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    // Tests never see a real token, whatever .dev.vars holds.
    miniflare: { bindings: { DISCORD_TOKEN: '', DEV_MODE: '1' } },
  })],
  test: { include: ['tests/worker/**/*.test.js'] },
});
```

  如果外掛的覆寫選項名稱不是 `miniflare.bindings`，改用文件上的對應寫法，讓 `env.test.js` 通過。
- Produces: `worker/index.js` 預設匯出 `{ fetch(request, env, ctx) }`，並 `export { RoomDO } from './room.js'`、`export { GatewayDO } from './gateway.js'`。本 task 的 `fetch`：`run_worker_first` 的路徑一律回 404，其他交給 `env.ASSETS.fetch(request)`。
- Produces: `games/.assetsignore` 一行 `**/answers.json`。
- Produces: `games/_headers`，對 `/*` 加 `X-Frame-Options: SAMEORIGIN` 與 `Content-Security-Policy: frame-ancestors 'self'`（沿用 `webserver.py`，設計文件 9.2）。直接由 Static Assets 回應的請求靠這個檔案；Worker 自己回的與經 `env.ASSETS.fetch` 轉回的回應，由 `worker/index.js` 補上同樣兩個 header。
- Produces: `package.json` 保留 `"private": true, "type": "module"`，加上 devDependencies（`wrangler` 4.x、`vitest` 4.x、`@cloudflare/vitest-plugin`）與 scripts：`"test:worker": "vitest run"`、`"dev": "wrangler dev"`。

- [ ] Step 1：問擁有者是否同意 `net use W: \\wsl.localhost\Ubuntu-20.04 /persistent:no` 與 `npm install`（下載 wrangler、vitest、@cloudflare/vitest-plugin），等同意。
- [ ] Step 2：對應磁碟機並確認：PowerShell `Test-Path W:\home\camel0311\code\Game\package.json` 回 `True`。失敗就停下，回報擁有者（替代方案是另裝 Ubuntu 22.04 以上的 WSL distro，由擁有者決定）。
- [ ] Step 3：`.gitignore` 加 `node_modules/`、`.wrangler/`、`.dev.vars`；在 WSL 建立 `.dev.vars`，內容 `DEV_MODE=1`。
- [ ] Step 4：`npm install --save-dev wrangler@4 vitest@4 @cloudflare/vitest-plugin`；`npx wrangler --version` 印出 4.x，`npx vitest --version` 印出 4.x。
- [ ] Step 5：寫失敗的測試。

`tests/js/worker-guards.test.js`：

```js
test('worker code never uses setTimeout or setInterval', () => {
  for (const file of readdirSync('worker').filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(join('worker', file), 'utf8');
    assert.doesNotMatch(text, /\bset(Timeout|Interval)\s*\(/, file);
  }
});
```

`tests/worker/env.test.js`：`env.DISCORD_TOKEN` 等於 `''`，`env.DEV_MODE` 等於 `'1'`（`import { env } from 'cloudflare:workers'`）。

`tests/worker/assets.test.js`（用 `exports.default.fetch('http://example.com' + path)`）：
- `public data is served`：`/universities/public.json` 回 200。
- `answer data is not served`：三個遊戲的 `/<key>/answers.json` 都回 404。
- `festival images go through the worker`：`/festivals/img/FE-A-002.webp` 回 404。
- `worker-first paths are not static files`：`/r/abcdefghij`、`/dev/rooms` 回 404。

- [ ] Step 6：跑 `npx vitest run` 與 `node --test "tests/js/*.test.js"`，預期新測試 FAIL。
- [ ] Step 7：建立 `wrangler.jsonc`、`vitest.config.js`、`worker/index.js`、空的 `RoomDO` 與 `GatewayDO`（`extends DurableObject`，`import { DurableObject } from 'cloudflare:workers'`）、`games/.assetsignore`。
- [ ] Step 8：再跑，全部 PASS；pytest 全過。
- [ ] Step 9：手動檢查：`npx wrangler dev`，另一個 PowerShell 跑 `curl.exe -s -o NUL -w "%{http_code}" http://127.0.0.1:8787/universities/answers.json` 得 404、`/universities/public.json` 得 200、`/shell/` 得 200；`curl.exe -sI http://127.0.0.1:8787/universities/` 的 header 有 `X-Frame-Options: SAMEORIGIN`。用 Ctrl+C 停掉 wrangler。
- [ ] Step 10：README 新增「公開版開發（Cloudflare）」：為什麼用 Windows Node 與磁碟機代號、三個指令、`.dev.vars` 一定要先存在的原因。
- [ ] Step 11：Commit：`git add package.json package-lock.json .gitignore wrangler.jsonc vitest.config.js worker games/.assetsignore tests/worker tests/js/worker-guards.test.js README.md`，message `Add the Cloudflare worker toolchain and static assets`。

### Task 2：本機房間的選項、匯出與接回

Files:
- Modify: `games/shared/localroom.js`
- Modify: `tests/js/localroom.test.js`

Interfaces:
- Produces: `createLocalRoom({ current, now, hostName = LOCAL_PLAYER, revealItem = (key, item) => item })`。
  - `hostName`：`command({ action: 'guess' })` 與 `guess(text, '')` 的作答者名稱。
  - `revealItem(key, item)`：包住每一次 `rules.reveal` 的結果，包含快照的 `found[].item`、`feed[].item`、`missed`，以及事件裡的同樣欄位。
- Produces: `room.seq`（getter，最後一個事件的 `seq`，起始為 0）；`snapshot(key)` 多一個欄位 `seq`（取快照當下的 `room.seq`）。
- Produces: `room.exportState()`，回傳可以 `JSON.stringify` 的物件：
  `{ version: 1, current, seq, games: { <key>: { found: [[id, { by, at }]], foundCounted, scores: [[name, points]], feed, latest, over, revealed, missed, hintLevel: [[id, level]], timer } } }`
- Produces: `room.restore(state)`：只接回已經 `add` 過的遊戲（state 裡其他遊戲略過），設定 `current` 與 `seq`，不發事件；`state.version !== 1` 時丟出 `Error('unsupported room state version')`。

- [ ] Step 1：寫失敗的測試（沿用檔案裡現有的 fake rules 或 fixture 建房間的方式）：
  - `hostName credits host guesses`：`hostName: '主持人'`，`command({ action: 'guess', text: <答案> })` 之後 `snapshot(key).scores` 為 `[['主持人', 1]]`。
  - `revealItem decorates every item the room sends`：`revealItem: (key, item) => ({ ...item, tag: key })`；`found` 事件的 `entry.item.tag`、快照 `found[0].item.tag`、`feed[0].item.tag`、公布解答後 `missed[0].tag` 都等於 key。
  - `snapshot carries the room seq`：兩次作答後 `snapshot(key).seq === room.seq === 2`。
  - `exportState survives JSON and restore gives the same room`：固定的 `now`，跑一段腳本（兩位玩家答對、重複、答錯、開提示、換遊戲、其中一個遊戲交卷），`JSON.parse(JSON.stringify(room.exportState()))` 交給新房間（同樣 `add` 過）的 `restore`；兩個房間每個遊戲的 `snapshot` `deepEqual`、`current` 與 `seq` 相同；之後兩邊各答對同一題，發出的事件 `deepEqual`。
  - `restore rejects another version`：`restore({ version: 2 })` 丟出 `unsupported room state version`。
- [ ] Step 2：跑 `node --test "tests/js/*.test.js"`，預期新測試 FAIL。
- [ ] Step 3：實作。`revealItem` 集中在一個 `revealOf(game, id)` helper；`exportState` 與 `restore` 只處理 `blankState()` 的欄位。
- [ ] Step 4：再跑，全部 PASS（舊測試不改也要通過）；pytest 全過。
- [ ] Step 5：Commit：`git add games/shared/localroom.js tests/js/localroom.test.js`，message `Let the local room export, restore and decorate its state`。

### Task 3：在瀏覽器端把事件套進快照

Files:
- Create: `games/shared/snapshots.js`
- Create: `tests/js/snapshots.test.js`

Interfaces:
- Produces: `applyEvent(snapshot, event)`：回傳新的快照物件，不改動傳入的快照。`event.game !== snapshot.key` 或 `kind === 'switch'` 時原樣回傳同一個物件。其他情況設 `seq: event.seq`，並依 kind：
  - `found`：`found` 尾端加 `{ item: entry.item, by: entry.who, at: event.at }`，`latest = entry.item.id`，`feed` 開頭加 `entry`（最多 `FEED_SIZE` 筆，從 `localroom.js` import），`scores = event.scores`。
  - `already`、`wrong`：`feed` 開頭加 `entry`。
  - `timer`：`timer = event.timer`。
  - `over`：`over = true`，`timer = event.timer`。
  - `reveal`：`revealed = true`，`missed = event.missed`。
  - `hint`：`hints[event.id] = event.hints`。
  - `reset`：除了 `key`、`total`、`info`、`now`、`seq`，其餘欄位回到空白狀態（與 `localroom.js` 的 `blankState()` 對應的快照值）。
- 這是 R9 的延伸：用事件重建的狀態必須和房間的快照相同。

- [ ] Step 1：寫失敗的測試 `tests/js/snapshots.test.js`：
  - `replaying the events gives the room's snapshot`：用三個真實遊戲的 `rules.js` 與 `answers.json` 各跑一次腳本，涵蓋每一種 kind（作答、重複、答錯、`start`、換遊戲讓計時暫停與繼續、提示、交卷、公布解答、重新開始、重新開始後再答對）。開頭取 `room.snapshot(key)`，訂閱事件，最後 `events.filter(e => e.game === key).reduce(applyEvent, first)` 與 `room.snapshot(key)` 去掉 `now` 後 `deepEqual`。
  - `applyEvent does not change its input`：傳入 `structuredClone` 後 deep-freeze 的快照，不丟錯。
  - `events of another game or switch leave the snapshot as it is`：回傳值 `===` 傳入值。
- [ ] Step 2：跑 `node --test`，預期 FAIL。
- [ ] Step 3：實作 `games/shared/snapshots.js`。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：Commit：`git add games/shared/snapshots.js tests/js/snapshots.test.js`，message `Add a shared reducer that applies room events to a snapshot`。

### Task 4：伺服器端的作答流程、上限與排行文字

Files:
- Create: `worker/limits.js`、`worker/chat.js`、`worker/ratelimit.js`、`worker/reactions.js`、`worker/tally.js`、`worker/texts.js`
- Create: `tests/js/chat.test.js`、`tests/js/ratelimit.test.js`、`tests/js/reactions.test.js`、`tests/js/tally.test.js`、`tests/js/texts.test.js`

Interfaces:
- Produces: `worker/limits.js`：

```js
export const ROOM_CODE_LENGTH = 10;
export const IDLE_MS = 30 * 60 * 1000;
export const LIFETIME_MS = 12 * 60 * 60 * 1000;
export const MAX_VIEWERS_PER_ROOM = 200;
export const MAX_ROOMS_PER_GUILD = 3;
export const MAX_ROOMS_TOTAL = 30;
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
```

- Produces: `createWindowLimiter({ limit, windowMs })` → `{ allow(key, now): boolean }`，每個 key 一個滑動視窗；超過的不算進視窗。
- Produces: `async handleChat(room, { authorId, name, content })` → `{ guesses: [{ text, result }], statuses, completed }`。流程照 `bot.py` 的 `on_message`：`parseGuessWords(content)` 切成幾段，每段 `await joinScripts(words, (text) => room.check(text))`，同一則訊息裡重複的答案只送一次，每個答案 `room.guess(text, name)`。`statuses` 依 `['correct', 'already', 'wrong']` 的順序、每種最多一次。`completed` 為 true 表示這則訊息讓目前遊戲的計分項目全部解鎖（某個結果 `found === total` 且 `status === 'correct'`）。
- Produces: `worker/reactions.js`：
  - `REACTIONS = { correct: '✅', already: '😭', wrong: '❌' }`（同 `bot.py`）。
  - `newReactionQueue(now)` → 可以 JSON 化的 `{ tokens: REACTION_BURST, at: now, items: [], pausedUntil: 0 }`。
  - `enqueue(queue, items)`：items 是 `[{ channelId, messageId, status }]`。佇列超過 `REACTION_QUEUE_SIZE` 時，丟掉優先度最低的項目裡最舊的那個（`wrong` 最低、`already` 次之、`correct` 最高）。
  - `takeReady(queue, now)` → `{ ready, nextAt }`：token 每秒補 `REACTIONS_PER_SECOND` 個、最多 `REACTION_BURST` 個；`now < pausedUntil` 時不取；`nextAt` 是下一個可以再取的時間（佇列空時為 `null`）。
  - `retryLater(queue, item, now, retryAfterMs)`：項目放回最前面，`pausedUntil = now + retryAfterMs`。
  - `blockFor(queue, now, ms)`：清空佇列，`pausedUntil = now + ms`。
- Produces: `recordGuess(tally, game, userId, name, result)`：同 `scores.Scoreboard.record`（attempts 加 1；`gained > 0` 時 correct 加 1、points 加 gained；`status === 'already'` 時 repeats 加 1；name 更新成最新的）。`topPlayers(tally, game, n)` 與 `topRepeats(tally, game, n)` 的排序同 `scores.py` 的 `top` 與 `top_repeats`。tally 的形狀 `{ <game>: { <userId>: { name, points, correct, attempts, repeats } } }`，可以 JSON 化。
- Produces: `worker/texts.js`，逐字移植 `bot.py`：`safeName`、`rankingText(header, rows)`、`GAME_LABELS`（三個已完成的遊戲，同 `bot.py` 的 `game_label`）、`leaderboardText(game, tally, progress)`（含「Already unlocked by someone else」一段）、`FINAL_STANDINGS = 'Everything unlocked! Final standings:\n'`、`roomSummaryText(summary)`（開頭 `Room ended. Results:`，之後每個遊戲一段 `rankingText`，header 是 `<遊戲名稱> leaderboard (unlocked <found>/<total>)`，列出 summary 裡的 top）。

- [ ] Step 1：寫失敗的測試：
  - `ratelimit.test.js`：`limit: 8, windowMs: 10000`，同一個 key 在 t=0…7 的 8 次都 `true`、t=8 第 9 次 `false`、t=10000 再 `true`；不同 key 互不影響。
  - `chat.test.js`（用 `tests/fixtures/fake_game` 的 rules 與 answers 建 `createLocalRoom`）：一則含兩個答案的訊息得到兩個結果與 `statuses: ['correct']`；`'甲 甲'` 只送一次；`'!rank'` 得到空的 guesses；答錯得到 `['wrong']`；最後一題答對時 `completed === true`，其餘為 `false`；超過 `MAX_TOKENS_PER_MESSAGE` 的訊息得到空的 guesses（共用測資已有的規則）。
  - `reactions.test.js`：t=0 放 5 筆，`takeReady` 取出 3 筆、`nextAt === 667`；t=667 再取 1 筆；先放 1 筆 wrong 再放 20 筆 correct，佇列剩 20 筆且沒有 wrong；放 21 筆 correct，最舊的那筆被丟掉；`retryLater(..., 1500)` 後在 `now + 1499` 取不到、`now + 1500` 取到同一筆；`blockFor` 後佇列為空。
  - `tally.test.js`：和 `tests/test_scores.py` 裡 `record` 的案例取同樣輸入，得到同樣的欄位值。
  - `texts.test.js`：`rankingText('X leaderboard', [])` 等於 `'X leaderboard\nNo correct answers yet.'`；`rankingText('X leaderboard', [{ name: 'A`b', points: 3, correct: 3, attempts: 4 }])` 等於 `'X leaderboard\n```\n 1. A\'b  3 pts  (3 correct / 4 tries)\n```'`；`leaderboardText` 的一個有 repeats 的案例，預期字串由同樣資料在 Python 端呼叫 `bot.py` 的函式取得後寫死。
- [ ] Step 2：跑 `node --test`，預期 FAIL。
- [ ] Step 3：實作六個模組。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：Commit：`git add worker/limits.js worker/chat.js worker/ratelimit.js worker/reactions.js worker/tally.js worker/texts.js tests/js`，message `Add the server-side chat flow, limits and ranking texts`。

### Task 5：Discord REST 用戶端與簽章驗證

Files:
- Create: `worker/discord.js`、`worker/verify.js`
- Create: `tests/js/discord.test.js`、`tests/js/verify.test.js`

Interfaces:
- Produces: `worker/discord.js`：
  - `API_BASE = 'https://discord.com/api/v10'`、`USER_AGENT = 'DiscordBot (https://github.com/Camel031/discord-quiz-games, 0.2.0)'`。
  - `createDiscordClient({ token, appId, fetchImpl = fetch })` → `{ addReaction(channelId, messageId, emoji), postMessage(channelId, content), editOriginal(interactionToken, body), followUp(interactionToken, body), getGatewayBot() }`。每個方法回傳 `{ ok: true, data }` 或 `{ ok: false, status, retryAfterMs?, blocked? }`：
    - reaction：`PUT /channels/{channel}/messages/{message}/reactions/{encodeURIComponent(emoji)}/@me`。
    - 訊息與 interaction 的 body 一律加 `allowed_mentions: { parse: [] }`。
    - interaction：`PATCH /webhooks/{appId}/{token}/messages/@original`、`POST /webhooks/{appId}/{token}`。
    - 429 而且有任何 `X-RateLimit-` header：`retryAfterMs` 取 `Retry-After`（秒）乘 1000。429 卻沒有 `X-RateLimit-` header：`blocked: true`（設計文件 9.6，不再重試）。
    - 其他失敗用 `console.error` 記下 status 與路徑（不含 token）。
  - `createRecorder()` → 同樣的方法，把 `{ method, args }` 推進 `calls` 陣列並回 `{ ok: true, data: {} }`；另有 `clear()`。
  - `devRecorder`：模組層級的一個 recorder。
  - `getDiscord(env)`：`env.DISCORD_TOKEN` 是非空字串時回 `createDiscordClient({ token: env.DISCORD_TOKEN, appId: env.DISCORD_APP_ID })`，否則回 `devRecorder`。
- Produces: `async verifyDiscordRequest({ publicKey, signature, timestamp, body })` → boolean。`publicKey` 與 `signature` 是 hex；驗 `timestamp + body`；用 `crypto.subtle.importKey('raw', keyBytes, { name: 'Ed25519' }, false, ['verify'])` 與 `crypto.subtle.verify({ name: 'Ed25519' }, key, sigBytes, data)`；hex 格式不對時回 `false`，不丟錯。

- [ ] Step 1：寫失敗的測試：
  - `discord.test.js`（假的 `fetchImpl` 記下請求）：`addReaction('1', '2', '✅')` 打到 `https://discord.com/api/v10/channels/1/messages/2/reactions/%E2%9C%85/@me`、method `PUT`、header `Authorization: Bot t` 與 `User-Agent` 等於 `USER_AGENT`；`postMessage` 的 JSON body 有 `allowed_mentions: { parse: [] }`；回 429 加 `Retry-After: 1.5` 與 `X-RateLimit-Bucket` 時得到 `retryAfterMs: 1500`；回 429 沒有 `X-RateLimit-` header 時得到 `blocked: true`；`getDiscord({ DISCORD_TOKEN: '' })` 就是 `devRecorder`。
  - `verify.test.js`：用 `crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])` 產生金鑰、匯出 raw 公鑰轉 hex、簽 `timestamp + body`：正確的回 `true`；改一個字的 body 回 `false`；`signature: 'zz'` 回 `false`。
- [ ] Step 2：跑 `node --test`，預期 FAIL。
- [ ] Step 3：實作兩個模組。
- [ ] Step 4：再跑，全部 PASS；pytest 全過。
- [ ] Step 5：Commit：`git add worker/discord.js worker/verify.js tests/js/discord.test.js tests/js/verify.test.js`，message `Add the Discord REST client and request verification`。

### Task 6：D1 的房間對照

Files:
- Create: `migrations/0001_rooms.sql`、`worker/registry.js`
- Create: `tests/worker/helpers.js`、`tests/worker/registry.test.js`

Interfaces:
- Produces: `migrations/0001_rooms.sql`：

```sql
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
```

- Produces: `worker/registry.js`：
  - `roomName(guildId, channelId)` → `` `${guildId}:${channelId}` ``（Room DO 的 `getByName` 名稱，設計文件 5.1）。
  - `newRoomCode()` → 10 個 `[a-z0-9]` 字元，用 `crypto.getRandomValues`，位元組 ≥ 252 的捨棄重抽（避免偏差）。
  - `newHostSecret()` → 32 個隨機位元組的 base64url（無 `=`，43 字元）。
  - `async hashSecret(secret)` → SHA-256 的小寫 hex。
  - `async openRoom(db, { guildId, channelId, hostUserId, now })` → `{ code }`、`{ existing: code }` 或 `{ full: 'guild' | 'total' }`。先查頻道是否已有房間，再查上限，再 insert；房間碼撞號最多重試 5 次；insert 撞到 `rooms_open_channel` 時改回 `{ existing }`。
  - `async findOpenRoom(db, code)`、`async findOpenRoomInChannel(db, guildId, channelId)` → `{ code, guildId, channelId, hostUserId, createdAt }` 或 `null`。
  - `async listOpenRooms(db, guildId)` → 陣列，依 `created_at`。
  - `async closeRoom(db, code, now)`：設 `ended_at`。
- Produces: `tests/worker/helpers.js` 的 `applySchema(db)`：用 `import.meta.glob('../../migrations/*.sql', { query: '?raw', import: 'default', eager: true })` 依檔名順序讀出 migration，以 `;` 切成語句後 `db.batch(...)`。之後的 migration 也照這樣套用。

- [ ] Step 1：寫失敗的測試 `tests/worker/registry.test.js`（`beforeAll(() => applySchema(env.DB))`）：
  - `room codes are 10 lowercase letters or digits`：1000 個都符合 `/^[a-z0-9]{10}$/`。
  - `host secrets are 43 base64url characters`：符合 `/^[A-Za-z0-9_-]{43}$/`。
  - `hashSecret is SHA-256 hex`：`hashSecret('abc')` 等於 `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad`。
  - `one open room per channel`：同一頻道第二次 `openRoom` 得到 `{ existing: <第一次的 code> }`。
  - `two starts at once open one room`：`Promise.all` 同時兩次，一個得到 `{ code }`、另一個得到 `{ existing }`，而且兩者的 code 相同。
  - `three rooms per server`：同一伺服器三個頻道開房後，第四個得到 `{ full: 'guild' }`。
  - `thirty rooms in total`：先 insert 30 個不同伺服器的房間，下一個得到 `{ full: 'total' }`。
  - `a closed room frees the channel`：`closeRoom` 後 `findOpenRoom` 回 `null`，同一頻道可以再開。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：Commit：`git add migrations worker/registry.js tests/worker`，message `Add the D1 room registry`。

### Task 7：Room DO

Files:
- Create: `worker/games.js`、`worker/protocol.js`、`worker/roomstore.js`
- Modify: `worker/room.js`
- Create: `tests/worker/room.test.js`、`tests/js/protocol.test.js`、`tests/js/roomstore.test.js`

Interfaces:
- Consumes: Task 2 的 `createLocalRoom` 選項、`exportState`、`restore`；Task 4 的 `handleChat`、limiter、reaction queue、tally、texts；Task 5 的 `getDiscord`；Task 6 的 `hashSecret`、`newHostSecret`、`closeRoom`。
- Produces: `worker/games.js`：`GAMES`（`[{ key, title, rules, answers }]`，三個已完成的遊戲，title 取自 `games/shell/games.json`，answers 直接 import 各遊戲的 `answers.json`）、`GAME_KEYS`、`gameByKey(key)`。
- Produces: `worker/protocol.js`：
  - `HOST_ACTIONS = ['switch', 'start', 'finish', 'reveal', 'restart', 'hint', 'guess']`。
  - `parseClientMessage(text)` → `{ type: 'hello', role: 'viewer' | 'host', token? }`、`{ type: 'ping' }`、`{ type: 'resync' }`、`{ type: 'cmd', id, action, game?, item?, text? }` 或 `null`（不是 JSON、超過 `CLIENT_MESSAGE_MAX_CHARS`、未知的 type 或 action、欄位型別不對）。
  - `snapshotMessage(room, meta, now)` → `{ type: 'snapshot', seq: room.seq, room: { code, current, games: GAME_KEYS, ended: false, serverTime: now }, games: { <key>: room.snapshot(key) } }`。
- Produces: `worker/roomstore.js`：`loadRoom(kv)`、`saveRoom(kv, record)`；kv 是同步介面 `{ get(key), put(key, value), delete(key) }`（正式環境傳 `ctx.storage.kv`）。record 的 key 依序是 `meta`、`room`（`exportState()`）、`tally`、`recent`（最近 `RECENT_MESSAGE_IDS` 個訊息 ID）、`announced`（已貼過最終排行的遊戲）、`reactions`（reaction queue）、`summary`（房間結束後才有）。`meta` 為 `{ code, guildId, channelId, hostUserId, hostHash, createdAt, lastActivityAt, endedAt, endReason }`。
- Produces: `RoomDO`（`worker/room.js`）：
  - 建構時用 `ctx.blockConcurrencyWhile` 從 `loadRoom(ctx.storage.kv)` 接回狀態：`createLocalRoom({ current, now: Date.now, hostName: '主持人', revealItem })` 加入 `GAMES` 後 `restore`。`revealItem` 只改 festivals 的 `image` 為 `img/<id>.webp?room=<code>`。設定 `ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}'))`。
  - 房間事件一律以 JSON 廣播給已完成 hello 的連線；每個改變狀態的呼叫結束前 `saveRoom`。
  - RPC：
    - `open({ code, guildId, channelId, hostUserId, game, now })` → `{ hostSecret }`；房間已開著時丟錯。
    - `chatMessage({ messageId, guildId, channelId, authorId, name, content })` → `{ statuses, ignored }`；`ignored` 是 `'not-open'`、`'duplicate'`、`'rate'` 或 `null`。記 tally、排 reaction 並送出現在可送的、`completed` 而且該遊戲還沒貼過時貼 `FINAL_STANDINGS + leaderboardText(...)`、更新 `lastActivityAt`、重排 alarm。收到 `reset` 事件時把該遊戲移出 `announced`。
    - `hostCommand(cmd)` → 同 WebSocket 的指令路徑，回傳結果（給 `/game` 用）。
    - `rotateHostSecret()` → `{ hostSecret }`；已連上的主持人連線以 4003 關閉。
    - `end(reason)` → `{ summary }`，重複呼叫回同一份。summary 為 `{ games: [{ key, title, found, total, top: topPlayers(tally, key, 10) }] }`。依序：廣播 `{ type: 'ended', summary }`、所有連線以 4004 關閉、在頻道貼 `roomSummaryText(summary)`、`closeRoom(env.DB, code, now)`、`ctx.storage.deleteAll()` 後只寫回結束的 `meta` 與 `summary`。
    - `info()` → `{ code, current, viewers, open, found: { <key>: <已解鎖的計分項目數> } }`。
    - `canShowImage(gameKey, id)` → 已解鎖或已公布解答時 `true`。
    - `devDiscordLog()` → `env.DEV_MODE === '1'` 時回 `devRecorder.calls` 裡這個頻道的呼叫，否則丟錯。
  - `fetch(request)`：只處理 WebSocket upgrade。房間沒開：接受後以 4004 關閉。連線數 ≥ `MAX_VIEWERS_PER_ROOM`：接受後以 4001 關閉。其他：`ctx.acceptWebSocket(server)`，attachment `{ role: 'pending' }`，回 101。
  - `webSocketMessage(ws, text)`：
    - `pending` 狀態只接受 hello，其他以 1008 關閉。
    - hello host：`token` 的雜湊與 `hostHash` 相同（用 `crypto.subtle.timingSafeEqual` 比較）才成為 host，否則送 `{ type: 'error', message: 'bad host token' }` 並以 4003 關閉。hello viewer 成為 viewer。之後送 `snapshotMessage`。
    - resync：送新的 snapshot，同一連線 `RESYNC_MIN_MS` 內只處理一次。
    - cmd：viewer 送的以 1008 關閉；host 每秒最多 `HOST_COMMANDS_PER_SECOND` 個（超過回 `{ type: 'error', id, message: 'too many commands' }`），執行 `room.command`，回 `{ type: 'result', id, result }` 或 `{ type: 'error', id, message }`，並更新 `lastActivityAt`。
    - 解析失敗以 1008 關閉。
  - `alarm()`：`now ≥ createdAt + LIFETIME_MS` 時 `end('lifetime')`；`now ≥ lastActivityAt + IDLE_MS` 時 `end('idle')`；否則送出現在可送的 reaction（`retryAfterMs` 用 `retryLater`，`blocked` 用 `blockFor(…, REACTION_BLOCK_MS)`），alarm 排在三個時間點裡最早的那個。

- [ ] Step 1：寫失敗的純邏輯測試：
  - `protocol.test.js`：每種合法訊息解析成預期物件；非 JSON、過長、`type: 'cmd'` 但 action 不在 `HOST_ACTIONS`、`id` 不是字串，都回 `null`。
  - `roomstore.test.js`：用 Map 包成的假 kv，`saveRoom` 後 `loadRoom` 得到 `deepEqual` 的 record；空的 kv 回 `null`。
- [ ] Step 2：寫失敗的 DO 測試 `tests/worker/room.test.js`（`env.ROOM.getByName(...)` 取 stub；`applySchema(env.DB)`；每個測試用不同的頻道名稱）：
  - `open returns a host secret once`：回 43 字元的密鑰；第二次 `open` 丟錯。
  - `viewers get a snapshot of every game`：用 `stub.fetch('https://room/ws', { headers: { Upgrade: 'websocket' } })` 取得 `res.webSocket` 並 `accept()`，送 viewer hello，收到的 snapshot 的 `games` 有三個 key。
  - `host commands reach the viewers`：host hello 帶正確密鑰後送 guess，host 收到 `result`，viewer 收到 `found` 事件，`entry.who` 為 `主持人`。
  - `viewer commands close the connection`：viewer 送 cmd，連線以 1008 關閉。
  - `a wrong host token closes the connection`：以 4003 關閉。
  - `chat answers score and react once`：`chatMessage` 答對得到 `statuses: ['correct']`，`devRecorder.calls` 有一筆對該訊息 ID 的 `addReaction`（✅）；同一個 `messageId` 再送得到 `ignored: 'duplicate'`，沒有新的 reaction。
  - `a fast player is ignored after eight messages`：同一位作者 10 秒內第 9 則得到 `ignored: 'rate'`。
  - `the room survives eviction`：答對兩題後 `evictDurableObject(stub)`，`info()` 的 found 不變，再答對一題時 viewer 收到的事件 `seq` 接在之前的後面。
  - `rotating the host secret`：舊密鑰的 host 連線以 4003 關閉；新密鑰可以成為 host，舊密鑰不行。
  - `festival images unlock with the item`：換到 festivals 之前與答對之前 `canShowImage('festivals', id)` 為 `false`，答對後為 `true`。
  - `idle rooms end`：用 `runInDurableObject` 把 `lastActivityAt` 改成 31 分鐘前並存回，`runDurableObjectAlarm(stub)` 之後 `info().open === false`、D1 的 `ended_at` 有值、`devRecorder.calls` 有一筆 `postMessage` 以 `Room ended. Results:` 開頭。
  - 如果 `res.webSocket` 在外掛裡無法使用，改用 `runInDurableObject` 直接呼叫 `instance.webSocketMessage(fakeWs, text)`，`fakeWs` 提供 `send`、`close`、`serializeAttachment`、`deserializeAttachment`；在 report 寫明改用哪一種。
- [ ] Step 3：跑 `node --test` 與 `npx vitest run`，預期新測試 FAIL。
- [ ] Step 4：實作。
- [ ] Step 5：再跑，全部 PASS；pytest 全過。
- [ ] Step 6：Commit：`git add worker tests/worker/room.test.js tests/js/protocol.test.js tests/js/roomstore.test.js`，message `Add the room Durable Object`。

### Task 8：Worker 的路徑與開發用的假 Discord 輸入

Files:
- Modify: `worker/index.js`
- Create: `tools/cf_replay.mjs`
- Create: `tests/worker/routes.test.js`
- Modify: `README.md`（「公開版開發」一節補上假輸入的用法）

Interfaces:
- Produces: `worker/index.js` 的路徑（房間碼一律先比對 `/^[a-z0-9]{10}$/`）：
  - `GET /r/<code>`：房間開著時回 `env.ASSETS.fetch(new URL('/shell/', request.url))` 的內容，加 `Cache-Control: no-store`、`X-Frame-Options: SAMEORIGIN`、`Content-Security-Policy: frame-ancestors 'self'`；否則回 404，內容是一頁簡短的 HTML「找不到這個房間，可能已經結束了。」。
  - `GET /ws/<code>`：沒有 `Upgrade: websocket` 回 426；`Origin` 不等於 `new URL(request.url).origin` 回 403；房間不存在回 404；否則 `env.ROOM.getByName(roomName(...)).fetch(request)`。
  - `GET /festivals/img/<id>.webp?room=<code>`：`id` 要符合 `/^[A-Za-z0-9-]+$/`，房間開著而且 `canShowImage('festivals', id)` 為真時回 `env.ASSETS.fetch(<去掉 query 的同一路徑>)`，加 `Cache-Control: private, max-age=3600`；其他情況回 404。
  - `/dev/*`：`env.DEV_MODE !== '1'` 時回 404。開著時，下面三條以外的方法與路徑也回 404（Task 1 的 `GET /dev/rooms` 測試因此仍成立）：
    - `POST /dev/rooms`，body `{ guildId = 'dev-guild', channelId = <隨機>, game = 'universities' }`：`openRoom` 後呼叫 Room DO 的 `open`，回 `{ code, viewerUrl, hostUrl }`（`hostUrl` 是 `viewerUrl + '#host=' + hostSecret`）。
    - `POST /dev/rooms/<code>/messages`，body `{ authorId = 'dev-user', name, content, messageId = <隨機> }`：回 Room DO `chatMessage` 的結果。
    - `GET /dev/rooms/<code>/discord`：回 `devDiscordLog()`。
  - 其他路徑：`run_worker_first` 範圍內的回 404，其餘交給 `env.ASSETS.fetch(request)`。
- Produces: `tools/cf_replay.mjs`，用法 `node tools/cf_replay.mjs [--base http://127.0.0.1:8787] [--game universities] [--delay 1000] "<答案>:<名字>" ...`：建立 dev 房間並印出觀眾與主持人網址，按 Enter 後每隔 `--delay` 毫秒送一則，印出每則的 statuses；格式比照 `tools/dev_server.py --replay`。

- [ ] Step 1：寫失敗的測試 `tests/worker/routes.test.js`（需要 `DEV_MODE` 關閉的測試，直接呼叫 `worker.fetch(request, { ...env, DEV_MODE: '' }, ctx)`；`ctx` 用 `cloudflare:test` 的 `createExecutionContext()`，外掛沒有這個函式時改用自製的 `{ waitUntil(p) { pending.push(p) }, passThroughOnException() {} }`，之後 `await Promise.all(pending)`）：
  - `room pages need an open room`：開著的房間回 200、內容含 `/shell/shell.js`、header 有 `X-Frame-Options: SAMEORIGIN`；隨機的房間碼回 404 並含「找不到這個房間」。
  - `websocket upgrades check the origin`：沒有 Upgrade 回 426；Origin 是 `https://evil.example` 回 403；同源回 101 並收到 snapshot。
  - `festival images need an unlocked item`：答對前回 404，用 `/dev/rooms/<code>/messages`（主持人先換到 festivals）答對後回 200、`Content-Type: image/webp`；沒有 `room` 參數回 404。
  - `dev routes exist only in dev mode`：`DEV_MODE: ''` 時 `POST /dev/rooms` 回 404；`DEV_MODE: '1'` 時回 `{ code, viewerUrl, hostUrl }`，`hostUrl` 含 `#host=`。
  - `dev messages reach the room`：送一則答對的訊息得到 `statuses: ['correct']`，`GET /dev/rooms/<code>/discord` 有一筆 `addReaction`。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作路徑與 `tools/cf_replay.mjs`。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：手動檢查：`npx wrangler dev`；`node tools/cf_replay.mjs "台大:Alice" "清大:Bob"`（答案換成 universities 的真實別名），能建立房間並印出兩個網址，送出後印出 `correct`。這一步頁面還不能連線（Task 9），只看指令輸出。
- [ ] Step 6：Commit：`git add worker/index.js tools/cf_replay.mjs tests/worker/routes.test.js README.md`，message `Add the worker routes and a fake Discord input for development`。

### Task 9：瀏覽器端的遠端房間與 shell 的公開版模式

Files:
- Create: `games/shared/remoteroom.js`
- Create: `tests/js/remoteroom.test.js`
- Modify: `games/shell/shell.js`、`games/shell/shell.css`（房間結束的成績單樣式）
- Modify: `games/shared/gamekit.js`（開頭的頁面約定：`host` 可能是 `null`）

Interfaces:
- Consumes: Task 3 的 `applyEvent`；Task 7 的伺服器訊息與 close code。
- Produces: `createRemoteRoom({ code, token = null, origin = location.origin, WebSocketImpl = WebSocket, now = () => Date.now(), schedule = (fn, ms) => setTimeout(fn, ms) })` → 物件：
  - `role`：有 token 時是 `'host'`，收到 4003 後改成 `'viewer'`。
  - `current`、`has(key)`、`snapshot(key)`（回傳的快照 `now` 是估計的伺服器時間：`serverTime + (now() - 收到快照的時間)`）。
  - `subscribe(listener)`：事件先用 `applyEvent` 套進保存的快照，再交給 listener；回傳取消函式。
  - `onReload(listener)`：每次收到完整快照（第一次、resync、重連）後呼叫。
  - `onStatus(listener)`：`(text, kind)`，kind 為 `''`、`'on'`、`'off'`。文字：`連線中`、`已連線`（on）、`重新連線中…`（off）、`房間已結束`（off）、`人數已滿，稍後自動重試`（off）、`主持人網址已失效，改用觀眾模式`（off）。
  - `onEnded(listener)`：收到 `ended` 時呼叫，參數是 summary。
  - `command(cmd)` → Promise：送 `{ type: 'cmd', id, ...cmd }`，收到同 `id` 的 `result` 時 resolve，收到 `error` 或連線中斷時 reject；viewer 呼叫時 reject `Error('viewers cannot send commands')`。
  - `close()`。
  - 連線打開就送 hello（host 帶 token）。重連等待依序 1000、2000、4000、8000 毫秒，之後每次 10000；收到快照後歸零。4001 在 30000 毫秒後重試；4003 改用 viewer 重連；4004 與 `ended` 不再重連。事件的 `seq` 不是上一個加 1 時送 `{ type: 'resync' }`，在新快照到之前忽略事件。
- Produces: shell 的兩種模式。`location.pathname` 符合 `/^\/r\/([a-z0-9]{10})\/?$/` 時是公開版，其他維持單機模式且行為不變。公開版：
  - 主持人密鑰取自 `location.hash` 的 `#host=<密鑰>`；不把遊戲 key 寫進 hash，也不處理 `hashchange`。
  - 頁面拿到的快照與事件來自 `createRemoteRoom`；`onReload` 時對每個已載入的頁面重新 `load(snapshot, host)`。
  - `switch` 事件決定顯示哪個遊戲（主持人與觀眾都一樣）。主持人按分頁送 `{ action: 'switch', game }`，等事件回來才切換。觀眾的分頁設 `aria-disabled="true"`、`title="由主持人切換"`，點了沒有作用。
  - 給頁面的 `host`：主持人是 `{ send: (cmd) => room.command({ ...cmd, game: key }) }`，觀眾是 `null`。
  - 連線狀態用 `setStatus` 顯示在目前的遊戲上；不連 bridge。
  - 收到 `ended`：藏起遊戲 iframe，在 `#shellMessage` 顯示「房間已結束」與每個遊戲的名稱、解鎖數與前幾名的名字和分數（純文字列表，沒有人得分時寫「沒有人答對」）。

- [ ] Step 1：寫失敗的測試 `tests/js/remoteroom.test.js`（假的 WebSocket class 記下送出的訊息、可以手動觸發 open、message、close；`schedule` 記下等待時間而不真的等）：
  - `hello carries the host token`：連線打開後第一則是 `{ type: 'hello', role: 'host', token }`；沒有 token 時 role 是 `viewer`、沒有 token 欄位。
  - `a snapshot fills every game`：收到 snapshot 後 `has('universities')` 為真、`snapshot(key)` 等於訊息裡的那份（`now` 除外），`onReload` 被呼叫一次。
  - `events update the snapshot before listeners run`：收到 `found` 事件後 listener 被呼叫，`snapshot(key).found` 多一筆。
  - `a gap asks for a new snapshot`：`seq` 跳號時送出 `{ type: 'resync' }`，之後的事件不交給 listener，直到下一份快照。
  - `reconnects back off`：1006 關閉後 `schedule` 依序收到 1000、2000；收到快照後下一次斷線又從 1000 開始。
  - `a stale host link falls back to viewer`：4003 後重連的 hello 是 viewer，狀態文字是「主持人網址已失效，改用觀眾模式」，`role` 為 `viewer`。
  - `an ended room stops`：收到 `ended` 後 `onEnded` 拿到 summary，之後的 close 不再排重連。
  - `commands resolve by id`：`command({ action: 'finish' })` 在收到同 id 的 `result` 時 resolve；viewer 呼叫時 reject。
- [ ] Step 2：跑 `node --test`，預期 FAIL。
- [ ] Step 3：實作 `remoteroom.js`；改 shell。單機模式的程式路徑保持原樣，兩種模式共用分頁、iframe、狀態提示的程式。
- [ ] Step 4：再跑，全部 PASS；pytest 全過（含 `tests/test_webserver.py`、`tests/test_dev_server.py`）。
- [ ] Step 5：單機模式回歸檢查：`.venv/bin/python tools/dev_server.py --replay "<答案>:Alice"`，打開 http://127.0.0.1:18766/?ws=18765，答案照常解鎖、換分頁照常、重新整理 iframe 後進度還在。結束時用 PID 停掉 dev server。
- [ ] Step 6：Commit：`git add games/shared/remoteroom.js games/shell games/shared/gamekit.js tests/js/remoteroom.test.js`，message `Add the remote room client and the shell's public room mode`。

### Task 10：觀眾模式的遊戲頁與本機端對端檢查

Files:
- Modify: `games/universities/game.js`、`games/livehouses/game.js`、`games/festivals/game.js`（必要時連同各自的 `index.html` 與 CSS）
- Modify: `README.md`（「公開版開發」一節補上本機試玩步驟）

Interfaces:
- Consumes: `gameView.load(snapshot, host)`，`host === null` 表示觀眾。
- Produces: 三個頁面在 `host === null` 時：作答欄（`#guessForm`）、交卷、公布解答、成績單裡的「再考一次」或「再玩一次」與「看沒找到的」都不顯示；點地圖上的點只顯示該點已公開的內容，不送 `hint`；`setActive(true)` 不搶焦點。縮放、拖曳、區域切換照常（設計文件第 7 節）。`host` 不是 `null` 時行為與第一階段相同。

- [ ] Step 1：改三個頁面。
- [ ] Step 2：`node --test`、`npx vitest run`、pytest 全過。
- [ ] Step 3：本機端對端檢查（`npx wrangler dev` 加 `node tools/cf_replay.mjs ...`），逐項確認並把結果寫進 report：
  - 觀眾網址與主持人網址各開一個分頁；觀眾頁看不到任何操作按鈕，主持人頁看得到。
  - replay 的答案在兩邊同時解鎖，即時作答顯示作者名稱；主持人在主持人頁作答，本場排行顯示「主持人」。
  - 主持人換到 live house，觀眾頁跟著換；主持人交卷、公布解答、重新開始，觀眾頁同步。
  - 觀眾頁重新整理後畫面完整重建；停掉再啟動 `wrangler dev`，兩個分頁自動重連並重畫。
  - 音樂祭：答對前手環圖片的網址回 404，答對後手環出現圖片。
  - 375px 寬的觀眾頁沒有橫向捲動；開發者工具的 Network 裡找不到 `answers.json`。
  - 單機模式（`tools/dev_server.py`）照常。
- [ ] Step 4：README 補上本機試玩步驟。
- [ ] Step 5：Commit：`git add games README.md`，message `Show the game pages read-only to viewers`。

### Task 11：Interactions endpoint 與 slash command

Files:
- Create: `worker/commands.js`、`worker/interactions.js`
- Modify: `worker/index.js`（`POST /interactions`）
- Create: `tests/worker/interactions.test.js`

Interfaces:
- Consumes: Task 5 的 `verifyDiscordRequest`、`getDiscord`；Task 6 的 registry；Task 7 的 Room DO RPC。
- Produces: `worker/commands.js`：
  - `PERMISSIONS = { ADMINISTRATOR: 8n, MANAGE_CHANNELS: 16n, ADD_REACTIONS: 64n, VIEW_CHANNEL: 1024n, SEND_MESSAGES: 2048n, READ_MESSAGE_HISTORY: 65536n }`。
  - `REQUIRED_BOT_PERMISSIONS`：`VIEW_CHANNEL`、`SEND_MESSAGES`、`ADD_REACTIONS`、`READ_MESSAGE_HISTORY`，顯示名稱依序 `View Channel`、`Send Messages`、`Add Reactions`、`Read Message History`。
  - `COMMANDS`：`start`（選填的 string 選項 `game`，type 3，choices 為 `GAMES` 的 `{ name: title, value: key }`）、`end`、`game`（必填的 `game` 選項，同樣的 choices）、`host`、`rooms`、`help`。`start`、`end`、`game`、`host` 設 `default_member_permissions: '16'`。
- Produces: `handleInteraction(request, env, ctx)` → Response：
  - 簽章驗不過回 401。type 1（PING）回 `{ type: 1 }`。
  - 沒有 `guild_id`：type 4、flags 64，`Use this command in a server channel.`。
  - 主持資格：`member.permissions` 含 `MANAGE_CHANNELS` 或 `ADMINISTRATOR`，`/end`、`/game`、`/host` 另外接受房間的 `hostUserId`。不符合時回 type 4、flags 64，`You need the Manage Channels permission to host here.`。
  - `/start`：先檢查 `app_permissions`，缺的時候回 type 4、flags 64，`I am missing these permissions in this channel: <名稱以 ", " 連接>`。通過後回 type 5、flags 64，並在 `ctx.waitUntil` 裡：
    - `openRoom`。
    - `{ existing }` → editOriginal `There is already a room in this channel: <觀眾網址>`。
    - `{ full: 'guild' }` → `This server already has 3 rooms running. End one with /end first.`。
    - `{ full: 'total' }` → `The service is busy. Please try again later.`。
    - `{ code }` → Room DO `open`，`postMessage(channel, 'Quiz room open: <title>\nWatch: <觀眾網址>\nType your answers in this channel.')`，editOriginal `Host link (keep it private): <主持人網址>\nUse /host to get a new link.`。
    - 觀眾網址是 `<request 的 origin>/r/<code>`，主持人網址再加 `#host=<密鑰>`。
  - `/end`、`/game`、`/host`、`/rooms`：回 type 5、flags 64，在 `ctx.waitUntil` 裡做完後 editOriginal。頻道沒有房間時都回 `There is no room in this channel.`（`/rooms` 除外）。
    - `/end`：Room DO `end('command')`，文字 `Room ended.`。
    - `/game`：`hostCommand({ action: 'switch', game })`，文字 `Switched to <title>.`。
    - `/host`：`rotateHostSecret()`，文字 `New host link (the old one stops working): <主持人網址>`。
    - `/rooms`：每個房間一行 `<#channelId>: <title>, <viewers> watching, <觀眾網址>`，開頭 `Rooms in this server:`；沒有房間時 `No rooms are running in this server.`。
  - `/help`：type 4、flags 64，列出指令與三個遊戲的 key 和名稱。
  - 回覆一律帶 `allowed_mentions: { parse: [] }`。

- [ ] Step 1：寫失敗的測試 `tests/worker/interactions.test.js`：測試裡產生 Ed25519 金鑰，用 `worker.fetch(signedRequest, { ...env, DISCORD_PUBLIC_KEY: <hex>, DISCORD_APP_ID: 'app' }, ctx)` 呼叫，`await waitOnExecutionContext(ctx)` 後看 `devRecorder.calls`；每個測試前 `devRecorder.clear()`：
  - `bad signatures get 401`、`ping gets pong`。
  - `start needs manage channels`：`member.permissions: '0'` 得到 type 4、flags 64 與權限不足的文字。
  - `start lists the bot's missing permissions`：`app_permissions` 少了 `ADD_REACTIONS`，文字含 `Add Reactions`。
  - `start opens a room`：回 type 5、flags 64；記錄器有一筆 `postMessage`（含 `/r/`）與一筆 `editOriginal`（含 `#host=`）；D1 有一個開著的房間。
  - `a second start points to the open room`：editOriginal 含 `There is already a room in this channel:`。
  - `host rotates the secret`：之後用舊密鑰對 Room DO 送 host hello 會以 4003 關閉。
  - `end closes the room`：D1 的 `ended_at` 有值，記錄器有 `Room ended. Results:` 的 `postMessage`。
  - `rooms lists the open rooms` 與 `help names the games`（含 `universities`）。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：Commit：`git add worker tests/worker/interactions.test.js`，message `Add the Discord interactions endpoint and room commands`。

### Task 12：註冊指令與接上測試用 Discord application

Files:
- Create: `tools/register_commands.mjs`
- Create: `tests/js/register-commands.test.js`
- Modify: `README.md`（新增「接上測試用 Discord application」）

Interfaces:
- Produces: `tools/register_commands.mjs` 匯出 `parseDevVars(text)`（`KEY=VALUE` 一行一個，忽略空行與 `#` 開頭的行，值原樣保留、不去掉引號）與 `buildRegisterRequest({ appId, guildId, token, commands })` → `{ url, init }`（`PUT https://discord.com/api/v10/applications/<appId>/guilds/<guildId>/commands`，帶 `Authorization`、`User-Agent`、JSON body 為 `commands`）。直接執行時讀 `.dev.vars` 的 `DISCORD_APP_ID`、`DISCORD_TOKEN`、`DISCORD_GUILD_ID`，缺任何一個就印出缺哪個名稱並以 1 結束；成功時只印出註冊的指令名稱；失敗時印出 HTTP status，不印 token。

- [ ] Step 1：寫失敗的測試：`parseDevVars` 的幾個案例；`buildRegisterRequest` 的 url、method、header 名稱與 body 等於 `COMMANDS`。
- [ ] Step 2：跑 `node --test`，預期 FAIL；實作；再跑 PASS。
- [ ] Step 3：README 寫下擁有者要做的步驟：
  - 在 Developer Portal 建立一個和正式 bot 分開的測試 application，Bot 頁打開 Message Content Intent。
  - 把 `DISCORD_APP_ID`、`DISCORD_PUBLIC_KEY`、`DISCORD_TOKEN`、`DISCORD_GUILD_ID`（測試伺服器）貼進 `.dev.vars`。
  - 用 `https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=68672` 邀請 bot（68672 = View Channel + Send Messages + Add Reactions + Read Message History）。
  - `npx wrangler dev`，另一個視窗 `cloudflared tunnel --url http://127.0.0.1:8787`，把印出的網址加上 `/interactions` 填進 Interactions Endpoint URL（Discord 存檔時會送 PING 與錯誤簽章測試）。
  - `node tools/register_commands.mjs`。
- [ ] Step 4：和擁有者一起做 Step 3（安裝 `cloudflared` 先問擁有者），然後在測試伺服器確認：`/help` 有回覆；`/start universities` 在頻道出現觀眾網址、自己看得到主持人網址；兩個網址都能開；`/rooms` 列出房間；`/host` 換新網址後舊的主持人分頁變成觀眾；`/end` 貼出成績、觀眾頁顯示房間已結束。這一步頻道裡打答案還不會被處理（Task 14）。把結果寫進 report。
- [ ] Step 5：Commit：`git add tools/register_commands.mjs tests/js/register-commands.test.js README.md`，message `Add the command registration tool and the test application guide`。

### Task 13：Gateway 協定（純邏輯）

Files:
- Create: `worker/gatewaycore.js`
- Create: `tests/js/gatewaycore.test.js`

Interfaces:
- Produces: 常數 `GATEWAY_URL = 'wss://gateway.discord.gg/?v=10&encoding=json'`、`INTENTS = 33281`（GUILDS 1 + GUILD_MESSAGES 512 + MESSAGE_CONTENT 32768）、`NO_RECONNECT_CODES = [4004, 4010, 4011, 4012, 4013, 4014]`、`FRESH_IDENTIFY_CODES = [4007, 4009]`、`RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000, 60000]`、`ZOMBIE_CLOSE_CODE = 4900`。
- Produces: 函式（都不改動傳入的 session，回傳新的）：
  - `newSession(saved = null)` → `{ sessionId, resumeUrl, seq, heartbeatMs: null, nextBeatAt: null, awaitingAck: false, failures: 0 }`（saved 提供前三個欄位）。
  - `connectUrl(session)`：有 `resumeUrl` 時用它加 `?v=10&encoding=json`，否則 `GATEWAY_URL`。
  - `handlePayload(session, payload, { now, token, shard, shardCount, random })` → `{ session, actions }`，actions 是 `{ type: 'send', payload }`、`{ type: 'dispatch', event, d }`、`{ type: 'reconnect', resume }`、`{ type: 'save' }` 組成的陣列：
    - op 10 Hello：`heartbeatMs = d.heartbeat_interval`，`nextBeatAt = now + heartbeatMs * random()`；有 `sessionId` 時送 Resume `{ op: 6, d: { token, session_id, seq } }`，否則送 Identify `{ op: 2, d: { token, intents: INTENTS, properties: { os: 'linux', browser: 'discord-quiz-games', device: 'discord-quiz-games' }, shard: [shard, shardCount] } }`。
    - op 11：`awaitingAck = false`。
    - op 1：立刻送 `{ op: 1, d: seq }`。
    - op 0：有 `s` 時更新 `seq`；`READY` 記下 `session_id` 與 `resume_gateway_url` 並 `save`；`RESUMED` 讓 `failures = 0`；`MESSAGE_CREATE` 交給呼叫端過濾（見 `toChatMessage`），本函式只回傳 `{ type: 'dispatch', event: 'MESSAGE_CREATE', d }`。
    - op 7：`reconnect` 且 `resume: true`。
    - op 9：`d === true` 時 `reconnect`（resume）；否則清掉 session 欄位並 `reconnect`（`resume: false`）。
  - `heartbeatAction(session, now)` → `{ session, actions }`：還沒到 `nextBeatAt` 時沒有動作；到了而且 `awaitingAck` 時回 `reconnect`（resume，呼叫端以 `ZOMBIE_CLOSE_CODE` 關閉）；否則送 `{ op: 1, d: seq }`、`awaitingAck = true`、`nextBeatAt = now + heartbeatMs`。
  - `handleClose(session, code)` → `{ session, next: 'resume' | 'identify' | 'stop', delayMs }`：`NO_RECONNECT_CODES` 為 `stop`；`FRESH_IDENTIFY_CODES` 清掉 session 欄位、`identify`；其他有 `sessionId` 時 `resume`，否則 `identify`；`delayMs` 取 `RECONNECT_DELAYS_MS[min(failures, 5)]`，`failures` 加 1。
  - `shardOf(guildId, shardCount)` → `Number((BigInt(guildId) >> 22n) % BigInt(shardCount))`。
  - `toChatMessage(d, channels)`（channels 是 `Set` of `roomName`）→ `{ messageId, guildId, channelId, authorId, name, content }` 或 `null`：沒有 `guild_id`、`author.bot`、有 `webhook_id`、頻道不在 channels、`content` 是空字串時回 `null`；`name` 依序取 `member.nick`、`author.global_name`、`author.username`。

- [ ] Step 1：寫失敗的測試，每個函式的每條規則一個案例，payload 用上面的確切值；`shardOf('81384788765712384', 1) === 0`；`shardOf('81384788765712384', 2)` 等於用 BigInt 手算的結果。
- [ ] Step 2：跑 `node --test`，預期 FAIL；實作；再跑 PASS；pytest 全過。
- [ ] Step 3：Commit：`git add worker/gatewaycore.js tests/js/gatewaycore.test.js`，message `Add the Discord gateway protocol core`。

### Task 14：Gateway DO 與 Room DO 的串接

Files:
- Modify: `worker/gateway.js`、`worker/room.js`
- Create: `tests/worker/gateway.test.js`

Interfaces:
- Consumes: Task 13 的全部函式；Task 7 的 `chatMessage`。
- Produces: `GatewayDO`：
  - 儲存（`ctx.storage.kv`）：`channels`（`roomName` 陣列）、`session`（`{ sessionId, resumeUrl, seq }`）。
  - RPC：`register(guildId, channelId)`、`unregister(guildId, channelId)`、`status()` → `{ connected, channels, received, forwarded, dropped }`。
  - `openSocket(url)`：預設 `new WebSocket(url)`；測試用 `runInDurableObject` 換成假的。
  - `env.DISCORD_TOKEN` 是空字串時不連線，只記錄 channels。
  - 有 channels 而且沒連線時連線（`register` 當下就連，不等 alarm）。收到訊息就交給 `handlePayload`，依 actions 送出、存檔或重連。`MESSAGE_CREATE` 用 `toChatMessage` 過濾後呼叫 `env.ROOM.getByName(roomName(...)).chatMessage(record)`，不 await，錯誤用 `console.error` 記下。計數 received、forwarded、dropped。
  - `alarm()`：沒有 channels 時以 1000 關閉連線、不再排 alarm。有 channels 時：沒連線就連線；有連線就跑 `heartbeatAction`；把 `seq` 存回 `session`；用 `console.log` 印一行 JSON `{ "gateway": <shard>, "received", "forwarded", "dropped" }` 後計數歸零；下一次 alarm 排在 `nextBeatAt` 與 `now + GATEWAY_CHECK_MS` 較早的那個。
  - 連線關閉時用 `handleClose` 決定，`stop` 時用 `console.error` 記下 close code、不再重連；否則 alarm 排在 `now + delayMs`。
  - shard 編號：第一次 `register` 時用 `shardOf(guildId, Number(env.GATEWAY_SHARDS))` 算出並存進儲存（同一個 Gateway DO 的伺服器都屬於同一個 shard）。
- Produces: Room DO 的 `open` 在 `env.DISCORD_TOKEN` 非空時呼叫 `env.GATEWAY.getByName('gateway:' + shardOf(guildId, Number(env.GATEWAY_SHARDS))).register(guildId, channelId)`；`end` 呼叫同一個 DO 的 `unregister`。

- [ ] Step 1：寫失敗的測試 `tests/worker/gateway.test.js`（`runInDurableObject` 把 `instance.env` 換成帶 `DISCORD_TOKEN: 'test-token'` 的副本，`instance.openSocket` 換成假的 socket，假的 socket 記下送出的訊息並可以觸發 message 與 close）：
  - `register connects and identifies`：`register` 後假的 socket 被開在 `GATEWAY_URL`；觸發 Hello 後送出的第一則是 Identify，`intents === 33281`。
  - `messages in a room channel reach the room`：先用 Room DO `open` 一個房間，`register` 同一個頻道，送 `MESSAGE_CREATE`（內容是 universities 的真實答案）後，Room DO 的 `info().found.universities === 1`；其他頻道的訊息不轉送，`dropped` 加 1。
  - `the last unregister disconnects`：`unregister` 最後一個頻道後，假的 socket 以 1000 關閉，`ctx.storage.getAlarm()` 為 `null`。
  - `a restarted gateway resumes`：READY 之後 `evictDurableObject`，再 `register` 並觸發 Hello，送出的是 Resume，`session_id` 與 READY 的相同。
  - `a missed heartbeat ack reconnects`：Hello 後跑兩次 alarm 而不送 op 11，假的 socket 以 4900 關閉並開了新的連線。
- [ ] Step 2：跑 `npx vitest run`，預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：再跑，全部 PASS；`node --test`、pytest 全過。
- [ ] Step 5：和擁有者在 Task 12 的環境再試一次：`/start` 之後在頻道打答案，觀眾頁即時解鎖、訊息被加上 ✅、😭、❌；全部解鎖時頻道出現 `Everything unlocked! Final standings:`（可以用主持人頁先解到只剩一題）；`/end` 之後 bot 在 Discord 顯示離線。結果寫進 report。
- [ ] Step 6：Commit：`git add worker tests/worker/gateway.test.js`，message `Add the gateway Durable Object and connect rooms to it`。

### Task 15：測試環境部署與 Gateway 觀察

Files:
- Create: `docs/2026-12-09-public-phase2-checklist.md`
- Modify: `wrangler.jsonc`（`database_id` 換成擁有者建立的 D1 的 ID）
- Modify: `README.md`（「部署測試環境」一節）

Interfaces:
- Produces: checklist 文件，內容是擁有者依序執行的步驟與觀察紀錄表：
  - `npx wrangler login`；`npx wrangler d1 create quiz-rooms`，把 ID 寫進 `wrangler.jsonc`；`npx wrangler d1 migrations apply quiz-rooms --remote`。
  - `npx wrangler secret put DISCORD_TOKEN`、`DISCORD_PUBLIC_KEY`、`DISCORD_APP_ID`（值由擁有者貼）。不設 `DEV_MODE`。
  - `npx wrangler deploy`；把 `https://discord-quiz-games.<子網域>.workers.dev/interactions` 填進測試 application 的 Interactions Endpoint URL；`node tools/register_commands.mjs`。
  - 部署後確認：`/dev/rooms` 回 404；`/universities/answers.json` 回 404。
  - 試玩一場（Task 14 Step 5 的項目），另外確認兩個瀏覽器、手機寬度的觀眾頁。
  - Gateway 觀察（設計文件第 13 節步驟 7）：開一個房間讓 Gateway 連著至少 24 小時（房間 12 小時到期時再開一個），`npx wrangler tail --format json` 記下斷線次數、Resume 成功或失敗次數、每個 shard 每 15 秒的 received 與 dropped；紀錄表欄位：時間、事件、close code、處理結果。
  - 判斷標準：24 小時內 Resume 失敗超過 3 次，或斷線後超過 2 分鐘沒有接回，就照設計文件 4.3 考慮改走 B（Containers）。
- 部署、`wrangler login`、secret、D1 建立都要擁有者同意並由擁有者執行或在場時執行。

- [ ] Step 1：寫 checklist 文件與 README 一節。
- [ ] Step 2：問擁有者是否現在部署；同意後陪擁有者照 checklist 做到「試玩一場」，把結果填進 checklist。
- [ ] Step 3：`database_id` 更新後跑一次 `npx vitest run`、`node --test`、pytest，全部通過。
- [ ] Step 4：Commit：`git add docs/2026-12-09-public-phase2-checklist.md wrangler.jsonc README.md`，message `Add the test deployment checklist`。24 小時觀察的結果由擁有者之後補進 checklist 再 commit。

---

## 附錄：查證紀錄（2026-12-09）

以下由研究 subagent 對照官方文件整理，計畫裡的設定值與常數以此為準；標「未確認」的在對應 task 裡有替代做法。

- workerd 的 Linux 執行檔需要 glibc 2.35 以上，Ubuntu 20.04 不支援（github.com/cloudflare/workerd README、issue #3411、#4053）。wrangler 4.172.1 的 `engines.node` 是 `>=22.12.0`。
- `.dev.vars` 存在時 wrangler 不讀 `.env`；不存在時會讀 `.env`（developers.cloudflare.com/workers/development-testing/environment-variables/）。
- Static Assets：`run_worker_first` 接受 boolean 或字串陣列，`*` 萬用、`!` 排除；`not_found_handling` 有 `none`、`404-page`、`single-page-application`（/workers/wrangler/configuration/、/workers/static-assets/binding/）。
- Durable Objects：新寫法用 `exports` 標示 `{ "type": "durable-object", "storage": "sqlite" }`，舊寫法 `migrations` 加 `new_sqlite_classes`，兩者不能混用，改用 `exports` 之後不能回頭；`exports` 需要的最低 wrangler 版本未確認（/durable-objects/reference/durable-objects-migrations/）。`env.X.getByName(name)` 取得 stub。
- compatibility_date 在 2026-10-01 以後預設打開：`delete_all_deletes_alarm`（`deleteAll()` 連 alarm 一起刪）、`web_socket_auto_reply_to_close`、`websocket_close_reason_byte_limit`（close reason 超過 123 位元組會丟錯）、`durable_object_io_tasks_prevent_eviction`（/workers/configuration/compatibility-flags/）。
- WebSocket Hibernation：`ctx.acceptWebSocket(ws, tags)`、`webSocketMessage(ws, message)`、`webSocketClose(ws, code, reason, wasClean)`、`serializeAttachment`（上限 16,384 位元組）、`ctx.getWebSockets(tag)`、`ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(req, res))`（各 2048 字元以內）。`webSocketError` 的簽名未確認（/durable-objects/best-practices/websockets/）。
- SQLite 儲存：同步 `ctx.storage.kv.get/put/delete/list`；key 加 value 最多 8 MB（/durable-objects/api/storage-api/）。
- Alarm：`setAlarm`、`getAlarm`、`deleteAlarm`、`alarm(info)`；丟錯時從 2 秒開始指數退避、最多重試 6 次；`wrangler dev` 是否執行 alarm 未確認，測試用 `runDurableObjectAlarm(stub)`（/durable-objects/api/alarms/）。
- Outbound WebSocket：`new WebSocket(url)` 與 `fetch` 加 `Upgrade: websocket` 都可以；outbound 連線不會 hibernate，連著就計 duration；收到的訊息以 20:1 計 request（/workers/runtime-apis/websockets/）。
- 測試：`@cloudflare/vitest-pool-workers` 已由 `@cloudflare/vitest-plugin` 取代，支援 Vitest `^4.1.0 || ^5.0.0`；設定用 `cloudflareTest({ wrangler: { configPath } })`；`import { env, exports } from 'cloudflare:workers'`，`exports.default.fetch()` 取代 `SELF`；`cloudflare:test` 仍有 `runInDurableObject`、`runDurableObjectAlarm`、`evictDurableObject`、`listDurableObjectIds`；storage 以測試檔為單位隔離；透過 `exports.default.fetch` 做 WebSocket upgrade 未確認（/workers/testing/vitest-integration/）。
- Ed25519：Web Crypto 的演算法名稱用 `Ed25519`（`NODE-ED25519` 是舊名）（/workers/runtime-apis/web-crypto/）。
- Discord（文件已搬到 docs.discord.com/developers/，舊網址 301）：PING 回 `{ type: 1 }`；回應 type 4、5；ephemeral flag 64；3 秒內要第一個回應，token 15 分鐘有效；`member.permissions` 與 `app_permissions` 是字串的位元集合；guild 指令 `PUT /applications/{app}/guilds/{guild}/commands`；`dm_permission` 已不建議使用，改用 `contexts`（只對 global 指令有效）。權限位元：VIEW_CHANNEL 1024、SEND_MESSAGES 2048、ADD_REACTIONS 64、READ_MESSAGE_HISTORY 65536、MANAGE_CHANNELS 16、MANAGE_GUILD 32、ADMINISTRATOR 8。
- Gateway：`GET /gateway/bot` 回 `url`、`shards`、`session_start_limit`；opcodes 0、1、2、6、7、9、10、11；第一次心跳在 `heartbeat_interval * random()` 之後；不可重連的 close code 4004、4010–4014；intents GUILDS 1、GUILD_MESSAGES 512、MESSAGE_CONTENT 32768；shard 公式 `(guild_id >> 22) % num_shards`；每條連線每 60 秒最多送 120 個事件。4007、4009 要重新 Identify 是研究者的推論。
- REST：reaction 的 emoji 要 URL encode，否則錯誤 10014；全站每秒 50 個請求，interaction 端點不算；10 分鐘內 10,000 次 401、403、429 會被暫時封鎖；`allowed_mentions: { parse: [] }` 會擋掉所有提及。
