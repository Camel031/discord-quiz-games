# 第一階段完成紀錄與第二階段待辦

日期：2026-11-02

## 第一階段完成了什麼

- 分頁頁面：`http://127.0.0.1:8766/`，大專校院已接上，其他五個分頁顯示「製作中」。
- bot：切詞放寬（中文 20 字、英文可夾數字與重音、中英混寫算一個答案）、`!rank all` 總排行（不含 mixed）。
- 名單：`data/review/livehouses.csv`（132 筆）與 `data/review/festivals.csv`（99 筆），等使用者審核。
- 工具：`tools/dev_server.py`（不接 Discord 的測試伺服器）、`tools/validate_review_lists.py`（名單格式檢查）。

## 第二階段計畫必須處理的事

- 名單的 name 與 aliases 不一定能直接在 Discord 打出（中英之間有空白、含 @、日文假名）。建置遊戲資料時要產生可打的答案形式，並檢查每筆至少有一個可打的答案（含 brand 加 branch 的連寫）。
- 建置腳本讀名單時用 utf-8-sig（名單有 BOM）；checked_on 可能是 2026-11-02 或 2026/11/2 兩種寫法。
- `parse_guesses` 先做 Unicode NFKC，讓全形英數（ＬＥＧＡＣＹ）與分解式重音可以作答。
- 單獨成詞的 `&` 目前會讓整則訊息被忽略，世界地圖會遇到（Bosnia & Herzegovina、Trinidad & Tobago）。
- 遊戲頁要遵守的 gameApi 規則寫成文件放在 shell.js 或 gamekit.js 開頭：`window.gameApi` 要在 script 執行時同步設定，`ready` 是 Promise，`guess` 回傳完整的 result 物件；shell 也應該檢查回傳值。
- 視窗變窄後，目前分頁可能被捲出分頁列，live house 與音樂祭是第 5、6 個分頁，要讓目前分頁自動捲回畫面內。
- `norm_cases.json` 補上 NFKD 產生空白與 İ 的案例。

## 名單已知的缺口（審核時參考）

- Live house：宜蘭縣、南投縣、雲林縣、嘉義縣、連江縣沒有任何場地；臺北非常Live! 名單中的吾家音樂展演空間、延聲音樂、吉合音樂、Familia 因為查不到門牌沒有收。
- 音樂祭：以下線索只查到名稱，沒有收進名單：破風祭、湖畔音樂祭、吉姆HEN醉音樂節、桃園本色祭、台灣樂團節、Park Park Carnival、喔北搖、JAM JAM ASIA、臺南爵士嘉年華、龐克折返跑、自由路上音樂節、大安沙雕音樂季、搖滾連續祭、ADJU 音樂節、台灣暴走、諸羅祭、臺南城市音樂節、高雄管樂節、無限自由音樂藝術節、屏東海口祭、卦山村叫春小搖滾、鹽琉趴、洄潮計畫；抽查時另外發現 2025 恆春熱、2026 呼聲 VOICES 不在名單內。
- notes 欄大多是研究時寫的英文說明。
