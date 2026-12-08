# 全台音樂祭遊戲 實作計畫（第二階段之一）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在分頁頁面加入可以玩的「全台音樂祭」遊戲：地圖上的正式題目、答出才出現的 Bonus 題（加倍計分）、點地圖給越來越多的提示，並接上 Discord。

**Architecture:** 建置腳本把使用者審過的 `data/review/festivals.csv`、別名清單 `data/festival_aliases.csv` 和座標檔 `data/festival_coords.json` 整理成 `games/festivals/festivals.json`（每筆含所有可接受答案的正規化形式與三段提示文字），遊戲頁只讀這個 JSON。遊戲頁照外框頁的 `window.gameApi` 介面運作，Bonus 題答對時回 `gained: 2`。

**Tech Stack:** Python 3.11、pytest；瀏覽器端原生 JavaScript、d3 7.9.0、topojson-client 3.1.0；沿用 `games/shared/gamekit.js`。

**Spec:** `docs/2026-11-02-multi-game-design.md`（第 4 節、5.6 與「5.6 補充」）

## Global Constraints

- 所有指令在 WSL 執行：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && <command>'`；Python 用 `.venv/bin/python`；測試 `.venv/bin/python -m pytest -q`，輸出要乾淨。
- 專案不是 git repo，不要 `git init`；每個 task 最後以完整測試通過作為檢查點。
- WSL 沒有 Node.js；JavaScript 行為由 controller 在內建瀏覽器驗證。
- 測試與開發伺服器用 18765／18766（使用者的 bot 用 8765／8766）；跑 pytest 時不能有 dev server 佔用 18765。
- 介面文字繁體中文、零簡體字（`~/.claude/rules/zh-style.md` A 表 grep 0 hit）、不用中文破折號、不用 emoji；程式碼、註解、識別字用英文。
- 外部 script 只用鎖定版本：d3 7.9.0（cdnjs）、topojson-client 3.1.0（jsdelivr）。
- 每個頁面處理 loading、error、empty、success 四態；錯誤要有畫面說明並 `console.error`。
- 鍵盤焦點可見、`prefers-reduced-motion` 時關閉動畫、375px 寬度沒有橫向捲動、1440×900 直播畫面重點清楚。
- 遊戲代號 `festivals`；bridge 訊息格式不變。
- 讀名單與別名 CSV 一律用 `utf-8-sig`（檔案有 BOM，可能是 CRLF）；`checked_on` 可能是 `YYYY-MM-DD` 或 `YYYY/M/D`。
- 類型中文名稱：rock 搖滾、indie 獨立音樂、electronic 電子音樂、jazz 爵士、indigenous 原住民音樂、pop 流行、hiphop 嘻哈、mixed 綜合、other 其他。

## Review Focus

1. 同一個簡稱可能對到兩個音樂祭：建置時要擋下，不能讓玩家一個答案解鎖錯的音樂祭（Task 4 測試）。
2. 名單裡有些列的名稱和別名都打不出來（含 @、假名、中英之間有空白）：每列至少要有一個 Discord 打得出來的答案，否則建置失敗並列出是哪幾列（Task 4 測試）。
3. Bonus 題答對後才出現在地圖與手環架，不能影響「已找到幾個」的進度與總數；重複答 Bonus 題回 `already` 不再加分（Task 5 驗證）。
4. 點同一個點連續點：提示依序揭露、到第三段為止不再變化；答出來後該點的提示不再顯示（Task 5 驗證）。
5. 全形英數（ＬＥＧＡＣＹ、Ｓ２Ｏ）在 Discord 打出來要能作答（Task 1 測試）。

---

### Task 1: 切詞先做 NFKC，正規化把「恒」當成「恆」

**Files:**
- Modify: `scores.py`（`parse_guesses` 開頭）、`textnorm.py`、`games/shared/gamekit.js`（`norm`）、`games/shared/norm_cases.json`
- Test: `tests/test_scores.py`、`tests/test_textnorm.py`

**Interfaces:**
- Produces: `parse_guesses(text)` 在切詞前先 `unicodedata.normalize("NFKC", text)`，回傳的答案是 NFKC 後的文字。
- Produces: `textnorm.norm` 與 `GameKit.norm` 都把「恒」（U+6052）換成「恆」，和現有的「台」換「臺」同一步；`norm_cases.json` 加上 `["恒春", "恆春"]`。改完重新產生 `games/universities/schools.json`，`test_checked_in_file_matches_a_fresh_build` 要通過。controller 在瀏覽器確認 `GameKit.norm` 仍與全部案例一致。

- [ ] **Step 1: 寫失敗的測試**

```python
def test_parse_folds_fullwidth_and_decomposed_text() -> None:
    assert parse_guesses("ＬＥＧＡＣＹ") == ["LEGACY"]
    assert parse_guesses("Ｓ２Ｏ") == ["S2O"]
    assert parse_guesses("台大１０１") == ["台大101"]
    assert parse_guesses("Bogotá") == ["Bogotá"]
```
- [ ] **Step 2: 跑測試確認失敗**（`.venv/bin/python -m pytest -q tests/test_scores.py`，Expected: FAIL）
- [ ] **Step 3: 實作**
- [ ] **Step 4: 跑全部測試**（Expected: 全部 PASS）

---

### Task 2: 外框頁補強

**Files:**
- Modify: `games/shared/gamekit.js`（檔案開頭的註解）、`games/shell/shell.js`

**Interfaces:**
- Produces: `gamekit.js` 開頭寫明遊戲頁必須遵守的 `window.gameApi` 規則：script 執行時同步設定；`key` 等於 `games.json` 的代號；`ready` 是 Promise；`guess(text, author)` 回傳 `{ game, status: 'correct'|'already'|'wrong', gained, message, found, total }`；`setActive(active)`、`setDiscordStatus(text, kind)`。
- Produces: shell 收到 `guess` 的回傳值後檢查格式；不是物件或 `status` 不在三種之內時，回 `{"error": "game returned an invalid result"}` 並 `console.error`。
- Produces: 分頁列寬度改變時（ResizeObserver），把目前的分頁捲回可見範圍（`scrollIntoView({ block: 'nearest', inline: 'nearest' })`，減少動態效果時 `behavior: 'auto'`）。

- [ ] **Step 1: 修改 `gamekit.js` 註解與 `shell.js`**
- [ ] **Step 2: controller 瀏覽器驗證**（`tools/dev_server.py --with-fake-game`）：在假遊戲頁把 `gameApi.guess` 暫時換成回傳 `undefined`，送答案後 dev server 印出 `error=game returned an invalid result`；以 1440 寬載入 `#fake` 後縮到 375 寬，目前分頁仍在分頁列的可見範圍內。
- [ ] **Step 3: 跑全部測試**

---

### Task 3: 音樂祭座標

**Files:**
- Create: `data/festival_coords.json`

**Interfaces:**
- Produces: `{ "<id>": { "lat": float, "lon": float, "precision": "venue" | "area" | "city", "source": "<URL 或說明>" } }`，涵蓋 `festivals.csv` 每一列（含 keep=N）。

- [ ] **Step 1: 查座標**

controller 依 `main_venue` 與 `city` 派研究 subagent 查座標（依地區分兩到三個平行），規則比照大專校院：優先用 Wikidata 或 OpenStreetMap 的場地座標（`precision: venue`）；場地只寫到區域或街道（例如「臺中市中區繼光街」）時用該區域中心（`area`）；完全查不到才用縣市政府所在地（`city`），並在回報裡列出。每筆附來源。
- [ ] **Step 2: 合併成一個 JSON 並在 Task 4 的建置檢查中驗證**（座標必須落在該列 `city` 的縣市範圍內）

---

### Task 4: 建置腳本

**Files:**
- Create: `tools/build_festivals.py`
- Create: `games/festivals/festivals.json`（產出）
- Test: Create `tests/test_festivals.py`

**Interfaces:**
- Consumes: `data/review/festivals.csv`、`data/festival_aliases.csv`（使用者審過的別名清單：`id,name,keep,extra_aliases,typeable_existing,notes`，`extra_aliases` 以 `|` 分隔）、`data/festival_coords.json`、`games/universities/counties-10t.json`、`textnorm.norm`、`scores.parse_guesses`、`tools.build_universities.load_counties` 與 `point_in_rings`。
- Produces: `build() -> list[dict]` 與 CLI `python tools/build_festivals.py`（寫出 JSON；任何檢查失敗就列出所有問題並以非 0 結束）。每筆：
  ```
  { "id", "name", "genre", "genre_label", "venue", "city", "first_year", "last_year",
    "status": "active"|"ended", "bonus": bool (keep == "N"), "lat", "lon",
    "answers": [normalized strings], "hints": [hint1, hint2, hint3] }
  ```
- 答案：`name`、`aliases`、`extra_aliases` 經 `norm` 後去重。
- 提示文字：
  - hint1：仍在辦寫「{first_year} 年起，{類型}」；已停辦寫「{first_year} 至 {last_year} 年，已停辦，{類型}」；首屆與最後一屆同年時寫「{year} 年，{仍在辦或已停辦}，{類型}」。
  - hint2：名稱的第一個字加上每個剩下字元一個「○」（空白保留），例如「浮現祭」→「浮○○」。
  - hint3：`main_venue`。
- 檢查（全部列出後才結束）：
  - 某個正規化答案同時屬於兩個音樂祭：兩邊都移除該答案並列入報告；移除後若有音樂祭沒有任何答案，建置失敗。
  - 每筆至少一個答案的原文讓 `parse_guesses(text) == [text]`（Discord 打得出來），否則建置失敗並列出 id。
  - 座標缺少或不在 `city` 的縣市範圍內：建置失敗。
  - `festival_aliases.csv` 出現 `festivals.csv` 沒有的 id：建置失敗。

- [ ] **Step 1: 寫失敗的測試**（`tests/test_festivals.py`）：
  - `test_hint_texts`：用三筆手寫資料（仍在辦、已停辦、同年）斷言三段提示文字完全符合上面的格式。
  - `test_ambiguous_answer_is_removed_from_both`、`test_row_without_typeable_answer_fails`、`test_coordinate_outside_city_fails`、`test_unknown_alias_id_fails`：用暫存目錄裡的小型 CSV／JSON 斷言報告內容與失敗。
  - `test_bonus_flag_follows_keep`。
  - `test_checked_in_file_matches_a_fresh_build`：`games/festivals/festivals.json` 等於重新建置的結果。
- [ ] **Step 2: 跑測試確認失敗**
- [ ] **Step 3: 實作**
- [ ] **Step 4: 產出 JSON 並跑全部測試**

---

### Task 5: 音樂祭遊戲頁

**Files:**
- Create: `games/festivals/index.html`、`games/festivals/game.js`（必要時 `games/festivals/style.css`）
- Modify: `games/shell/games.json`（`festivals` 的 `ready` 改為 true）
- Copy: `games/universities/counties-10t.json` 與其 LICENSE 到 `games/festivals/`（或改用相對路徑讀大專校院的檔案，二選一並說明）

**Interfaces:**
- Consumes: `games/festivals/festivals.json`（Task 4）、`GameKit`（含 Task 2 寫下的 `gameApi` 規則）。
- Produces: `window.gameApi`（`key: "festivals"`）。

行為：
- 主題是「手環收藏」，版面與風格要和大專校院的答案卡完全不同：地圖加上一個手環架，每找到一個音樂祭多一條布手環（顯示名稱與年份）；已停辦的手環褪色並印上最後一屆年份；Bonus 手環要有明顯不同的樣式並標示 Bonus。
- 正式題目（`bonus: false`）在地圖上顯示待答的點，算進總數與進度；Bonus 題不顯示、不算總數，答出才出現在地圖與手環架。找到的點要能分辨仍在辦與已停辦。
- 答案比對：輸入經 `GameKit.norm` 後比對 `answers`。答對正式題目 `gained: 1`；答對 Bonus 題 `gained: 2`，`message` 標明 Bonus；已答過回 `already`、`gained: 0`。`found` 與 `total` 只計正式題目。
- 提示：點一個還沒答出的點顯示提示卡，第一次點顯示 hint1，再點加上 hint2，再點加上 hint3，之後不再變化；答出後該點不再顯示提示。提示免費。
- 其餘沿用大專校院已有的機制：計時（可暫停）、本場排行、即時作答、答對動畫、區域快速切換、標籤避免重疊、交卷與成績單、公布解答（公布時 Bonus 題也一起顯示）。
- 單獨開 `/festivals/` 時自己連 bridge；嵌在外框頁時不連。

- [ ] **Step 1: 實作頁面並把 `games.json` 的 `festivals` 設為 ready**
- [ ] **Step 2: controller 瀏覽器驗證**（`tools/dev_server.py --replay ...`，答案取自實際資料）：正式題目答對 +1、Bonus 題答對 +2 並出現、重複答回 already；提示依序揭露到第三段為止；Bonus 題不影響總數；計時在切到別的分頁時暫停；375px 與 1440×900 版面正常；console 沒有非預期的錯誤。
- [ ] **Step 3: 跑全部測試**

---

### Task 6: 文件與交付

**Files:**
- Modify: `README.md`

- [ ] **Step 1: README 補上音樂祭遊戲**：題目與 Bonus 規則、提示怎麼用、別名清單 `data/festival_aliases.csv` 的用途與修改後要重新執行 `python tools/build_festivals.py`、座標檔的來源。
- [ ] **Step 2: 最終檢查**：完整測試通過、`tools/build_festivals.py` 與 `tools/validate_review_lists.py data/review/festivals.csv` 都通過、簡體字 grep 0 hit。
- [ ] **Step 3: 交給使用者**：回報題目數、Bonus 數、被移除的歧義答案、座標精確度分布（venue／area／city 各幾筆）。
