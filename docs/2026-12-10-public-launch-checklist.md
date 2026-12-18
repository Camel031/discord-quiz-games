# 開放邀請 checklist（正式環境）

這份文件是第三階段 b 把公開版放上正式網域 `https://game.camel0311.dev` 的單一清單。先在測試環境部署 3b 並試過新功能（第 1 項），再建立正式 application 與正式 Worker（第 2 到 10 項）。全部由擁有者操作，或在擁有者同意並在場時操作。結果填在各項的表格；做完之後把結果補進這份文件再 commit。

規則（沿用封測 checklist [2026-12-10-public-phase3-beta-checklist.md](2026-12-10-public-phase3-beta-checklist.md)）：

- token 與金鑰都由擁有者自己貼：secret 貼在 `wrangler secret put` 的提示裡，Discord 的值貼進 `.dev.vars.production`（不進版控，`.gitignore` 的 `.dev.vars*` 已經涵蓋）。這份文件、對話、commit 都不放這些值，也不放擁有者的 email 與 workers.dev 的子網域。
- `ACCESS_TEAM_DOMAIN` 與 `ACCESS_AUD` 不是 secret，第 6 項填進 `wrangler.jsonc` 的 `env.production.vars` 之後，連同這份文件的結果一起 commit。
- 會改動帳號資源的 `cf` 指令，一律先加 `--dry-run` 看輸出，確認後再拿掉 `--dry-run` 執行。參數以 `cf <指令> --help` 為準。
- 指令都在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。Windows PowerShell 5.1 的 `curl` 是別名，所以一律寫 `curl.exe`。
- 部署環境不設 `DEV_MODE`。
- 任何一步失敗（指令出錯，或輸出和預期不同）就停下來，不往下做：把輸出記在那一項的結果欄（先拿掉 token、email 與 workers.dev 的子網域），問題解決後再從失敗的那一步重做。

## 前提與先決定的事

| 項目 | 結果 |
|---|---|
| 封測已通過（擁有者決定 Q9：3b 做完才上線）：封測 checklist 第 10 項 | |
| Workers 方案：Free 或 Paid（封測 checklist 最後一節「3b 正式環境之前」記下的決定） | |
| 封測第 7 項（Gateway 轉送超過 1,000 則）的結果：通過、未驗證，或有轉送失敗 | |
| 隱私權政策與服務條款（三個 `/about/` 頁）核定，並拿掉「草稿，尚未生效」 | |
| 是否上線前加英文版（擁有者決定 Q1：上線前決定） | |

說明：

- 方案的決定要在第 8 項（花費上限）之前記下。封測第 7 項仍是未驗證，或有轉送失敗時，Free 對正式環境的風險較高，見封測 checklist 最後一節。
- 政策文字（Ruling P-B7）：擁有者把 3a 的政策文字（3a 計畫 Task 10 的 Step 7 與 8）和這次新增的段落（隱私權政策的 `#lobby`、`#leaderboard`，服務條款 `#rules` 的分身帳號規則）當成一次審閱，審的是三個 `/about/` 頁（隱私權政策、服務條款、資料來源）。核定後照擁有者確認的文字修改，拿掉三頁最上方的「草稿，尚未生效」與兩頁的「待擁有者填寫」生效日期，再 commit（3b 計畫 Task 5 Step 5）。這一步在第 1 項之前或之後都可以，但一定在第 7 項（Discord 的政策網址）之前完成。
- 要加英文版時，上線前另外起草英文頁（段落 id 與中文頁相同，擁有者確認後才公開），第 10 項順延到英文頁完成。

## 部署順序與指令重新註冊

兩件事在測試環境（第 1 項）與正式環境（第 4 項）都一樣：

1. 先套用 D1 migration（0005 與 0006），再部署。先部署的話：
   - 少了 0005：`getGuildSettings`（`worker/guilds.js:5-9`）讀的 `lobby`、`leaderboard`、`guild_name` 欄位不存在，查詢出錯，所以開房間（`/start`）、主持人指令與 `/settings` 都會失敗；`/profile` 與兩個公開頁用到的資料表也還沒建。
   - 少了 0006：`global_totals` 不存在，每一個含總榜分數的 batch 都會失敗。總榜的 totals upsert 和伺服器分數在同一個 batch（一個 transaction），所以那一批的伺服器分數也寫不進去，等下一次重試。不含總榜分數的 batch 照常寫入。
2. `/rank` 多了一個選項，`/settings` 與 `/profile` 多了子指令，所以指令要重新註冊：測試環境註冊一次（第 1 項），正式環境用 `--global` 註冊（第 7 項）。

## 每日寫入量估計

用在第 8 項檢查 Free 的每日上限（Durable Objects 與 D1 的上限以 developers.cloudflare.com/workers/platform/pricing/、/durable-objects/platform/pricing/ 與 /d1/platform/pricing/ 為準，數字在擁有者決定方案時再查一次）。Free 每天可以有 100,000 個 Worker request，DO SQLite 與 D1 各寫 100,000 列（封測 checklist 第 0 項）。

下面的列數照程式算（行號是寫這一節時的版本）。一次 `put()` 算一列，每次 `setAlarm()` 算一列（封測 checklist 第 0 項的查證）。索引的寫入算幾列是估計；alarm 執行本身有沒有另外算寫入列，這裡沒有算進去。標「估計」的數字，封測時要和儀表板的寫入列數比對。

- 每一則不重複的聊天訊息：約 9 列 DO。
  - `chatMessage` 存全部 7 個部分（`OPEN_PARTS`，`worker/room.js:60`；存在 `room.js:658`），沒有檢查有沒有變動。第一次答對的玩家再加 `global` 1 列。
  - reaction 送出之前先存一次 `reactions`（`room.js:440`）。
  - 最後排下一次 alarm（`room.js:665` 的 `#scheduleAlarm`，`room.js:337` 的 `setAlarm`）。
  - 超過頻率限制的訊息只存 `recent` 1 列（`room.js:642`）；重複的訊息不寫入。
- 分數的 batch：房間有新分數時，最多每 10 秒寫一批（`SCORE_FLUSH_MS`，`worker/limits.js:23`）。
  - DO：3 到 4 列。取出 batch 時存 `scores`（`room.js:401`），有總榜分數時連 `global` 一起存（`room.js:418`，2 列）；寫完再存一次 `scores`（`room.js:378`）；alarm 最後的 `setAlarm`（`room.js:920`）1 列。
  - D1：整批是一個 transaction（`applyScoreBatch`，`worker/scores.js:55-86`）。
    - `score_flushes` 的標記 1 列，加上 `score_flushes_applied` 索引，估計 2 列（`scores.js:72-76`）。7 天後每日清理刪掉它（`purgeScoreFlushes`，`scores.js:169`），估計再 2 列。
    - 伺服器分數：這一批有新分數的每位玩家、每個遊戲 1 列（`scores` 的 upsert，`scores.js:59`）。玩家第一次在這個伺服器的這個遊戲得分時，`scores_user` 索引再多 1 列（估計）。
    - 總榜分數：一筆是一批裡、一位有新分數的公開玩家、一個遊戲（房間已有 3 位答對的玩家，伺服器打開總榜，玩家執行過 `/profile public`）。每筆約 5 列：`global_scores` 的 upsert 1 列（`scores.js:69`），`global_totals` 的兩個 upsert（單一遊戲與全部遊戲，`scores.js:67`）各 1 列，這兩個 upsert 改了分數，`global_totals_board` 索引也跟著改，估計各再 1 列。
- 大廳的寫入（列在大廳的房間）：每次 1 列 D1 加 1 列 DO（Ruling P-B28）。
  - D1：`lobby_rooms` 的 upsert（`worker/lobby.js:11`）。第一次插入之後，upsert 不改有索引的欄位（`guild_id`），所以索引不再多算。
  - DO：寫完之後排下一次 alarm 的 `setAlarm`。`lobbyAt` 跟著之後本來就會存的 meta 一起存（`room.js:279`），大廳寫入本身不存其他東西。
  - 有變動的房間每 30 秒寫一次（`LOBBY_REFRESH_MS`，`limits.js:44`），一天約 2,880 列 D1 加 2,880 列 DO；沒有變動的房間每 2 分鐘寫一次（`LOBBY_HEARTBEAT_MS`，`limits.js:45`），一天約 720 列各一。同時開 `MAX_ROOMS_TOTAL` = 30 個都在變動的列出房間，一天約 86,400 列 D1 加 86,400 列 DO，還沒算聊天訊息與分數。
  - 每日清理刪掉超過 5 分鐘沒更新的列（`purgeStaleLobbyRooms`，`lobby.js:37`）。只有結束時沒拿掉自己那一列的房間會留下這種列，數量很少。
- 觀眾連線：每條 WebSocket 連上時，房間排一次 alarm（`room.js:961`），每個房間都一樣，1 列 DO。列在大廳的房間，觀眾送出 hello（`room.js:1008`）和離開（`webSocketClose`，`room.js:987-991`，經 `#viewersChanged`，`room.js:259-264`）時各再排一次，所以一位觀眾來去是 3 列 DO，也讓下一次大廳寫入提早到 30 秒後。
- Worker request：`/lobby/` 與 `/leaderboard/` 的頁面每 30 秒讀一次 `/api/lobby` 或 `/api/leaderboard`（`games/lobby/lobby.js:7`、`games/leaderboard/leaderboard.js:6`），只在分頁顯示在畫面上時讀（`games/leaderboard/board.js:22-29`）。一個顯示中的分頁每小時 120 個 request，整天開著是 2,880 個，算在每天 100,000 個 Worker request 裡。D1 的讀取有快取：大廳每個 isolate 每 15 秒最多讀一次、每次最多約 60 列（`LOBBY_CACHE_MS`，`limits.js:47`），總榜每 60 秒最多一次（`LEADERBOARD_CACHE_MS`，`limits.js:39`）。

一小時的例子（假設的用量，第 8 項要換成預期的數字）：一個列在大廳、一直有人在玩的房間，每小時 720 則聊天訊息（每 5 秒一則）、360 批分數（每批 2 位玩家有新分數，其中 1 筆總榜分數）、120 次大廳寫入、20 位觀眾來去。

| | 每小時 | Free 每天 100,000 列約可撐 |
|---|---|---|
| DO 列寫入 | 聊天 720 × 9 = 6,480，分數 360 × 4 = 1,440，大廳 120，觀眾 20 × 3 = 60，合計約 8,100 | 約 12 個這樣的房間小時 |
| D1 列寫入 | 分數 360 × (標記 2 + 伺服器分數 2 + 總榜 5) = 3,240，7 天後刪標記 360 × 2 = 720，大廳 120，合計約 4,080 | 約 24 個房間小時 |

每批多一筆總榜分數（多一位有新分數的公開玩家），D1 每小時多約 1,800 列（360 × 5）。

方案的決定（「前提」表與第 8 項）：照這個估計，先用完的是 DO 的寫入列數，其次是 D1。預期全站每天超過約 10 個這樣的房間小時（例如每晚 3 個房間各玩 4 小時），或總榜的公開玩家很多，Free 就可能在遊戲之夜途中碰到上限（相關的操作出錯，到 00:00 UTC 重新計算為止），這時選 Paid。封測時用儀表板 Durable Objects 與 D1 的寫入列數核對上面標「估計」的部分，差很多時照實際的比例重算，結果記在第 8 項的表格。

## 1. 在測試環境部署 3b 並試用（3b 計畫 Task 5 Step 6）

這一項在測試網域 `https://game-beta.camel0311.dev` 進行，用測試 application 與測試伺服器。

1. 套用 migration（先於部署）：

   ```powershell
   npx wrangler d1 migrations apply quiz-rooms --remote
   ```

   清單要有 0005 與 0006（封測期間已套用過 0001 到 0004）。確認後回答 yes。
2. 部署。wrangler.jsonc 現在有 `env.production`，不加 `--env` 時 wrangler 會印一段警告（要明確指定環境），部署的仍是最上層的測試環境，可以照常進行：

   ```powershell
   npx wrangler deploy
   ```

3. 重新註冊指令（`.dev.vars` 是測試 application 的值；測試環境已經是全域指令）：

   ```powershell
   node tools/register_commands.mjs --global
   ```

   成功時印出新的指令清單。全域指令傳到所有伺服器要一些時間，在測試伺服器打 `/settings`，等到看得到 `lobby` 與 `leaderboard` 子指令再往下。
4. 在封測伺服器依序試。每一項都在另一個帳號（沒有「管理伺服器」權限的成員）看一次，確認權限是對的：

| 項目 | 預期 | 結果 |
|---|---|---|
| `/settings lobby enabled:true` | 回覆說明之後開的房間會列在大廳 | |
| 開一個新房間，看開場貼文 | 有「This room is listed in the public lobby, so your nickname will appear on a public web page.」 | |
| `/lobby/`（測試網域） | 列出這個房間：伺服器名稱、遊戲、進度、觀眾人數、開場時間，連到 `/r/<房間碼>` | |
| `/api/lobby` 的內容 | 沒有 Discord 使用者 ID、伺服器 ID、頻道 ID | |
| `/settings lobby enabled:false` | 房間從大廳消失（已打開的頁面最多再顯示 45 秒左右） | |
| 打開大廳之前就開著的房間 | 不在大廳 | |
| `/settings leaderboard enabled:true` | 回覆說明分數會計入總榜 | |
| 三位玩家在同一個房間答對，其中一位先 `/profile public` | 只有執行過 `/profile public` 的玩家出現在 `/leaderboard/` 與 `/rank global`，名稱是他的 Discord 顯示名稱 | |
| 同一個房間，只有兩位玩家答對 | 這個房間的分數不計入總榜 | |
| `/profile private` | 快取過期後（最多約 90 秒：伺服器快取 60 秒，加上頁面每 30 秒更新一次），名稱不在 `/leaderboard/` 與 `/rank global`；再 `/profile public` 後分數還在 | |
| `/profile delete` | 回覆刪除完成；總榜上的分數也不見 | |
| `/leaderboard/` 與 `/lobby/` 的 loading、error、empty 與成功狀態 | 各看到一次；375px 寬沒有橫向捲動 | |
| `/api/leaderboard` 與 `/api/lobby` 的內容 | 沒有任何 Discord ID | |

## 2. 建立正式 application

1. Developer Portal 建立新的 application（不要重用測試 application）。
2. Bot 頁打開 Message Content Intent 與 Public Bot。
3. 記下 Application ID、Public Key，並產生 bot token。三個值只貼進 `.dev.vars.production`（`DISCORD_APP_ID`、`DISCORD_TOKEN`）與第 4 項的 `wrangler secret put` 提示，不貼在對話或指令列。

| 項目 | 預期 | 結果 |
|---|---|---|
| 新的 application | 已建立，不是測試 application | |
| Message Content Intent、Public Bot | 都已打開 | |
| `.dev.vars.production` | 已建立，含 `DISCORD_APP_ID` 與 `DISCORD_TOKEN`；`git status` 看不到它 | |

## 3. 確認網域

```powershell
cf dns records list --zone camel0311.dev --name game.camel0311.dev
```

預期沒有任何紀錄。已經有 CNAME 的主機名稱建不了 Custom Domain：有 CNAME 時先停下來，決定刪掉那筆紀錄還是換子網域；有其他類型的紀錄，也先記下來再決定。

| 項目 | 預期 | 結果 |
|---|---|---|
| `cf dns records list` | 沒有紀錄 | |

## 4. 建立資料庫、secret 與第一次部署

1. 建立正式資料庫，把輸出的 `database_id` 填進 `wrangler.jsonc` 的 `env.production.d1_databases`（取代全 0 的占位值）：

   ```powershell
   npx wrangler d1 create quiz-rooms-prod
   ```

2. 先套用 migration（0001 到 0006 全部），再部署，順序不能反：

   ```powershell
   npx wrangler d1 migrations apply quiz-rooms-prod --env production --remote
   ```

   wrangler 先列出要套用的 migration 再問是否繼續，清單要有 0001 到 0006。
3. 設定三個 secret，值在提示出現後自己貼：

   ```powershell
   npx wrangler secret put DISCORD_TOKEN --env production
   npx wrangler secret put DISCORD_PUBLIC_KEY --env production
   npx wrangler secret put DISCORD_APP_ID --env production
   ```

   這時正式 Worker 還沒部署過，第一個 `secret put` 會說找不到 `discord-quiz-games-production`，問要不要建立一個新的 Worker 並加上這個 secret，回答 yes。之後的兩個 secret 不會再問。

4. 先 `--dry-run`，再正式部署。第一次部署會建立 Custom Domain、它的 DNS 紀錄與憑證：

   ```powershell
   npx wrangler deploy --env production --dry-run
   npx wrangler deploy --env production
   ```

| 項目 | 預期 | 結果 |
|---|---|---|
| `database_id` 已填進 `env.production.d1_databases` | 不是全 0 | |
| `migrations apply` | 0001 到 0006 全部成功，之後才部署 | |
| 三個 secret | 都設在 production 環境 | |
| `npx wrangler deploy --env production` | 部署成功，Worker 名稱是 `discord-quiz-games-production` | |
| 部署後的 `cf dns records list`（同第 3 項的指令） | 有新的紀錄 | |

## 5. 確認兩個 Worker 的網域

在儀表板 Workers & Pages：

- `discord-quiz-games-production` 的網域只有 `game.camel0311.dev`。
- `discord-quiz-games`（測試環境）的網域仍是 `game-beta.camel0311.dev`。

這一項確認 `env.production.routes` 有生效。`routes` 會從最上層繼承，沒寫的話正式 Worker 會去搶測試網域。兩個 Worker 的網域有任何一個不對，就停下來，不往下做。

| 項目 | 預期 | 結果 |
|---|---|---|
| `discord-quiz-games-production` 的網域 | 只有 `game.camel0311.dev` | |
| `discord-quiz-games` 的網域 | 仍是 `game-beta.camel0311.dev` | |
| Cron Trigger | 兩個 Worker 各有 `17 19 * * *` | |

## 6. 正式環境的 Access（管理頁）

照封測 checklist 第 2 項做，這裡只列不同的地方。命令一樣先 `--dry-run`，body 一樣寫成檔案再用 `--body "@<檔案路徑>"` 讀（Windows PowerShell 5.1 會去掉字串裡的雙引號）。team domain 與封測的相同，不用再取一次。

1. 建立應用程式 `game admin (production)`。`/admin` 與 `/admin/*` 都要列：

   ```powershell
   $appBody = "$env:TEMP\prod-access-app.json"
   Set-Content -Encoding ascii -Path $appBody -Value '{"name":"game admin (production)","type":"self_hosted","domain":"game.camel0311.dev/admin","destinations":[{"type":"public","uri":"game.camel0311.dev/admin"},{"type":"public","uri":"game.camel0311.dev/admin/*"}],"session_duration":"24h"}'
   cf zero-trust access applications create --dry-run --body "@$appBody"
   ```

   輸出與上面一致、沒有錯誤，再拿掉 `--dry-run` 執行，記下回應的 `id` 與 `aud`。
2. 只允許擁有者的 policy（email 不寫進這份文件；做完刪掉兩個暫存檔）：

   ```powershell
   $appId = '<上一步回應的 id>'
   $ownerEmail = '<擁有者登入 Access 用的 email>'
   $policyBody = "$env:TEMP\prod-access-policy.json"
   Set-Content -Encoding ascii -Path $policyBody -Value ('{"name":"owner only","decision":"allow","include":[{"email":{"email":"' + $ownerEmail + '"}}]}')
   cf zero-trust access applications policies create $appId --dry-run --body "@$policyBody"
   ```

   確認後拿掉 `--dry-run` 執行，再 `Remove-Item $appBody, $policyBody`。
3. 把 `aud` 填進 `wrangler.jsonc` 的 `env.production.vars`（`ACCESS_TEAM_DOMAIN` 與封測的值相同，`ACCESS_AUD` 是上一步的 `aud`），再部署：

   ```powershell
   npx wrangler deploy --env production
   ```

| 項目 | 預期 | 結果 |
|---|---|---|
| 應用程式的 `--dry-run` 與建立 | body 與上面一致，回應有 `id` 與 `aud` | |
| policy 的 `--dry-run` 與建立 | 沒有錯誤 | |
| `env.production.vars` 的 `ACCESS_TEAM_DOMAIN`、`ACCESS_AUD` | 已填，並 commit | |
| `npx wrangler deploy --env production` | 部署成功 | |

## 7. Discord（政策網址、指令）

前提：政策文字已核定，三個 `/about/` 頁拿掉了「草稿，尚未生效」，而且已經部署到正式環境。用瀏覽器開下面兩個網址，確認頁首沒有那一行。

1. 正式 application 的 General Information：
   - Interactions Endpoint URL：`https://game.camel0311.dev/interactions`（存檔時 Discord 會送 PING 與簽章錯誤的請求，Worker 要正確回應才存得下來）。
   - Privacy Policy URL：`https://game.camel0311.dev/about/privacy`。
   - Terms of Service URL：`https://game.camel0311.dev/about/terms`。

   網址不加 `.html`：`/about/privacy.html` 會以 307 轉到 `/about/privacy`（封測 checklist 第 5 項的寫法），這裡直接填轉址後的網址，和封測一致。
2. 註冊全域指令，值讀自 `.dev.vars.production`（工作目錄是 repo 根目錄）：

   ```powershell
   node tools/register_commands.mjs --global --vars .dev.vars.production
   ```

   成功時印出指令名稱，不印 token。全域指令傳到所有伺服器的時間 Discord 沒寫，在擁有者自己的伺服器打 `/`，等到每個指令與子指令都出現再往下。

| 項目 | 預期 | 結果 |
|---|---|---|
| 兩個政策網址 | 頁首沒有「草稿，尚未生效」 | |
| General Information 的三個網址 | 已存檔 | |
| `--global --vars .dev.vars.production` | 印出指令名稱；`/rank` 有 `global` 選項，`/settings` 有 `lobby`、`leaderboard`，`/profile` 有 `public`、`private` | |
| 在與 bot 的私訊打 `/` | 這個 bot 的指令只有 `/help` 與 `/profile` | |

## 8. 花費上限與每日寫入量

- 方案是 Workers Paid：封測第 4 項設的是整個帳號的 Workers 與 Durable Objects 上限，帳號共用，所以現在測試與正式兩個環境一起算。確認 Spend Management 的金額在兩個環境一起算之後仍合理；金額要調整時，在儀表板 Billing > Spend Management 改，USD 10 的 budget alert 也一併看。
- 方案是 Free：Spend Management 只適用於 Paid，3a 略過了這一項（Ruling T12-2），這裡記「略過（Free）」，並確認封測 checklist 最後一節「3b 正式環境之前」已經記下方案的決定。Free 的每日上限（Durable Objects 與 D1）要用上面「每日寫入量估計」算一次，預期用量接近上限時，回頭考慮 Paid。

| 項目 | 預期 | 結果 |
|---|---|---|
| 方案 | Free 或 Paid，與「前提」表一致 | |
| Spend Management | Paid：兩個環境一起算仍合理；Free：略過（Free） | |
| 每日寫入量估計 | 預期的玩家數與房間數下，DO 儲存與 D1 列寫入低於各自的每日上限 | |

## 9. 部署後確認表

先在 PowerShell 一次查各個網址的 status code。這時沒有登入 Access，也不跟隨轉址；`--path-as-is` 讓 curl 照原樣送出路徑。最後一行的 `<子網域>` 換成帳號的 workers.dev 子網域：

```powershell
$base = 'https://game.camel0311.dev'
$paths = '/dev/rooms', '/universities/answers.json', '/lobby/', '/leaderboard/', '/about/privacy', '/about/terms', '/about/credits', '/admin/', '/admin/api/rooms', '/api/lobby', '/api/leaderboard'
foreach ($p in $paths) { '{0}  {1}' -f (curl.exe -s -o NUL --path-as-is -w '%{http_code}' "$base$p"), $p }
curl.exe -s -o NUL -w '%{http_code}' 'https://discord-quiz-games-production.<子網域>.workers.dev/'
```

| 項目 | 預期 | 結果 | 備註 |
|---|---|---|---|
| `/dev/rooms` | 404 | | |
| `/universities/answers.json` | 404 | | |
| `/lobby/`、`/leaderboard/` | 200 | | |
| `/about/privacy`、`/about/terms`、`/about/credits` | 200 | | 網址不加 `.html` |
| `/api/lobby`、`/api/leaderboard` | 200，內容沒有任何 Discord ID | | |
| 沒登入時的 `/admin/` 與 `/admin/api/rooms` | 不是 200（Access 回登入頁的轉址，或直接擋下） | | |
| 在瀏覽器登入 Access 後開 `/admin/` | 管理頁打開 | | |
| workers.dev 網址 | 不是 200，也不是遊戲的頁面 | | 設了 `routes` 之後 `workers_dev` 預設是 false |
| 在擁有者自己的伺服器 `/start` 開一個房間 | 貼出觀眾網址 `https://game.camel0311.dev/r/<房間碼>` | | |
| `/rank`、`/rank global`、`/profile delete` | 都有回覆 | | 會刪掉擁有者自己在所有伺服器的分數 |
| 寄到 `contact@camel0311.dev` 的信 | 收得到 | | 封測 checklist 第 3 項 |

## 10. 邀請網址與第一週

- 邀請網址放在哪裡，由擁有者決定。網址一旦公開，任何人都能把 bot 加進自己的伺服器。
- 上線後第一週，每天看一次：

  ```powershell
  npx wrangler tail --env production
  ```

  與儀表板的用量與花費。tail 的存檔裡有伺服器、頻道與訊息的 ID，也可能有連線的 IP 位址，整理完數字就刪除（隱私權政策寫明錯誤紀錄不會保存在 Cloudflare）。
- 第一週有任何一天碰到 Free 的每日上限，或花費超出預期，回到第 8 項重新決定方案。

| 項目 | 結果 |
|---|---|
| 邀請網址的公開方式 | |
| 第一週每天的檢查（日期與看到的問題） | |
