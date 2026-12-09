# 第二階段測試部署與驗收 checklist

這份文件是擁有者在場的那一次作業要用的單一清單，分兩部分：先在本機接上測試 application 檢查一輪，再部署到 Cloudflare 並觀察 Gateway。每個動作都由擁有者執行，或在擁有者同意並在場時執行。

規則：

- 所有 token、金鑰、ID 都由擁有者自己貼，貼在 `wrangler secret put` 的提示裡，或貼進 `.dev.vars`。這份文件、對話、commit 都不放這些值，也不放自己的子網域（下面用 `<子網域>` 代替）。
- `.dev.vars` 已列在 `.gitignore`，不會被 commit。
- 部署環境不設 `DEV_MODE`。
- 測試用 Discord application 與正式 bot 分開，只放測試 application 的值。

## 第一部分：本機接上測試 application 的檢查

設定步驟不在這裡重複，請照 README 的「接上測試用 Discord application」做到 `node tools/register_commands.mjs` 成功，並照「本機試玩公開房間」的方式啟動 `wrangler dev` 與 cloudflared。下表在測試伺服器裡逐項操作。

| 項目 | 預期 | 結果 | 備註 |
|---|---|---|---|
| `/help` | bot 回覆說明文字 | | |
| `/start universities` | 頻道公開貼出觀眾網址；主持人網址只有執行者看得到（ephemeral） | | |
| 兩個網址 | 觀眾網址與主持人網址都能開啟 | | |
| `/rooms` | 列出剛開的房間 | | |
| `/host` | 給一個新的主持人連結，原本的主持人分頁變成觀眾 | | |
| `/start` 之後在頻道打答案 | 觀眾頁即時解鎖；對應訊息出現 ✅、😭、❌ 的 reaction | | |
| 全部解鎖 | 頻道出現 `Everything unlocked! Final standings:`（可先用主持人頁解鎖到只剩一個，再用頻道答案收尾） | | |
| `/end` | 頻道貼出成績，觀眾頁顯示房間已結束 | | |
| `/end` 之後 | bot 在 Discord 顯示離線 | | |

全部通過再進第二部分。有項目失敗就先修，不部署。

## 第二部分：部署到 Cloudflare

以下指令在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。

### 1. 登入與資料庫

1. 登入 Cloudflare：

   ```powershell
   npx wrangler login
   ```

2. 建立 D1：

   ```powershell
   npx wrangler d1 create quiz-rooms
   ```

   輸出會有 `database_id`。把它填進 `wrangler.jsonc` 的 `d1_databases[0].database_id`（取代全是 0 的占位值）。
3. 套用 migration 到遠端：

   ```powershell
   npx wrangler d1 migrations apply quiz-rooms --remote
   ```

4. `database_id` 改好之後，跑一次 `npx vitest run`、`node --test "tests/js/*.test.js"`、pytest，全部通過。

### 2. Secret

三個值都由擁有者在提示出現後自己貼，不要放在指令列：

```powershell
npx wrangler secret put DISCORD_TOKEN
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_APP_ID
```

不要設 `DEV_MODE`。

### 3. 部署與接上 Discord

1. 部署：

   ```powershell
   npx wrangler deploy
   ```

   輸出會印出 Worker 網址 `https://discord-quiz-games.<子網域>.workers.dev`。
2. 到 Developer Portal 的 General Information 頁，把 `https://discord-quiz-games.<子網域>.workers.dev/interactions` 填進測試 application 的 Interactions Endpoint URL 並存檔（原本指向 cloudflared 的網址換掉）。
3. 註冊指令（讀本機 `.dev.vars` 的 `DISCORD_APP_ID`、`DISCORD_TOKEN`、`DISCORD_GUILD_ID`）：

   ```powershell
   node tools/register_commands.mjs
   ```

### 4. 部署後確認

| 項目 | 預期 | 結果 |
|---|---|---|
| `https://discord-quiz-games.<子網域>.workers.dev/dev/rooms` | 404 | |
| `https://discord-quiz-games.<子網域>.workers.dev/universities/answers.json` | 404 | |

### 5. 試玩一場

在測試伺服器照第一部分的表再走一輪（這次對的是部署後的 Worker），另外確認：

| 項目 | 預期 | 結果 |
|---|---|---|
| 兩個瀏覽器同時開觀眾頁 | 兩邊同步解鎖 | |
| 手機寬度（約 375px）的觀眾頁 | 沒有橫向捲動，地圖與排行可用 | |

### 6. Gateway 觀察（設計文件第 13 節步驟 7）

目的：確認 Gateway 連線連續 24 小時以上時，斷線與 Resume 的表現可接受。

1. 開一個房間，讓 Gateway 連著至少 24 小時。房間最長 12 小時，到期時再開一個。
2. 另開一個終端機看 Worker 的 log：

   ```powershell
   npx wrangler tail --format json
   ```

3. Worker 實際印出的行（見 `worker/gateway.js`）：
   - 每次 alarm（約每 15 秒）一行 `{"gateway":<shard>,"received":N,"forwarded":N,"dropped":N}`，每個 shard 各一行，數字是上一個檢查間隔的累計。
   - 每次斷線一行 `{"gateway":<shard>,"closed":<close code>,"next":"resume"|"identify","delayMs":N}`。`next` 是 `resume` 表示手上有 session，會嘗試 Resume；`identify` 表示重新登入。
   - 遇到不可重連的 close code（4004、4010 到 4014）印 `[gateway] closed with <code>; not reconnecting`，之後這個 shard 不再自動連線。
   - 其他錯誤以 `[gateway]` 開頭（socket error、忽略不合法的 frame、轉送訊息失敗等）。
4. Resume 成功或失敗沒有專門的 log 行。判斷方式：某次 `next` 為 `resume` 的斷線之後，下一個 alarm 若恢復每 15 秒一行的 received 統計，且沒有緊接另一行 `closed`，算 Resume 成功；若接著又出現 `"next":"identify"` 的斷線（例如 Invalid Session 後重連），算 Resume 失敗。
5. 觀察紀錄表（新增列由擁有者填）：

   | 時間 | 事件 | close code | 處理結果 |
   |---|---|---|---|
   | | | | |

6. 另外記下每個 shard 的 received 與 dropped 的大致範圍（每 15 秒）。

判斷標準：24 小時內 Resume 失敗超過 3 次，或斷線後超過 2 分鐘沒有接回，就照設計文件 4.3 考慮改走 B（Containers）。

24 小時觀察的結果由擁有者事後補進這份文件，再另外 commit。
