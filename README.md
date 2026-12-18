# cchsu.tw 台灣大挑戰 Discord 串接

讓 Discord 頻道裡的人直接打答案，自動填進 cchsu.tw 的遊戲，並在 Discord 統計誰答對最多。目前支援：

- 台灣行政區大挑戰：`https://cchsu.tw/projects/taipei-cities/?c=...`（打區名）
- 台鐵西部幹線大挑戰：`https://cchsu.tw/projects/tra/`
- 台鐵東部幹線大挑戰：`https://cchsu.tw/projects/tra-east/`
- 雙北捷運大挑戰：`https://cchsu.tw/projects/metro/`
- 高雄捷運大挑戰：`https://cchsu.tw/projects/khh_metro/`
- 國道一號大挑戰：`https://cchsu.tw/projects/freeway/`
- 國道三號大挑戰：`https://cchsu.tw/projects/freeway3/`

台鐵與捷運打站名，中文或英文都可以，例如 `台北`、`Banqiao`、`Taipei Main Station`、`台北101`。國道打交流道、系統交流道、服務區或端點，例如 `五股`、`台南系統`、`中壢服務區`、`基隆端`。

另外還有 bot 自己提供的遊戲，不用裝 userscript。bot 啟動後開 `http://127.0.0.1:8766/`，上方一排分頁，每個分頁是一個遊戲（見下方「bot 自己的遊戲（分頁頁面）」一節）：

- 全台大專校院大挑戰、全台 live house、全台音樂祭（已完成，分別見「全台大專校院大挑戰」「全台 live house」「全台音樂祭」三節）
- 各地高中、世界地圖、各國首都（製作中）

## 名詞速查

- bot：跑在 WSL 裡的 Python 程式（`bot.py`），讀 Discord 訊息、記分，也在 `127.0.0.1:8766` 提供自己的遊戲頁面。
- 分頁頁面：`http://127.0.0.1:8766/`，一個網頁裡有多個分頁，每個分頁是一個遊戲（各放在自己的 iframe 裡）。Discord 的答案會送進目前顯示的那個遊戲。
- 遊戲代號：每個遊戲在 bot 裡的名稱，`!rank`、`!reset` 用它指定遊戲。bot 自己的遊戲有 `universities`、`highschools`、`world`、`capitals`、`livehouses`、`festivals`。
- Bonus 題：全台音樂祭裡藏起來的題目。地圖上不顯示，不算進題目總數，答對或公布解答後才會出現，一題 2 分（見「全台音樂祭」一節）。
- dev server：`tools/dev_server.py`，只開網頁和 bridge、不連 Discord 的測試用伺服器，用來在本機試遊戲頁面（見「本機試頁面」一節）。
- userscript：裝在瀏覽器 Tampermonkey 裡的腳本（`dc-bridge.user.js`），負責把答案打進 cchsu.tw 的遊戲頁面。
- bridge：遊戲頁面和 bot 之間的本機 WebSocket 連線，只開在 `127.0.0.1:8765`，而且只接受 `https://cchsu.tw` 和 bot 自己的遊戲頁面（`http://127.0.0.1:8766`）連進來。WSL2 會把這兩個 port 轉到 Windows，所以 Windows 上的瀏覽器連得到。

## 運作方式

1. 有人在頻道打 `板橋` 或 `板橋 三重 新莊`。
2. bot 把每個答案送給遊戲頁面上的 userscript。
3. userscript 一次填一個答案，比較送出前後的「解鎖 N / 總數」，把多解鎖了幾個回傳給 bot。
4. bot 把解鎖數記在發話者名下，並在訊息加上 reaction：答對加綠色打勾、別人已經解鎖過加哭臉、答錯加紅色叉叉。一則訊息有多個答案時，每種結果各加一次。`.env` 設 `REACT=0` 可以全部關掉。

計分規則：

- 分數 = 這個人的答案總共解鎖幾個（全台音樂祭的 Bonus 題例外，一題 2 分）。行政區遊戲裡同名區一次解鎖多區（例如 `北區` 一次開 3 區）就拿 3 分。
- 已經被別人解鎖的不給分，所以搶快有意義。
- 怎樣的訊息會被當成答案送出（切詞規則在 `scores.py` 的 `parse_guesses`）：
  - 中文答案用空白、逗號或頓號分開，例如 `板橋 三重，新莊`。中文答案最多 20 字，可以夾數字（`台北101`），也可以夾名稱裡常見的 `-`、`×`、`·`（`臺南夏日音樂節-將軍吼`、`25×40藝文空間`、`肆·我`）。
  - 英文字可以夾數字、重音字母和名稱裡常見的符號 `' . & @ + ! · × -`，例如 `S2O`、`Bogotá`、`Oh! Shake It!`、`mini@amba`。比對時會忽略重音，所以 `Bogota` 也算對。
  - 相鄰的英文字會合成一個答案（`Taipei Main Station`），所以多個英文答案要用逗號分開：`Taipei, Banqiao`。單獨的數字或單獨的 `& @ + × · -` 夾在英文字旁邊時，會跟著併成同一個答案，例如 `Super 346`、`TaiNEX 1`、`Pub & Bar`。英文答案連空白最多 64 字元。
  - 中英混打時，中文詞會自動切開，例如 `西門 Formosa Boulevard 左營` 是三個答案。中英文黏在一起的詞算一個答案，例如 `Legacy台中`（最多 30 字）。
  - 英文答案和中文詞之間只隔空白時（`Clash 高雄`、`高雄 Clash`），bot 會先問網頁合起來是不是一個答案：是就當一題送出，不是就照上一條拆開。兩個詞各自也都是答案時（`北流 Live House D`）照樣拆開，兩題都算分。英文詞前後都有中文詞時，先試跟後面的合併，所以 `河岸留言 Clash 高雄` 會送出 `河岸留言` 和 `Clash 高雄`。這些詢問不算作答，不扣分也不會出現在作答紀錄。中間有逗號或頓號的（`Clash, 高雄`）不會合併。
  - 同一則訊息裡重複的答案只送一次（`台大 NTU 台大` 只送 `台大`、`NTU`）。
  - 合併規則在 `scores.py` 的 `parse_guess_words`、`join_scripts`，送出在 `bot.py` 的 `on_message`；網頁端由分頁頁面的房間（`games/shared/localroom.js` 的 `check`）回答，遊戲頁的介面說明在 `games/shared/gamekit.js`。網頁連上 bot 時會在 hello 裡說明自己能回答這種詢問；更新前就開著、沒重新整理的分頁不會說，bot 就不問，直接拆開。
  - 連鎖店（全台 live house 遊戲會用到）要把品牌和分店一起打，例如 `LegacyTera`、`Legacy Tera`、`Legacy台中`、`Legacy 台中`、`Clash 高雄`、`河岸留言西門紅樓`。品牌有兩間以上分店時，只打品牌名（`Legacy`）不算答案。
  - 訊息會先經過 Unicode NFKC 正規化再切詞，所以全形的英文字、數字、逗號和空白也能用，例如 `Ｓ２Ｏ` 會當成 `S2O`。
  - 比對時忽略空白和大小寫，台、臺視為相同，恒、恆也視為相同（`恒春` 和 `恆春` 是同一個答案）。這套規則在 `textnorm.py`（Python 端）和 `games/shared/norm.js`（瀏覽器端）各有一份，兩邊都用 `games/shared/norm_cases.json` 的案例測試：Python 端跑 pytest，瀏覽器端跑 `tests/js/norm.test.js`。要改規則時三個檔案一起改，改完兩邊的測試都要重跑。
  - 一則最多 10 個答案。含網址、旁邊沒有英文字的數字或符號（例如只打 `346`、`板橋!`）、其他標點或表情的訊息整則不送。
  - 「哈哈」「ok」這類聊天也會被送進遊戲（答錯拿 0 分，嘗試次數會增加，還會被加紅色叉叉），建議開一個專用頻道並設定 `DISCORD_CHANNEL_ID`。
- 每個遊戲各自計分，換遊戲不用 reset。同一個遊戲要重新比一輪時，再用 `!reset`。
- 私訊 bot 的訊息不會被處理。
- 分數存在 `scores.json`，bot 重開不會消失。

## 安裝（WSL Ubuntu）

### 1. 建立 Discord bot

1. 到 https://discord.com/developers/applications 建一個 Application，左側 Bot 頁按 Reset Token 取得 token。
2. 同一頁打開 Privileged Gateway Intents 裡的 Message Content Intent（沒開的話 bot 讀不到訊息內容）。
3. OAuth2 > URL Generator 勾 `bot`，權限勾 View Channels、Send Messages、Read Message History、Add Reactions，用產生的網址把 bot 邀進你的伺服器。

### 2. 設定並啟動 bot

Ubuntu 20.04 內建的 `python3` 是 3.8，太舊，要用 `python3.11`：

```bash
cd ~/code/Game && python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt
```

把 `.env.example` 複製成 `.env`（`cp .env.example .env && chmod 600 .env`），填入 `DISCORD_TOKEN`；想限定頻道就填 `DISCORD_CHANNEL_ID`（Discord 開發者模式下對頻道按右鍵 > 複製頻道 ID）。`.env` 含 token，不要上傳或分享。

```bash
cd ~/code/Game && .venv/bin/python bot.py
```

看到 `bridge listening on ws://127.0.0.1:8765` 與 `logged in as ...` 就是啟動成功。要停止就按 Ctrl+C。bot 自己的遊戲直接用瀏覽器開 `http://127.0.0.1:8766/` 就能玩；只玩 cchsu.tw 的遊戲才需要下面的 userscript。

也可以用 `tools/start_game.sh` 一次做完：它會啟動 bot，等網頁伺服器好了就用預設瀏覽器開遊戲頁；bot 已經在跑時只開網頁。Windows 桌面的「Discord 猜謎遊戲」捷徑執行的就是這支腳本，關掉視窗 bot 就會停止。

### 3. 安裝 userscript

1. Chrome 安裝 Tampermonkey，並依 Tampermonkey 說明在擴充功能頁開啟「允許使用者指令碼」。
2. Tampermonkey > 建立新腳本，把 `dc-bridge.user.js` 全部內容貼上並儲存。
3. 開遊戲網址（行政區遊戲要先選好縣市），例如：
   `https://cchsu.tw/projects/taipei-cities/?c=tpe,ntpc,tyc,tcc,tnn,khh,kee,hsz,hsc,hs,chw,ntn,yln,cyz,cyc,ptz,ttz,hls,ilan,phu,kmt,llj`
   或上面列出的任一個台鐵、捷運、國道網址

更新腳本時（例如 `dc-bridge.user.js` 版本號變了），在 Tampermonkey 打開這個腳本，全部內容換成新版再存檔，然後重新整理遊戲頁。
4. Chrome 第一次可能會問是否允許這個網站存取本機裝置上的應用程式，要按允許；按了封鎖的話，標籤會一直停在 connecting。
5. 頁面右上角出現綠色 `Discord: connected`，bot 終端機也會印出 `game page connected`，就可以開始。

## Discord 指令

每個遊戲的分數分開計算。cchsu.tw 遊戲的名稱就是網址裡 `/projects/` 後面那段：`taipei-cities`、`tra`、`tra-east`、`metro`、`khh_metro`、`freeway`、`freeway3`。bot 自己的遊戲用遊戲代號：`universities`、`highschools`、`world`、`capitals`、`livehouses`、`festivals`。分數分開以前存下來的舊分數放在 `mixed`。

| 指令 | 作用 |
|---|---|
| `!rank` | 顯示目前開著的遊戲前 10 名（分數、答對次數、嘗試次數）與解鎖進度；下面另外列出哭臉排行，也就是誰最常打到別人已經解鎖的答案 |
| `!rank tra` | 顯示指定遊戲的排行 |
| `!rank all` | 顯示總排行：把每個人在所有遊戲的分數加起來排名。分數分開以前的舊分數（`mixed`）不計入 |
| `!reset` | 清空目前開著的遊戲的分數 |
| `!reset tra` | 清空指定遊戲的分數，例如 `!reset mixed` 清掉舊的混合分數 |
| `!reset all` | 清空所有遊戲的分數 |
| `!help` | 顯示用法與遊戲代號（`universities`、`highschools`、`world`、`capitals`、`livehouses`、`festivals` 和 cchsu.tw 的各遊戲） |

`!reset` 系列只有具「管理伺服器」權限的人能用。全部解鎖時，bot 會自動貼出該遊戲的最終排行榜。在分頁頁面切換遊戲時，「目前開著的遊戲」會跟著換成目前顯示的分頁。

## 注意事項

- 瀏覽器同時只能有一個分頁連線到 bot。開第二個遊戲分頁時，舊分頁會顯示被接手：cchsu.tw 的 userscript 標籤寫 `another tab took over`；分頁頁面和單獨開的 `/universities/` 寫「其他分頁接手中，切回這頁會接回來」。切回舊分頁，它會自動把連線搶回來。分頁頁面（`http://127.0.0.1:8766/`）算一個瀏覽器分頁，它裡面切換遊戲不會互相搶連線；但另外單獨開 `/universities/` 的話，就是第二個分頁，會和它輪流搶。
- 頁面沒開或腳本沒裝時，bot 會在頻道提示一次（每 60 秒最多一次），並在終端機留下 log。
- 遊戲分頁被 Chrome 凍結（Memory Saver）時答案會延遲；晚到的結果仍會記分給原本答題的人。建議把遊戲分頁留在畫面上，或在 Chrome 設定把 cchsu.tw 加進「一律保持啟用」。
- 主持人自己也可以在網頁上照常輸入；腳本會保留輸入框裡打到一半的字，注音組字中會等組完再送。
- 在分頁頁面按 F5（或重新整理整個分頁）會清空所有遊戲的進度，但 Discord 的分數不會跟著清，同一個遊戲要重新比賽就用 `!reset`。遊戲要從頭玩，按成績單上的「再考一次」（大專校院）或「再玩一次」（live house、音樂祭）。成績單在交卷後出現（全部找到時會自動交卷）；按 Esc 或點成績單外面把它關掉之後就叫不回來，公布解答後它也會關掉。沒有成績單時要重玩，只能重新整理整個分頁，所有遊戲的進度都會歸零。
- bot 的訊息是英文；想改中文可以直接改 `bot.py` 裡的字串。

## 測試

```bash
cd ~/code/Game && .venv/bin/python -m pytest -q
```

測試只綁定 bridge 的 port 18765（網頁部分用測試伺服器自己挑的空閒 port），不會動到 bot 的 8765／8766。dev server 預設也用 18765，所以 dev server 開著的時候不要跑 pytest。

JS 測試用 Node 內建的測試框架，涵蓋答案比對（各遊戲的 `rules.js`、`norm.js`）、把聊天訊息拆成答案（`guesswords.js`）和房間（`localroom.js`），在 repo 根目錄執行：

```powershell
node --test "tests/js/*.test.js"
```

這台機器的 Node 只裝在 Windows，WSL 裡沒有 Node，也不能從 WSL 呼叫 Windows 的程式，所以 JS 測試要在 Windows PowerShell 跑，工作目錄切到這個 repo（WSL 路徑 `\\wsl.localhost\ubuntu-20.04\home\camel0311\code\Game`）。pytest 仍在 WSL 跑。

## bot 自己的遊戲（分頁頁面）

啟動 bot 後，用瀏覽器開 `http://127.0.0.1:8766/`。

- 上方一排分頁，每個分頁是一個遊戲，各放在自己的 iframe 裡。點分頁就切換，網址最後的 `#universities` 這類 hash 會跟著變成目前的遊戲，所以可以直接用 `http://127.0.0.1:8766/#universities` 開某個遊戲。
- 遊戲的答案比對和進度都放在分頁頁面的房間（`games/shared/localroom.js`），遊戲頁只負責顯示房間的狀態，並把主持人的操作（作答、要提示、交卷、公布、重新開始）送回房間。每個遊戲的進度在分頁頁面開著的期間都會保留，切到別的分頁再切回來不會重來。
- 在遊戲的 iframe 裡按 F5，桌面瀏覽器會重新整理整個分頁，房間跟著重建，所有遊戲的進度都歸零（Discord 的分數不受影響）。只重新載入遊戲 iframe 本身（例如按成績單上的「再考一次」或「再玩一次」後，遊戲重新載入自己的頁面）時，遊戲會從房間還原。要重新玩一個遊戲，按成績單上的「再考一次」或「再玩一次」；成績單只在交卷後出現，關掉或公布解答之後就沒有了，這時只能重新整理整個分頁（見上面「注意事項」）。
- 每個遊戲資料夾要有 `index.html`、`game.js`（設定 `window.gameView`）、`rules.js`、`answers.json` 和 `public.json`。分頁頁面載入 `<遊戲路徑>rules.js` 和 `<遊戲路徑>answers.json` 建房間；遊戲頁自己只讀 `public.json`（沒有名稱和別名），所以除了作答說明裡舉的例子（例如大專校院說明裡的臺大、北科），解鎖前頁面裡看不到答案。
- 沒有顯示在畫面上的遊戲，計時會暫停，切回來才繼續。
- 還沒做好的遊戲，分頁上標「製作中」，不能點。目前可以玩的有全台大專校院、全台 live house 和全台音樂祭。
- Discord 的答案會送進目前顯示的那個遊戲。分頁頁面只有一條 Discord 連線，切換遊戲時會告訴 bot 現在是哪個遊戲，所以 `!rank` 看的是目前的分頁。連線狀態由各遊戲自己顯示（大專校院在右上角）。
- 單獨開 `http://127.0.0.1:8766/universities/` 仍然可以用，它會自己連 Discord，不需要分頁頁面。這時要注意上面「注意事項」說的：同時只有一個瀏覽器分頁拿得到連線。

## 全台大專校院大挑戰

bot 自己提供的地圖遊戲，玩法跟 cchsu.tw 的遊戲一樣：在地圖上打校名解鎖、計時、交卷看成績單。介面是另外設計的，不是複製 cchsu.tw。

- 開法：啟動 bot 後，用瀏覽器開 `http://127.0.0.1:8766/`（沒指定的話，開頁面會停在第一個做好的遊戲，目前就是這個遊戲的分頁；也可以直接用 `http://127.0.0.1:8766/#universities`）。右上角顯示「Discord：已連線」就能接 Discord 的答案，不需要 Tampermonkey。只想開這個遊戲時，`http://127.0.0.1:8766/universities/` 也可以。
- 題目：教育部 114 學年度大專校院名錄，共 139 所。大學 73 所（含學院）、科技大學 54 所（含技術學院）、專科 12 所（含 10 所護專）。軍警校院與空中大學不在這份名錄裡，所以沒有收。
- 可以打的名字：全名、去掉「國立」、去掉「大學／科技大學／專科學校」，加上常用簡稱（臺大、師大、北科、朝陽科大、馬偕護專等）。台、臺都算。同一個名字如果可能指兩所學校（例如「臺北」），就不算答案。
- 分數用 `universities` 這個名稱，和其他遊戲分開算，例如 `!rank universities`。
- 地圖上每所學校只標主校區（教育部名錄登記的地址那一校區）。

畫面說明（設計主題是大考電腦答案卡，適合分享到 Discord 直播）：

- 地圖：每所學校是一個劃記格，找到就塗滿；大學是鉛筆黑、科大是原子筆藍、專科是綠墨水。右上角可以一鍵切到全台、雙北、北部、中部、南部、東部，滑鼠滾輪或拖曳也能縮放。滑鼠停在已找到的學校上會顯示校名、縣市和答題人。標籤會自動選學校點的右、左、上、下其中一個空位擺放，擺不下的先藏起來，放大後就會出現；放大時左上角的金門小框會暫時隱藏，免得蓋住學校。
- 答對時：地圖上方跳出紅筆打勾的提示（校名和答題人），學校位置出現一圈漣漪。
- 右側答案卡：上方是已劃記數量和作答欄；「劃記區」每所學校一格，依類別由北到南排列；「本場排行」列出這一局誰找到最多；「即時作答」列出最近六筆答案（Discord 和頁面上輸入的都算）。
- 快速鍵：`/` 回到輸入框，`Esc` 清空輸入或關閉成績單。
- 交卷或全部找到後會出現成績通知單：各類別數量、依百分比換算的學測級分（0–15）、評語，可以一鍵複製成績貼到 Discord。公布解答後，地圖和劃記區會用虛線標出沒找到的學校，答案卡最下方也會列出清單。
- 系統設定為減少動態效果時，動畫會關掉。

### 改資料

- 加簡稱：編輯 `data/university_aliases.json`。
- 修正座標：編輯 `data/coord_overrides.json`，每一筆都要寫來源。
- 改完重新產生 `games/universities/answers.json` 和 `public.json`：

```bash
cd ~/code/Game && .venv/bin/python tools/build_universities.py
```

建置腳本會檢查每所學校的座標是否落在名錄登記的縣市內，不在的話會報錯並中止。測試（`tests/test_universities.py`）也會確認 139 所、各類別數量、簡稱沒有重複。

### 資料來源與授權

- 學校名錄：教育部統計處「大專校院名錄」114 學年度（`stats.moe.gov.tw/files/school/114/u1_new.ods`），政府資料開放授權條款第 1 版。原始檔在 `data/raw/moe_u1_114.csv`。
- 座標：大多數來自 Wikidata（CC0），原始查詢結果在 `data/raw/wikidata_higher_ed_tw.json`。Wikidata 沒有座標或座標落在分校區的 9 所，改用 OpenStreetMap 的資料（© OpenStreetMap contributors，ODbL），來源逐筆記在 `data/coord_overrides.json`。
- 縣市邊界：taiwan-atlas（內政部國土測繪中心資料，MIT 授權，`games/universities/LICENSE-taiwan-atlas.txt`）。

## 全台 live house

bot 自己提供的地圖遊戲，題目是台灣的 live house、大型演出場館、常辦演唱會的巨蛋與體育館，以及有固定演出的酒吧和咖啡廳，題目數量以名單為準。在輸入框打場地名稱，答對就收下一張票根，放進右邊的票根夾。介面主題是深色場館加舞台燈光，票根是印在米色紙上的票，有類型色帶、撕線和依找到順序編號的副券。

- 開法：啟動 bot 後，用瀏覽器開 `http://127.0.0.1:8766/`，點「全台 live house」分頁，也可以直接用 `http://127.0.0.1:8766/#livehouses`。直接開 `http://127.0.0.1:8766/livehouses/` 時，同樣只有一個瀏覽器分頁拿得到 Discord 連線。
- 玩法：全名、簡稱、英文名都可以，忽略空白和大小寫，台和臺視為相同。常見的短名會自動接受，不必列在名單裡：去掉「Live House」「展演空間」「酒吧」「咖啡館」等字尾、去掉開頭的縣市名，以及中英文並列名稱的其中一半，例如 `大巨蛋`（臺北大巨蛋）、`左輪手槍`（Revolver 左輪手槍）。兩個以上場地共用的短名，或會讓提示直接洩題的短名，不算答案。答對 1 分，沒有 Bonus 題。地圖上的點依類型分色也分形狀（Live house 圓、大型場館菱形、巨蛋體育館方、酒吧咖啡廳三角），空心是待答，實心是已找到。金門縣有一間場地，畫在左上角的小框裡；放大地圖後小框會淡出，縮回全台就看得到。
- 連鎖分店：兩間以上分店的品牌，要把品牌和分店一起打，例如 `LegacyTera`、`Legacy Tera`、`Legacy台中`、`Clash 高雄`，有沒有空白、中英混寫都可以。目前有三個這種品牌：Legacy、Clash（高雄、新北）、LIVE WAREHOUSE（大庫、小庫；單打 `大庫`、`小庫` 也算）。只打品牌名（例如 `Legacy`）不算答案，頁面會提示「請打分店名，例如 LegacyMAX」，回給 bot 的狀態是 `wrong`。品牌只有一間店時，品牌名直接算。
- 提示：點地圖上還沒答出的點，越點越多，順序是類型與地區、第一個字與字數、地址（到門牌號），提示不扣分。臺北一帶很密，同一棟建築的場地會在放大時排成小圓環，雙北和臺北市的快速切換按鈕可以直接放大到市區。
- 資料檔：`games/livehouses/answers.json` 和 `public.json` 由 `tools/build_livehouses.py` 從 `data/review/livehouses.csv`（只收 `keep` 為 `Y` 的列）和 `data/livehouse_coords.json` 產生，不要手動編輯。名單還沒有經過審核，審完後重新執行建置即可更新遊戲：

```
cd ~/code/Game && .venv/bin/python tools/build_livehouses.py
```

- 縣市邊界：taiwan-atlas（內政部國土測繪中心資料，MIT 授權，`games/livehouses/LICENSE-taiwan-atlas.txt`）。

## 全台音樂祭

bot 自己提供的地圖遊戲，題目是歷年在台灣辦過的音樂祭，已停辦的也算。在輸入框打音樂祭的名字，答對就收下一條手環，掛到左邊的手環架上。介面主題是手環收藏，適合分享到 Discord 直播。

- 開法：啟動 bot 後，用瀏覽器開 `http://127.0.0.1:8766/`，點「全台音樂祭」分頁，也可以直接用 `http://127.0.0.1:8766/#festivals`。頁面上 Discord 欄顯示「已連線」就能接 Discord 的答案，不需要 Tampermonkey。只想開這個遊戲時，`http://127.0.0.1:8766/festivals/` 也可以，這時同樣要注意前面「注意事項」說的：同時只有一個瀏覽器分頁拿得到連線。
- 題目：99 題，在地圖上是空心點。「手環」欄的「找到 / 總數」只算這 99 題。
- Bonus 題：另有 18 題，是 `data/review/festivals.csv` 裡 `keep` 為 `N` 的列。Bonus 題不算進總數，地圖和手環架上都看不到，有人答對後才會出現（地圖上是星形的點，手環上有 BONUS 標記），數量另外顯示在「Bonus」欄。公布解答後，沒答出的 Bonus 題只會出現在地圖和「沒找到的」清單。
- 計分：正式題答對 1 分，Bonus 題答對 2 分，Discord 排行榜用同樣的分數。分數用 `festivals` 這個名稱，和其他遊戲分開算，例如 `!rank festivals`。
- 交卷：99 題都找到時會自動交卷（和大專校院一樣），也可以按「交卷」。交卷後不能再作答，所以還沒答出的 Bonus 題只能用「公布解答」看。
- 提示：點地圖上還沒答出的空心點（或用 Tab 移到點上按 Enter 或空白鍵），旁邊會出現提示卡。第一次點是年份與類型，例如「2019 年起，獨立音樂」；再點一次多出第一個字與字數，例如 `浮○○`；第三次再多出場地。提示免費，用過提示答對照樣得分。已經答出的點和 Bonus 題沒有提示，交卷或公布解答後所有的點都不再給提示。
- 可以打的名字：全名、簡稱、英文名都可以，例如 `春吶`（春天吶喊）、`大港`（大港開唱）、`Megaport`、`飄遊者`（漂遊者森林音樂祭）。常見的短名也會自動接受，例如 `濱海`（濱海搖滾音樂祭）、`新月沙灣`（新月沙灣海洋音樂祭），音樂祭、音樂節、音樂季三種結尾也可以互換；兩個以上音樂祭共用的短名不算答案。比對規則同前面「運作方式」：忽略空白和大小寫，台、臺和恒、恆視為相同。答案有三個來源：`festivals.csv` 的 `name` 和 `aliases`，加上 `data/festival_aliases.csv` 的 `extra_aliases`（見下面「別名清單」）。
- 歧義答案：一個答案如果同時對得到兩個以上的音樂祭，建置時會從這些音樂祭都移掉，不算答案。目前沒有這種情況。想讓其中一個音樂祭留著這個別名，就把它從另一列刪掉（`data/festival_aliases.csv`）。別名和另一個音樂祭的名稱一樣時，建置會直接報錯，名稱不會被移掉。

畫面說明：

- 地圖：每個音樂祭一個點，標在歷年最常舉辦的地點；距離很近（數百公尺內）的點會排成一小圈，免得疊在一起。待答是空心點，找到後塗滿，仍在辦、已停辦和 Bonus 的顏色不同，圖例在地圖下方。地圖下方有一排按鈕，可以一鍵切到全台、雙北、北部、中部、南部、東部；縮放按鈕 + 和 −、滑鼠滾輪或拖曳也能縮放。金門縣和連江縣都沒有音樂祭，所以沒畫。滑鼠停在已找到的點上會顯示名稱、縣市、年份和答題人。
- 答對時：地圖上跳出一條手環（名稱和答題人，Bonus 題加標記），該點位置出現一圈漣漪。
- 左側手環架：每找到一個就多一條手環，最新的在最上面。已停辦的手環褪色，並印上最後一屆的年份。有圖片的手環見下面「手環圖片」。視窗比較窄時，手環架會移到地圖下方。
- 右側下方：「本場排行」列出這一局分數最高的前五名（Bonus 題一題 2 分），「即時作答」列出最近六筆答案（Discord 和頁面上輸入的都算）。
- 快速鍵：`/` 回到輸入框，`Esc` 清空輸入、關閉提示卡或成績單。
- 交卷或全部找到後會出現收藏成績單：仍在辦、已停辦各找到幾個和合計，Bonus 另計，不計入總數，再依完成百分比給一句評語，可以一鍵複製成績貼到 Discord。公布解答後，沒找到的音樂祭在地圖上改用虛線空心點標出（Bonus 題也會出現），右側最下方也列出清單。
- 系統設定為減少動態效果時，動畫會關掉。

### 改資料

- 題目與 Bonus：編輯 `data/review/festivals.csv`。`keep` 為 `Y` 是正式題，`N` 是 Bonus 題。欄位說明見下面「名單審核」一節。
- 別名：編輯 `data/festival_aliases.csv`，見下面「別名清單」。
- 座標：編輯 `data/festival_coords.json`。新增音樂祭時這裡也要補一筆，沒有座標的話建置會報錯。
- 改完重新產生 `games/festivals/answers.json` 和 `public.json`：

```bash
cd ~/code/Game && .venv/bin/python tools/build_festivals.py
```

建置腳本會把問題一次列完才中止，中止時不會寫出檔案。它檢查的項目：

- 一個答案屬於兩個以上的音樂祭時，從這些音樂祭都移掉，並在輸出裡列出。移掉之後某個音樂祭一個答案都不剩，就報錯。想讓其中一個音樂祭留著這個別名，就把它從另一列刪掉（`data/festival_aliases.csv`）。別名和另一個音樂祭的名稱一樣時不適用這條：名稱不會被移掉，建置直接報錯，訊息會寫出兩個音樂祭的 id，把那個別名刪掉即可。
- 每個音樂祭至少要有一個能原樣在 Discord 打出來的答案，也就是 `parse_guesses` 讀出來要和原文一樣。例如 `這牆 The Wall` 這種中英文之間有空白的寫法，要靠 bot 先問過網頁才會合成一個答案，這項檢查不算它。
- 每個音樂祭都要有座標，而且座標要落在 `city` 欄的縣市內。
- 欄位本身也會檢查：`id` 不能空白或重複，`name` 和 `main_venue`（第三則提示）不能空白，`genre`、`status`、`keep` 要是允許的值，`first_year`、`last_year` 要是四位數的年份而且 `last_year` 不早於 `first_year`，`city` 要是地圖上有的縣市。
- `festival_aliases.csv` 裡的 `id` 都要存在於 `festivals.csv`。
- 檔案本身讀得進來：CSV 沒有存成 UTF-8（例如 Excel 選了一般的 CSV），或 `festival_coords.json` 有 JSON 語法錯誤（例如多一個逗號）、最外層不是物件時，錯誤訊息開頭會寫出檔名；CSV 的訊息還會提醒改選「CSV UTF-8（逗號分隔）」。

成功時會印出被移掉的歧義答案（沒有的話印 `no ambiguous answers`）和總數，例如 `wrote 117 festivals (99 regular, 18 bonus)`。改了 CSV 或座標卻沒重新建置的話，`tests/test_festivals.py` 會失敗，因為它會檢查 `answers.json` 和重新建置的結果一致。

### 手環圖片

手環架上和答對時跳出的手環，有圖片的音樂祭會把圖片印在手環上：用最新一屆的官方主視覺，找得到手環照片時用手環照片。沒有圖片的音樂祭沿用類型顏色。已停辦的手環圖片轉成灰階，Bonus 題疊上全像箔紋。每張圖的種類、屆數、圖片網址和來源頁面都記在 `data/festival_images.json`。

新增或替換一張圖：

1. 把 WebP 檔放到 `games/festivals/img/<id>.webp`（長邊建議不超過 720 px）。
2. 在 `data/festival_images.json` 新增或修改該 id 的紀錄：`kind` 是 `kv`（主視覺）或 `wristband`（手環照片），另有 `edition_year`、`image_url`、`source_page`。圖片裁切位置不理想時，加上 `pos`（CSS 的 `object-position`，例如 `center 30%`）調整。
3. 重新建置：

```bash
cd ~/code/Game && .venv/bin/python tools/build_festivals.py
```

建置會檢查：紀錄的 id 要在 `festivals.csv` 裡，`kind` 要是 `kv` 或 `wristband`，有紀錄就要有對應的 `.webp` 檔，`img/` 裡的 `.webp` 檔也都要有紀錄（沒有紀錄的圖永遠不會顯示，視為錯誤）。圖片載入失敗時，頁面會在 console 記錄錯誤，並改回類型顏色的手環。

這些圖片的著作權屬於各音樂祭與主辦單位。供自己群組的直播使用沒有問題；要用在公開或商業的場合之前，請先確認授權。

### 別名清單

`data/festival_aliases.csv` 放名單以外另外加的簡單好打的別名，每個音樂祭一列。內容是研究者自動產生的，例如去掉「音樂祭」「音樂節」字尾、常見簡稱、同音或常見錯字（`飄遊者`）、英文簡稱，請你審過：不要的別名刪掉，漏掉的補上。用 Excel 開啟和存檔的注意事項同下面「名單審核」一節，存檔要選 CSV UTF-8。

- `id`：對應 `festivals.csv` 的 `id`，必填。
- `extra_aliases`：額外的別名，用 `|` 分開。
- `name`、`keep`、`typeable_existing`、`notes`：給審核時對照用。`name` 和 `keep` 是這一列對應的音樂祭與題型；`typeable_existing` 是這個音樂祭在 `festivals.csv` 裡原本就能原樣在 Discord 打出來的名稱和別名；`notes` 是備註，例如某個別名為什麼沒加。

建置只讀 `id` 和 `extra_aliases` 兩欄，其他欄位改了不影響遊戲。改完要重新執行上面的建置指令。

### 資料來源與授權

- 音樂祭名單：研究者從公開資料整理，來源網址逐列記在 `data/review/festivals.csv` 的 `sources` 欄，共 117 列（99 題正式題，18 題 Bonus）。
- 座標：`data/festival_coords.json`，格式是 `{id: {lat, lon, precision, source}}`，每個音樂祭一筆。座標由研究者逐筆從 OpenStreetMap（用 Nominatim 查詢，© OpenStreetMap contributors，ODbL）和 Wikidata（CC0）查出，來源記在每一筆的 `source`。`precision` 表示座標有多準：
  - `venue`：場地本身的座標，目前 103 筆。
  - `area`：查不到確切的場地座標（場地已拆除、散在很多處，或兩邊都沒收錄），改用附近地點或所在區域的中心點，目前 14 筆。
  - `city`：完全查不到時才用縣市政府所在地，目前 0 筆。
- 縣市邊界：和大專校院遊戲相同，taiwan-atlas（內政部國土測繪中心資料，MIT 授權，`games/festivals/LICENSE-taiwan-atlas.txt`）。

## 本機試頁面（dev server）

`tools/dev_server.py` 只開網頁和 bridge，不連 Discord，用來在本機試遊戲頁面，不會動到 `scores.json`。預設用 18765（bridge）和 18766（網頁），不會佔用 bot 的 8765／8766，所以 bot 開著也能同時跑。

```bash
cd ~/code/Game && .venv/bin/python tools/dev_server.py --with-fake-game --replay 甲:Alice
```

然後用瀏覽器開 `http://127.0.0.1:18766/?ws=18765#fake`（`?ws=` 是告訴頁面 bridge 的 port，用了其他 port 就跟著改；`#fake` 讓頁面直接停在「測試遊戲」分頁）。答案一律送進目前顯示的分頁，所以如果頁面停在別的分頁，`甲` 會被送進那個遊戲而答錯；這時切到「測試遊戲」，再對 pid 送 `kill -USR1 <pid>` 重送一次。終端機會印出 dev server 的 pid，頁面每次切換遊戲，以及每個答案的結果都會印出一行。要停止就按 Ctrl+C，或對 pid 用 `kill`。

參數：

| 參數 | 作用 |
|---|---|
| `--ws-port` | bridge port，預設 18765 |
| `--web-port` | 網頁 port，預設 18766 |
| `--with-fake-game` | 多一個「測試遊戲」分頁（內容在 `tests/fixtures/fake_game`，也是 `gameView` 頁，答案是 `甲`、`乙`），用來試分頁框架本身。網址加 `?slow=1` 會讓遊戲頁晚 3 秒才載入完成，加 `?fail=1` 會讓它載入失敗；這兩種情況下，replay 的答案分別得到 `game is loading` 和 `game failed to load`。啟動時會把 `games/` 複製到暫存資料夾，所以改了 `games/` 底下的檔案要重開 dev server |
| `--replay TEXT:AUTHOR ...` | 每次有頁面連上來，就依序把這些答案送給頁面，像是 Discord 上有人打字。TEXT 是答案，AUTHOR 是發話者名字（以最後一個冒號分開），可以寫多組：`--replay 台大:Alice 師大:Bob` |
| `--replay-interval` | 兩個答案之間隔幾秒，預設 2 |

dev server 開著時，對它的 pid 送 `kill -USR1 <pid>` 可以不用重新連線，直接把 `--replay` 的答案再送一次。

## 名單審核（live house、音樂祭）

全台 live house 和全台音樂祭兩個遊戲沒有官方名單。名單先由研究者從公開資料整理成 CSV，再由你審核。檔案在：

- `data/review/livehouses.csv`
- `data/review/festivals.csv`

live house 的遊戲已經用還沒審核的名單做出來了（見「全台 live house」一節），審核時修改 `livehouses.csv` 後重新執行建置，遊戲就會更新。音樂祭的名單已經審核完，做成遊戲了（見「全台音樂祭」一節），`festivals.csv` 現在是題目的來源。這份檔案裡 `keep` 為 `N` 的列不是被剔除，而是變成 Bonus 題；下面「怎麼審核」的步驟以 live house 為主，欄位說明兩個檔案都適用。

用 Excel、Google 試算表或文字編輯器都可以開。兩個檔案開頭帶有 UTF-8 BOM，所以 Excel 直接開啟中文不會變亂碼。用 Excel 存檔時要選「CSV UTF-8（逗號分隔）」，選其他 CSV 格式中文會變亂碼。Excel 可能把 `checked_on` 的 `2026-11-02` 改寫成 `2026/11/2`，檢查工具兩種寫法都接受。內容有逗號的欄位，試算表會自動加引號，手動編輯文字檔時要自己加雙引號。

### 怎麼審核

1. 一列是一個場地（或音樂祭）。看 `name`、地點、`evidence`（或 `sources`）是不是合理。
2. 不該收的列：把 `keep` 改成 `N`，或整列刪掉（音樂祭的 `N` 是 Bonus 題）。
3. 漏掉的場地或音樂祭：在檔案最後補一列。`id` 不能和其他列重複，照現有格式編號就好。
4. `uncertain` 是 `Y` 的列，是研究者沒辦法完全確認的，原因寫在 `notes`。請優先看這些列。查清楚之後可以改成 `N`，或把 `keep` 改成 `N`。
5. 改完用下面的指令檢查，通過才算完成。有錯誤的話，訊息會寫第幾行、哪個欄位、哪裡不對。

```bash
cd ~/code/Game && .venv/bin/python tools/validate_review_lists.py data/review/livehouses.csv data/review/festivals.csv
```

`keep` 是 `N` 的列也會被檢查，所以這些列的欄位一樣要填對，或乾脆刪掉。

### 兩個檔案共通的欄位

- `id`：這一列的代號，不能重複。
- `name`：這間場地（或這個音樂祭）通用的名稱。
- `aliases`：其他稱呼（簡稱、英文名、舊名），用 `|` 分開，例如 `Legacy Taipei|LegacyTaipei`。可以留空。
- `city`：縣市，22 個縣市之一，一律寫「臺」，例如 `臺北市`。
- `sources`：來源網址，至少一個 http(s) 網址，多個用 `|` 分開。
- `uncertain`：`Y` 表示這一列有沒查證清楚的地方，`N` 表示查證過了。
- `keep`：`Y` 表示收進遊戲，`N` 表示不收（音樂祭的 `N` 是 Bonus 題）。
- `notes`：備註，自由填寫，不影響檢查。

name 和 aliases 記的是這間場地或音樂祭平常被稱呼的名字，不是每一個都能原樣在 Discord 打出來。例如中文和英文之間有空白（`這牆 The Wall`）會被切成兩個答案；含日文假名的訊息整則會被忽略。做遊戲時，建置腳本（`tools/build_festivals.py`、`tools/build_livehouses.py`）會檢查每一筆至少有一個打得出來的答案。所以審核時只要確認名稱和別名正確、完整就好；順手補上一個單純好打的別名也歡迎，但不必須。

name 和 aliases 比對時會忽略大小寫、空白，以及台和臺的差別。整份檔案裡，兩列不能有相同的 name 或 alias，一列自己的 aliases 重複自己的 name 則沒關係。

### livehouses.csv 專有的欄位

- `brand`、`branch`：連鎖店的品牌和分店，例如 `Legacy` 和 `Taipei`。不是連鎖店就留空。填了 brand 就一定要填 branch。
- `category`：場地類型，四種之一：`livehouse`（專門的 live house 與展演空間）、`large_venue`（大型演出場館）、`arena`（巨蛋、體育館、展覽館）、`bar`（有固定演出的酒吧、咖啡店、爵士吧）。
- `address`：地址。
- `evidence`：判斷這間還在營業、常辦演出的依據，例如近期節目表上的日期。
- `checked_on`：確認這份依據的日期，格式 `YYYY-MM-DD`（Excel 存成 `2026/11/2` 這種寫法也可以）。

連鎖店的規則：玩家要把品牌和分店連在一起打（`LegacyTera`、`Legacy台中`），所以品牌連著分店的字串（brand 加 branch）會被當成這一列的答案。

- 同一個品牌有兩列以上時，單獨的品牌名（例如 `Legacy`）不能出現在任何一列的 `name` 或 `aliases`，因為只打品牌名不算答案。品牌只有一列時才可以。
- brand 加 branch 連起來的字串不能和別列相同，也不能是別列的 name 或 alias。

### festivals.csv 專有的欄位

- `genre`：類型，九種之一：`rock`、`indie`、`electronic`、`jazz`、`indigenous`、`pop`、`hiphop`、`mixed`、`other`。
- `main_venue`：歷年最常舉辦的地點。
- `first_year`、`last_year`：首屆和最後一屆的年份（四位數，1980 到 2026）。last_year 不能比 first_year 早。
- `status`：`active`（仍在辦）或 `ended`（已停辦）。標 `active` 的話，last_year 至少要是 2024。

## 公開版開發（Cloudflare）

公開版跑在 Cloudflare Workers 上，用 wrangler 在本機模擬。WSL 的 Ubuntu 20.04 太舊，workerd 在上面跑不起來，而且 WSL 裡沒有 Node，所以 Node 相關指令一律用 Windows 的 Node（v24）。Windows 要先把 WSL 的檔案系統對應成磁碟機，之後 npm、npx、node 都在這個磁碟機底下執行：

```powershell
net use W: \\wsl.localhost\Ubuntu-20.04 /persistent:no
Set-Location W:\home\camel0311\code\Game
npm install
```

Python 與 git 照舊在 WSL 裡跑。

三個指令（都在 `W:\home\camel0311\code\Game` 底下）：

```powershell
npx vitest run                  # Worker 測試（tests/worker），在 workerd 裡執行
node --test "tests/js/*.test.js"  # 純 JS 測試
npx wrangler dev --infer-origin-from-routes=false  # 本機起 Worker，預設 http://127.0.0.1:8787
```

也可以用 `npm run test:worker` 與 `npm run dev`；`npm run dev` 已經加上 `--infer-origin-from-routes=false`，和上面第三行相同。`package.json` 的 `engines` 寫 Node 22 以上（測試用到 `globSync`）。

`--infer-origin-from-routes=false` 的原因：`wrangler.jsonc` 設了測試網域的 `routes`（Custom Domain，見「部署測試環境」）之後，`wrangler dev` 預設會把 Worker 看到的網址換成 `http://game-beta.camel0311.dev`，房間的觀眾與主持人網址就會指向測試網域，而不是本機。加上這個參數，Worker 看到的仍是本機的網址（經過 cloudflared 時是 tunnel 的網址）。本機的 `wrangler dev` 一律要加。

`.dev.vars` 一定要在第一次跑 wrangler 或 vitest 之前建好，而且不進版控（已列在 `.gitignore`）。原因是 `.dev.vars` 不存在時，wrangler 會退而去讀 `.env`，那裡放的是獨立 bot 的真實 Discord token，會被載進本機的 Worker。建立方式，在 `W:\home\camel0311\code\Game` 底下：

```powershell
Set-Content -Path .dev.vars -Value 'DEV_MODE=1'
```

（或在 WSL 裡執行 `printf 'DEV_MODE=1\n' > .dev.vars`。）內容只要這一行，之後依賴 `DEV_MODE` 的開發用路徑（`/dev/*`）才會開。vitest 另外把 `DISCORD_TOKEN` 固定成空字串，測試不會用到真正的 token。

在 UNC 對應的磁碟機上跑 wrangler dev 有三個已知狀況：

- 檔案監看失敗（`EISDIR ... watch`）：啟動前設 `$env:CHOKIDAR_USEPOLLING = '1'`。
- SQLite 鎖定失敗（`SQLITE_BUSY`）：加 `--persist-to` 指向 Windows 本機的資料夾，例如 `npx wrangler dev --infer-origin-from-routes=false --persist-to C:\Temp\wstate`。
- Windows 上多個 dev server 可以同時綁同一個 port，curl 可能打到別人的伺服器；用冷門的 `--port` 與 `--inspector-port`，並確認 `Get-NetTCPConnection -LocalPort <port>` 的行程是自己的。

靜態檔來自 `games/`。`games/.assetsignore` 讓 `answers.json` 不會被當成靜態檔送出，`games/_headers` 對所有路徑加 `X-Frame-Options` 與 `frame-ancestors`；Worker 自己回應的內容由 `worker/index.js` 補同樣的標頭。

### 開發用的假 Discord 輸入

`.dev.vars` 有 `DEV_MODE=1` 時，Worker 多出三條 `/dev/` 路徑，用來不經 Discord 試房間；沒設時這些路徑都回 404。沒有 `DISCORD_TOKEN`（或值是空字串）時，Worker 不會呼叫 Discord，而是把 REST 呼叫交給 `worker/discord.js` 的 `devRecorder` 記在記憶體裡，可用下面的 `GET /dev/rooms/<code>/discord` 查看。

`DISCORD_TOKEN` 不是空字串時，這三條路徑會自動關閉（一律回 404，`DEV_MODE=1` 也一樣），所以開著 cloudflared tunnel 時，帶著真 token 的 Worker 不會把開發路徑開到公開網址。本機流程（`.dev.vars` 只有 `DEV_MODE=1`）照常可用；接過測試 application 之後要再用，就把 `.dev.vars` 的 `DISCORD_TOKEN` 那一行拿掉，再重新啟動 `wrangler dev`。

- `POST /dev/rooms`：建立房間，body 可帶 `guildId`、`channelId`、`game`，回 `{ code, viewerUrl, hostUrl }`。
- `POST /dev/rooms/<code>/messages`：以 `{ authorId, name, content, messageId }` 送一則聊天訊息，回 `{ statuses, ignored }`。
- `GET /dev/rooms/<code>/discord`：列出這個房間原本會送給 Discord 的 reaction 與訊息。

`POST /dev/rooms` 在 Room DO 開房失敗時，會先關掉 D1 裡剛建的那一筆，再回 500 與 `{ "error": "the room could not be opened" }`。

本機的 D1 一開始沒有資料表，沒建好的話 `POST /dev/rooms` 會因為 `no such table: rooms` 回 500。第一次使用前先套用 migration，`--persist-to` 要和 `npx wrangler dev` 用同一個資料夾，否則開發伺服器看不到資料表；每個 persist 資料夾只需要做一次：

```powershell
npx wrangler d1 migrations apply quiz-rooms --local --persist-to C:\Temp\wstate
```

`tools/cf_replay.mjs` 把上面的流程包起來（先用同一個 `--persist-to` 啟動 `npx wrangler dev`，另開一個終端機；`--base` 要對應 wrangler 實際的網址與 port）：

```powershell
node tools/cf_replay.mjs [--base http://127.0.0.1:8787] [--game universities] [--delay 1000] "政大:Alice" "清大:Bob"
```

它建立房間、印出觀眾與主持人網址，按 Enter 後每隔 `--delay` 毫秒送一則，並印出每則的結果（`statuses=correct` 等）。格式比照 `tools/dev_server.py --replay`。

### 本機試玩公開房間

不接 Discord 也能完整走過一場公開房間。以下用 `C:\Temp\wstate` 當 persist 資料夾，port 用 18431（8787 常被別的程式占用，先用 `Get-NetTCPConnection -LocalPort 18431` 確認沒人用）。

1. 啟動 Worker（PowerShell，工作目錄 `W:\home\camel0311\code\Game`；persist 資料夾第一次要先套用 D1 migration，見上一節；`--infer-origin-from-routes=false` 的原因見「公開版開發（Cloudflare）」）：

   ```powershell
   $env:CHOKIDAR_USEPOLLING = '1'
   npx wrangler dev --infer-origin-from-routes=false --port 18431 --inspector-port 19431 --persist-to C:\Temp\wstate
   ```

2. 另開一個終端機建立房間並送答案：

   ```powershell
   node tools/cf_replay.mjs --base http://127.0.0.1:18431 "政大:Alice" "清大:Bob"
   ```

   它印出觀眾網址（`/r/<房間碼>`）與主持人網址（多一段 `#host=...`），先不要按 Enter。
3. 瀏覽器分頁各開一個：觀眾網址看到的只有地圖、排行與即時作答，沒有作答欄、公布解答、交卷、再玩一次；主持人網址則都有。主持人頁一打開，網址列的 `#host=...` 就會消失（密鑰改存在這個分頁的 sessionStorage），分享畫面時看不到；重新整理仍是主持人頁，關掉分頁後要用原本的主持人網址再開。
4. 在終端機按 Enter，答案會依序送出，兩個分頁同時解鎖並顯示作者名稱。在主持人頁自己作答，本場排行顯示「主持人」。
5. 在主持人頁切換遊戲、交卷、公布解答、重新開始，觀眾頁都會跟著變。重新整理觀眾頁，或停掉再重新啟動 `wrangler dev`，兩個分頁會自動重連並重畫。
6. 音樂祭的手環圖片在答對（或公布解答）之前，網址 `/festivals/img/<id>.webp?room=<房間碼>&r=<Room DO 的 ID>` 回 404；答對後才有圖片。`r` 是房間的 Durable Object ID，房間送給網頁的題目網址裡已經帶著，少了它也回 404。`answers.json` 在任何遊戲底下都回 404。
7. 結束後用 PID 停掉 `wrangler dev`（它會留下 `workerd` 子行程，可用 `taskkill /T /F /PID <PID>` 一併結束），並刪除 persist 資料夾。

### 接上測試用 Discord application

要在真的 Discord 伺服器試 slash command，需要一個和正式 bot 分開的測試 application，以及一條讓 Discord 打得到本機 Worker 的公開通道。以下由擁有者操作；token 只貼進 `.dev.vars`，不要貼在對話或指令列。

1. 到 Discord Developer Portal 建立一個測試用 application（不要用正式 bot 那個）。Bot 頁打開 Message Content Intent。
2. 把四個值貼進 `.dev.vars`（每行一個，不加引號；`DEV_MODE=1` 照舊保留）：

   ```
   DEV_MODE=1
   DISCORD_APP_ID=<application ID>
   DISCORD_PUBLIC_KEY=<General Information 頁的 Public Key>
   DISCORD_TOKEN=<Bot 頁的 token>
   DISCORD_GUILD_ID=<測試伺服器 ID>
   ```

   `DISCORD_TOKEN` 一旦不是空字串，Worker 就不再把 REST 呼叫交給 `devRecorder`，而是真的送到 Discord，`/dev/*` 路徑也跟著關閉（回 404）。所以測試用 token 只放測試 application 的，並且確認 `DEV_MODE=1` 只出現在 `.dev.vars`，部署環境不設。
3. 用下面的網址把 bot 邀請進測試伺服器（把 `<APP_ID>` 換成 application ID）。`permissions=68672` 是 View Channel、Send Messages、Add Reactions、Read Message History 四項的總和：

   ```
   https://discord.com/oauth2/authorize?client_id=<APP_ID>&scope=bot%20applications.commands&permissions=68672
   ```

4. 啟動 Worker，作法和上面「本機試玩公開房間」第 1 步相同（`CHOKIDAR_USEPOLLING`、`--infer-origin-from-routes=false`、`--persist-to`，第一次要先套用 D1 migration）。沒有加 `--infer-origin-from-routes=false` 時，`/start` 貼出的網址會是測試網域，不是 tunnel 的網址。下面的 cloudflared 要指向同一個 port，這裡沿用 18431；如果你改用別的 port，兩邊要一起改：

   ```powershell
   $env:CHOKIDAR_USEPOLLING = '1'
   npx wrangler dev --infer-origin-from-routes=false --port 18431 --inspector-port 19431 --persist-to C:\Temp\wstate
   ```

5. 另開一個視窗，用 cloudflared 的 quick tunnel 把本機 port 開到公開網址（需要先安裝 `cloudflared`）：

   ```powershell
   cloudflared tunnel --url http://127.0.0.1:18431
   ```

   它會印出一個 `https://<隨機名稱>.trycloudflare.com` 的網址。每次重新啟動 tunnel，網址都會換。
6. 在 Developer Portal 的 General Information 頁，把上面的網址加上 `/interactions` 填進 Interactions Endpoint URL 並存檔。存檔時 Discord 會送一個 PING 與一個簽章錯誤的請求，Worker 要正確回應才存得下來；失敗的話先確認 `wrangler dev` 與 tunnel 都在跑，且 `DISCORD_PUBLIC_KEY` 沒貼錯。
7. 註冊指令，在 repo 根目錄執行 `node tools/register_commands.mjs`（PowerShell）：

   ```powershell
   node tools/register_commands.mjs
   ```

   工具從 repo 根目錄的 `.dev.vars` 讀 `DISCORD_APP_ID`、`DISCORD_TOKEN`、`DISCORD_GUILD_ID`，不論目前的工作目錄在哪。`.dev.vars` 裡缺任何一個，就印出缺的名稱並以 1 結束。成功時只印出註冊的指令名稱，失敗時印出 HTTP status 與 Discord 回應的開頭，都不印 token。沒有參數時，指令註冊在這個測試伺服器（guild）底下，所以立刻生效；封測時改成全域指令的 `--global` 與 `--clear-guild` 見「公開版的 Discord 指令」。

`.dev.vars` 的寫法：一行一個 `KEY=VALUE`，空行與 `#` 開頭的行會被忽略，沒有 `=` 的行也會被略過；以第一個 `=` 分隔，值裡面可以再有 `=`；值照原樣保留，引號不會被去掉，所以不要加引號。

## 公開版的 Discord 指令

公開版（Cloudflare Workers）用 slash command，和上面獨立 bot 的 `!` 指令是兩套。指令定義在 `worker/commands.js`，回覆都是英文。

| 指令 | 作用 | 誰能用 |
|---|---|---|
| `/start [game]` | 在這個頻道開一個房間；頻道公開貼出觀眾網址，主持人網址只有執行者看得到 | 有「管理頻道」權限的成員、管理員，或 `/settings host-role` 指定的身分組；封鎖名單上的使用者不能用，設了「也不能開場」的伺服器也不能用 |
| `/end` | 結束這個頻道的房間，貼出成績 | 這個房間的開場者，或能用 `/start` 的人；封鎖名單上的使用者不能用 |
| `/game <game>` | 切換這個頻道房間的遊戲 | 同 `/end` |
| `/host` | 換一個新的主持人網址，舊的失效 | 同 `/end` |
| `/rooms` | 列出這個伺服器開著的房間；在自己看不到的頻道的房間只列出數量 | 所有成員 |
| `/rank [game\|all\|global]` | 公開顯示這個伺服器的排行；`global` 是跨伺服器總榜，只列選擇公開的玩家 | 所有成員 |
| `/reset <game\|all>` | 清空這個伺服器某個遊戲或全部遊戲的分數 | 有「管理伺服器」權限的成員或管理員；其他人在指令選單裡看不到 |
| `/settings show`、`/settings host-role [role]`、`/settings lobby <enabled>`、`/settings leaderboard <enabled>` | 顯示這個伺服器的設定；指定或清除可以主持的身分組；之後開的房間要不要列在公開大廳 `/lobby/`；這個伺服器的分數要不要計入總榜 `/leaderboard/` | 同 `/reset` |
| `/profile delete`、`/profile public`、`/profile private` | 刪除自己在所有伺服器與總榜的分數，並把自己的使用者 ID 從所有房間紀錄拿掉；上總榜（名稱是當下的 Discord 顯示名稱）；從總榜隱藏，分數保留 | 所有人；在伺服器或與 bot 的私訊裡都能用 |
| `/help` | 列出指令與遊戲代號 | 所有人；在伺服器或與 bot 的私訊裡都能用 |

指令用 `tools/register_commands.mjs` 註冊，值從 repo 根目錄的 `.dev.vars` 讀：

- 沒有參數：註冊在 `DISCORD_GUILD_ID` 的測試伺服器，立刻生效。本機測試與第二階段的檢查用這個。
- `--global`：註冊成全域指令，每個有 bot 的伺服器都有，不需要 `DISCORD_GUILD_ID`。Discord 的文件沒寫全域指令多久會傳到所有伺服器，註冊後在伺服器裡實際確認。
- `--clear-guild`：對 `DISCORD_GUILD_ID` 送空的清單，清掉測試伺服器自己的指令。同時有全域與 guild 指令時，選單裡每個指令會出現兩份，所以改成全域之後要清掉。
- `--vars <路徑>`：改讀另一個 vars 檔，不讀 `.dev.vars`，可以和上面任何一個模式合用。正式 application 的值放在 `.dev.vars.production`（不進版控），例如 `node tools/register_commands.mjs --global --vars .dev.vars.production`。路徑相對於目前的工作目錄。

每個指令都設了 `integration_types: [0]`（只能安裝到伺服器）。`contexts` 是 `[0]`（只在伺服器裡），`/help` 與 `/profile` 是 `[0, 1]`（也能在與 bot 的私訊裡用）。Discord 的文件寫這兩個欄位只適用於全域指令，所以註冊在測試伺服器時會拿掉這兩個欄位，只有 `--global` 會送出。成功時只印出指令名稱，`--clear-guild` 印 `Guild commands cleared`；失敗時印 HTTP status 與 Discord 回應的開頭；參數打錯時印出用法並以 1 結束，不送出任何請求。都不印 token。

## 部署測試環境

測試環境的網址是 `https://game-beta.camel0311.dev`，這是 Workers Custom Domain，設定在 `wrangler.jsonc` 的 `routes`。設了 `routes` 之後，workers.dev 網址不再提供服務。第一次部署與 Gateway 觀察照 [docs/2026-12-09-public-phase2-checklist.md](docs/2026-12-09-public-phase2-checklist.md) 的第二部分，網址換成測試網域；封測的完整步驟（DNS 檢查、Access、全域指令、觀察表與通過標準）在 [docs/2026-12-10-public-phase3-beta-checklist.md](docs/2026-12-10-public-phase3-beta-checklist.md)。這裡只說明流程與要注意的地方。

- 指令都在 PowerShell，工作目錄 `W:\home\camel0311\code\Game`。部署、登入、建立 D1、設定 secret、Custom Domain 與 Access 都由擁有者執行或在場時執行。
- 先登入並建立資料庫：`npx wrangler login`、`npx wrangler d1 create quiz-rooms`，把輸出的 `database_id` 填進 `wrangler.jsonc`，再 `npx wrangler d1 migrations apply quiz-rooms --remote`（wrangler 會先列出要套用的 migration 並詢問是否繼續）。
- 設定三個 secret：`npx wrangler secret put DISCORD_TOKEN`、`DISCORD_PUBLIC_KEY`、`DISCORD_APP_ID`。值在提示出現後自己貼，不要放在指令列或對話。不設 `DEV_MODE`，所以部署環境沒有 `/dev/*` 路徑。
- 第一次部署前，先確認 `game-beta.camel0311.dev` 沒有 CNAME（已經有 CNAME 的主機名稱建不了 Custom Domain）：`cf dns records list --zone camel0311.dev --name game-beta.camel0311.dev`。`npx wrangler deploy` 第一次會建立 Custom Domain、它的 DNS 紀錄與憑證。
- 部署之後，把 `https://game-beta.camel0311.dev/interactions` 填進測試 application 的 Interactions Endpoint URL，再執行 `node tools/register_commands.mjs`（註冊在測試伺服器）。邀請朋友之前改成全域指令，見「公開版的 Discord 指令」。
- 部署後確認 `/dev/rooms` 與 `/universities/answers.json` 都回 404，再在測試伺服器試玩一場。
- Gateway 觀察：開房間讓 Gateway 連著至少 24 小時，用 `npx wrangler tail --format json` 看 log，並存成檔案（`| Tee-Object -FilePath <路徑>`）。部署之後不要再同時跑本機 Worker 連同一個測試 application，否則 Gateway 會有兩條連線。Gateway 印的 JSON 行有 `connect`、`ready`、`resumed`、`reconnect`、`close` 等 event，另外每次 alarm（約每 15 秒）一行 `{"gateway":<shard>,"received":N,"forwarded":N,"dropped":N}`（沒連線時也會印），不可重連的 close code 印 `[gateway] closed with <code>; not reconnecting`，之後不再有統計行。Gateway 每 5 分鐘對一次帳，問每個頻道的房間是否還開著，拿掉沒有房間的頻道時印 `{"gateway":<shard>,"event":"reconcile","dropped":N,"kept":N}`。每個 shard 每個 UTC 日最多 Identify `floor(300 / shard 數)` 次（Resume 不算），用完時印 `{"gateway":<shard>,"event":"identify-cap","count":N}` 與 `[gateway] daily identify cap reached; waiting until <時間>`，這個 shard 停到下一個 UTC 日才重連。看到這行要擁有者處理，先查是什麼造成反覆 Identify（例如 token 失效或連續的 invalid session）。tail 輸出是多行縮排的 JSON，log 內容在 `logs[].message` 裡，整理方式見 checklist。房間閒置 30 分鐘或存活 12 小時就結束，Gateway 會跟著關閉，所以觀察要保持房間活動或分段進行。24 小時內 Resume 失敗超過 3 次，或斷線後超過 2 分鐘沒接回，就考慮改走設計文件 4.3 的 B（Containers）。
- `wrangler.jsonc` 的 `observability.enabled` 是 false：Cloudflare 不保存 Workers Logs，log 只能用 `wrangler tail` 即時看（隱私權政策寫明錯誤紀錄不會保存在 Cloudflare）。tail 的存檔裡有伺服器、頻道與訊息的 ID，也可能有連線的 IP 位址，整理完數字就刪除（封測 checklist 第 1 項）。
- 3b 的 `env.production` 要寫自己的 `routes`，因為 `routes` 會被環境繼承，不寫就會用到測試網域。

## 正式環境

正式環境的網址是 `https://game.camel0311.dev`，Worker 名稱是 `discord-quiz-games-production`，設定在 `wrangler.jsonc` 的 `env.production`。測試環境（最上層的設定）與正式環境是兩個獨立的 Worker，各自有自己的 D1 資料庫（`quiz-rooms` 與 `quiz-rooms-prod`）、Durable Object 與 secret。完整的上線步驟與結果表在 [docs/2026-12-10-public-launch-checklist.md](docs/2026-12-10-public-launch-checklist.md)，這裡只說明設定與要注意的地方。

- `env.production` 要寫出自己的 `routes`、`vars`、`d1_databases` 與 `durable_objects`。`routes` 會從最上層繼承，不寫的話正式 Worker 會去搶測試網域；`vars` 與綁定不會繼承。`triggers`、`assets` 與 `exports` 會繼承，所以每日 03:17 的清理排程（刪掉舊的分數寫入標記與不再更新的大廳列）兩個環境都有。
- `database_id` 在 `wrangler d1 create quiz-rooms-prod` 之前是全 0 的占位值；`ACCESS_TEAM_DOMAIN` 與 `ACCESS_AUD` 先留空，擁有者建好正式環境的 Access 之後填入（空的時候 `/admin` 回 404）。
- 檢查設定：`npx wrangler deploy --env production --dry-run`，不需要登入，只列出綁定。設了 `env` 之後，不加 `--env` 的 `npx wrangler deploy`（測試環境）會印一段要求明確指定環境的警告，部署的仍是最上層的測試環境。
- 部署順序：先套用 D1 migration（`npx wrangler d1 migrations apply quiz-rooms-prod --env production --remote`），再 `npx wrangler deploy --env production`。測試環境也一樣：先 `npx wrangler d1 migrations apply quiz-rooms --remote`，再 `npx wrangler deploy`。先部署的話：少了 0005，讀伺服器設定（`getGuildSettings`）的查詢會出錯，開房間、主持人指令與 `/settings` 都會失敗；少了 0006，每一個含總榜分數的分數 batch 都會失敗，同一批的伺服器分數也寫不進去，等之後重試。
- `env.production` 也寫出 `"observability": { "enabled": false }`。這個設定本來就會從最上層繼承，寫出來是為了最上層改了之後，正式環境仍不保存 Workers Logs（Ruling P-B31）。
- secret 用 `npx wrangler secret put <名稱> --env production` 分開設定；值在提示出現後自己貼。
- 指令用 `--global --vars .dev.vars.production` 註冊（見「公開版的 Discord 指令」）；本機的 `.dev.vars.*` 不進版控。
- 政策網址：`https://game.camel0311.dev/about/privacy` 與 `https://game.camel0311.dev/about/terms`。`/lobby/` 與 `/leaderboard/` 的內容與資料保存，見隱私權政策的「公開大廳」與「跨伺服器總榜」。

## 管理頁

擁有者看房間、封鎖名單與用量的頁面，網址是 `https://<Worker 網址>/admin/`（測試環境是 `https://game-beta.camel0311.dev/admin/`；`/admin` 會轉到 `/admin/`）。頁面分四塊：

- 開著的房間：每個房間的伺服器、頻道、遊戲與觀眾數，可以強制結束。強制結束時觀眾會立刻斷線，成績照常貼到 Discord。
- 封鎖名單：封鎖或解除封鎖伺服器與使用者。被封鎖的伺服器不列在大廳，勾選「也不能開場」時也不能 `/start`。被封鎖的使用者不能開場，也不能主持。ID 要是 17 到 20 位數字，原因最多 200 字。
- 房間歷史：從新到舊，一次 50 筆，按「載入更多」看更早的。開場者的資料已經刪除時顯示「已刪除」。
- 用量：今天（台灣時間）開了幾個房間、現在開著幾個，以及每個 Gateway shard 的連線狀態、頻道數、今天（UTC）的 Identify 次數與停止原因。

開著的房間與用量每 30 秒更新一次，分頁在背景時不更新。

存取方式：

- 頁面在 Cloudflare Access 後面，要先設好 Access（封測 checklist 第 2 項），並在 `wrangler.jsonc` 的 `vars` 填 `ACCESS_TEAM_DOMAIN`（`https://<team>.cloudflareaccess.com`，結尾不加 `/`）與 `ACCESS_AUD`（Access application 的 AUD tag）。兩個值有一個是空的，`/admin` 就一律回 404。
- Worker 自己再檢查每個請求的 Access token（`Cf-Access-Jwt-Assertion` header）：簽章、`aud`、`iss` 與有效時間。沒有 token 或 token 不對時，回應和不存在的頁面一樣是 404，所以看不到頁面時回 404 是正常的，先確認 Access 登入的是擁有者的帳號。
- Discord ID 只出現在這個頁面上，Worker 不把它寫進 log。`wrangler tail` 與 `wrangler dev` 會列出每個請求的網址，所以頁面送出的請求只把 ID 放在 JSON body，不放在網址（例如解除封鎖是 `POST /admin/api/blocklist/users/remove`，body 是 `{"userId":"<ID>"}`）。和管理頁有關的 log：每次變更一行，例如 `{"admin":"end-room"}`（其他是 `block-guild`、`unblock-guild`、`block-user`、`unblock-user`）；token 檢查沒通過時一行 `[admin] access denied` 加上原因代號（例如 `missing`、`exp`、`aud`），不含 token 與 email。

## 封鎖名單

服務擁有者的封鎖名單在管理頁 `/admin/` 的「封鎖名單」區塊維護，操作方式與限制見上面「管理頁」一節。

- 封鎖伺服器：不列在大廳；勾選「也不能開場」時，這個伺服器不能 `/start`。
- 封鎖使用者：不能 `/start`，也不能用 `/end`、`/game`、`/host`。
- 解除封鎖：管理頁的按鈕會先跳確認，再送 `POST /admin/api/blocklist/guilds/remove`（body 是 `{"guildId":"<ID>"}`）或 `POST /admin/api/blocklist/users/remove`（body 是 `{"userId":"<ID>"}`）。ID 只放在 JSON body，不放在網址。
- 封鎖名單的紀錄不會因為 `/profile delete` 或 bot 被移出伺服器而刪除，保存到擁有者解除為止。

## 資料保存與刪除

完整內容是隱私權政策：檔案在 `games/about/privacy.html`，測試環境的網址是 `https://game-beta.camel0311.dev/about/privacy`（`/about/privacy.html` 會轉到這裡）。改了資料的保存方式，要一起改這一頁。重點：

- 分數：依伺服器與遊戲保存，到伺服器管理員 `/reset`、玩家 `/profile delete`，或 bot 被移出伺服器為止。
- 房間紀錄（房間碼、伺服器、頻道、開場者的 Discord 使用者 ID、開始與結束時間）永久保存，用在管理頁的房間歷史與追查問題。只有 bot 被移出伺服器時才刪除；`/profile delete` 會把那位玩家的 ID 從房間紀錄拿掉，紀錄本身留著。
- 進行中的房間在結束時刪除，只留下成績摘要（每個遊戲的解鎖數與前十名的名稱，沒有使用者 ID），保存到同一個頻道開了新房間，或 bot 被移出伺服器。
- `/profile delete` 在伺服器或與 bot 的私訊裡都能用。
- bot 被移出伺服器時，刪除這個伺服器的分數、設定、房間紀錄與成績摘要；沒有房間在進行時 bot 不連 Discord，所以要等下次連線才會發現並刪除。
- 錯誤紀錄不會保存在 Cloudflare：`wrangler.jsonc` 的 `observability.enabled` 是 false，只能用 `wrangler tail` 即時看。營運者觀察服務狀況時存下的 tail 檔案裡有伺服器、頻道與訊息的 ID，也可能有連線的 IP 位址，整理完數字就刪除。
