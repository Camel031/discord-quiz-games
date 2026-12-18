# 第三階段封測 checklist

這份文件是公開版封測要用的單一清單：把公開版部署到測試網域 `https://game-beta.camel0311.dev`，設好管理頁的 Cloudflare Access，把指令改成全域，再邀請 3–5 個朋友的伺服器試玩至少兩週。第 0 到 6 項由擁有者操作，或在擁有者同意並在場時操作，結果填在各項的表格；第 7 項在 Gateway 觀察與封測期間累積；第 8 到 10 項在封測期間由擁有者自己記錄，結束後補進這份文件再 commit。

規則：

- token 與金鑰都由擁有者自己貼：secret 貼在 `wrangler secret put` 的提示裡，Discord 的值貼進 `.dev.vars`。這份文件、對話、commit 都不放這些值，也不放擁有者的 email 與 workers.dev 的子網域（下面用 `<子網域>` 代替）。
- `ACCESS_TEAM_DOMAIN` 與 `ACCESS_AUD` 不是 secret，第 2 項填進 `wrangler.jsonc` 之後，連同這份文件的結果一起 commit。
- 會改動帳號資源的 `cf` 指令，一律先加 `--dry-run` 看輸出，確認後再拿掉 `--dry-run` 執行。參數以 `cf <指令> --help` 為準（下面用到的指令都在 cf 0.15.0 用 `--help` 確認過）。
- 指令都在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。Windows PowerShell 5.1 的 `curl` 是 `Invoke-WebRequest` 的別名，所以下面一律寫 `curl.exe`。
- 部署環境不設 `DEV_MODE`。
- 任何一步失敗（指令出錯，或輸出和預期不同）就停下來，不往下做：把輸出記在那一項的結果欄（先拿掉 token、email 與 workers.dev 的子網域），問題解決後再從失敗的那一步重做。`cf ... create` 失敗之後要重試的話，先到儀表板的 Zero Trust 確認那個應用程式或 policy 是不是其實已經建立了，避免建出兩份。第 2 項寫出的 body 暫存檔，不管成功或失敗，做完那一項都要刪掉（policy 的檔案裡有 email）。

## 前提

- 第二階段 checklist（[2026-12-09-public-phase2-checklist.md](2026-12-09-public-phase2-checklist.md)）的第一部分「本機接上測試 application 的檢查」全部通過。用含這次 `routes` 設定的版本做這項檢查時，`wrangler dev` 要加 `--infer-origin-from-routes=false`（README 的指令已經加上），否則房間的觀眾與主持人網址會指向測試網域。
- 第二階段的第二部分（部署到 Cloudflare 與 Gateway 觀察）還沒做。設了 Custom Domain 之後 workers.dev 網址不再提供服務，所以第二部分改在測試網域進行，接法見第 1 項。
- 部署（第 1 項第 5 步）之前，照第二階段 checklist 的「兩部分之間：收掉本機環境」收掉本機環境：對每個本機房間下 `/end`，停掉 `wrangler dev` 與 cloudflared，確認沒有殘留的 `workerd`。本機 Worker 與部署後的 Worker 同時對同一個測試 application 運作，會開出兩條 Gateway 連線，同一個頻道的訊息會被處理兩次。
- 第 5 項要等擁有者核定隱私權政策與服務條款，三個 `/about/` 頁面拿掉「草稿，尚未生效」那一行（第三階段計畫 Task 10 Step 8），並且部署之後才做。第 8 項邀請朋友排在第 5 項之後。

## 0. 確認 Cloudflare 方案

在 Cloudflare 儀表板確認帳號的 Workers 方案是 Workers Free 還是 Workers Paid，記在下表。第二階段 checklist 第 6 節（Gateway 觀察）的「準備」也要用到這個結果。

Workers Free 每天的上限（2026-12-14 查證：developers.cloudflare.com/workers/platform/pricing/、/workers/platform/limits/、/durable-objects/platform/pricing/、/d1/platform/limits/）：

- Workers：100,000 個 request，超過時回 Error 1027。
- Durable Objects：100,000 個 request，以及 13,000 GB-s 的 duration。
- Durable Objects 的 SQLite 儲存：讀 500 萬列、寫 10 萬列（2026-12-17 查證 /durable-objects/platform/pricing/）。
- D1：讀 500 萬列、寫 10 萬列。

這些上限每天 00:00 UTC（台灣時間 08:00）重新計算。Free 方案超過上限時不會多收費，而是相關的操作出錯，一直到重新計算為止，所以遊戲之夜可能在途中停止。設計文件 9.8 估計同時 20 房時，熱門的一晚約 43 萬個 DO request；封測的規模小很多，但每晚仍要在第 9 項記下有沒有碰到上限。

最可能先用完的是 Durable Objects 的寫入列數。每一則轉送到房間的聊天訊息，房間會存 7 個 key、排一次 alarm（官方文件寫明每次 `setAlarm()` 算一列寫入），送出 reaction 時再存一次，所以每則約 9 列寫入。這個估算假設一次 `put()` 算一列，官方文件只寫了 `put()`、`delete()` 算寫入列，沒寫一次算幾列。照這個估算，每天 10 萬列大約是全站每天 11,000 則訊息，比 Durable Objects 的 100,000 個 request 早很多用完。這裡只算聊天訊息；3b 的分數 batch、大廳寫入與觀眾連線也會寫入，正式環境的完整估計見開放邀請 checklist 的「每日寫入量估計」（docs/2026-12-10-public-launch-checklist.md）。超過之後房間處理訊息會出錯：Gateway 每則記一行 `[gateway] forwarding a message to its room failed`，答案不算分，也沒有 reaction。

讀寫列數在儀表板的 Durable Objects 頁面看：選這個 Worker 的 namespace（Room、Gateway、Connections 三個），打開 Metrics 分頁（官方文件 /durable-objects/observability/metrics-and-analytics/ 寫到這裡為止，沒有寫這一頁列出哪些數字，2026-12-17 查證）。第一次看的時候記下這一頁有沒有讀寫列數；沒有的話，第 9 項改用估算：第 9 項 snippet 印出的 `forwarded` 加總乘以 9（只算聊天訊息，3b 的其他寫入見上一段）。

Free 方案下，Gateway 連著的時候一直留在記憶體，連滿 24 小時約用掉每天 13,000 GB-s 中的 10,800（128 MB × 86,400 秒），再開房間就可能超過。所以方案是 Free 時，第二階段的 24 小時 Gateway 觀察要分在兩個以上的 UTC 日進行，每個 UTC 日不超過約 12 小時（例如台灣時間 20:00 到隔天 08:00 一段，08:00 到 20:00 一段）；或者先決定改成 Paid 再觀察。

| 項目 | 結果 |
|---|---|
| Workers 方案（Free 或 Paid） | |

方案是 Free 時第 4 項略過，方案是 Paid 時照第 4 項設定花費上限。3b 正式上線前要不要改成 Paid，見文件最後的「3b 正式環境之前」。

## 1. 網域與部署

1. 確認 cf 已經登入（沒登入時執行 `cf auth login`，由擁有者在瀏覽器完成）。cf 與 wrangler 的登入是分開的，wrangler 的登入在第 3 步：

   ```powershell
   cf auth whoami
   ```

2. 確認 `game-beta.camel0311.dev` 還沒有 DNS 紀錄。已經有 CNAME 的主機名稱建不了 Custom Domain：

   ```powershell
   cf dns records list --zone camel0311.dev --name game-beta.camel0311.dev
   ```

   預期沒有任何紀錄。有 CNAME 時先停下來，決定要刪掉那筆紀錄還是換一個子網域；有其他類型的紀錄，也先記下來再決定。
3. 第二階段 checklist 第二部分的「1. 登入與資料庫」與「2. Secret」還沒做的話，先照那份做到 secret 都設好（`npx wrangler d1 create quiz-rooms` 之後要把 `database_id` 填進 `wrangler.jsonc`）。那份的 `migrations apply` 會一次套用 0001 到 0004。
4. 套用 migration：

   ```powershell
   npx wrangler d1 migrations apply quiz-rooms --remote
   ```

   wrangler 會先列出要套用的 migration，再問是否繼續（2026-12-14 在本機套用時是這樣）。第二階段已經套用過 0001 時，清單是 0002 到 0004；資料庫是新建的，清單是 0001 到 0004；上一步已經全部套用過時，這次不會套用任何檔案。確認清單再回答 yes。
5. 部署。先跑 `--dry-run` 確認設定沒有錯誤（不會上傳），再正式部署。第一次部署會建立 Custom Domain、它的 DNS 紀錄與憑證：

   ```powershell
   npx wrangler deploy --dry-run
   npx wrangler deploy
   ```

   這次部署就是第二階段第二部分「3. 部署與接上 Discord」的部署；那份文件裡的 `https://discord-quiz-games.<子網域>.workers.dev` 一律換成 `https://game-beta.camel0311.dev`。
6. 在儀表板這個 Worker 的設定裡，確認 Cron Trigger `17 19 * * *`（台灣時間每天 03:17）與 Custom Domain `game-beta.camel0311.dev` 都在。
7. 再查一次 DNS，這次應該看到 Custom Domain 建立的紀錄：

   ```powershell
   cf dns records list --zone camel0311.dev --name game-beta.camel0311.dev
   ```

8. 接著在測試網域做第二階段第二部分的 3 到 6：
   - Interactions Endpoint URL 填 `https://game-beta.camel0311.dev/interactions`。
   - 指令照舊用 `node tools/register_commands.mjs` 註冊在測試伺服器，改成全域在第 5 項。
   - 「4. 部署後確認」與「5. 試玩一場」的網址換成測試網域。
   - 「6. Gateway 觀察」照做；方案是 Free 時，照第 0 項分在不同的 UTC 日。`wrangler tail` 看的是同一個 Worker，和網域無關。Gateway 觀察可以和第 2 到 4 項同時進行，但要在第 8 項邀請朋友之前做完，並符合那份的判斷標準。存檔也用第 9 項的 snippet 整理，第 7 項要的數字在它最後一張表。

   隱私權政策寫明錯誤紀錄不會保存在 Cloudflare，營運者觀察服務狀況時可能把即時紀錄暫存在自己的電腦，整理完數字就刪除。`wrangler tail` 的存檔裡有伺服器、頻道與訊息的 ID；tail 的事件也帶著請求的 headers，可能有連線的 IP 位址（官方文件沒寫 tail 會不會遮掉）。所以整理完數字就刪除存檔。第一次拿到真實的存檔時，在檔案裡搜尋 `cf-connecting-ip`、`x-forwarded-for`、`x-real-ip`，結果記在下表。要長期保留存檔的話，先由擁有者決定是否修改隱私權政策的「錯誤紀錄」一段。

| 項目 | 預期 | 結果 |
|---|---|---|
| 部署前的 `cf dns records list` | 沒有紀錄 | |
| `npx wrangler d1 migrations apply quiz-rooms --remote` | 列出的 migration 全部成功，或沒有要套用的 | |
| `npx wrangler deploy --dry-run` 與 `npx wrangler deploy` | 沒有錯誤 | |
| 儀表板的 Cron Trigger 與 Custom Domain | 兩個都在 | |
| 部署後的 `cf dns records list` | 有新的紀錄 | |
| 第二階段第二部分的 3 到 6（在測試網域） | 照那份的預期與判斷標準 | |
| 第一份真實存檔裡的 `cf-connecting-ip`、`x-forwarded-for`、`x-real-ip` | 記下有沒有；不論有沒有，整理完數字都刪除存檔 | |

## 2. Cloudflare Access（管理頁）

管理頁 `/admin` 由 Cloudflare Access 的 self-hosted 應用程式保護，Worker 也會自己檢查每個請求的 Access token（README「管理頁」一節）。

PowerShell 要注意的地方：Windows PowerShell 5.1 把參數傳給外部程式時，會把字串裡的雙引號去掉（2026-12-14 在這台電腦的 PowerShell 5.1 實測），`--body '{"name":...}'` 傳到 cf 時已經不是合法的 JSON。所以下面先把 body 寫成檔案，再用 `--body "@<檔案路徑>"` 讓 cf 讀檔（cf 0.15.0 的 `--body` 接受 `@path/to/file.json`）。`@` 開頭的參數要加引號，否則 PowerShell 會當成別的語法。檔案用 `-Encoding ascii` 寫，避免多出 BOM。這一項的指令要在同一個 PowerShell 視窗裡執行，關掉視窗後 `$appBody` 這些變數就不見了。

1. 取得 team domain：

   ```powershell
   cf zero-trust organizations list
   ```

   回應的 `auth_domain` 是 `<team>.cloudflareaccess.com`。還沒有 Zero Trust organization 時，在儀表板的 Zero Trust 依指示建立，再執行一次。
2. 登入方式：在儀表板 Zero Trust > Settings > Authentication 打開 One-time PIN（寄一次性密碼到 email）。要用 GitHub 登入時，在同一頁新增 GitHub（要在 GitHub 建一個 OAuth App，依儀表板的說明填）。
3. 建立應用程式。`/admin` 與 `/admin/*` 都要列：Access 路徑結尾的 `*` 不包含父路徑本身，而沒有萬用字元的 `/admin` 是否涵蓋子路徑，文件沒有明寫（第三階段計畫附錄 A）。body 的欄位名稱是依 Access API 的慣例寫的，沒有逐一核對（附錄 A 標為未確認），所以一定先看 `--dry-run` 的輸出：

   ```powershell
   $appBody = "$env:TEMP\beta-access-app.json"
   Set-Content -Encoding ascii -Path $appBody -Value '{"name":"game admin (beta)","type":"self_hosted","domain":"game-beta.camel0311.dev/admin","destinations":[{"type":"public","uri":"game-beta.camel0311.dev/admin"},{"type":"public","uri":"game-beta.camel0311.dev/admin/*"}],"session_duration":"24h"}'
   cf zero-trust access applications create --dry-run --body "@$appBody"
   ```

   輸出裡的 body 和上面一致、沒有錯誤，再拿掉 `--dry-run` 執行：

   ```powershell
   cf zero-trust access applications create --body "@$appBody"
   ```

   記下回應的 `id` 與 `aud`。`aud` 也可以在 Zero Trust > Access controls > Applications 編輯這個應用程式，在 Additional settings 看到。
4. 只允許擁有者登入。把兩個 `<...>` 換成實際的值（email 不寫進這份文件）：

   ```powershell
   $appId = '<上一步回應的 id>'
   $ownerEmail = '<擁有者登入 Access 用的 email>'
   $policyBody = "$env:TEMP\beta-access-policy.json"
   Set-Content -Encoding ascii -Path $policyBody -Value ('{"name":"owner only","decision":"allow","include":[{"email":{"email":"' + $ownerEmail + '"}}]}')
   cf zero-trust access applications policies create $appId --dry-run --body "@$policyBody"
   ```

   確認後拿掉 `--dry-run` 執行，再刪掉兩個暫存檔（policy 的檔案裡有 email）：

   ```powershell
   cf zero-trust access applications policies create $appId --body "@$policyBody"
   Remove-Item $appBody, $policyBody
   ```

5. 把兩個值填進 `wrangler.jsonc` 的 `vars`（不是 secret，可以 commit）：

   ```jsonc
   "vars": { "GATEWAY_SHARDS": "1", "ACCESS_TEAM_DOMAIN": "https://<team>.cloudflareaccess.com", "ACCESS_AUD": "<aud>" },
   ```

   `ACCESS_TEAM_DOMAIN` 寫成 `https://<team>.cloudflareaccess.com`，不加任何路徑。Worker 會補上缺少的 `https://`、去掉結尾的 `/`，再從它取 Access 的公鑰，並拿它和 token 的 `iss` 比對。team 名稱寫錯時取不到公鑰，`/admin` 一律回 404，`wrangler tail` 會看到 `[admin] checking the Access token failed (ACCESS_TEAM_DOMAIN is <讀到的值>)` 與 `[admin] access denied` 加上 `certs`；token 來自別的 team 時是 `[admin] access denied` 加上 `iss` 與 `(ACCESS_TEAM_DOMAIN is <讀到的值>)`。填好之後部署：

   ```powershell
   npx wrangler deploy
   ```

| 項目 | 預期 | 結果 |
|---|---|---|
| team domain | `<team>.cloudflareaccess.com`（記 team 名稱即可） | |
| One-time PIN | 已打開 | |
| 應用程式的 `--dry-run` | body 與上面一致，沒有錯誤 | |
| 建立應用程式 | 回應有 `id` 與 `aud` | |
| policy 的 `--dry-run` 與建立 | 沒有錯誤 | |
| `wrangler.jsonc` 的兩個值與 `npx wrangler deploy` | 部署成功 | |

## 3. Email Routing（隱私權政策的聯絡信箱）

擁有者決定 Q1。已經完成：擁有者 2026-12-10 在儀表板設好 `contact@camel0311.dev` 轉寄到擁有者的信箱，狀態 Active（另外開了 Catch-all）。這一項只剩從別的信箱寄一封信到 `contact@camel0311.dev`，確認收得到。

| 項目 | 預期 | 結果 |
|---|---|---|
| 從別的信箱寄到 `contact@camel0311.dev` | 擁有者的信箱收到 | |

## 4. 花費上限

方案是 Workers Free 時略過這一項：Spend Management 只適用於 Workers Paid（每月最低 USD 5）。Free 方案不會產生費用，超過每日上限時是操作出錯（第 0 項）。之後改成 Paid 時，再回來做這一項。

方案是 Workers Paid 時，照擁有者決定 Q6 設定：USD 10 寄信、USD 30 停止，Workers 與 Durable Objects 各自設定，以帳期計算。cf 0.15 的 `cf billing` 沒有花費上限的指令（只有 addresses、profiles、rate-plans、usage），所以用儀表板：

- Billing > Spend Management，在 Workers 與 Durable Objects 兩列各按 Edit the spending limit，Monthly limit 填 30，按 Save limit。儀表板建立的上限沒有收件人，要用 cf CLI 的 `notification_email` 補上（cf 0.15 沒有這個指令，cf 1.0 需要 Node 24.22 以上，這台電腦 2026-12-14 是 Node v24.13.0，見第三階段計畫附錄 A）。補上之前，到 USD 30 時只會停止，不會寄信。
- USD 10 寄信：每個產品各一條只寄信的 policy，也要用 cf CLI 建立（同上）。在那之前，用 Manage Account > Billing > Billable Usage > Create budget alert 設 USD 10，收件人是擁有者。budget alert 算的是整個帳號的用量，不分產品。
- 這兩種上限都是整個帳號共用的。3b 的正式環境上線後，測試與正式的 Worker 一起算。

| 項目 | 預期 | 結果 |
|---|---|---|
| 方案 | Free 時整項略過，結果記「略過（Free）」 | |
| Workers 與 Durable Objects 的 Monthly limit | 各 USD 30 | |
| budget alert | USD 10，收件人是擁有者 | |

## 5. Discord（政策網址與全域指令）

前提：擁有者已經核定隱私權政策與服務條款，三個 `/about/` 頁面拿掉了「草稿，尚未生效」，而且已經 `npx wrangler deploy`。用瀏覽器開 `https://game-beta.camel0311.dev/about/privacy` 與 `https://game-beta.camel0311.dev/about/terms`，確認頁首沒有那一行。網址一律用不含 `.html` 的寫法：`/about/privacy.html` 會以 307 轉到 `/about/privacy`。

1. Developer Portal 的 General Information：
   - Interactions Endpoint URL 是 `https://game-beta.camel0311.dev/interactions`（第 1 項已經改好，這裡再確認一次）。
   - Privacy Policy URL 填 `https://game-beta.camel0311.dev/about/privacy`。
   - Terms of Service URL 填 `https://game-beta.camel0311.dev/about/terms`。
2. Installation 或 Bot 頁打開 Public Bot。打開之後朋友才能邀請；邀請網址不公開張貼。
3. 註冊全域指令。工具讀 `.dev.vars` 的 `DISCORD_APP_ID` 與 `DISCORD_TOKEN`，兩個值要是這個測試 application 的：

   ```powershell
   node tools/register_commands.mjs --global
   ```

   成功時印出 `Registered 10 global commands:` 與指令名稱。全域指令多久會出現在所有伺服器，Discord 的文件沒寫（第三階段計畫附錄 A，未確認），所以不等固定的時間：在測試伺服器打 `/`，等到每個指令都出現兩份（一份是測試伺服器自己的，一份是全域的）再往下。
4. 清掉測試伺服器自己的指令（這一步要 `.dev.vars` 的 `DISCORD_GUILD_ID`）：

   ```powershell
   node tools/register_commands.mjs --clear-guild
   ```

   成功時印出 `Guild commands cleared`，選單回到每個指令一份。

| 項目 | 預期 | 結果 |
|---|---|---|
| 三個 `/about/` 頁 | 沒有「草稿，尚未生效」 | |
| General Information 的三個網址 | 已存檔 | |
| Public Bot | 已打開 | |
| `--global` | 印出 10 個指令名稱；測試伺服器的選單每個指令出現兩份 | |
| `--clear-guild` | 印出 `Guild commands cleared`；選單每個指令一份 | |
| 在與 bot 的私訊打 `/` | 這個 bot 的指令只有 `/help` 與 `/profile` | |

## 6. 部署後確認表

先在 PowerShell 一次查各個網址的 status code。這時沒有登入 Access，也不跟隨轉址；`--path-as-is` 讓 curl 照原樣送出路徑。最後一行的 `<子網域>` 換成帳號的 workers.dev 子網域：

```powershell
$base = 'https://game-beta.camel0311.dev'
$paths = '/dev/rooms', '/universities/answers.json', '/about/privacy', '/about/terms', '/about/credits', '/admin/', '/admin/api/rooms', '/%61dmin/', '//admin/', '/Admin/', '/admin.html'
foreach ($p in $paths) { '{0}  {1}' -f (curl.exe -s -o NUL --path-as-is -w '%{http_code}' "$base$p"), $p }
curl.exe -s -o NUL -w '%{http_code}' 'https://discord-quiz-games.<子網域>.workers.dev/'
```

| 項目 | 預期 | 結果 | 備註 |
|---|---|---|---|
| `/dev/rooms` | 404 | | |
| `/universities/answers.json` | 404 | | |
| `/about/privacy`、`/about/terms`、`/about/credits` | 200 | | 網址不加 `.html` |
| workers.dev 網址 | 不是 200，也不是遊戲的頁面 | | 設了 `routes` 之後，`workers_dev` 預設是 false |
| 沒登入時的 `/admin/` 與 `/admin/api/rooms` | 不是 200（Access 回登入頁的轉址，或直接擋下） | | |
| 沒登入時的 `/%61dmin/`、`//admin/`、`/Admin/`、`/admin.html` | 404 | | 不能是 200。如果是 302 或 403，表示 Access 先攔下了，也沒有進到管理頁；記下實際的數字 |
| 在瀏覽器登入 Access 後開 `/admin/` | 管理頁打開 | | |
| 四個區塊的載入中、空的與成功 | 各看到一次 | | 載入中很短，可以在開發者工具的 Network 把速度調成 Slow 3G。房間歷史的空狀態只在還沒開過任何房間時看得到，第二階段試玩之後看不到就記「略過」 |
| 錯誤狀態 | 用量區塊顯示錯誤說明 | | 在開發者工具的 Network 擋掉 `/admin/api/usage`（Block request URL）再重新整理 |
| 強制結束與移除封鎖 | 都先跳出確認 | | 強制結束要先用 `/start` 開一個房間；封鎖可以用一個編造的 17 位數 ID，試完再移除 |
| 375px 寬 | 沒有橫向捲動 | | 開發者工具的裝置模式 |
| 測試伺服器的 `/settings host-role` | 設定與清除都成功 | | |
| `/rank` | 公開顯示排行 | | |
| `/reset` | 清空分數 | | |
| 測試伺服器的 `/profile delete` | 回覆刪除完成 | | 會刪掉擁有者自己在所有伺服器的分數 |
| 與 bot 的私訊裡的 `/help` 與 `/profile delete` | 都有回覆 | | 第 5 項做完才有 |
| 寄到 `contact@camel0311.dev` 的信 | 收得到 | | 第 3 項 |

## 7. Gateway 轉送超過 1,000 則訊息

目的：確認 Free 方案每個 invocation 的上限不會讓 Gateway 的轉送停住（Ruling F-1）。Gateway 的 WebSocket 是 Durable Object 自己開出去的，每則聊天訊息轉送給房間是一次內部呼叫。官方文件沒有寫這種 socket 的事件算在哪一個 invocation（2026-12-17 查 /workers/platform/limits/ 也沒有）。如果都算在開連線的那一次，Free 方案每個 invocation 對 Cloudflare 內部服務 1,000 個 subrequest 的上限，會讓一條連線轉送約 1,000 則之後開始失敗；CPU 時間也有同樣的疑問。Paid 方案內部服務的預設上限是 10,000。

做法：在第二階段的 Gateway 觀察與第 9 項的每晚紀錄裡累積。第 9 項的 snippet 最後印一張每條連線轉送幾則的表：從一行 `connect` 到下一行 `connect` 算一條連線，加總中間每次 alarm 統計行的 `forwarded`。tail 中斷或進入取樣模式（`tail-overload`）的時段沒有紀錄，所以表上的數字只會比實際少。

通過的條件：同一條連線累計的 `forwarded` 超過 1,000，而且那條連線期間沒有轉送失敗（snippet 的 `error` 列裡的 `[gateway] forwarding a message to its room failed`），也沒有 `outcome-exceededCpu` 或 `outcome-exception` 的列。

開始邀請朋友（第 8 項）時還沒累積到 1,000 則，就先記「未驗證」，封測期間累積到了再補記。到 3b 正式環境之前仍是未驗證，或者有轉送失敗，就在文件最後的「3b 正式環境之前」決定是否改成 Workers Paid。

| 項目 | 預期 | 結果 |
|---|---|---|
| 一條連線累計的 `forwarded` | 超過 1,000（記實際的數字與那條連線開始的時間） | |
| 那條連線期間的轉送失敗 | 沒有 | |
| 那條連線期間的 `outcome-exceededCpu`、`outcome-exception` | 沒有 | |

## 8. 邀請朋友的伺服器

- 由擁有者聯絡 3–5 個朋友的伺服器。只給邀請網址（README「接上測試用 Discord application」第 3 步的格式，`client_id` 是測試 application 的 ID），不給任何 token。
- 事先說明這是封測，期間資料可能被清除；隱私權政策與服務條款在 `https://game-beta.camel0311.dev/about/privacy` 與 `https://game-beta.camel0311.dev/about/terms`。
- 邀請網址不公開張貼。

| 伺服器（代稱，不寫 ID） | 加入日期 | 備註 |
|---|---|---|
| | | |

## 9. 觀察表（每晚一列）

每晚有活動時記一列。各欄的來源：

- 伺服器數：bot 所在的伺服器數（第 8 項的清單）。
- 房間數：管理頁「用量」的今天（台灣時間）開了幾個房間。
- 最多同時觀眾：活動期間看管理頁「開著的房間」的觀眾數，記最高的一次。
- 斷線與 Resume：`npx wrangler tail --format json` 的存檔，用下面的 snippet 整理，數法照第二階段 checklist 第 6 節。
- `reconcile`、`identify-cap`、`cleanup`、`guild-delete`：同一個 snippet 會列出這四種 event，完整的那一行放在 `text` 欄。
  - `reconcile`：Gateway 每 5 分鐘對一次帳，拿掉沒有房間的頻道時印一行，`dropped` 是拿掉幾個頻道。
  - `identify-cap`：這個 shard 當天（UTC）的 Identify 次數用完，停到下一個 UTC 日才重連。出現就要處理，通過標準要求沒有這一行。
  - `cleanup`：每次 READY 之後，清除 bot 已經不在的伺服器的資料，每次最多 4 個伺服器（3b 之前是 5 個），從清單裡隨機的位置開始取，一直清不完的伺服器就不會擋住其他伺服器。`removed` 是資料全部清掉的伺服器數，`remaining` 是留給下一次 READY 的伺服器數（這次沒輪到的，加上清除失敗或還留著房間紀錄的），`skipped` 有值表示這次沒有清，值是原因。
  - `guild-delete`：bot 被移出一個伺服器時，清除那個伺服器的資料。`erased` 是這次清掉幾筆房間紀錄（每次最多 40 筆），`remaining` 是還留著的筆數，留給之後的 READY。
- 429 與 403：snippet 的 `discord-429`、`discord-403` 次數，來自 Worker 印出的 `discord <方法> <路徑> failed with status <code>`。
- 4029：房間擋下一條連線時印 `[room] refused a connection with <code> (<原因>)`，snippet 列成 `refused-<code>`。4029 是這個網路的連線數已達上限，觀眾頁會顯示「這個網路的連線數已達上限，稍後自動重試」；4001 是房間或全站已滿，4004 是房間沒開著。用 `refused-4029` 的次數判斷每個網路同時 30 條的上限是不是太低。
- D1 錯誤：snippet 的 `error-other` 裡，內容有 `D1` 的列（例如 `[room] writing scores failed` 後面接 D1 的錯誤訊息）。
- 花費或 Free 上限：
  - Paid：Billing > Spend Management 上的金額。
  - Free：儀表板裡這個 Worker、它的 Durable Objects 與 D1 資料庫的用量（Workers 的 request、Durable Objects 的 request、duration 與 SQLite 讀寫列數、D1 的讀寫列數），有沒有接近第 0 項的每日上限；Durable Objects 的寫入列數看不到時，用第 0 項的估算（當晚 `forwarded` 的加總乘以 9，只算聊天訊息）。以及有沒有人看到 Error 1027，或 snippet 出現 `outcome-exception`、`outcome-exceededCpu` 這類列。
- 玩家回報的問題。

整理 tail 存檔的 snippet，是第二階段 checklist 第 6 節那一段加上幾種列：`reconcile`、`identify-cap`、`cleanup`、`guild-delete` 的完整內容；`refused-<code>`（房間擋下的連線）；`discord-<status>`（Discord 回錯誤）；`error-other`（其他 level 是 error 的 log）；`outcome-<結果>`（請求以例外或超過 CPU、記憶體上限結束）；`tail-overload`（tail 進入取樣模式，之後的數字會少算）。接著印一張每種列的次數表，最後是第 7 項的每條連線轉送幾則（每次 alarm 的統計行在這裡加總，不列在前兩張表）。存檔格式與時間單位的注意事項同第二階段 checklist：

```powershell
$raw = Get-Content -Raw <存檔路徑>
$chunks = [regex]::Split($raw, '(?m)^\}\s*$') | Where-Object { $_.Trim() -ne '' }
function New-TailRow($time, $kind, $m, $text) {
  [pscustomobject]@{ time = $time; event = $kind; mode = $m.mode; reason = $m.reason; resume = $m.resume; closed = $m.closed; next = $m.next; received = $m.received; forwarded = $m.forwarded; dropped = $m.dropped; text = $text }
}
function ConvertTo-TailTime($ms) {
  if ($ms) { [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$ms).LocalDateTime.ToString('yyyy-MM-dd HH:mm:ss') }
}
$rows = foreach ($c in $chunks) {
  $ev = $null
  try { $ev = ($c + '}') | ConvertFrom-Json -ErrorAction Stop } catch { continue }
  if ($ev.event.type -eq 'overload') { New-TailRow $null 'tail-overload' $null ([string]$ev.event.message) }
  if ($ev.outcome -in 'exception', 'exceededCpu', 'exceededMemory', 'unknown') {
    New-TailRow (ConvertTo-TailTime $ev.eventTimestamp) "outcome-$($ev.outcome)" $null (($ev.exceptions | ForEach-Object { "$($_.name): $($_.message)" }) -join ' | ')
  }
  foreach ($l in $ev.logs) {
    $text = [string]$l.message[0]
    $t = ConvertTo-TailTime $l.timestamp
    $m = $null
    try { $m = $text | ConvertFrom-Json -ErrorAction Stop } catch {}
    if ($null -ne $m -and $m.PSObject.Properties['gateway']) {
      if ($m.PSObject.Properties['event']) {
        $detail = if ($m.event -in 'reconcile', 'identify-cap', 'cleanup', 'guild-delete') { $text } else { $null }
        New-TailRow $t $m.event $m $detail
      } else {
        New-TailRow $t 'stats' $m $null
      }
    } elseif ($text.StartsWith('[gateway]')) {
      New-TailRow $t 'error' $null $text
    } elseif ($text -match '^\[room\] refused a connection with (\d+)') {
      New-TailRow $t "refused-$($Matches[1])" $null $text
    } elseif ($text -match '^discord \S+ \S+ failed with status (\d+)$') {
      New-TailRow $t "discord-$($Matches[1])" $null $text
    } elseif ($l.level -eq 'error') {
      New-TailRow $t 'error-other' $null (($l.message | ForEach-Object { [string]$_ }) -join ' ')
    }
  }
}
$events = $rows | Where-Object { $_.event -and $_.event -ne 'stats' }
$events | Format-Table -AutoSize
$events | Group-Object event | Sort-Object Name | Format-Table Name, Count -AutoSize
# Item 7: messages forwarded on each Gateway connection, from one connect line to the next.
$connections = [System.Collections.Generic.List[object]]::new()
foreach ($r in $rows) {
  if ($r.event -eq 'connect') { $connections.Add([pscustomobject]@{ start = $r.time; mode = $r.mode; forwarded = 0 }) }
  elseif ($r.event -eq 'stats' -and $connections.Count -gt 0) { $connections[$connections.Count - 1].forwarded += [int]$r.forwarded }
}
$connections | Format-Table -AutoSize
```

這段 snippet 在 2026-12-14 用照第二階段 checklist 描述的格式產生的假資料（UTF-8 與 UTF-16 兩種存檔）跑過，每種列都有列出。加上 `guild-delete`、`refused-<code>` 與每條連線的表之後，2026-12-17 在 Windows PowerShell 5.1 用另外做的假資料（同樣是 UTF-8 與 UTF-16 兩種存檔，每種列都有）再跑過一次。真實存檔的欄位（例如 `outcome`、`eventTimestamp`）依 wrangler 原始碼的 tail 格式寫，第一次使用時先拿真實檔案對一次。整理完當晚的數字就刪除存檔（理由見第 1 項第 8 步）。

| 日期 | 伺服器數 | 房間數 | 最多同時觀眾 | 斷線與 Resume 失敗 | reconcile、identify-cap、cleanup、guild-delete | 429、403、4029 | D1 錯誤 | 花費或 Free 上限 | 玩家回報 |
|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | |

## 10. 通過標準（擁有者決定 Q2）

全部符合才算通過，通過後才進行 3b：

| 標準 | 結果 |
|---|---|
| 3–5 個伺服器、至少兩週、至少 5 場活動 | |
| 沒有資料跨伺服器外洩（例如 `/rank`、`/rooms` 或觀眾頁出現別的伺服器的玩家或房間） | |
| Resume 失敗與重連的判斷標準同第二階段：每 24 小時連線時間內，Resume 失敗不超過 3 次，斷線後都在 2 分鐘內接回 | |
| 沒有 `identify-cap` | |
| 月費推估不超過 USD 10 | |
| 玩家回報的阻斷性問題都已修好 | |

月費推估：Paid 時看 Spend Management 的金額。Free 時沒有帳單，用第 9 項記下的用量，照設計文件 9.8 的算法換算成 Workers Paid 的月費（基本費 USD 5，加上超過內含額度的部分；價格以 developers.cloudflare.com/workers/platform/pricing/ 與 /durable-objects/platform/pricing/ 為準）。

## 3b 正式環境之前

- 擁有者決定要不要改成 Workers Paid（每月最低 USD 5）。可以參考第 7 項的結果（仍是未驗證或有轉送失敗時，Free 對正式環境的風險較高）、第 9 項有沒有碰到 Free 的每日上限、第 10 項的月費推估，以及 Spend Management 只適用於 Paid 這一點。改成 Paid 時，回到第 4 項設定花費上限。
- 3b Task 5 的 `env.production` 要寫自己的 `routes`（`game.camel0311.dev`），否則會繼承測試網域（第三階段計畫附錄 A）。

| 項目 | 結果 |
|---|---|
| 是否改成 Workers Paid | |
