# 全台 live house 遊戲實作計畫

規格：`docs/2026-11-02-multi-game-design.md` 的 4.4、5.5 與 5.5 補充。

做法：沿用音樂祭遊戲的流程，查座標，用建置腳本把名單轉成 `games/livehouses/livehouses.json`，再以音樂祭的頁面為底換成票根主題。

## 共同限制

- 指令在 WSL 執行：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && <command>'`；Python 用 `.venv/bin/python`；WSL 指令內不可寫 `> nul`，要用 `/dev/null`。
- 專案不是 git repo，不要 `git init`。完整測試 `.venv/bin/python -m pytest -q` 通過且沒有 warning 是每個 task 的檢查點。
- 測試用 18765／18766，bot 用 8765／8766，其他檢查用 28765／28766。
- 介面與文件繁體中文、零簡體字（`~/.claude/rules/zh-style.md` A 表）、不用中文破折號、不用 emoji；程式碼、註解、識別字英文。Python 4 空格、完整 type hints、f-string、pytest。
- 外部 script 只用 d3 7.9.0（cdnjs）與 topojson-client 3.1.0（jsdelivr）。
- 頁面處理 loading、error、empty、success 四態，錯誤要有畫面說明並 `console.error`；鍵盤焦點可見；`prefers-reduced-motion` 關閉動畫；375px 無橫向捲動；1440×900 重點清楚。
- 名單 CSV 一律用 `utf-8-sig` 讀取（有 BOM，可能是 CRLF）。不要改 `data/review/livehouses.csv`。
- 遊戲代號 `livehouses`；bridge 訊息格式不變。

## Task 1：座標

產出 `data/livehouse_coords.json`：`{ "<id>": { "lat": float, "lon": float, "precision": "venue"|"area"|"city", "source": "<URL 或說明>" } }`，涵蓋名單每一列。

- `venue`：場地本身或門牌（OSM／Wikidata 物件或門牌定位）。`area`：只定位到路段或行政區中心。`city`：完全查不到才用縣市中心，並在回報列出。
- 同一棟建築裡的場地可以共用座標（例如 Legacy TERA 與 SUB LIVE）。
- 驗收：每個點都落在該列 `city` 的縣市範圍內（`tools/build_universities.py` 的 `load_counties` 與 `point_in_rings`）；`venue` 精度的點，反查（Nominatim reverse）得到的行政區要和地址的行政區相同，不同的逐筆列出並處理。

## Task 2：建置腳本

新增 `tools/build_livehouses.py`、`tests/test_livehouses.py`。寫法比照 `tools/build_festivals.py`（問題全部收集後一次報出、`BuildError`、測試可用關鍵字參數改路徑）；能直接匯入共用的函式就匯入。

`build() ->` 寫出 `games/livehouses/livehouses.json`：

```
{ "venues": [ { "id", "name", "brand", "branch", "category", "category_label", "city", "district",
                "address", "lat", "lon", "answers": [normalized], "hints": [h1, h2, h3] } ],
  "brands": { "<norm(brand)>": "<example text>" } }
```

- 只收 `keep == "Y"` 的列，依 id 排序。`brands` 只放有兩間以上分店的品牌，值是最短的品牌加分店連寫（例如 `LegacyMAX`）。
- 答案：`name`、`aliases`、品牌與分店連寫（`brand + branch`），品牌只有一間店時再加品牌本身，全部經 `textnorm.norm` 去重。
- 類型中文：`livehouse` Live house；`large_venue` 大型演出場館；`arena` 體育館、巨蛋或展覽館；`bar` 有固定演出的酒吧或咖啡廳。
- `district`：從 `address` 取縣市之後的第一個鄉鎮市區（例如「中正區」），取不到是空字串。
- 提示：hint1「{類型}，{city}{district}」；hint2 名稱第一個字加每個其餘非空白字元一個「○」，空白保留；hint3 `address` 截到第一個「號」（含），沒有「號」就用整串。
- 檢查（全部列出後才結束）：
  - 答案同時屬於多列：等於其中一列 `norm(name)` 就建置失敗並指出是哪一列的別名造成；別名互撞就從這些列移除並列入報告。
  - 兩間以上分店的品牌本身不可出現在任何一列的答案裡。
  - 每列至少一個答案的原文讓 `parse_guesses(text) == [text]`。
  - 座標缺少、`precision` 不合法或不在 `city` 範圍內：失敗。
  - hint3 含任何長度 3 以上的答案（比較時都用 `norm`）：失敗並列出 id。
  - 座標檔裡有名單沒有的 id：失敗。

測試：提示三段文字、`district` 取法、歧義兩種情況、無可打答案、座標在縣市外、未知座標 id、`keep=N` 不收、品牌答案規則（兩間以上不算、一間算、`LegacyTera` 這種連寫算）、hint3 洩題、`brands` 內容。全部用暫存目錄的小檔案。真實資料的新鮮度測試（已存檔案等於重新建置）由 controller 在座標完成後加上。

## Task 3：遊戲頁

新增 `games/livehouses/index.html`、`game.js`，以及從 `games/universities/` 複製的 `counties-10t.json` 與 `LICENSE-taiwan-atlas.txt`。`games/shell/games.json` 的 `livehouses` 設為 ready，`tests/test_webserver.py` 的 ready 斷言跟著改，並加一個測試確認 `/livehouses/` 與 `/livehouses/livehouses.json` 回 200。

- 以 `games/festivals/` 目前的頁面為底複製調整，機制保留：計時（可暫停）、本場排行、即時作答、答對動畫、區域快速切換、標籤避免重疊、同座標的點排成圓環、提示卡、交卷與成績單、公布解答、單獨開啟時自己連 bridge。沒有 Bonus，相關程式與畫面都拿掉，手環圖片機制也不要。
- 金門小框：音樂祭已移除，要從大專校院（`games/universities/game.js`）的做法帶回來；`HIDDEN_COUNTIES` 只留連江縣。
- 答案比對：`GameKit.norm` 後比對 `answers`；答對 `gained: 1`；已答過 `already`；`found`、`total` 算全部。輸入等於 `brands` 的 key 且不是答案時回 `wrong`、`gained: 0`，頁面顯示「請打分店名，例如 {brands 的值}」。
- `gameApi` 依 `games/shared/gamekit.js` 開頭的規則，`key` 與結果的 `game` 都是 `livehouses`。
- 主題：票根與場內燈光，版面和字型都要和音樂祭、大專校院不同。深色場館底、舞台燈光漸層。每找到一間，票根夾多一張票根：左邊是主體（場地名稱、類型、縣市區、找到的人），右邊是用虛線撕線隔開的副券（序號，依找到順序），邊緣有打孔缺口。票根顏色依類型分四種，地圖上的點也依類型分色並附圖例。
- 提示卡第一段的標籤是「類型與地區」，第三段是「地址」。
- README 在「全台音樂祭」之前或之後加一節「全台 live house」：玩法、連鎖分店打法、提示、資料檔與重建指令、名單尚未審核。

## Task 4：驗收

controller 在瀏覽器檢查：答對、已答過、只打 `Legacy` 回 wrong 並出現提示、`LegacyTera` 算對、提示依序揭露、切分頁計時暫停、金門點可答、375px 與 1440×900 版面、console 無非預期錯誤。之後派一個獨立 agent 對照本計畫審查 Task 2 與 Task 3，修正一輪。
