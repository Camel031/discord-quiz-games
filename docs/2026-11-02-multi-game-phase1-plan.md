# 多遊戲網頁 第一階段 實作計畫

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把遊戲頁變成可以用分頁切換遊戲的單一網頁（先放入現有的大專校院），bot 端支援新遊戲需要的切詞與總排行，並整理好 live house 與音樂祭名單交給使用者審核。

**Architecture:** 新增一個外框頁（`games/shell/`），用分頁列切換、每個遊戲放在各自的 iframe 裡（樣式完全隔離、切走時進度自然保留）。外框頁獨佔和 bot 的 WebSocket 連線，收到答案就交給目前顯示的遊戲 iframe 的 `window.gameApi.guess()`，切換分頁時重送 `hello`。共用的文字正規化與 bridge 連線程式放在 `games/shared/gamekit.js`。名單整理產出兩份 CSV，由驗證腳本檢查格式。

**Tech Stack:** Python 3.11（discord.py 2.7、websockets 17、aiohttp）、pytest；瀏覽器端原生 JavaScript（無打包工具）、d3 7.9.0、topojson-client 3.1.0。

**Spec:** `docs/2026-11-02-multi-game-design.md`

## Global Constraints

- 所有指令在 WSL 執行：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && <command>'`；Python 用 `.venv/bin/python`；測試指令 `.venv/bin/python -m pytest -q`。
- 專案不是 git repo，也不要自行 `git init`；每個 task 的最後一步是「完整測試全部通過」作為檢查點。
- WSL 沒有 Node.js；JavaScript 行為用內建瀏覽器驗證。
- 使用者的 bot 可能正在跑並佔用 8765／8766，測試一律用 18765（bridge）與 18766（網頁）。結束後用明確 PID 停掉自己開的程序。
- 介面文字用繁體中文，零簡體字（交付前用 `~/.claude/rules/zh-style.md` 的 A 表 grep 檢查）；程式碼、註解、識別字用英文。不用中文破折號。
- 外部 script 只用鎖定版本：`https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js`、`https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js`。
- 每個頁面處理 loading、error、empty、success 四態；錯誤要有畫面說明並 `console.error`。
- 鍵盤焦點可見、`prefers-reduced-motion` 時關閉動畫、手機寬度不出現橫向捲動。
- 不修改 `dc-bridge.user.js`；bridge 訊息格式（`hello`／`guess`／`result` 的既有欄位）不變。
- 遊戲代號：`universities`、`highschools`、`world`、`capitals`、`livehouses`、`festivals`。

## Review Focus

1. 答案送進來的那一刻正在切換分頁：答案必須進「送達當下顯示中」的遊戲，回傳的 `game` 欄位要是那個遊戲的代號（Task 4 驗證步驟）。
2. 遊戲 iframe 還在載入時收到答案：要回 `{"error": "game is loading"}`，不能當成答錯、也不能丟例外（Task 4 驗證步驟）。
3. 第二個瀏覽器分頁也打開外框頁：沿用「新分頁接手、切回舊分頁會接回」的行為（Task 4 驗證步驟）。
4. 重新整理頁面時，網址 hash 決定停在哪個遊戲；hash 不存在或指向未完成的遊戲時，退回第一個已完成的遊戲（Task 4 驗證步驟）。
5. Discord 裡打帶重音的英文或中英混寫（`Bogotá`、`Legacy台中`）：Python 切詞要接受，頁面端正規化結果要和 Python 一致（Task 1 的共用案例檔，Task 5 的瀏覽器比對）。

---

### Task 1: 共用文字正規化與切詞放寬

**Files:**
- Create: `textnorm.py`
- Create: `games/shared/norm_cases.json`
- Modify: `scores.py`（`parse_guesses` 與相關常數）
- Modify: `tools/build_universities.py`（改用 `textnorm.norm`，刪除本地的 `norm`）
- Test: `tests/test_textnorm.py`、`tests/test_scores.py`

**Interfaces:**
- Produces: `textnorm.norm(text: str) -> str`：移除所有空白、`台`→`臺`、Unicode NFKD 後去掉組合符號（重音）、轉小寫。
- Produces: `games/shared/norm_cases.json`：`[[input, expected], ...]`，Python 測試與 Task 5 的瀏覽器比對共用。至少包含：`["台 大", "臺大"]`、`["Bogotá", "bogota"]`、`["São Tomé", "saotome"]`、`["Côte d'Ivoire", "coted'ivoire"]`、`["Legacy 台中", "legacy臺中"]`、`["ＬＥＧＡＣＹ", "legacy"]`、`["S2O", "s2o"]`。
- Produces: `scores.parse_guesses(text: str) -> list[str]` 新規則（下方）。

- [ ] **Step 1: 寫失敗的測試**

`tests/test_textnorm.py`：
```python
def test_norm_matches_shared_cases() -> None:
    cases = json.loads(Path("games/shared/norm_cases.json").read_text(encoding="utf-8"))
    assert cases, "shared cases must not be empty"
    for raw, expected in cases:
        assert norm(raw) == expected, raw
```
`tests/test_scores.py` 新增：
```python
def test_parse_accepts_digits_and_accents_in_english() -> None:
    assert parse_guesses("S2O") == ["S2O"]
    assert parse_guesses("Bogotá") == ["Bogotá"]
    assert parse_guesses("São Tomé") == ["São Tomé"]
    assert parse_guesses("Côte d'Ivoire") == ["Côte d'Ivoire"]

def test_parse_accepts_mixed_script_token() -> None:
    assert parse_guesses("Legacy台中") == ["Legacy台中"]
    assert parse_guesses("西門 Legacy台中") == ["西門", "Legacy台中"]

def test_parse_accepts_long_school_names() -> None:
    assert parse_guesses("國立臺灣師範大學附屬高級中學") == ["國立臺灣師範大學附屬高級中學"]
    assert parse_guesses("一" * 21) == []
```
既有測試 `test_parse_ignores_messages_with_other_characters` 的 `"101"`、`"板橋 :)"`、`"板橋!"`、網址等仍須回傳 `[]`。

- [ ] **Step 2: 跑測試確認失敗**

Run: `.venv/bin/python -m pytest -q tests/test_textnorm.py tests/test_scores.py`
Expected: FAIL（`textnorm` 不存在、新規則尚未實作）

- [ ] **Step 3: 實作 `textnorm.norm` 與新的 `parse_guesses`**

`parse_guesses` 規則（逗號、頓號、分號、斜線仍是硬分隔；每段內以空白切詞）：
- `MAX_CJK_LENGTH = 20`、`MAX_LATIN_LENGTH = 40`、`MAX_MIXED_LENGTH = 30`、`MAX_TOKENS_PER_MESSAGE = 10` 不變。
- 英文詞：只含拉丁字母（含 U+00C0–U+024F 重音字母）、數字、`'`、`.`、`&`、`-`，且至少一個拉丁字母；相鄰英文詞用單一空白合成一個答案。
- 中文詞：只含 CJK（U+4E00–U+9FFF）與數字，至少一個 CJK，長度 ≤ 20。
- 混寫詞：同時含 CJK 與拉丁字母，字元限於上述兩類加數字與 `'.&-`，長度 ≤ 30；單獨成為一個答案，不和相鄰英文詞合併。
- 其他任何詞出現就整則忽略。
`tools/build_universities.py` 改成 `from textnorm import norm`。

- [ ] **Step 4: 重新產生大專校院資料並跑全部測試**

Run: `.venv/bin/python tools/build_universities.py && .venv/bin/python -m pytest -q`
Expected: 全部 PASS（`test_checked_in_file_matches_a_fresh_build` 確認新的 norm 沒有改變既有資料，若有改變要能解釋原因）

---

### Task 2: 總排行與新遊戲名稱

**Files:**
- Modify: `scores.py`（`Scoreboard.top_all`）
- Modify: `bot.py`（`GAME_NAMES`、`!rank all`、`!help`）
- Test: `tests/test_scores.py`、Create `tests/test_bot.py`

**Interfaces:**
- Consumes: `Scoreboard.games: dict[str, dict[int, PlayerStats]]`、`LEGACY_GAME`。
- Produces: `Scoreboard.top_all(n: int = 10, exclude: tuple[str, ...] = (LEGACY_GAME,)) -> list[tuple[int, PlayerStats]]`：每位玩家跨遊戲加總 points／correct／attempts／repeats，名稱取任一遊戲裡的最新名稱；排序規則同 `top`；只列 points > 0；回傳新建的 `PlayerStats`，不改動已存的資料。
- Produces: `GuessBot.leaderboard_all_text(n: int = 10) -> str`。
- Produces: `GAME_NAMES` 新增 `highschools: "Taiwan high schools"`、`world: "World countries"`、`capitals: "World capitals"`、`livehouses: "Taiwan live houses"`、`festivals: "Taiwan music festivals"`。

- [ ] **Step 1: 寫失敗的測試**

`tests/test_scores.py`：
```python
def test_top_all_sums_games_and_skips_mixed() -> None:
    board = Scoreboard()
    board.record("universities", 1, "alice", 3)
    board.record("world", 1, "alice", 2)
    board.record("world", 2, "bob", 4)
    board.record(LEGACY_GAME, 2, "bob", 50)
    assert [(s.name, s.points) for _, s in board.top_all()] == [("alice", 5), ("bob", 4)]
    assert board.games["world"][1].points == 2  # stored data untouched
```
`tests/test_bot.py`（用 `types.SimpleNamespace` 假造 message 與 channel，比照 `GuessBot(channel_id=0, bridge=GameBridge(), board=..., react=True)`，不連網）：
- `test_rank_all_lists_totals`：送 `!rank all`，回覆含 `alice` 與 `5 pts`，不含 `mixed` 的分數。
- `test_rank_all_empty`：空計分板時回覆含 `No correct answers yet.`。
- `test_help_lists_new_games`：`!help` 回覆含 `livehouses` 與 `!rank all`。

- [ ] **Step 2: 跑測試確認失敗**

Run: `.venv/bin/python -m pytest -q tests/test_scores.py tests/test_bot.py`
Expected: FAIL（`top_all` 不存在、`!rank all` 被當成找不到的遊戲）

- [ ] **Step 3: 實作 `top_all`、`leaderboard_all_text`、`!rank all`、更新 `GAME_NAMES` 與 `!help`**

`!rank all` 標題用 `All games leaderboard`，格式比照現有排行（同一個 code block 風格，不附 😭 區塊）。`!help` 補一句：連鎖店請把品牌和分店連在一起打，例如 `LegacyTera`。

- [ ] **Step 4: 跑全部測試**

Run: `.venv/bin/python -m pytest -q`
Expected: 全部 PASS

---

### Task 3: 網頁伺服器提供外框頁與共用檔、遊戲清單

**Files:**
- Modify: `webserver.py`
- Create: `games/shell/games.json`
- Create: `games/shared/`（Task 1 已建立 `norm_cases.json`）
- Modify: `tests/test_webserver.py`

**Interfaces:**
- Produces: 路由：`/` 回 `games/shell/index.html`（200，不再轉址）；`/shell/*` 與 `/shared/*` 靜態檔；`/<遊戲代號>/` 照舊。
- Produces: `games/shell/games.json`：`[{"key", "title", "path", "ready"}]`，依序：`universities`「全台大專校院」`/universities/` ready=true；`highschools`「各地高中」；`world`「世界地圖」；`capitals`「各國首都」；`livehouses`「全台 live house」；`festivals`「全台音樂祭」，後五個 ready=false、path 為 `/<代號>/`。
- Produces: `make_app(games_dir: Path = GAMES_DIR) -> web.Application` 簽章不變（Task 4 的開發伺服器會傳入暫存目錄）。

- [ ] **Step 1: 寫失敗的測試**

`tests/test_webserver.py` 修改 `test_serves_university_game_and_data`：`/` 回 200 且內容含 `id="tabs"`；新增：
```python
def test_serves_shared_and_registry() -> None:
    # /shared/norm_cases.json -> 200, /shell/games.json -> 200 and first entry key == "universities"
```
保留 `/universities/../../.env` 不可取得、`Cache-Control: no-cache` 的測試。

- [ ] **Step 2: 跑測試確認失敗**

Run: `.venv/bin/python -m pytest -q tests/test_webserver.py`
Expected: FAIL（`/` 仍是 302、`/shared/` 不存在）

- [ ] **Step 3: 實作路由並建立 `games.json`**

`games/shell/index.html` 在 Task 4 才完成；這一步先放一個含 `<nav id="tabs">` 的最小檔案讓測試通過。

- [ ] **Step 4: 跑全部測試**

Run: `.venv/bin/python -m pytest -q`
Expected: 全部 PASS

---

### Task 4: 外框頁（分頁列、iframe、bridge 連線）與開發伺服器

**Files:**
- Create: `games/shared/gamekit.js`
- Create: `games/shell/index.html`、`games/shell/shell.js`、`games/shell/shell.css`
- Create: `tools/dev_server.py`
- Create: `tests/fixtures/fake_game/index.html`

**Interfaces:**
- Produces（`gamekit.js`，傳統 script，掛在 `window.GameKit`）：
  - `GameKit.norm(text: string): string`：與 `textnorm.norm` 相同（Task 1 的案例檔是規格）。
  - `GameKit.connectBridge({ getGame: () => string, onGuess: (text, author) => object, onStatus: (text, kind) => void }): { hello(): void }`：連 `ws://<location.hostname>:<?ws= 參數或 8765>`；連上與每次呼叫 `hello()` 時送 `{"type":"hello","game": getGame()}`；收到 `guess` 呼叫 `onGuess` 並把回傳物件加上 `type`、`id` 送回；`onGuess` 丟例外時回 `{"error": String(err)}` 並 `console.error`；斷線 2 秒後重連；close code 4000 時停止重連，頁面變成可見時再連；`onStatus` 的文字為「連線中」「已連線」「未連線，重試中」「其他分頁接手中，切回這頁會接回來」，kind 為 `''`／`'on'`／`'off'`。
- Produces（每個遊戲頁要提供的介面，外框頁依賴）：
  ```
  window.gameApi = {
    key: string,
    ready: Promise<void>,                 // 資料載入完成時 resolve，失敗時 reject
    guess(text, author): { game, status, gained, message, found, total },
    setActive(active: boolean): void,     // false 時暫停計時；true 時恢復計時並聚焦輸入欄
    setDiscordStatus(text, kind): void,   // 顯示外框頁的連線狀態（遊戲可自行決定呈現方式）
  }
  ```
- Produces（`tools/dev_server.py`）：`python tools/dev_server.py [--ws-port 18765] [--web-port 18766] [--with-fake-game] [--replay TEXT:AUTHOR ...]`。啟動 `webserver.make_app` 與 `GameBridge`（origins 為該 web port 的 127.0.0.1 與 localhost），每次 `bridge.game` 改變或收到結果就印一行；`--with-fake-game` 會把 `games/` 複製到暫存目錄、加入 `tests/fixtures/fake_game` 為 `/fake/`，並在暫存的 `games.json` 加上 `{"key":"fake","title":"測試遊戲","path":"/fake/","ready":true}`；`--replay` 在每次有頁面連上後依序送出答案。
- Produces（`tests/fixtures/fake_game/index.html`）：最小遊戲頁，答案集合 `{"甲","乙"}`，實作完整的 `window.gameApi`，畫面顯示已解鎖數與目前是否 active。

外框頁行為：
- 讀 `/shell/games.json` 產生分頁；ready=false 的分頁停用並顯示「製作中」。讀取失敗時在內容區顯示錯誤說明。
- 第一次切到某遊戲才建立它的 iframe（lazy），之後切走只隱藏，不移除。
- 切換時：舊遊戲 `setActive(false)`、新遊戲 `setActive(true)`、`location.hash = '#' + key`、`bridge.hello()`、把目前連線狀態傳給新遊戲的 `setDiscordStatus`。
- 收到答案：交給目前顯示的遊戲；若它的 `gameApi` 尚未存在或 `ready` 尚未 resolve，回 `{"error": "game is loading"}`；若 `ready` 已 reject，回 `{"error": "game failed to load"}`。每次都重新從 `iframe.contentWindow.gameApi` 取得，不快取，因為遊戲自己的「再考一次」會重新載入 iframe。
- iframe 每次觸發 `load`（包含遊戲自己重新載入）後，若它是目前分頁就重新呼叫 `setActive(true)` 與 `setDiscordStatus(...)`，否則呼叫 `setActive(false)`。
- 啟動時依 hash 選分頁；hash 不存在或指向 ready=false 的遊戲時，選第一個 ready 的遊戲。
- 外框頁本身樣式中性（分頁列不帶任何遊戲的主題色），目前分頁要明顯可辨；分頁列在窄螢幕可以橫向捲動。

- [ ] **Step 1: 建立假遊戲頁與開發伺服器**

`tools/dev_server.py` 與 `tests/fixtures/fake_game/index.html` 依上方介面建立。

- [ ] **Step 2: 實作 `gamekit.js`**

- [ ] **Step 3: 實作外框頁**

- [ ] **Step 4: 瀏覽器驗證（以 `--with-fake-game --replay 甲:Alice` 啟動，開 `http://127.0.0.1:18766/?ws=18765`）**

逐項確認並記錄結果：
- 開頁後停在 `#universities`（大專校院在 Task 5 才接上 `gameApi`，此時會回 `game is loading` 或失敗訊息，屬預期）。
- 切到「測試遊戲」：dev_server 印出 `game -> fake`；replay 的 `甲` 回 `correct`，再送一次回 `already`。
- 切回大專校院再切回測試遊戲：已解鎖數仍在（進度保留）。
- 以 `--replay 甲:A 乙:B 甲:C 乙:D` 並在 dev_server 送答案的過程中來回切換分頁：dev_server 印出的每筆結果，`game` 欄位都等於該答案送達當下顯示的遊戲（大專校院那幾筆是 loading 錯誤或答錯，測試遊戲那幾筆依序判定）。
- 在測試遊戲頁自己重新載入（假遊戲頁提供「重新開始」按鈕做 `location.reload()`）：重新載入後答案仍能正常送進去、Discord 狀態仍正確顯示。
- 載入中收到答案：在測試遊戲頁的 `gameApi.ready` 延遲 3 秒的狀態下送答案，回 `{"error": "game is loading"}`（假遊戲頁提供 `?slow=1` 參數模擬）。
- 網址改成 `#nope` 重新整理：停在第一個 ready 的遊戲。
- 開第二個分頁：第一個分頁顯示「其他分頁接手中」；切回第一個分頁後重新接手。
- console 沒有非預期的錯誤。

- [ ] **Step 5: 停掉 dev_server（明確 PID）並跑全部測試**

Run: `.venv/bin/python -m pytest -q`
Expected: 全部 PASS

---

### Task 5: 大專校院接上外框頁

**Files:**
- Modify: `games/universities/index.html`（載入 `/shared/gamekit.js`）
- Modify: `games/universities/game.js`

**Interfaces:**
- Consumes: `GameKit.norm`、`GameKit.connectBridge`（Task 4）。
- Produces: 大專校院的 `window.gameApi`（`key: "universities"`），符合 Task 4 的介面。

行為：
- 刪除 `game.js` 自己的 `norm` 與 Discord 連線程式，改用 `GameKit`。
- 被嵌在外框頁裡（`window.parent !== window`）時不自己連 bridge；單獨開 `/universities/` 時用 `GameKit.connectBridge` 連線，行為和現在一樣。
- 計時改成可暫停：`setActive(false)` 時暫停，`setActive(true)` 時接續；交卷後不再恢復。
- `setDiscordStatus` 更新頁首的 Discord 欄位。
- `ready` 在資料載入、地圖畫好後 resolve，載入失敗時 reject（失敗畫面維持現有的錯誤說明）。

- [ ] **Step 1: 修改 `game.js` 與 `index.html`**

- [ ] **Step 2: 瀏覽器驗證（`tools/dev_server.py --replay 台大:Alice 臺大:Bob 亂打:Carol`）**

- 外框頁 `#universities`：replay 結果依序為 `correct`、`already`、`wrong`，頁面顯示答題人。
- 在大專校院答對一題後切到別的分頁 10 秒再切回：計時沒有增加這 10 秒。
- 單獨開 `http://127.0.0.1:18766/universities/?ws=18765`：自己連上 bridge，答題正常。
- 在瀏覽器執行 `/shared/norm_cases.json` 的每個案例，`GameKit.norm(input) === expected` 全部成立。
- 手機寬度（375px）外框頁與大專校院都沒有橫向捲動。

- [ ] **Step 3: 停掉 dev_server 並跑全部測試**

Run: `.venv/bin/python -m pytest -q`
Expected: 全部 PASS

---

### Task 6: 名單格式與驗證腳本

**Files:**
- Create: `tools/validate_review_lists.py`
- Create: `tests/fixtures/review/livehouses_ok.csv`、`livehouses_bad.csv`、`festivals_ok.csv`、`festivals_bad.csv`
- Test: Create `tests/test_review_lists.py`

**Interfaces:**
- Produces: `validate_livehouses(path: Path) -> list[str]`、`validate_festivals(path: Path) -> list[str]`：回傳錯誤訊息（含列號），空 list 代表通過。
- Produces: CLI `python tools/validate_review_lists.py data/review/livehouses.csv data/review/festivals.csv`：依檔名判斷類型，印出錯誤並以 exit code 1 結束。

CSV 格式（UTF-8，第一列為欄名；多值欄位用 `|` 分隔）：
- `livehouses.csv`：`id,name,aliases,brand,branch,category,city,address,evidence,checked_on,sources,uncertain,keep,notes`
  - `category` ∈ `livehouse`、`large_venue`、`arena`、`bar`；`city` 必須是 22 縣市之一（`臺` 寫法）；`checked_on` 為 `YYYY-MM-DD`；`sources` 至少一個 `http(s)://` 網址；`uncertain`、`keep` ∈ `Y`、`N`；`brand` 有值時 `branch` 也要有值；`id` 不重複；同一份檔案內任兩筆的 `name`／`aliases` 經 `textnorm.norm` 後不可相同（同品牌分店靠 `brand`+`branch` 區分）。
- `festivals.csv`：`id,name,aliases,genre,main_venue,city,first_year,last_year,status,sources,uncertain,keep,notes`
  - `genre` ∈ `rock`、`indie`、`electronic`、`jazz`、`indigenous`、`pop`、`hiphop`、`mixed`、`other`；`first_year`、`last_year` 為 1980–2026 的整數且 `last_year >= first_year`；`status` ∈ `active`、`ended`，`active` 時 `last_year >= 2024`；其餘規則同上。

- [ ] **Step 1: 寫失敗的測試**

`tests/test_review_lists.py`：`livehouses_ok.csv`、`festivals_ok.csv` 驗證結果為 `[]`；`*_bad.csv` 每種規則各至少一列違規，測試確認每種錯誤都被回報（斷言錯誤訊息含對應列號與欄名）。

- [ ] **Step 2: 跑測試確認失敗**

Run: `.venv/bin/python -m pytest -q tests/test_review_lists.py`
Expected: FAIL（模組不存在）

- [ ] **Step 3: 實作驗證腳本**

- [ ] **Step 4: 跑全部測試**

Run: `.venv/bin/python -m pytest -q`
Expected: 全部 PASS

---

### Task 7: 整理 live house 名單

**Files:**
- Create: `data/review/livehouses.csv`

**Interfaces:**
- Consumes: Task 6 的格式與驗證腳本。

收錄範圍照設計文件 5.5（專門場地、大型場館、巨蛋／體育館／展覽館、有固定演出的酒吧與爵士吧；不收音樂廳、劇院、戶外場地）。

- [ ] **Step 1: 分區平行整理**

派四個研究 subagent，各負責一區：北部（基北北桃竹竹宜）、中部（苗中彰投雲）、南部（嘉嘉南高屏）、東部與離島（花東澎金馬）。每位：
- 從官方網站、售票平台主辦單位頁（KKTIX、Accupass 等）、政府場館頁、新聞報導找場地；維基百科只能當線索，必須另有一個來源佐證。
- 每筆至少一個來源網址，`evidence` 寫明營業中的依據（例如「官網 2026 年 10 月有演出場次」），`checked_on` 填查證日期。
- 營業狀態或是否符合範圍不確定的，`uncertain=Y` 並在 `notes` 說明；不可以猜。
- `keep` 一律填 `Y`（留給使用者改）。
- 回報該區筆數與不確定的項目。

- [ ] **Step 2: 合併成一份 CSV 並跑驗證**

Run: `.venv/bin/python tools/validate_review_lists.py data/review/livehouses.csv`
Expected: 沒有錯誤

- [ ] **Step 3: 獨立抽查**

另派一個沒參與整理的 subagent，隨機抽 15 筆，逐筆打開來源確認名稱、地址、營業狀態和 CSV 相符；不符的修正或標 `uncertain=Y`，並回報抽查結果（幾筆相符、幾筆修正）。

---

### Task 8: 整理音樂祭名單

**Files:**
- Create: `data/review/festivals.csv`

**Interfaces:**
- Consumes: Task 6 的格式與驗證腳本。

收錄範圍照設計文件 5.6（歷年、各類型、含停辦、不設知名度門檻；同一活動改名算一個、舊名放 `aliases`、`first_year` 取最早名稱的首屆；拆成兩個活動才分開；`main_venue` 為歷年最常舉辦的地點）。

- [ ] **Step 1: 分類型平行整理**

派三個研究 subagent：搖滾／獨立／流行；電音／嘻哈；爵士／原住民／其他與政府主辦。來源要求、`uncertain` 與 `keep` 規則同 Task 7；首屆、最後一屆年份查不到確切值時標 `uncertain=Y`，`notes` 寫出查到的範圍。

- [ ] **Step 2: 合併、去重（同一活動的不同名稱合為一筆）並跑驗證**

Run: `.venv/bin/python tools/validate_review_lists.py data/review/festivals.csv`
Expected: 沒有錯誤

- [ ] **Step 3: 獨立抽查**

同 Task 7 Step 3，抽 15 筆，另外特別確認所有 `status=active` 的項目確實在 2024 年以後辦過。

---

### Task 9: 文件更新與交付審核

**Files:**
- Modify: `README.md`

- [ ] **Step 1: 更新 README**

- 開法改成 `http://127.0.0.1:8766/`（分頁切換），單獨開 `/universities/` 仍可用。
- `!rank all` 的說明（不含 `mixed`）。
- 新的切詞規則：英文可夾數字與重音字母、中英混寫算一個答案、中文上限 20 字、連鎖店把品牌和分店連在一起打。
- `tools/dev_server.py` 的用途與參數。
- 名單審核：`data/review/*.csv` 的欄位意義與 `keep`、`uncertain` 怎麼用。

- [ ] **Step 2: 最終檢查**

Run: `.venv/bin/python -m pytest -q && .venv/bin/python tools/validate_review_lists.py data/review/livehouses.csv data/review/festivals.csv`
Expected: 全部通過；README 與新頁面通過簡體字 grep。

- [ ] **Step 3: 交給使用者**

回報：兩份名單的筆數、各類別數量、`uncertain=Y` 的清單、抽查結果，以及請使用者審核的方式（改 `keep`、刪列、補列）。第二階段（live house、音樂祭遊戲）的計畫在使用者審核完名單後再寫。
