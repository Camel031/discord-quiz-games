# 公開版多房間搶答：設計文件

日期：2026-12-09
狀態：擁有者已確認定稿（2026-12-09），尚未實作。方向由擁有者在本次討論中決定（第 15 節）；部署細節依 Cloudflare 與 Discord 官方文件查證（第 9、14 節標出查證日期與未確認處）。已經過一次獨立 reviewer 檢查，它提出的三個問題已由擁有者回答並寫入，指出的三處現況描述錯誤已更正。2026-12-10 擁有者回答第三階段計畫的 13 個問題（網域、資料保存、管理頁、封鎖名單、每個 IP 的連線上限、花費上限等），相關各節已更新，決定記在第 15 節。

## 名詞速查

- 單機模式：現在的玩法。bot、bridge、網頁伺服器都跑在主持人電腦上，一個瀏覽器頁面、一場遊戲。遷移過程中要一直保持可用（第 13 節）。
- 公開版：本文件設計的版本。任何人都能把 bot 邀請進自己的 Discord 伺服器開場，觀眾用網址觀看。
- 房間（room）：公開版裡的一場活動，綁定一個 Discord 頻道。房間裡可以換遊戲，每個遊戲的進度各自保留。
- 房間碼：房間網址裡的隨機字串，例如 `/r/k3x9q2m7fh`。
- 主持人：在頻道開場的人，或有主持資格的人（第 5.1 節）。主持人網址附一組密鑰，可以送指令。
- 觀眾：用觀眾網址看房間的人，只能看，不能作答。
- Room DO：每個房間一個 Cloudflare Durable Object，保存房間狀態、比對答案、把事件推給該房間的 WebSocket 連線。
- 快照（snapshot）與事件（event）：頁面連上房間時先收一份完整狀態（快照），之後只收變化（事件）。
- 公開資料、答案資料：每個遊戲的名單拆成兩份。公開資料（座標、縣市等畫地圖需要的欄位）送給瀏覽器；答案資料（名稱、別名、提示、分數）只放在伺服器端。
- 規則模組：每個遊戲一份不碰畫面的 JS（`rules.js`），負責比對答案與計分，伺服器和單機頁面共用。
- Gateway 連線：bot 收聊天訊息要用的那條常駐 WebSocket（Discord Gateway）。slash command 走 HTTP，不需要它。
- 大廳：列出「伺服器選擇公開」的房間的網頁。
- 總榜：跨伺服器的公開排行，伺服器與玩家都要選擇加入。

## 1. 目的與使用情境

現在這套搶答只在主持人電腦上跑：主持人開遊戲頁，在 Discord 直播分享畫面，大家在頻道打答案，bot 把答案送進頁面、記分、加 reaction。

擁有者想研究公開版：任何人都能把 bot 邀請進自己的伺服器，同一時間有好幾個房間在進行，每個房間有許多人用瀏覽器看同一個即時畫面。

本文件只做研究與設計，不含程式改動。目標是讓實作者不必回頭問擁有者，就能據此寫實作計畫。

## 2. 目標、非目標、反目標

目標：
- 任何伺服器都能邀請 bot。一個頻道一個房間，同一伺服器不同頻道可以同時各開一場。
- 房間玩整晚：主持人在房間裡換遊戲，各遊戲進度保留，觀眾網址整晚不變。
- 觀眾用網址觀看，畫面和主持人一致；主持人關掉分頁或重新整理，房間照常進行。
- 伺服器說了算：答案比對與房間狀態都在伺服器端，觀眾拿不到還沒解鎖的答案。
- 各伺服器自己的排行，加上選擇加入的跨伺服器總榜；伺服器可以選擇把房間列在公開大廳。
- 以 Cloudflare 部署為原則；第一版撐得住同時約 20 房、每房約 50 人，月費目標約 USD 10（不是硬上限，見 9.8）。
- 遷移過程中，單機模式在每一步之後都能照常玩。

非目標：
- 網頁作答。觀眾頁只能看，記分的答案只從 Discord 聊天來。唯一的例外是主持人頁可以打答案，和現在的「本機」（`LOCAL_PLAYER`）一樣：答對會解鎖項目，在本場排行算「主持人」，但不寫進伺服器排行，也不算進總榜。
- 網站帳號系統、Discord OAuth 登入。（服務擁有者自己用的管理頁 `/admin` 由 Cloudflare Access 處理登入，沒有註冊與帳號資料，不算網站帳號系統，見 9.2。）
- 第一版就支援上千房、單房上千人。設計上保留之後擴充的路，但不先做。（Gateway 例外：因為任何伺服器都能加入、不限大小，Gateway 一開始就以 shard 為單位設計，見 4.3。）
- cchsu.tw 的遊戲進公開版。那是別人的網站，userscript 只留在單機模式。
- 高中、世界地圖、首都三個還沒開始的遊戲。它們之後直接照本文件的新介面做，不在本文件範圍。

反目標（就算功能都有，出現這些也算失敗）：
- 一個伺服器的房間或資料影響到、或被另一個伺服器看到。
- 觀眾從網頁原始碼或網路請求拿到還沒解鎖的答案。
- 一個熱門房間或惡意伺服器拖慢、拖垮其他房間。
- 遷移途中單機模式壞掉，擁有者自己的遊戲之夜不能玩。
- 公開網頁出現沒有同意公開的玩家名稱（總榜）。

## 3. 現況與公開時的阻礙

元件（細節見 README）：
- `bot.py`：discord.py。只讀 `DISCORD_CHANNEL_ID` 指定的頻道（設 0 是所有頻道），用 `scores.parse_guess_words` 與 `join_scripts` 切出答案，透過 bridge 送進頁面，依結果記分、加 reaction，全部解鎖時貼最終排行。指令只有 `!rank`、`!reset`、`!help` 三個前綴指令。
- `bridge.py`：本機 WebSocket（`127.0.0.1:8765`，`ws://`）。同時只接一個連線，新分頁接手、舊分頁收到 close code 4000；origin 只允許 `https://cchsu.tw` 與本機網頁伺服器。
- `webserver.py`：aiohttp，綁 `127.0.0.1:8766`，提供 `games/` 底下的靜態檔。
- `games/shell/`：分頁頁面，每個遊戲一個 iframe，透過 `window.gameApi` 溝通（約定寫在 `games/shared/gamekit.js` 開頭）。Discord 的答案一律送進目前顯示的遊戲。
- `games/*/game.js`：每個遊戲自己載入完整名單、比對答案、保存進度（已解鎖、本場排行、即時作答、計時；音樂祭與 live house 另有提示）。這些都只在頁面記憶體，重新整理就歸零。
- `scores.json`：`games → 遊戲代號 → Discord 使用者 ID`，沒有伺服器這一層。

公開時的阻礙：

| 現況 | 公開時的問題 |
|---|---|
| 答案比對與進度只在主持人頁 | 多人看同一場需要共同的狀態來源；主持人關分頁或重新整理，房間就沒了 |
| 頁面載入完整名單（`schools.json` 等，含所有別名；音樂祭與 live house 還含提示） | 任何能開頁面的人都讀得到全部答案，寫個小程式幾秒內就能在 Discord 洗完整場 |
| bridge 只接一個連線、綁 `127.0.0.1`、`ws://` | 公開要多房間、多連線、`wss://` |
| bot 只看一個頻道；`bridge.game`、`bridge.progress`、`_finish_announced`、`_last_found` 是全域單一值 | 這些都要改成以房間為單位 |
| 分數不分伺服器 | 伺服器之間互相看得到、互相影響 |
| 前綴指令（`!rank`） | 公開 bot 宜用 slash command；前綴指令依賴 Message Content 權限 |
| bot token 在主持人電腦的 `.env` | 要放進部署平台的 secret |
| 答案在頁面和 bot 之間來回，5 秒逾時、遲到結果另外補記 | 頁面在背景會被瀏覽器降速；公開版不該依賴任何人的分頁 |

## 4. 方案比較

### 4.1 狀態與答案判斷放哪裡（擁有者選 A）

| | A 伺服器說了算（採用） | B 主持人頁說了算，伺服器只轉播 |
|---|---|---|
| 主持人關掉分頁 | 房間照常 | 房間停止 |
| 重新整理 | 從伺服器拿快照接著看 | 進度歸零，和「玩整晚」衝突 |
| 答案名單 | 只在伺服器；觀眾只拿到座標與已解鎖的名稱 | 主持人頁一定要有完整名單；任何人都能在自己的伺服器開場當主持人，等於公開 |
| 分數可信度 | 伺服器判斷，主持人無法造假 | 主持人改頁面就能回報假結果，灌公開排行 |
| 改動量 | 比對規則抽成共用模組，頁面改成只負責呈現 | `gameApi` 幾乎不動，另加轉播 |

採用 A 的理由：陌生人主持、房間玩整晚、觀眾只看、公開排行，這四個決定都要求伺服器是唯一的狀態來源。

排除的做法：伺服器上每個房間跑一個無頭瀏覽器執行現有的 `game.js`。每房要上百 MB，第一版的預算撐不了 20 房。

### 4.2 部署平台（擁有者的原則：盡量用 Cloudflare）

| | Cloudflare（採用） | 對照：一台小 VPS 跑現有的 Python |
|---|---|---|
| 房間狀態 | 每房一個 Durable Object，內建 SQLite 儲存與 WebSocket hibernation | 單一 process 的記憶體，自己存檔 |
| 伺服器端語言 | JS（或 TS）；比對規則直接用抽出來的 `rules.js`，和頁面共用同一份 | 沿用 Python，但比對規則要從 JS 翻成 Python，之後兩份長期同步 |
| HTTPS、WSS、CDN | 內建；靜態檔請求免費並走 CDN | 自己裝反向代理與憑證；靜態檔流量吃主機額度（音樂祭圖片就有 5 MB） |
| Discord Gateway | 要另外處理（4.3） | 現有 discord.py 直接用 |
| 月費（第一版規模） | 約 USD 6（9.8） | USD 4–8，另外要自己維運 |
| 維運 | 不用管機器；部署會重啟 DO（9.5） | 系統更新、監控、備份 |

另外考慮過 Python Workers：2026-09 已正式推出，也能用 Python 寫 Durable Object，可以直接沿用 `scores.py`。沒有採用的理由：比對規則在單機模式也要在瀏覽器裡跑（6.4），用 JS 才能兩邊共用同一份；Python Workers 的冷啟動時間與 WebSocket hibernation 支援度都沒有查到明確說明（實作者的判斷）。discord.py 不能在 Workers 上跑：它的心跳用 `threading.Thread`，Workers 上 threading 不會運作，依賴的 aiohttp 也不在可用套件裡，Workers 也沒有常駐 process。

### 4.3 Discord Gateway 連線放哪裡（擁有者選 A）

slash command 走 HTTP，放在 Worker 很自然；讀聊天答案卻需要一條常駐的 Gateway WebSocket，這是唯一不適合 Workers 的部分。

| | A Durable Object 依需連線（採用） | B Containers 跑 Python 轉送 | C 外部小主機跑轉送 |
|---|---|---|---|
| 做法 | Gateway DO 發起 outbound WebSocket（每個 shard 一個，見本節後段），只在有房間時連線 | 精簡版 discord.py 收訊息，用 HTTP 轉給 Room DO | 同 B，跑在 Oracle Always Free 或 USD 4–5 的 VPS |
| 月費 | 含在 Workers Paid 內含額度（9.8） | 每月多 USD 1.7–4.5，合計約 USD 8–10 | 0–5 |
| 優點 | 全部在 Cloudflare | 不必自己寫 Gateway 協定 | 最穩、最便宜 |
| 缺點 | 心跳、Resume、重連要用 JS 自己寫 | 貼著預算上限；官方不保證容器能連續跑多久 | 多維護一台機器，偏離 Cloudflare 原則 |

A 的做法（依 Cloudflare 官方文件，2026-12-09 讀取）：
- 官方支援由 DO 發起 outbound WebSocket。outbound 連線不會 hibernate，連著就計 duration，所以只在有房間時連線：`/start` 經由 HTTP 進來時叫醒該伺服器所屬 shard 的 Gateway DO 連線，這個 shard 裡最後一個房間結束就斷線。
- 連線期間用 alarm 每 15 秒檢查一次，心跳沒有回應就重連。這是官方範例（Bluesky firehose）的做法；alarm 保證至少執行一次，也能喚醒已被移出記憶體的 DO。
- `session_id`、`resume_gateway_url` 與 `seq` 存進 DO 的 SQLite。部署或平台維護重啟 DO 後，由 alarm 觸發 Resume 接回，斷線期間的事件由 Discord 補送；Resume 不算進每日 1,000 次 IDENTIFY 的上限。
- intents：`GUILDS`、`GUILD_MESSAGES`、`MESSAGE_CONTENT`。
- 收到 `MESSAGE_CREATE` 時只處理伺服器內、非 bot、而且頻道有房間的訊息，把訊息 ID、頻道、伺服器、作者 ID、暱稱、內容轉給該頻道的 Room DO；其他訊息直接丟掉。有房間的頻道清單由 Room DO 在開場與結束時通知該伺服器所屬 shard 的 Gateway DO。
- 沒有房間時 bot 在 Discord 上顯示離線，但 slash command 照樣能用。離線期間 bot 被踢出伺服器的事件會漏掉，所以每次連上收到 `READY` 時，比對它列出的伺服器清單和資料庫，刪除已經不在的伺服器的資料。
- Gateway 協定自己寫一個精簡版，或評估社群套件（例如 `@discordkit/gateway`，非官方、知名度有限），由實作者決定。
- 封測時如果 A 不穩（斷線頻繁、Resume 失敗），退到 B。

伺服器不設限時的 shard 設計（擁有者決定任何伺服器都能加入、不限成員數）：
- Discord 的 Gateway 不能只訂閱某些頻道：bot 只要連上，就會收到同一個 shard 裡所有伺服器的所有訊息，過濾是收到之後才做。一個上萬人的熱門伺服器光是閒聊，就可能塞爆單一 Gateway DO（單一 DO 的軟上限約每秒 1,000 個請求），拖慢所有房間。
- 所以 Gateway 一開始就照 Discord 的 sharding 規則拆：每個 shard 一個 Gateway DO（`idFromName('gateway:<shard>')`），伺服器屬於哪個 shard 依 Discord 的公式 `(guild_id >> 22) % shard_count` 決定。shard 數是設定值，第一版可以從 1 開始，之後只改設定、不改程式（實作者的判斷）。
- 依需連線改以 shard 為單位：某個 shard 裡至少有一個伺服器有房間時，這個 shard 才連線。shard 越多，每個房間連帶收到的無關訊息越少，但同時連線的 shard 也可能越多（duration 增加）。
- 每個 shard 記錄每秒收到的訊息數與丟掉的比例；某個 shard 長期偏高時加 shard 數。單一大型伺服器本身就塞爆一個 shard 時，改走 B（Containers 不受 DO 單一物件的請求上限限制）。
- Discord 規定 2,500 個伺服器以上必須 sharding，這個設計之後不必重做。

## 5. 房間

### 5.1 對應與開場

- 一個頻道同時最多一個房間。討論串（thread）在 Discord 裡有自己的頻道 ID，所以在討論串裡開場也成立，不另外設計。
- 房間的識別是 `guild_id:channel_id`。Room DO 以這個字串取得（`idFromName`），同一頻道一定落到同一個 DO，Gateway 轉送答案時不必查表。房間碼另外隨機產生，存一份「房間碼 → 頻道」的對照給網頁用（實作者的判斷）。
- 開場：`/start [遊戲代號]`。主持資格是：執行者在該頻道有「管理頻道」權限，或有伺服器管理員指定的主持人角色（`/settings`）。陌生伺服器裡如果任何人都能開場，容易被拿來洗頻（實作者的判斷）。
- 開場成功時，bot 在頻道公開回覆觀眾網址與玩法說明，另外用 ephemeral 回覆（只有開場的人看得到）給主持人網址。
- 頻道已經有房間時，回覆「這裡已經有一場」與該房間的觀眾網址，不會蓋掉原本的房間。
- 開場時檢查 bot 在該頻道的權限（檢視頻道、傳送訊息、新增反應、讀取訊息紀錄），缺哪個就直接告訴主持人。

### 5.2 生命週期

- 換遊戲：主持人頁的分頁列，或 `/game <遊戲代號>`。各遊戲進度保留；計時只在目前的遊戲走，沿用現在的判斷。觀眾頁跟著主持人目前的遊戲切換，像看直播一樣（實作者的判斷）。
- 重新開始：只清目前遊戲的進度，跟現在一樣。
- 交卷、公布解答：主持人頁操作，結果推給所有觀眾。
- 全部解鎖：bot 在頻道貼該遊戲的最終排行（沿用現在的做法），房間不關，可以換下一個遊戲。
- 結束：
  - 主持人或有主持資格的人執行 `/end`。
  - 沒有人作答、主持人也沒有操作超過 30 分鐘，自動結束。
  - 房間最長存活 12 小時。
  - 結束時 bot 在頻道貼出這個房間各遊戲的成績；觀眾頁顯示「房間已結束」與成績單；房間碼失效。
  - 30 分鐘與 12 小時是公開服務的資源上限，數字可調（實作者的判斷）。
- Room DO 被 Cloudflare 重啟或搬移時，狀態已存在 DO 自己的儲存裡，頁面重連後從快照接著看。

### 5.3 列出房間與大廳

- `/rooms`：列出本伺服器進行中的房間（頻道、目前遊戲、觀眾數、觀眾網址）。只列出呼叫者看得到的頻道裡的房間，看不到的只顯示數量（擁有者決定，2026-12-10）。
- 大廳網頁（`/lobby`）：只列出伺服器管理員選擇公開（`/settings lobby on`）的房間。欄位：伺服器名稱、目前遊戲、進度（目前遊戲的解鎖數/總數）、觀眾數、開場時間；伺服器名稱在打開大廳與每次開場時向 Discord 取得（擁有者決定，2026-12-10）。大廳不必即時，每 30 秒左右更新一次即可（實作者的判斷）。
- 大廳上的房間可以直接點進去看（擁有者決定）：點下去打開的就是該房間的觀眾網址，畫面和頻道裡的觀眾完全一樣，不需要登入，也不需要先加入那個 Discord 伺服器。大廳來的觀眾和其他觀眾一樣只能看，也一樣算進每房 200 人的上限。
- 服務擁有者有一份封鎖名單，可以把名稱不當的伺服器從大廳拿掉，也可以讓它不能再開場（實作者的判斷）。名單分伺服器 ID 與使用者 ID 兩種，被封鎖的使用者不能開場或主持；擁有者在管理頁 `/admin` 新增與移除（擁有者決定，2026-12-10，見 9.2）。
- 列在大廳的房間，開場公告要寫明「這個房間公開在大廳，你的暱稱會出現在公開網頁上」，因為即時作答與本場排行會顯示玩家的伺服器暱稱（實作者的判斷，見第 12 節）。

## 6. 伺服器端狀態與答案判斷

### 6.1 房間狀態

Room DO 保存：
- 房間：伺服器、頻道、房間碼、主持人的 Discord 使用者 ID、主持人密鑰的雜湊、建立時間、最後活動時間、目前遊戲、是否列在大廳。
- 每個遊戲：
  - 已解鎖：項目 ID → 答題者使用者 ID、暱稱、時間。
  - 本場排行：使用者 → 分數、答對數、重複數。
  - 即時作答：最近 N 筆（沿用現在的 `FEED_SIZE`）。
  - 計時：開始時間、累積時間、本段開始時間；第一次有人作答才開始，換到別的遊戲時暫停（沿用現在的判斷）。
  - 交卷、公布解答的狀態。
  - 提示（只有音樂祭、live house 這類有提示的遊戲）：項目 ID → 已經打開到第幾段。

每次狀態改變都寫進 DO 自己的儲存（SQLite），重啟後不會遺失。房間結束後只保留結束時貼到 Discord 的成績摘要與房間紀錄，其餘刪除（第 12 節）。

### 6.2 比對規則搬到共用的規則模組

現在每個 `game.js` 各自做比對：
- 依 `textnorm` 同一套規則正規化後查別名表。
- live house：多分店品牌只打品牌名時回 `wrong`，頁面提示「請打分店名」。中英連寫的 `Legacy台中` 本身就是一個詞；中間有空白的 `Legacy 台中` 則由 bot 的 `join_scripts` 先用 `has()` 問頁面，確定是答案才合併成一個。
- 音樂祭：Bonus 題答對 2 分、地圖上不顯示、答出來才出現。

新做法：每個遊戲一份純 JS 規則模組 `games/<代號>/rules.js`，不碰 DOM，Room DO 與單機模式的頁面都 import 同一份。介面草案（細節留給實作者）：

```js
export default {
  key: 'livehouses',
  build(answerData),          // -> index used by the functions below
  match(index, text),         // -> { id } | { hint: 'type a branch name' } | null
  points(index, id),          // 1, or 2 for a festivals Bonus item
  hints(index, id),           // optional: the hint texts for one item, in order (universities has none)
  reveal(index, id),          // fields the pages may show once id is found
};
```

- 能寫成資料的規則盡量寫成資料（別名、Bonus、分數、同一個別名對到兩個項目時不算答案），每個遊戲只寫例外。
- 正規化的 JS 版（現在在 `gamekit.js` 的 `norm`）搬進一個伺服器和頁面都能 import 的模組。Python 的 `textnorm.norm` 留給建置腳本，繼續用 `norm_cases.json` 和 JS 版對齊。
- `parse_guess_words` 與 `join_scripts` 移植成 JS，在伺服器端執行。測試案例從 `tests/test_scores.py` 抽成共用的 JSON 測資，Python 與 JS 都跑同一份，單機模式還在的期間兩邊結果必須一致。
- `has()` 的角色由伺服器端的 `match` 取代：合併字詞時直接在同一個 Room DO 裡問規則模組，不必再經過網路。

### 6.3 公開資料與答案資料分開

- 建置腳本（`tools/build_*.py`）改成輸出兩份：
  - 公開資料 `games/<代號>/public.json`：項目 ID、座標、縣市等畫地圖需要的欄位。Bonus 題完全不出現。
  - 答案資料：名稱、別名、提示、分數、Bonus 標記。
- 公開版只把公開資料放進靜態檔；答案資料打包進伺服器程式，任何公開網址都拿不到。
- 單機模式的頁面兩份都載入（本機可信），行為不變。
- 已解鎖項目的名稱隨事件與快照送出。
- 音樂祭的手環圖片：擁有者決定公開版照原版顯示。但圖片檔名就是項目 ID（`games/festivals/img/<id>.webp`），圖上也印著音樂祭名稱，Bonus 題也有圖，直接放進公開靜態檔等於洩漏答案。所以圖片不開放直接下載，由 Worker 先問 Room DO 該項目在這個房間是否已解鎖或已公布解答，是才送出圖片。畫面和原版一樣：原版也只有答出來的音樂祭才會出現手環。做法可以是 Static Assets 的 `run_worker_first` 讓圖片路徑先經過 Worker，或把圖片改放在不公開的 R2 bucket，由實作者擇一並查證現行文件（實作者的判斷）。
- 提示本身就是答案的一部分（年份、第一個字與字數、場地或地址），所以只有主持人能要求提示：主持人在主持人頁點地圖上的點，Room DO 打開下一段提示並推給所有人。觀眾點地圖不會看到提示（實作者的判斷）。

### 6.4 頁面介面：`gameApi` 改成 `gameView`

現在的約定（`gamekit.js` 開頭）是頁面自己判斷：`{ key, ready, guess, has, setActive, setDiscordStatus }`。公開版改成頁面只負責呈現：

```js
window.gameView = {
  key,                 // game key, same as games/shell/games.json
  ready,               // Promise: resolves once public data and the map are loaded
  load(snapshot),      // replace everything this game shows
  apply(event),        // one change: found, already, wrong, timer, over, reveal, hint, reset
  setActive(active),   // unchanged
  setStatus(text, kind), // connection state, replaces setDiscordStatus
};
```

- 主持人的操作（換遊戲、交卷、公布解答、重新開始、要提示、主持人作答）由 shell 提供的 `send(command)` 送出，`gameView` 本身不連 WebSocket。
- 單機模式：shell 內建一個「本機房間」，在頁面裡用同一份 `rules.js` 比對，對 `gameView` 送一樣的快照與事件；bridge 送來的 `guess`、`check` 交給本機房間處理，回給 bot 的 `result`、`checked` 格式不變。這樣單機模式和公開版共用一套呈現程式，`bot.py` 與 `bridge.py` 不必為了這一步改動。
- 尚未開始的三個遊戲直接照 `gameView` 加 `rules.js` 做。

### 6.5 訊息格式（草案）

WebSocket：`wss://<網域>/ws/<房間碼>`。

頁面送出：
- `{ "type": "hello", "role": "viewer" | "host", "token": "<主持人密鑰，只有主持人頁送>" }`
- 主持人指令：`{ "type": "cmd", "id", "action": "switch" | "finish" | "reveal" | "restart" | "hint" | "guess", "game", "item", "text" }`
- `{ "type": "ping" }`

伺服器送出：
- `{ "type": "snapshot", "room": { "code", "games", "current", "serverTime", "ended" }, "game": { "key", "found", "scores", "feed", "timer", "over", "revealed", "hints" } }`
- `{ "type": "event", "seq", "game", "kind": "found" | "already" | "wrong" | "timer" | "over" | "reveal" | "hint" | "reset" | "switch", ... }`
- `{ "type": "ended", "summary" }`、`{ "type": "error", "message" }`

規則：
- 每個房間的事件有遞增的 `seq`；頁面發現跳號就重新要一份快照。
- 計時只送時間點，頁面用 `serverTime` 算出和伺服器的時差自己跑秒，不必每秒推送。
- 觀眾連線只能送 `hello` 與 `ping`，送其他東西就關閉連線。

## 7. 觀眾與主持人連線

- 觀眾網址：`https://<網域>/r/<房間碼>`。房間碼至少 10 個隨機英數字，猜不到（實作者的判斷）。
- 主持人網址：`https://<網域>/r/<房間碼>#host=<密鑰>`。密鑰放在 `#` 後面，不會送到伺服器的請求 log，也不會出現在 Referer；頁面讀出後在 WebSocket 的 `hello` 送出。Room DO 只存密鑰的雜湊。`/host` 指令重發主持人網址並換一組新密鑰，舊的立刻失效（實作者的判斷）。
- 主持人頁就是觀眾頁加上控制列。可以同時開好幾個主持人分頁（不再有「新分頁接手」），指令依到達順序處理。
- 觀眾可以自己縮放、拖曳地圖，也能用區域快速切換看各地的進度（擁有者確認）。這些操作只改變自己的畫面，不送到伺服器，也不會跟著主持人的畫面動；主持人頁的縮放同樣只影響主持人自己。地圖縮放位置不屬於房間狀態，不放進快照（沿用 2026-11-02 設計文件 4.2「地圖縮放位置可不保留」）。
- 主持人想在 Discord 直播分享畫面，照樣可以分享主持人頁或觀眾頁。
- 每房觀眾上限 200 人，全站同時連線上限 3,000，滿了頁面顯示「人數已滿」（第 11 節）。

## 8. Discord 串接

### 8.1 指令

公開版全部改用 slash command。前綴指令（`!rank` 等）只留在單機模式。

| 指令 | 誰能用 | 作用 |
|---|---|---|
| `/start [遊戲]` | 有主持資格的人 | 在這個頻道開房間 |
| `/end` | 房間主持人、有主持資格的人 | 結束房間並貼成績 |
| `/game <遊戲>` | 房間主持人、有主持資格的人 | 換遊戲 |
| `/host` | 房間主持人、有主持資格的人 | 重發主持人網址，舊密鑰失效 |
| `/rooms` | 所有人 | 本伺服器進行中的房間 |
| `/rank [遊戲\|all\|global]` | 所有人 | 本伺服器排行；`global` 看總榜 |
| `/settings` | 有「管理伺服器」權限的人 | 主持人角色、是否列在大廳、是否加入總榜 |
| `/profile public\|private\|delete` | 所有人 | 是否以名稱出現在總榜；刪除自己的資料 |
| `/reset [遊戲\|all]` | 有「管理伺服器」權限的人 | 清本伺服器的分數（沿用 `!reset`） |
| `/help` | 所有人 | 玩法與遊戲代號 |

### 8.2 作答與 reaction

- 只有「有房間的頻道」裡的訊息會被處理，其他訊息在 Gateway 那一層就丟掉，不送進任何 Room DO。
- 切詞照現在 `parse_guess_words`、`join_scripts` 的規則（移植成 JS，見 6.2）。
- reaction 沿用 `bot.py` 的 `REACTIONS`（答對、已被解鎖、答錯三種），一則訊息每種結果各加一次。
- reaction 由 Room DO 依序送出。一個房間就是一個頻道，同一頻道的 reaction 自然排在同一條佇列裡。佇列太長時先略過答錯的 reaction，保留答對的；Discord 回 429 時依 `Retry-After` 等待（實作者的判斷）。
- 全部解鎖時貼最終排行，沿用現在的做法，改成以房間為單位。

### 8.3 Message Content 權限與 bot 驗證

查證結果（Discord 官方文件，2026-12-09 讀取）：
- Message Content 是 privileged intent。2026-06-10 起，門檻改成以使用者數計：bot 所在伺服器累計 unique users 未達 10,000 時，在 Developer Portal 打開即可，不必申請。
- 超過 10,000 之後，收到通知起 90 天內要申請審核，已核准的每年要重新申請。審核要說明為什麼 slash command 等互動功能無法取代。「玩家在頻道直接打答案」能不能通過，文件沒有寫，無法判斷。
- 部分官方頁面還留著「100 個伺服器以上」的舊文字，和新規定互相矛盾。bot 本身的驗證（verification）是否仍以 100 個伺服器為門檻，沒有查到明確說明，列為待確認（第 14 節）。

設計上的對應：
- 第一版照常使用 Message Content，玩法不變。
- 開場、結束、排行都走 slash command，不依賴 Message Content；萬一之後審核沒過，房間仍能開、能看、能查排行。
- 備案（實作者的判斷，之後再定細節）：審核沒過時，改成玩家用提及 bot 的訊息作答（不需要 Message Content 也讀得到），或提供 `/a <答案>` 指令。兩者都會讓玩法變慢，所以只當備案。長期的退路是單機模式（第 13 節）。
- 要申請驗證或審核時，需要隱私權政策與服務條款頁面（第 12 節）。

## 9. 部署

以下 Cloudflare 與 Discord 的規格、價格都是 2026-12-09 從官方文件查到的，上線前要再核對一次。

### 9.1 元件與 Cloudflare 產品對應

| 元件 | 產品 | 作用 |
|---|---|---|
| Worker（入口） | Workers | `/r/<房間碼>` 頁面、`/ws/<房間碼>` 轉給 Room DO、`/interactions`、`/lobby`、`/leaderboard`、`/admin`（擁有者的管理頁） |
| 靜態檔 | Workers Static Assets | `games/` 的公開部分：HTML、JS、公開資料、地圖。音樂祭手環圖片要先經過 Worker 檢查（6.3） |
| Room DO | Durable Objects（SQLite） | 每房一個，見第 6 節 |
| Gateway DO | Durable Objects | 每個 shard 一個，見 4.3 |
| 資料庫 | D1 | 伺服器設定、分數、總榜、房間碼對照與房間紀錄、封鎖名單 |
| Secret | Workers secrets | bot token、application public key |

三條主要路徑：
- 玩家作答：Discord → Gateway DO → Room DO（切詞、比對、更新狀態、廣播給觀眾、送 reaction 給 Discord REST API）。
- 開場：Discord → Worker `/interactions`（驗簽章）→ D1（主持資格、上限）→ Room DO（建立房間）→ 叫醒 Gateway DO → 回覆頻道。
- 觀眾：瀏覽器 → Worker `/ws/<房間碼>`（檢查 Origin、查房間碼）→ Room DO（hibernation WebSocket）。

### 9.2 網域、HTTPS/WSS 與 Origin 檢查

- 網域掛在 Cloudflare，HTTPS 與 WSS 自動處理。擁有者買了 `camel0311.dev`（已是 Cloudflare 上的 active zone）：測試環境 `game-beta.camel0311.dev`，正式環境 `game.camel0311.dev`，都用 Workers Custom Domain 掛上，只用一層子網域，因為 Universal SSL 只涵蓋一層（擁有者決定，2026-12-10）。開發期的 `workers.dev` 在設了 Custom Domain 之後不再提供服務。`gamekit.js` 寫死的 `ws://` 與 port 8765 只留在單機模式。
- 管理頁 `/admin`（擁有者決定，2026-12-10）：放在同一個網域（`game.camel0311.dev/admin`、`game-beta.camel0311.dev/admin`），只給服務擁有者用。Cloudflare Access 的 self-hosted 應用程式保護這個路徑（擁有者用 email 一次性密碼或 GitHub 登入）；Worker 另外驗證每個 `/admin` 頁面與 API 請求的 Access JWT（`Cf-Access-Jwt-Assertion`），沒有或驗不過回 404，所以從 `workers.dev` 進來或 Access 沒設好時都看不到。第一版內容：開著的房間（伺服器、頻道、遊戲、觀眾數、開場時間）與強制結束、封鎖名單、房間歷史、用量（今天的房間數、Gateway 狀態、今天的 Identify 次數）。
- `bridge.py` 的 origin 白名單在公開版改成：Worker 把 WebSocket 升級請求交給 Room DO 之前，檢查 `Origin` 是否等於自己的網域，不是就回 403。
- 網頁、JSON API、WebSocket 都在同一個網域，不需要 CORS，不送 `Access-Control-Allow-Origin`。
- 沿用 `webserver.py` 的 `X-Frame-Options: SAMEORIGIN` 與 `frame-ancestors 'self'`。
- `/interactions` 驗 `X-Signature-Ed25519` 與 `X-Signature-Timestamp`（Workers 的 Web Crypto 支援 Ed25519），驗不過回 401。Discord 會定期送錯誤簽章測試，沒擋下來就會被移除 endpoint。
- slash command 要在 3 秒內給第一個回應；需要查資料庫或叫醒 DO 的指令先回 deferred（type 5），再編輯原訊息。
- 呼叫 Discord REST API 一律帶 bot token 與 `DiscordBot (url, version)` 格式的 User-Agent，格式不符可能被擋。

### 9.3 Secret

- `DISCORD_TOKEN`、`DISCORD_PUBLIC_KEY`、`DISCORD_APP_ID` 用 `wrangler secret put` 設定，程式從 `env` 讀取，設定後無法再看到值。
- 本機開發放在 `.dev.vars`，加進 `.gitignore`。
- 正式與測試各用一個 Discord application 與 token。
- token 外洩時在 Developer Portal 重設（舊 token 立即失效），再更新 secret。
- 單機模式的 `.env` 不變。

### 9.4 Hibernation 與計時

- Room DO 裡不可以用 `setTimeout`、`setInterval`，它們會讓 DO 無法 hibernate，依 9.8 的假設月費會多約 USD 12.5。
- 閒置 30 分鐘、最長 12 小時、分數批次寫入，都用 DO alarm（每個 DO 一個 alarm，排最近的那個時間點）。
- 遊戲計時只送時間點，頁面自己跑秒（6.5）。

### 9.5 部署與重啟

- 部署時 DO 預設延後最多 300 秒才換新版，到期時仍在活動的 DO 會被重啟；平台的 runtime 更新也會重啟 DO。
- Room DO 重啟：觀眾的 WebSocket 會斷線，頁面要自動重連並重新拿快照；狀態在 SQLite 裡，不會遺失。
- Gateway DO 重啟：由 alarm 觸發 Resume（4.3）。
- 遊戲之夜避免部署（實作者的判斷）。

### 9.6 Discord API 配額

- 每個 bot 全站每秒最多 50 個請求；同一 IP 在 10 分鐘內累積 10,000 次 401、403、429 會被暫時封鎖。reaction 端點的個別限額官方沒有公開。
- 20 房熱門時每秒約 40 個 reaction，已經接近上限。對應做法（實作者的判斷）：
  - 每房 reaction 每秒最多 1.5 個，超過時先略過答錯的 reaction。
  - 全站同時房間上限 30（第 11 節），讓最壞情況約每秒 45 個請求。
  - interaction 的回覆與編輯不受全站上限限制，不必擠在同一個配額裡。
  - 收到沒有 rate limit header 的 429 就停止重試，避免累積到被封 IP。
- Cloudflare 的出口 IP 是共用的。有社群回報從 Workers 呼叫 Discord 一律收到 429，但沒有官方說明。封測時觀察；真的發生時，REST 請求改走 4.3 的 B 或 C 轉送（待確認）。

### 9.7 本機開發

- `wrangler dev` 在本機的 workerd 執行 Worker、DO、D1、靜態檔，WebSocket hibernation 也能在本機跑。
- slash command 需要 Discord 連得到的公開網址：用 `cloudflared` 的 quick tunnel 把本機轉出去；或讓開發用的 Discord application 不設 Interactions endpoint，interaction 改從 Gateway 進來（由實作者擇一）。
- 開發用的假 Discord 輸入（第 13 節第 5 步）讓不連 Discord 也能測房間。
- 本機是否支援 DO alarm，文件沒寫，待確認。

### 9.8 月費估計

假設：同時 20 房、每晚 3 小時、每週 4 晚（每月約 17 晚）、熱門時每房每秒 2 則答案、每則事件約 10 ms。這是第一版規模的上限，實際初期用量應該遠低於此。

| 項目 | 估計（USD/月） |
|---|---|
| Workers Paid 基本費 | 5 |
| Room DO request：約 770 萬次，扣掉內含 100 萬次 | 約 1 |
| Room DO duration：約 33 萬 GB-s（用 alarm、能 hibernate） | 0，在內含 40 萬 GB-s 內 |
| Gateway DO duration：只在有房間時連線，約 2–3 萬 GB-s | 0，同上 |
| Worker、靜態檔、D1（分數批次寫入） | 0 |
| 合計 | 約 6 |

- Free 方案每日 10 萬個 DO request，熱門的一晚約 43 萬，只適合開發或 1–2 房。
- 兩項 duration 合計約 35–36 萬 GB-s，已經接近內含的 40 萬。研究讀到的計費規則說超額部分以百萬為單位進位，這點沒有再核對；若屬實，一超過就多 USD 12.5。
- 如果 Gateway 常駐不斷線，每月多約 32 萬 GB-s，必定超過內含額度，這是 4.3 選擇依需連線的主要理由。shard 數增加後，同時連線的 shard 變多，duration 也會跟著增加。
- USD 10 是目標，不是硬上限（擁有者決定）：寫這一節時查到 Workers Paid 沒有花費上限（2026-11 起有了，見下一條），所以設定 Cloudflare 的用量通知，接近內含額度時通知擁有者，由擁有者手動調低全站房間上限或 shard 數。不寫自動降載的程式。通知的確切設定方式上線前查官方文件。
- 2026-11 起 Cloudflare 有 Spend Management，可以替 Workers 與 Durable Objects 各自設上限。擁有者決定（2026-12-10）：兩個產品各自設定，USD 10 寄信、USD 30 停止，以帳期計算。USD 10 仍是目標；USD 30 是防止程式錯誤造成失控費用的硬上限，到了會停止服務。上限是整個帳號共用的，測試與正式環境一起算。

## 10. 分數與排行

### 10.1 伺服器排行

- 分數依伺服器分開記：伺服器 ID、遊戲代號、使用者 ID、暱稱、分數、答對數、作答數、重複數，沿用 `scores.py` `Scoreboard` 的欄位。
- 計分規則不變：分數 = 這個人的答案解鎖了幾個；音樂祭 Bonus 題 2 分；已被別人解鎖的不給分。
- `/rank` 只看本伺服器；`/reset` 只清本伺服器。
- bot 被踢出伺服器時，刪除該伺服器的分數與設定。
- Room DO 先在記憶體累積，再每隔幾秒或在交卷、換遊戲、房間結束時寫進資料庫，減少寫入次數（實作者的判斷）。

### 10.2 跨伺服器總榜

- 伺服器管理員選擇加入（`/settings`），預設不加入。
- 玩家自己選擇公開（`/profile public`）才會以 Discord 名稱出現在總榜，沒有選的不列入。總榜是公開網頁，陌生人看得到（實作者的判斷）。名稱用執行 `/profile public` 當下的 Discord 全域顯示名稱；只記錄選擇公開的玩家的總榜分數（擁有者決定，2026-12-10）。
- 防刷分：
  - 只有至少 3 位不同玩家答對過的房間，分數才算進總榜（擁有者決定）。
  - 每位玩家每天計入總榜的分數設上限：每個遊戲每天 100 分，以台灣時間午夜換日；只限制加進總榜的分數，伺服器排行不設上限（擁有者決定，2026-12-10）。
  - 自己開伺服器、用分身自問自答的門檻因此變高，但無法完全擋掉；數字之後可調（實作者的判斷）。
- 總榜比照現在的 `!rank all`：每個遊戲一個榜，另加總分榜。顯示在 `/rank global` 與公開網頁 `/leaderboard`。

### 10.3 現有的 `scores.json`

留在單機模式，不匯入公開版。裡面是擁有者伺服器玩家的 Discord ID 與名稱，匯進公開總榜等於沒經同意就公開（實作者的判斷）。

## 11. 濫用防護與資源上限

預設值都是實作者的判斷，上線前依實測調整。

| 項目 | 預設上限 | 超過時 |
|---|---|---|
| 能加 bot 的伺服器 | 不限數量、不限成員數（擁有者決定） | 負載靠 Gateway shard 分散（4.3） |
| 開場資格 | 「管理頻道」權限或伺服器指定角色 | 回覆沒有權限 |
| 每個伺服器同時的房間數 | 3 | 回覆已達上限 |
| 全站同時的房間數 | 30（配合 Discord 每秒 50 個請求的上限，見 9.6） | 回覆服務忙碌，請稍後再試 |
| 每房觀眾 | 200 | 頁面顯示人數已滿 |
| 全站同時的 WebSocket 連線 | 3,000 | 頁面顯示人數已滿 |
| 每個 IP 同時的 WebSocket 連線 | 30（擁有者決定，2026-12-10；同一個 NAT 後面可能有很多觀眾） | 不接受新連線 |
| 每位玩家作答 | 每 10 秒 8 則訊息 | 超過的訊息不處理、不加 reaction |
| 每則訊息的答案數 | 10（沿用 `scores.py` 的 `MAX_TOKENS_PER_MESSAGE`） | 整則不處理（沿用現行，共用測資要涵蓋這條） |
| 每房 reaction 速率 | 每秒 1.5 個，佇列 20 筆 | 先略過答錯的 reaction |
| 房間閒置 | 30 分鐘 | 自動結束 |
| 房間壽命 | 12 小時 | 自動結束 |
| 觀眾連線送出的訊息 | 只允許 `hello`、`ping` | 關閉連線 |
| 主持人指令 | 每秒 5 個 | 超過的回 `error` |
| 封鎖名單 | 服務擁有者在管理頁 `/admin` 維護（伺服器 ID 與使用者 ID） | 伺服器：不列在大廳，嚴重時不能開場；使用者：不能開場或主持 |

## 12. 隱私與資料

- 保存的資料：Discord 使用者 ID、伺服器暱稱、各伺服器的分數、伺服器設定、玩家的總榜公開設定、房間紀錄、封鎖名單。
- 房間進行中的資料（答題者、即時作答）只存在 Room DO，房間結束後只留成績摘要，其餘刪除。
- 房間紀錄（伺服器、頻道、房間碼、開場者的 Discord 使用者 ID、開始與結束時間）永久保存，用途是管理頁的房間歷史與追查問題；隱私權政策寫明永久保存與用途（擁有者決定，2026-12-10）。
- 伺服器移除 bot：刪除該伺服器的分數、設定與房間紀錄。
- `/profile delete`：刪除這位玩家在所有伺服器的分數與設定，並把他的使用者 ID 從房間紀錄拿掉。
- 隱私權政策的營運者是 Camel，聯絡信箱 `contact@camel0311.dev`（Cloudflare Email Routing 轉寄給擁有者）；封測時只有繁體中文，正式上線前決定是否加英文；不寫準據法或管轄法院條款（擁有者決定，2026-12-10）。
- 列在大廳的房間會讓陌生人看到玩家暱稱與作答內容，開場公告要寫明（5.3）。
- 上線前要有隱私權政策與服務條款頁面，寫明上述內容；Discord 的驗證與 intent 審核都會要求。

## 13. 遷移步驟

每一步都能單獨驗證，做完之後單機模式照常能玩（`4e7a449` 時 pytest 收集到 596 個測試，全過；加上新的 JS 測試）。

1. 抽出規則模組：三個遊戲各自的比對邏輯搬進 `games/<代號>/rules.js`，單機頁面改用它，行為不變。為規則模組加 JS 測試。
2. 共用測資：`parse_guess_words`、`join_scripts` 的案例抽成 JSON，Python 測試改讀它；寫出 JS 版並跑同一份測資。
3. 資料拆分：建置腳本輸出公開資料與答案資料兩份，單機頁面兩份都載入。
4. 頁面改成 `gameView`，shell 內建本機房間。bridge 的訊息格式不變，`bot.py` 不必改。到這一步，單機模式的玩法和現在完全一樣，但頁面已經能吃快照與事件。
5. 最小可跑的 Cloudflare 版本：Worker 提供靜態檔、`/r/`、`/ws/`，Room DO 用 `rules.js` 比對，在本機用 `wrangler dev` 跑。另做一個開發用的假 Discord 輸入，把訊息直接送進 Room DO，比照 `tools/dev_server.py --replay`。
6. Interactions endpoint 與 slash command，接一個測試用的 Discord application（和正式的分開）。
7. Gateway DO（4.3 的 A）：以 shard 為單位、依需連線、alarm 檢查、Resume；先用測試 bot 長時間掛著，觀察斷線與 Resume 成功率，以及每個 shard 的訊息量。
8. 資料庫：伺服器分數、`/rank`、`/settings`、`/reset`。
9. 防濫用上限、隱私權政策與服務條款頁、資料刪除。
10. 封測：用測試網域（`game-beta.camel0311.dev`）與測試 bot，在 3–5 個朋友的伺服器試玩至少兩週，通過後才開放邀請。
11. 大廳與總榜。

擁有者決定長期保留完整的單機模式：Python bot、bridge、cchsu.tw userscript、本機分頁頁面都繼續維護。因此：
- `rules.js` 是兩種模式共用的唯一一份比對規則，不另外維護 Python 版。
- 切詞（`parse_guess_words`、`join_scripts`）Python 與 JS 各一份，以共用的 JSON 測資對齊。任何一邊改規則，兩邊同時改，同一份測資兩邊都要通過。
- 頁面只有一套 `gameView` 呈現程式；單機模式靠 shell 的本機房間，公開版靠 Room DO。
- 單機模式也是公開版的退路：自己架的 bot 只進自己的伺服器，不會碰到 Message Content 的 10,000 人門檻（8.3）。

## 14. 風險與待確認

- Message Content 審核：超過 10,000 位使用者後能不能通過，無法事先知道；備案見 8.3。伺服器不限成員數，一個萬人伺服器加入就會越過門檻，所以審核資料（用途說明、隱私權政策、服務條款）要在開放邀請前就準備好；越過門檻後有 90 天申請期，期間 bot 照常運作。
- 大型伺服器的訊息量：不限成員數時，一個熱門伺服器的閒聊會讓同一個 shard 的所有房間變慢；shard 設計能分散，但無法完全隔離（4.3）。
- 手環圖片的著作權：README 註明圖片著作權屬於各音樂祭與主辦單位，公開使用前應確認授權。擁有者決定公開版照原版使用，這個風險由擁有者承擔；若之後被要求下架，改回類型顏色的手環即可（原版圖片載入失敗時本來就會這樣顯示）。
- 公開版要沿用 README 列出的資料來源與授權標示（教育部名錄、Wikidata、OpenStreetMap、taiwan-atlas 等），放在公開網頁上。
- bot 驗證門檻：官方頁面新舊說法並存，100 個伺服器的驗證是否仍要求，待確認。
- reaction 的 per-route rate limit 沒有官方數字，上線前要讀實際回應的 rate limit header 再調佇列。
- 總榜刷分只能提高門檻，無法完全防止。
- 列在大廳的房間會公開玩家暱稱。
- 提示改成只有主持人能要求，和現在「誰都能點地圖看提示」不同；直播情境下差異不大，但要在 README 說明。
- Gateway DO：官方文件沒寫 outbound 連線收到的訊息能不能延後 DO 被移出記憶體，只能照官方範例用 alarm 保持存活；Gateway 協定自己寫，心跳、Resume、重連、連線假死都要有測試。封測時觀察斷線頻率，不穩就退到 4.3 的 B。
- 月費：duration 估計接近 Workers Paid 的內含額度，超額是否以百萬為單位進位未再核對（9.8）；outbound 連線收到的訊息是否也以 20:1 計 request，文件沒寫（影響不到 USD 1）。
- Cloudflare 共用出口 IP 被 Discord 限流：只有社群回報（9.6）。
- 部署會讓進行中的房間觀眾斷線重連（9.5）。
- 本機 `wrangler dev` 是否支援 DO alarm，文件沒寫。
- Containers（4.3 的 B）沒有連續執行時間的保證；容器運行時它所屬的 DO 是否另計 duration，沒有查到。

## 15. 決定紀錄

擁有者決定的：
- 公開版的對象：任何人都能邀請的公開 bot。
- 房間對應：一個頻道一場（討論串也算一個頻道）。
- 房間玩整晚：房間裡可以換遊戲，各遊戲進度保留，觀眾網址不變。
- 只有 Discord 聊天的答案記分；觀眾頁只能看，不做網站登入。主持人頁可以作答，照現在的「本機」處理（會解鎖、不記分）。
- 第一版規模：同時約 20 房、每房約 50 人。
- 伺服器說了算：答案比對與房間狀態搬到伺服器端，頁面只負責呈現。
- 盡量以 Cloudflare 部署。
- 分數：伺服器各自排行，加上跨伺服器總榜；總榜只算至少 3 位不同玩家答對過的房間。
- 觀眾可以自己縮放地圖、切換區域看進度，各自的畫面互不影響。
- 大廳：要有，伺服器可以選擇列出；大廳的使用者可以直接點進房間，看到和頻道觀眾一樣的畫面。
- 月費：目標約 USD 10。
- Gateway 連線：用 Durable Object，只在有房間時連線（4.3 的 A）。
- 單機模式：長期保留完整的單機模式，包含 cchsu.tw userscript。
- 能加 bot 的伺服器：完全開放，不限數量與成員數。
- 音樂祭手環圖片：公開版維持原版，照樣顯示。
- USD 10 是目標而不是硬上限，設用量通知即可。

擁有者在 2026-12-10 決定的（回答第三階段計畫的問題，計畫是 `docs/2026-12-10-public-phase3-plan.md` 與 `docs/2026-12-10-public-phase3b-plan.md`，完整選項記在 3a 計畫附錄 B）：
- 2026-12-10 隱私權政策與服務條款：營運者 Camel，聯絡信箱 `contact@camel0311.dev`（Cloudflare Email Routing 轉寄）；封測只有繁體中文，正式上線前決定是否加英文；不寫準據法或管轄法院條款。
- 2026-12-10 封測：3–5 個伺服器、至少兩週，通過標準照 3a 計畫；測試網域 `game-beta.camel0311.dev`，正式網域 `game.camel0311.dev`，都用 Workers Custom Domain、只用一層子網域。
- 2026-12-10 正式環境在大廳與總榜（3b）做完之後才上線。
- 2026-12-10 `/rooms` 只列出呼叫者看得到的頻道裡的房間，看不到的列出數量。
- 2026-12-10 `/start`、`/end`、`/game`、`/host` 對所有成員顯示，主持資格由伺服器端判斷，主持人角色才有作用。
- 2026-12-10 總榜名稱用 Discord 全域顯示名稱；只記錄選擇公開的玩家；每位玩家每個遊戲每天最多加 100 分到總榜（伺服器排行不設上限），以台灣時間午夜換日。
- 2026-12-10 花費上限：Workers 與 Durable Objects 各自設定，USD 10 寄信、USD 30 停止，以帳期計算。
- 2026-12-10 房間紀錄永久保存，含開場者的 Discord ID，用途是管理頁的房間歷史與追查問題；`/profile delete` 與移除 bot 時照樣刪除。
- 2026-12-10 每個 IP 同時 30 條 WebSocket 連線。
- 2026-12-10 封鎖名單改由擁有者專用的管理頁 `/admin` 維護（伺服器 ID 與使用者 ID）；管理頁由 Cloudflare Access 保護，Worker 也驗證 Access JWT，驗不過回 404。
- 2026-12-10 大廳的伺服器名稱在打開大廳與每次開場時向 Discord 取得；進度是解鎖數/總數；欄位照 5.3。
- 2026-12-10 工具：wrangler 照舊負責 dev、deploy、D1 migration、secret 與 tail；帳號資源（Access、Email Routing、花費上限、DNS 檢查）用 cf CLI 先 `--dry-run`，cf 沒有的用儀表板；專案不改用 cf。

實作者（Claude）的判斷，擁有者可推翻：
- 開場與結束用 slash command；主持資格是「管理頻道」權限或伺服器指定角色；同一頻道已有房間時不覆蓋。
- 房間閒置 30 分鐘自動結束，最長 12 小時。
- 主持人網址的密鑰放在 `#` 之後，DO 只存雜湊，`/host` 換新密鑰。
- 觀眾頁跟著主持人目前的遊戲切換。
- 只有主持人能要求提示，提示推給所有人。
- 總榜要伺服器與玩家都選擇加入；每人每日上限。
- 大廳每 30 秒更新；服務擁有者有封鎖名單；列在大廳的房間在開場公告寫明會公開暱稱。
- 第 11 節的所有數字上限。
- 現有 `scores.json` 不匯入公開版。
- reaction 佇列太長時先略過答錯的 reaction；每房 reaction 每秒 1.5 個、全站同時房間 30。
- 伺服器端用 JS，不用 Python Workers（4.2）。
- 分數放 D1，由 Room DO 批次寫入。
- Room DO 不用 `setTimeout`、`setInterval`，計時與期限都用 alarm。
- 遊戲之夜避免部署。
- 封測時 Gateway DO 不穩就退到 Containers 方案。
- Gateway 一開始就以 shard 為單位，每個 shard 一個 DO，shard 數是設定值。
- 手環圖片解鎖後才由 Worker 送出，避免從檔名或圖片洩漏答案。

留給實作者：
- 程式結構、模組拆分、資料表結構、`rules.js` 與 `gameView` 的確切欄位。
- 房間碼的產生方式與長度（至少 10 個英數字）。
- 分數批次寫入的間隔。
- 第 11 節數字的實測調整。
- Gateway 協定自己寫或用社群套件。
- 本機開發的 slash command 走 `cloudflared` tunnel 或走 Gateway。
