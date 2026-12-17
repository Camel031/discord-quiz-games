# 第二階段測試部署與驗收 checklist

這份文件是擁有者在場的那一次作業要用的單一清單，分兩部分：先在本機接上測試 application 檢查一輪，再部署到 Cloudflare 並觀察 Gateway。每個動作都由擁有者執行，或在擁有者同意並在場時執行。

規則：

- 所有 token、金鑰、ID 都由擁有者自己貼，貼在 `wrangler secret put` 的提示裡，或貼進 `.dev.vars`。這份文件、對話、commit 都不放這些值，也不放自己的子網域（下面用 `<子網域>` 代替）。
- `.dev.vars` 已列在 `.gitignore`，不會被 commit。
- 部署環境不設 `DEV_MODE`。
- 測試用 Discord application 與正式 bot 分開，只放測試 application 的值。

## 第一部分：本機接上測試 application 的檢查

設定步驟不在這裡重複，請照 README 的「接上測試用 Discord application」做到 `node tools/register_commands.mjs` 成功，並照「本機試玩公開房間」的方式啟動 `wrangler dev` 與 cloudflared。含第三階段 `routes` 設定的版本，`wrangler dev` 要加 `--infer-origin-from-routes=false`（README 的指令已經加上），否則觀眾與主持人網址會指向測試網域。下表在測試伺服器裡逐項操作。

`.dev.vars` 有 `DISCORD_TOKEN` 時，Worker 的 `/dev/*` 路徑會自動關閉（一律回 404，`DEV_MODE=1` 也一樣），避免 cloudflared 把帶著真 token 的開發路徑開到公開網址。所以這一部分不能用 `tools/cf_replay.mjs` 或 `POST /dev/rooms` 開房間，一律用 `/start`。

| 項目 | 預期 | 結果 | 備註 |
|---|---|---|---|
| `/help` | bot 回覆說明文字 | | |
| `/start universities` | 頻道公開貼出觀眾網址；主持人網址只有執行者看得到（ephemeral） | | |
| 兩個網址 | 觀眾網址與主持人網址都能開啟 | | |
| `/rooms` | 列出剛開的房間 | | |
| `/host` | 給一個新的主持人連結，原本的主持人分頁變成觀眾 | | |
| `/start` 之後在頻道打答案 | 觀眾頁即時解鎖；對應訊息出現 ✅、😭、❌ 的 reaction | | |
| 全部解鎖（選做） | 頻道出現 `Everything unlocked! Final standings:` | | 已由自動測試涵蓋：`tests/worker/room.test.js` 的 `final standings are posted once per completed game` 檢查這行訊息。現場要先在主持人頁打 105 到 142 個答案（各遊戲總數減一），又沒有答案清單可照著打，所以現場可以略過 |
| `/end` | 頻道貼出成績，觀眾頁顯示房間已結束 | | |
| `/end` 之後 | bot 在 Discord 顯示離線 | | |

全部通過再進第二部分。有項目失敗就先修，不部署。

## 兩部分之間：收掉本機環境

1. 在測試伺服器對每個本機房間下 `/end`。
2. 停掉 `wrangler dev` 與 cloudflared（用 PID 結束，確認沒有殘留的 `workerd`）。
3. 再進第二部分部署，並把 Interactions Endpoint URL 換成 workers.dev 的網址（第三階段起是 `https://game-beta.camel0311.dev/interactions`，見第二部分開頭）。

注意：`.dev.vars` 裡的 `DISCORD_TOKEN` 不是空字串時，本機 Worker 也會連 Gateway。本機 Worker 與部署後的 Worker 同時對同一個測試 application 運作，會開出兩條 Gateway 連線，同一個頻道的訊息被處理兩次，Gateway 觀察的數字也會失真。所以部署之後不要再啟動本機 Worker；要再試本機，先 `/end` 部署端的房間並把 Interactions Endpoint URL 換回去。

## 第二部分：部署到 Cloudflare

以下指令在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。第二部分的本機測試（`npx vitest run` 等）不需要上面的 secret。

第三階段起 `wrangler.jsonc` 設了 Custom Domain：部署後 workers.dev 網址不再提供服務，Worker 的網址是 `https://game-beta.camel0311.dev`。這一部分（含 Gateway 觀察）改在測試網域進行，下面的 `https://discord-quiz-games.<子網域>.workers.dev` 一律換成 `https://game-beta.camel0311.dev`。第一次部署前先照 [第三階段封測 checklist](2026-12-10-public-phase3-beta-checklist.md) 第 1 項檢查 DNS，兩份文件的順序也寫在那裡。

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

   輸出會印出 Worker 網址 `https://discord-quiz-games.<子網域>.workers.dev`（設了 Custom Domain 之後是 `https://game-beta.camel0311.dev`，見第二部分開頭）。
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

目的：確認 Gateway 連線累計連著 24 小時以上時，斷線與 Resume 的表現可接受。

房間會自己結束，所以不可能開一個房間就連續觀察 24 小時：

- 閒置：`worker/limits.js` 的 `IDLE_MS` 是 30 分鐘，30 分鐘內沒有頻道裡的作答，也沒有主持人指令，房間就結束。
- 到期：`LIFETIME_MS` 是 12 小時，一定會結束。
- 房間結束後最後一個頻道被取消註冊，Gateway 以 1000 關閉連線並清掉 session。這時 Gateway 不印任何 log 行（連線先被脫離才關閉），可見的標記是 Discord 頻道裡 bot 貼出的成績。下一個房間開起來是全新的 Identify。

做法二選一：

1. 讓房間保持活動：至少每 30 分鐘在頻道打一次作答，或在主持人頁下一個指令。
2. 分段觀察：房間結束就再 `/start` 一個，每一段各自記錄。

每次房間閒置結束或到期，都在紀錄表記一列「房間閒置結束」或「房間到期」，時間取自 Discord 的成績貼文，後面接一次全新 Identify，這不算斷線，也不算 Resume 失敗。24 小時的總量是各段連線時間的加總，不是從第一次開房間起算的時鐘時間。要不要為了觀察而加一個只給測試用的較長閒置上限，由擁有者決定。

準備：

- 先確認 Cloudflare 帳號的方案。設計文件 9.8 的月費估計假設是 Workers Paid 方案。如果是 Free 方案，Gateway Durable Object 連續好幾個小時留在記憶體，可能把當天的 Durable Object duration 額度用完，之後的斷線、連不回看起來會像 Gateway 不穩定，其實是額度問題。開始 24 小時觀察之前，先到 Cloudflare 官方文件查目前方案的額度。
- 另開一個終端機，把 log 存成檔案，不要只看畫面：

  ```powershell
  npx wrangler tail --format json | Tee-Object -FilePath <存檔路徑>
  ```

- 觀察期間電腦不要睡眠，tail 要一直開著。tail 中斷的那段時間沒有紀錄，重新啟動後，把中斷與恢復的時間記在紀錄表，該時段不列入統計。
- 存檔裡有伺服器、頻道與訊息的 ID，也可能有連線的 IP 位址（隱私權政策的「錯誤紀錄」一段），整理完數字就刪除，做法同第三階段封測 checklist 第 1 項。

存檔格式（讀 wrangler 的 `wrangler-dist/cli.js` 確認）：`--format json` 對每個 tail 事件印一個縮排 4 格的多行 JSON 物件，不是一個事件一行；Worker 的 `console.log` 內容放在該物件的 `logs[].message`（陣列）裡，是字串，所以檔案裡看到的是跳脫過的 `\"event\":\"close\"`，直接搜尋 `"event":"close"` 找不到。Windows PowerShell 5.1 的 `Tee-Object` 會寫成 UTF-16，下面的 snippet 可以直接讀；不要用 WSL 的 grep 讀這個檔案。

用這段 PowerShell 把檔案整理成表（`<存檔路徑>` 換成實際路徑）：

```powershell
$raw = Get-Content -Raw <存檔路徑>
$chunks = [regex]::Split($raw, '(?m)^\}\s*$') | Where-Object { $_.Trim() -ne '' }
$rows = foreach ($c in $chunks) {
  $ev = $null
  try { $ev = ($c + '}') | ConvertFrom-Json -ErrorAction Stop } catch { continue }
  foreach ($l in $ev.logs) {
    $text = [string]$l.message[0]
    $t = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$l.timestamp).LocalDateTime.ToString('yyyy-MM-dd HH:mm:ss')
    $m = $null
    try { $m = $text | ConvertFrom-Json -ErrorAction Stop } catch {}
    if ($null -ne $m -and $m.PSObject.Properties['gateway']) {
      [pscustomobject]@{ time = $t; event = $m.event; mode = $m.mode; reason = $m.reason; resume = $m.resume; closed = $m.closed; next = $m.next; received = $m.received; dropped = $m.dropped; text = $null }
    } elseif ($text.StartsWith('[gateway]')) {
      [pscustomobject]@{ time = $t; event = 'error'; mode = $null; reason = $null; resume = $null; closed = $null; next = $null; received = $null; dropped = $null; text = $text }
    }
  }
}
$rows | Where-Object { $_.event } | Format-Table -AutoSize
```

stats 行沒有 `event` 欄位，預設不列出；要看 received 與 dropped，就把最後一行的 `Where-Object { $_.event }` 刪掉，直接 `$rows | Format-Table -AutoSize`。檔案最後一個物件在 tail 還在跑時可能只寫了一半，snippet 會略過解析失敗的物件，所以最新的一筆可能還沒出現。`[gateway]` 開頭的錯誤行（例如 `[gateway] closed with 4004; not reconnecting`）會以 `event` 為 `error` 的列出現，內容在 `text` 欄；這是需要擁有者動手處理的狀態，看到就要處理。

`logs[].timestamp` 的單位（毫秒）wrangler 的原始碼沒有定義型別，上面假設是毫秒；請在工作階段一開始，拿真實檔案的前幾個事件對一次：snippet 跑得出來、時間合理再往下。對不上就改 snippet，不要硬套。

Worker 實際印出的行（見 `worker/gateway.js`），`gateway` 是 shard 編號：

- `{"gateway":0,"event":"connect","mode":"resume"|"identify"}`：開一條新的連線。
- `{"gateway":0,"event":"ready"}`：新 session 建立（Identify 成功）。
- `{"gateway":0,"event":"resumed"}`：Resume 成功。
- `{"gateway":0,"event":"reconnect","reason":"op7"|"op9"|"zombie"|"hello-timeout","resume":true|false}`：Worker 主動換連線，這種情況只印 `reconnect` 與後面的 `connect`，不印 `close`。`op9` 同時涵蓋 Invalid Session 的 d 為 true（`resume` 是 true）與 d 為 false（`resume` 是 false），要看 `resume` 欄位。`zombie` 是心跳沒收到 ack，`hello-timeout` 是一直沒收到 Hello。
- `{"gateway":0,"event":"close","closed":<close code>,"next":"resume"|"identify","delayMs":<n>}`：對方或網路關閉連線。
- `{"gateway":0,"received":N,"forwarded":N,"dropped":N}`：統計行，每次 alarm 一行，約每 15 秒；`received` 只算 MESSAGE_CREATE。沒有連線時這行照樣會印，所以它不是連線中的證據，要看 `ready` 或 `resumed` 之後有沒有新的 `close` 或 `reconnect`。
- 不可重連的 close code（4004、4010 到 4014）會印 `[gateway] closed with <code>; not reconnecting`（tail JSON 的 level 是 error）。這之後這個 shard 不再有任何統計行，也不再自動連線，要手動處理並記錄。其他錯誤以 `[gateway]` 開頭（socket error、不合法的 frame、轉送訊息失敗等）。

怎麼數（用上面整理出的表）：

- 斷線次數：`close` 行加上 `reconnect` 行（房間結束的 1000 不印這兩種行，不會被算進來）。
- Resume 嘗試次數：`connect` 且 `mode` 是 `resume` 的行數。
- 每次 Resume 嘗試的結果：該次 `connect`（`mode` 是 `resume`）之後，下一個事件若是 `resumed` 就是成功；若是 `close`，或是 `reconnect` 且 `resume` 為 false，或是接著出現 `mode` 為 `identify` 的 `connect`，就是失敗。連續兩次 `connect resume` 之間若出現 `close`，第一次算失敗，第二次再依自己的結果算，所以 `connect resume`、`close`、`connect resume`、`resumed` 是一次失敗加一次成功。
- 全新 session：`ready` 的行數。第一次與房間結束後重開的 `ready` 不算失敗。
- 殭屍連線與 Hello 逾時：`reconnect` 行的 `reason` 為 `zombie` 或 `hello-timeout` 的次數。
- 超過 2 分鐘沒接回：每個 `close` 或 `reconnect`（`resume` 為 false 或 true 皆同）的時間，到下一個 `resumed` 或 `ready` 的時間差超過 2 分鐘。

觀察紀錄表（擁有者逐列填）：

| 時間 | 事件 | close code | 處理結果 |
|---|---|---|---|
| | | | |

房間閒置結束、房間到期、tail 中斷與恢復也各列一行。另外記下每個 shard 的 received 與 dropped 大致範圍。

判斷標準：24 小時（連線時間加總）內 Resume 失敗超過 3 次，或斷線後超過 2 分鐘沒有接回，就照設計文件 4.3 考慮改走 B（Containers）。

24 小時觀察的結果由擁有者事後補進這份文件，再另外 commit。
