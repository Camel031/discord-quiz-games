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

## 兩部分之間：收掉本機環境

1. 在測試伺服器對每個本機房間下 `/end`。
2. 停掉 `wrangler dev` 與 cloudflared（用 PID 結束，確認沒有殘留的 `workerd`）。
3. 再進第二部分部署，並把 Interactions Endpoint URL 換成 workers.dev 的網址。

注意：`.dev.vars` 裡的 `DISCORD_TOKEN` 不是空字串時，本機 Worker 也會連 Gateway。本機 Worker 與部署後的 Worker 同時對同一個測試 application 運作，會開出兩條 Gateway 連線，同一個頻道的訊息被處理兩次，Gateway 觀察的數字也會失真。所以部署之後不要再啟動本機 Worker；要再試本機，先 `/end` 部署端的房間並把 Interactions Endpoint URL 換回去。

## 第二部分：部署到 Cloudflare

以下指令在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。第二部分的本機測試（`npx vitest run` 等）不需要上面的 secret。

### 1. 登入與資料庫

1. 登入 Cloudflare：

   ```powershell
   npx wrangler login
   ```

2. 建立 D1：

   ```powershell
   npx wrangler d1 create quiz-rooms
   ```

   輸出會有 `database_id`。若 wrangler 問要不要把 binding 寫進設定檔，回答 No，改由自己把 `database_id` 填進 `wrangler.jsonc` 的 `d1_databases[0].database_id`（取代全是 0 的占位值），避免重複加一筆 binding。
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

第一次部署之前 Worker 還不存在，`wrangler secret put` 可能問要不要建立這個 Worker，回答 Yes。不要設 `DEV_MODE`。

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

準備：

- 開一個房間讓 Gateway 連著至少 24 小時。房間最長 12 小時（`worker/limits.js` 的 `LIFETIME_MS`），到期時 Gateway 在沒有房間後以 1000 關閉連線並清掉 session，下一個房間會從全新的 Identify 開始。這是正常結束，在表中標「房間到期、重開」，不算斷線或 Resume 失敗。
- 另開一個終端機，把 log 存成檔案，不要只看畫面：

  ```powershell
  npx wrangler tail --format json | Tee-Object -FilePath <存檔路徑>
  ```

- 觀察期間電腦不要睡眠，tail 要一直開著。tail 中斷的那段時間沒有紀錄，重新啟動後，把中斷與恢復的時間記在下面的表裡，該時段不列入統計。

Worker 實際印出的行（見 `worker/gateway.js`），都是一行 JSON，`gateway` 是 shard 編號：

- `{"gateway":0,"event":"connect","mode":"resume"|"identify"}`：開一條新的連線，`mode` 是這次要 Resume 還是重新 Identify。
- `{"gateway":0,"event":"ready"}`：新 session 建立（Identify 成功）。
- `{"gateway":0,"event":"resumed"}`：Resume 成功。
- `{"gateway":0,"event":"reconnect","reason":"op7"|"op9"|"zombie"|"hello-timeout","resume":true|false}`：Worker 主動換連線。`op9` 同時涵蓋 Invalid Session 的 d 為 true（`resume` 是 true）與 d 為 false（`resume` 是 false），要看 `resume` 欄位。`zombie` 是心跳沒收到 ack，`hello-timeout` 是開了連線卻一直沒收到 Hello。
- `{"gateway":0,"event":"close","closed":<close code>,"next":"resume"|"identify","delayMs":<n>}`：連線被關閉，`next` 是之後的做法。
- `{"gateway":0,"received":N,"forwarded":N,"dropped":N}`：統計行，每次 alarm 一行，最多每 15 秒一行；`received` 只算 MESSAGE_CREATE。沒有連線時這行照樣會印，所以它不能當作連線中的證據，要看 `ready` 或 `resumed` 之後有沒有新的 `close`。
- 不可重連的 close code（4004、4010 到 4014）會印 `[gateway] closed with <code>; not reconnecting`，之後這個 shard 不再自動連線，要手動處理並記錄。其他錯誤以 `[gateway]` 開頭（socket error、不合法的 frame、轉送訊息失敗等）。

怎麼數（對存檔的 log 用 `Select-String` 之類的方式篩出各種 event）：

- 斷線次數：`"event":"close"` 的行數（房間到期的 1000 不算）。
- Resume 嘗試次數：`"event":"connect"` 且 `"mode":"resume"` 的行數。
- Resume 成功：該次 connect 之後出現 `"event":"resumed"`。
- Resume 失敗：該次 connect 之後出現 `reconnect` 且 `"resume":false`，或接著又出現 `"mode":"identify"` 的 connect，之後以 `ready` 收場。
- 全新 session：`"event":"ready"` 的行數（開機或房間到期重開的第一個 ready 不算失敗）。
- 殭屍連線與 Hello 逾時：`reconnect` 行的 `reason` 為 `zombie` 或 `hello-timeout` 的次數。
- 超過 2 分鐘沒接回：每次 `close` 或 `reconnect` 行，到下一個 `resumed` 或 `ready` 行的時間差超過 2 分鐘。

觀察紀錄表（擁有者逐列填）：

| 時間 | 事件 | close code | 處理結果 |
|---|---|---|---|
| | | | |

另外記下每個 shard 的 received 與 dropped 大致範圍。tail 中斷、房間到期重開也各列一行。

判斷標準：24 小時內 Resume 失敗超過 3 次，或斷線後超過 2 分鐘沒有接回，就照設計文件 4.3 考慮改走 B（Containers）。

24 小時觀察的結果由擁有者事後補進這份文件，再另外 commit。
