# 公開版第一階段（單機重構）實作計畫

> For agentic workers: REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

Goal：完成設計文件第 13 節遷移步驟 1–4。答案比對抽成每個遊戲一份 `rules.js`，切詞有 Python 與 JS 共用的測資，名單拆成公開資料與答案資料，遊戲頁改成只負責呈現的 `gameView`，狀態集中到 shell 的本機房間 `LocalRoom`。做完後單機模式的玩法、`bot.py`、`bridge.py` 與 bridge 的訊息格式都和現在一樣。

Architecture：新增幾個不碰 DOM 的 ES module（`games/shared/norm.js`、`games/shared/guesswords.js`、`games/shared/localroom.js`、`games/<key>/rules.js`），Node 測試、瀏覽器與第二階段的 Cloudflare 程式共用。shell 改成 ES module 並持有一個 `LocalRoom`：bridge 送來的 `guess`、`check` 交給房間，房間把快照與事件推給各遊戲 iframe 的 `window.gameView`。遊戲頁只載入 `public.json`；名稱與別名只在 `answers.json`，由房間在解鎖後隨事件送出。轉換期間 shell 同時支援舊的 `gameApi` 與新的 `gameView`，一次轉一個遊戲，Task 11 才移除舊路徑。

Tech Stack：Python 3.11（discord.py、websockets、aiohttp）、pytest；瀏覽器原生 ES module（不打包）、d3 7.9.0、topojson-client 3.1.0；JS 測試用 Node 內建的 `node:test` 與 `node:assert/strict`（Windows 上的 Node v24.13.0，不裝 npm 套件）。

Spec：`docs/2026-12-09-public-multiroom-design.md`，第 6 節與第 13 節步驟 1–4。步驟 5 以後（Cloudflare）另寫計畫。

和設計文件不同的地方（實作者的判斷）：
- 設計文件第 13 節步驟 1 寫「單機頁面改用規則模組」。本計畫的 `rules.js` 在 Task 4–6 建好並測試，但頁面要到 Task 8–10 改成 `gameView` 時才透過 `LocalRoom` 用到它，頁面因此只改寫一次。
- 設計文件 6.3 寫「單機模式的頁面兩份都載入」。本計畫改成由 shell 的本機房間載入 `answers.json`，遊戲頁只載入 `public.json`，單機與公開版的頁面程式因此完全相同。
- 設計文件 6.4 的 `load(snapshot)` 多一個參數：`load(snapshot, host)`，`host.send(cmd)` 就是設計文件說的「shell 提供的 `send(command)`」。
- 同一個正規化答案對到兩個項目時，`rules.build` 直接報錯中止（設計文件 6.2）。現在大專校院與音樂祭的頁面支援一次解鎖多個項目，但三份資料都沒有這種答案，所以 `match` 只回一個 ID。

## Global Constraints

- Python 指令在 WSL 執行：`wsl -d Ubuntu-20.04 -- bash -c 'cd ~/code/Game && <command>'`；Python 用 `.venv/bin/python`；完整測試 `.venv/bin/python -m pytest -q`，要全過且沒有 warning。
- JS 測試在 Windows PowerShell 執行，工作目錄 `\\wsl.localhost\ubuntu-20.04\home\camel0311\code\Game`：`node --test "tests/js/*.test.js"`。WSL 裡沒有 Node，而且這個 distro 關閉了 Windows interop，不能從 WSL 呼叫 `node.exe`。JS 測試讀檔用相對於 repo 根目錄的路徑。
- 每個 task 的檢查點：pytest 全過；Task 1 之後 `node --test` 也全過。
- 手動驗證用 dev server（`.venv/bin/python tools/dev_server.py --replay "<答案>:<名字>" ...`，網頁 18766、bridge 18765）；使用者的 bot 可能佔用 8765／8766。結束時用明確 PID 停掉自己開的程序。
- 不修改 `bot.py`、`bridge.py`、`dc-bridge.user.js`。bridge 訊息（`hello`、`guess`、`result`、`check`、`checked`）與 `result` 欄位 `{ game, status, gained, message, found, total }` 不變。
- 每個 task 最後 commit 一次；commit message 英文，不加任何 AI 署名（不加 Co-Authored-By）。開始執行前先問使用者是否同意逐 task commit；push 另外問。
- 介面文字繁體中文、零簡體字（`~/.claude/rules/zh-style.md` A 表 grep 到 0 筆）；程式碼、註解、識別字英文；不用中文破折號；不新增 emoji（既有的 `✓` 文案照舊）。
- 玩家看到的文案（訊息、提示、按鈕、確認對話框）照現有字串原樣搬移，不改字。
- 外部 script 只用 `https://cdnjs.cloudflare.com/ajax/libs/d3/7.9.0/d3.min.js` 與 `https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js`。
- 頁面處理 loading、error、empty、success 四態，錯誤要有畫面說明並 `console.error`；鍵盤焦點可見；`prefers-reduced-motion` 時關閉動畫；375px 寬不出現橫向捲動。
- 項目的名稱、別名、提示只能出現在 `answers.json`、`rules.js` 的輸出與房間事件裡。遊戲頁（iframe 文件）在項目解鎖或公布解答之前，DOM 與網路請求都不能含有它的名稱（設計文件 6.3）。
- 新的 JS 檔一律是 ES module，彼此用相對路徑 import（例如 `../shared/norm.js`），瀏覽器與 Node 才能共用。

## Review Focus

1. 答案資料或遊戲頁還在載入、或載入失敗時收到 Discord 答案：要回 `{ error: 'game is loading' }` 或 `{ error: 'game failed to load' }`，不能當成答錯（Task 8 手動驗證）。
2. 在不是目前顯示的遊戲按「重新開始」：只清那個遊戲，其他遊戲的進度與目前遊戲的計時不受影響（Task 7 測試 `restart clears only that game`）。
3. 音樂祭 Bonus 題在正式題之前被答出或被公布：地圖上出現該點、題數與完成進度不變、不觸發自動交卷（Task 6、Task 7 測試，Task 10 手動驗證）。
4. 交卷或公布解答之後還有人打答案：回 `wrong`、訊息「已經交卷了」、不加分、不發事件（Task 7 測試 `empty text and guess after finish return wrong without events`）。
5. 在遊戲 iframe 裡按 F5（或按重新開始後頁面重載）：畫面從快照重建已解鎖項目、本場排行、即時作答、已開的提示，計時接著跑（Task 8 手動驗證，Task 9、10 照做）。

---

### Task 1：JS 測試環境與共用的 `norm.js`

Files:
- Create: `package.json`
- Create: `games/shared/norm.js`
- Create: `tests/js/norm.test.js`
- Modify: `README.md`（「測試」一節）

Interfaces:
- Produces: `package.json` 內容只有 `{"private": true, "type": "module"}`，讓 Node 把 `.js` 當 ES module。
- Produces: `games/shared/norm.js` → `export function norm(text: string): string`，規則和 `games/shared/gamekit.js:49-57` 完全相同：台→臺、恒→恆、NFKD、去掉 `\p{Mn}`、轉小寫、去掉所有空白。`gamekit.js` 的 `norm` 到 Task 11 才移除。

- [ ] Step 1：寫失敗的測試 `tests/js/norm.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { norm } from '../../games/shared/norm.js';

test('norm matches the shared cases', () => {
  const cases = JSON.parse(readFileSync('games/shared/norm_cases.json', 'utf8'));
  assert.ok(cases.length > 0);
  for (const [raw, expected] of cases) assert.equal(norm(raw), expected, raw);
});
```

- [ ] Step 2：在 PowerShell 跑 `node --test "tests/js/*.test.js"`，預期 FAIL（找不到 `norm.js`）。
- [ ] Step 3：建立 `package.json` 與 `games/shared/norm.js`。
- [ ] Step 4：再跑一次，預期 1 個測試 PASS；pytest 全過。
- [ ] Step 5：README「測試」一節補上 JS 測試指令，並寫明要在 Windows PowerShell 跑、原因同 Global Constraints。
- [ ] Step 6：Commit：`git add package.json games/shared/norm.js tests/js/norm.test.js README.md`，message `Add shared norm module and Node tests`。

### Task 2：切詞的共用測資與 JS 版

Files:
- Create: `tests/fixtures/guess_words.json`
- Create: `games/shared/guesswords.js`
- Create: `tests/js/guesswords.test.js`
- Modify: `tests/test_scores.py`（`test_words_keep_parts_and_scripts` 116、`test_words_follow_the_parse_guesses_rules` 125、join 測試 149–171）

Interfaces:
- Produces: `tests/fixtures/guess_words.json`：

```json
{
  "parse": [
    { "text": "Clash 高雄, 大庫", "parts": [[["Clash", "latin"], ["高雄", "cjk"]], [["大庫", "cjk"]]] }
  ],
  "join": [
    { "text": "Clash 高雄", "known": ["Clash 高雄"], "guesses": ["Clash 高雄"], "asked": ["Clash 高雄", "Clash"] }
  ]
}
```

  `asked` 只在原測試有斷言時才寫。`parse` 要包含回傳 `[]` 的案例：`"板橋 123"`、`"   "`、六次 `"Clash 高雄"`（超過 10 個答案）。
- Produces: `games/shared/guesswords.js`：
  - `export const MAX_TOKENS_PER_MESSAGE = 10`、`MAX_CJK_LENGTH = 20`、`MAX_LATIN_LENGTH = 64`、`MAX_MIXED_LENGTH = 30`（同 `scores.py:15-18`）。
  - `export function parseGuessWords(text: string): Array<Array<[string, 'latin' | 'cjk' | 'mixed']>>`，行為同 `scores.parse_guess_words`（`scores.py:39-91`）。
  - `export async function joinScripts(words: Array<[string, string]>, known: (text: string) => Promise<boolean>): Promise<string[]>`，行為同 `scores.join_scripts`（`scores.py:94-133`），包括每段文字最多問一次、`known` 丟出的錯誤往外傳。
  - 這個模組目前沒有呼叫端，是給第二階段的 Room DO 用的；單機模式仍由 `bot.py` 呼叫 Python 版。

- [ ] Step 1：把上面列出的 Python 測試的輸入與預期搬進 `tests/fixtures/guess_words.json`，Python 測試改成讀它：

```python
CASES = json.loads(Path("tests/fixtures/guess_words.json").read_text(encoding="utf-8"))

@pytest.mark.parametrize("case", CASES["parse"], ids=lambda c: c["text"])
def test_parse_guess_words_shared_cases(case: dict) -> None:
    expected = [[tuple(word) for word in part] for part in case["parts"]]
    assert parse_guess_words(case["text"]) == expected

@pytest.mark.parametrize("case", CASES["join"], ids=lambda c: c["text"])
def test_join_scripts_shared_cases(case: dict) -> None:
    guesses, asked = join(case["text"], set(case["known"]))
    assert guesses == case["guesses"]
    if "asked" in case:
        assert asked == case["asked"]
```

  `test_join_lets_errors_through`（176）與「每段只問一次」的斷言留在程式裡，不搬。
- [ ] Step 2：pytest 全過。搬移不改行為；測試數會因 parametrize 改變，在回報裡記下前後數字。
- [ ] Step 3：寫失敗的 JS 測試 `tests/js/guesswords.test.js`：`parse` 每個案例 `assert.deepEqual(parseGuessWords(c.text), c.parts)`；`join` 每個案例用和 Python `join` 輔助函式（`tests/test_scores.py:137-146`）相同的假 `known`，斷言 `guesses` 與有寫的 `asked`；另加 `joinScripts rejects when known throws`、`joinScripts asks each text once`。
- [ ] Step 4：`node --test "tests/js/*.test.js"`，預期 FAIL。
- [ ] Step 5：實作 `games/shared/guesswords.js`，正規表示式逐條對照 `scores.py:20-36`，文字先 `normalize('NFKC')`。
- [ ] Step 6：JS 測試與 pytest 全過。
- [ ] Step 7：Commit，message `Share guess word cases between Python and JS`。

### Task 3：名單拆成公開資料與答案資料

Files:
- Create: `tools/public_data.py`
- Create: `tests/test_public_data.py`
- Rename（`git mv`，內容不變）：`games/universities/schools.json` → `games/universities/answers.json`；`games/livehouses/livehouses.json` → `games/livehouses/answers.json`；`games/festivals/festivals.json` → `games/festivals/answers.json`
- Create: `games/universities/public.json`、`games/livehouses/public.json`、`games/festivals/public.json`（由建置腳本產生）
- Modify: `tools/build_universities.py`（`OUT_JSON` 34、`main` 206-212）、`tools/build_livehouses.py`（`OUT_JSON` 72、`main` 423-446）、`tools/build_festivals.py`（`OUT_JSON` 65、`main` 470-502）
- Modify: `games/universities/game.js:656`、`games/livehouses/game.js:991`、`games/festivals/game.js:949`（`loadJson` 的檔名改成 `answers.json`）
- Modify: `tests/test_universities.py:16`、`tests/test_livehouses.py`（CLI 測試 664-738、741-745）、`tests/test_festivals.py`（`festivals_on_disk` 771 與 CLI 測試）、`tests/test_webserver.py`（15、31、44 的資料網址）
- Modify: `README.md`（各遊戲「改資料」一節的輸出檔名）

Interfaces:
- Produces: `games/<key>/answers.json` 就是原本的建置輸出，格式與內容完全不變（大專校院與音樂祭是陣列，live house 是 `{"venues": [...], "brands": {...}}`）。`build()` 的回傳值與現有的欄位測試都不動。
- Produces: `tools/public_data.py`：
  - `PUBLIC_FIELDS: dict[str, tuple[str, ...]] = {"universities": ("id", "category", "county", "lat", "lon"), "livehouses": ("id", "category", "category_label", "city", "lat", "lon"), "festivals": ("id", "genre", "genre_label", "city", "status", "lat", "lon")}`
  - `def records_of(game: str, answers: list[dict] | dict) -> list[dict]`：live house 取 `answers["venues"]`，其他原樣回傳。
  - `def public_items(game: str, answers: list[dict] | dict) -> list[dict]`：每筆只留 `PUBLIC_FIELDS[game]` 的欄位、依該順序、項目依原順序；音樂祭去掉 `bonus` 為 true 的項目。
  - `def write_public(game: str, answers: list[dict] | dict, path: Path) -> None`：`json.dumps(items, ensure_ascii=False, indent=1)` 加結尾換行，`newline="\n"`。
- Produces: `games/<key>/public.json`：陣列，每筆只有上面的欄位。
- Produces: 建置腳本常數改成 `OUT_ANSWERS`（`games/<key>/answers.json`）與 `OUT_PUBLIC`（`games/<key>/public.json`），`main()` 兩份都寫。live house 與音樂祭的 CLI：`--out` 仍是答案資料，新增 `--public-out`。

- [ ] Step 1：寫失敗的測試 `tests/test_public_data.py`：

```python
GAMES = ["universities", "livehouses", "festivals"]

def answers_of(game: str) -> list[dict] | dict:
    return json.loads(Path(f"games/{game}/answers.json").read_text(encoding="utf-8"))

@pytest.mark.parametrize("game", GAMES)
def test_checked_in_public_file_matches_the_answers(game: str) -> None:
    public = json.loads(Path(f"games/{game}/public.json").read_text(encoding="utf-8"))
    assert public == public_items(game, answers_of(game))

@pytest.mark.parametrize("game", GAMES)
def test_public_items_carry_only_public_fields(game: str) -> None:
    for item in public_items(game, answers_of(game)):
        assert tuple(item) == PUBLIC_FIELDS[game]

def test_festival_bonus_items_are_not_public() -> None:
    answers = answers_of("festivals")
    public_ids = {item["id"] for item in public_items("festivals", answers)}
    assert public_ids == {f["id"] for f in answers if not f["bonus"]}
    assert len(public_ids) == 106
```

- [ ] Step 2：pytest，預期 FAIL。
- [ ] Step 3：`git mv` 三個 JSON；實作 `tools/public_data.py`；改三個建置腳本的常數與 `main()`。
- [ ] Step 4：依 README 各遊戲「改資料」的指令執行三個建置腳本，產生 `public.json`；`git diff --cached --stat -M` 確認三個 `answers.json` 是 100% rename、沒有內容差異。
- [ ] Step 5：改三個 `game.js` 的檔名，以及上面列出的測試路徑；`test_webserver.py` 改成檢查 `/<key>/answers.json` 與 `/<key>/public.json` 都回 200。
- [ ] Step 6：pytest 全過；開 dev server（`--replay "政大:甲" "Legacy台中:乙" "野台開唱:丙"`），三個遊戲各答對一題。
- [ ] Step 7：README 改檔名；Commit，message `Split game data into public and answers files`。

### Task 4：大專校院的 `rules.js`

Files:
- Create: `games/universities/rules.js`
- Create: `tests/js/rules-universities.test.js`

Interfaces（三個遊戲的 `rules.js` 都是這個形狀；Task 5、6 只寫差異）：
- Produces: `export default rules`，`rules` 有：
  - `key: string`：等於 `games/shell/games.json` 的代號。
  - `build(answers): Index`：`answers` 是解析後的 `answers.json`。每個答案字串（大專校院是 `aliases`）先 `norm` 再建表；同一個正規化答案對到兩個項目時丟 `Error`。
  - `ids(index): string[]`：所有項目 ID，依 `answers.json` 的順序。
  - `match(index, text: string): { id: string } | { hint: string } | null`：`text` 是原始文字，模組自己 `norm`。
  - `points(index, id: string): number`
  - `counted(index, id: string): boolean`：是否算進題數、完成進度與自動交卷。
  - `reveal(index, id: string): object`：解鎖後頁面可以顯示的欄位，等於原始紀錄去掉答案與提示欄位。
  - `describe(index, outcome): string`：`outcome = { status: 'correct' | 'already' | 'wrong', id?: string, gained?: number, text: string }`，回傳現有頁面的訊息字串。
  - 可省略：`hints(index, id): string[]`、`info(index): object`。
- Produces: 大專校院的值：`points` 一律 1、`counted` 一律 true、`reveal` 去掉 `aliases`、沒有 `hints` 與 `info`；`describe` 依 `games/universities/game.js:459-484`：答錯 `「${text}」不在名單上`、重複 `已經劃記過：${name}`、答對 `✓ ${name}`。

- [ ] Step 1：寫失敗的測試，讀 `games/universities/answers.json` 建 `index` 後：

```js
test('common names resolve', () => assert.deepEqual(rules.match(index, '政大'), { id: '0001' }));
test('match ignores spacing and case', () => assert.deepEqual(rules.match(index, ' 國立 政治大學 '), { id: '0001' }));
test('unknown text is no match', () => assert.equal(rules.match(index, '不存在大學'), null));
test('ids keep file order and count 139', () => assert.equal(rules.ids(index).length, 139));
test('every item is worth one counted point', () => {
  for (const id of rules.ids(index)) {
    assert.equal(rules.points(index, id), 1);
    assert.equal(rules.counted(index, id), true);
  }
});
test('reveal drops the aliases', () => {
  const item = rules.reveal(index, '0001');
  assert.equal(item.name, '國立政治大學');
  assert.equal('aliases' in item, false);
});
test('describe keeps the page wording', () => {
  assert.equal(rules.describe(index, { status: 'correct', id: '0001', gained: 1, text: '政大' }), '✓ 國立政治大學');
  assert.equal(rules.describe(index, { status: 'already', id: '0001', text: '政大' }), '已經劃記過：國立政治大學');
  assert.equal(rules.describe(index, { status: 'wrong', text: '某某' }), '「某某」不在名單上');
});
test('build rejects an answer shared by two items', () => {
  assert.throws(() => rules.build([{ id: 'a', aliases: ['同名'] }, { id: 'b', aliases: ['同名'] }]));
});
```

  另外把 `tests/test_universities.py:59` 參數化的 16 組（別名, 校名）照搬成 JS 測試 `the shared common names resolve`。
- [ ] Step 2：`node --test`，預期 FAIL。
- [ ] Step 3：實作 `games/universities/rules.js`（`import { norm } from '../shared/norm.js'`）。
- [ ] Step 4：JS 測試全過；Commit，message `Add universities rules module`。

### Task 5：live house 的 `rules.js`

Files:
- Create: `games/livehouses/rules.js`
- Create: `tests/js/rules-livehouses.test.js`

Interfaces:
- Consumes: Task 4 的 `rules` 形狀。
- Produces: 答案字串來自 `venues[].answers`。`build` 另外建立品牌表（`answers.brands`：正規化品牌 → 範例分店答案）與地圖標籤：把 `games/livehouses/game.js:97-115` 的 `labelText` 與 971-979 的三段式唯一化搬進來。
- Produces: `match`：答案命中回 `{ id }`；沒命中但正規化後是 `brands` 的鍵時回 `{ hint: \`請打分店名，例如 ${example}\` }`；都不是回 `null`。
- Produces: `points` 一律 1、`counted` 一律 true；`hints(index, id)` 回該場地的 3 段 `hints`；`reveal` 去掉 `answers` 與 `hints`、另加 `label`；`info(index)` 回 `{ brandExample }`，內容等於 `game.js:981-985` 現在寫進 `#brandExample` 的文字。
- Produces: `describe`：答錯 `「${text}」不在名單上`、重複 `已經收過這張票根：${name}`、答對 `答對：${name}，得 1 分`。

- [ ] Step 1：寫失敗的測試：
  - `'Legacy台中'` 與 `'legacy 台中'` 都回 Legacy Taichung（`LH-C-001`）的 `{ id }`。
  - `'Legacy'` 回 `{ hint: '請打分店名，例如 LegacyMAX' }`；三個品牌鍵都不會被當成答案。
  - 143 個 ID；每個 `hints` 長度 3。
  - `reveal` 有 `label`、沒有 `answers` 與 `hints`；所有 `label` 互不相同。
  - `info(index).brandExample` 等於改寫前頁面 `#brandExample` 的文字（實作前先從現有頁面記下來寫進測試）。
  - 三種 `describe` 字串。
- [ ] Step 2：預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：全過；Commit，message `Add livehouses rules module`。

### Task 6：音樂祭的 `rules.js`

Files:
- Create: `games/festivals/rules.js`
- Create: `tests/js/rules-festivals.test.js`

Interfaces:
- Consumes: Task 4 的 `rules` 形狀。
- Produces: 答案字串來自 `answers`；`points` 是 Bonus 2、其他 1（`game.js:6-7`）；`counted` 是 `!bonus`；`hints` 回 3 段；`reveal` 去掉 `answers` 與 `hints`，保留 `bonus`、`lat`、`lon`、`genre`、`status`、`image`、`image_pos` 等（Bonus 題不在公開資料，頁面要靠 `reveal` 畫點）。
- Produces: `describe`：答錯 `「${text}」不在名單上`、重複 `已經收過這條手環：${name}`、答對 `答對：${name}，得 ${gained} 分`、答對 Bonus `答對 Bonus 題：${name}，得 ${gained} 分`。

- [ ] Step 1：寫失敗的測試：124 個 ID，其中 `counted` 為 true 的 106 個；`FE-A-014`（Bonus）`points` 2、`counted` false；`'野台開唱'` 回 `{ id: 'FE-A-001' }`；`reveal(index, 'FE-A-002').image` 是 `'img/FE-A-002.webp'`；四種 `describe` 字串。
- [ ] Step 2：預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：全過；Commit，message `Add festivals rules module`。

### Task 7：本機房間 `LocalRoom`

Files:
- Create: `games/shared/localroom.js`
- Create: `tests/js/localroom.test.js`

Interfaces:
- Consumes: `rules`（Task 4–6）。
- Produces: `games/shared/localroom.js`：
  - `export const LOCAL_PLAYER = '本機'`、`export const FEED_SIZE = 6`
  - `export function createLocalRoom({ current, now = () => Date.now() }): LocalRoom`
  - `room.add({ key, rules, answers }): void`：建立該遊戲的索引與空白狀態。
  - `room.has(key: string): boolean`；`room.current: string`（唯讀，改用 `switch`）。
  - `room.guess(text: string, author: string): Result`：對目前遊戲作答，`author` 是空字串時算 `LOCAL_PLAYER`。`Result = { game, status, gained, message, found, total }`，`found`、`total` 只算 `counted` 的項目。
  - `room.check(text: string): boolean`：目前遊戲的 `match` 回 `{ id }` 就是 true，已解鎖的也算（同現在的 `has()`）。
  - `room.command(cmd): Result | undefined`，`cmd = { action, game = room.current, text?, item? }`：
    - `switch`：`current = game`；暫停原遊戲的計時，新遊戲若已開始就恢復。可以切到還沒 `add` 的代號。
    - `start`：該遊戲開始計時（主持人開始打字時頁面送出，對應現在 input 事件的 `startTimer`）。
    - `guess`：主持人作答，作答者是 `LOCAL_PLAYER`，回傳 `Result`。
    - `finish`：交卷。`reveal`：還沒交卷就先交卷，再公布。`restart`：清空該遊戲的狀態。`hint`：打開 `item` 的下一段提示。
  - `room.snapshot(game: string): Snapshot`
  - `room.subscribe(listener: (event: RoomEvent) => void): () => void`
  - `Snapshot = { key, total, found: Array<{ item, by, at }>, latest: string | null, scores: Array<[string, number]>, feed: FeedEntry[], timer: Timer, now: number, over: boolean, revealed: boolean, missed: object[], hints: Record<string, string[]>, info: object }`。`found` 依解鎖順序，`item` 是 `rules.reveal` 的結果。
  - `Timer = { started: boolean, bankedMs: number, runStart: number | null, stoppedMs: number | null }`；經過時間是 `stoppedMs ?? bankedMs + (runStart === null ? 0 : now - runStart)`。
  - `FeedEntry = { status: 'correct' | 'already' | 'wrong', who, text, gained, item: object | null, hint: string | null }`，新的在前，最多 `FEED_SIZE` 筆。
  - `RoomEvent = { type: 'event', seq: number, game: string, kind, ... }`，`seq` 全房間共用、遞增：
    - `found`：`{ entry, message, found, total, scores }`
    - `already`、`wrong`：`{ entry, message }`
    - `timer`：`{ timer }`；`over`：`{ timer }`
    - `reveal`：`{ missed }`（所有未解鎖項目的 `reveal`，含 Bonus）
    - `hint`：`{ id, hints: string[] }`
    - `reset`：`{}`；`switch`：`{ current }`
- 行為（照現在 `game.js` 的做法）：
  - 空字串回 `wrong` 與空訊息、已交卷回 `wrong` 與「已經交卷了」；這兩種不發事件、不開始計時。
  - 其他作答先開始計時。答對時更新已解鎖、`latest`、本場排行（加 `gained`）；回傳值在交卷之前算好；所有 `counted` 項目都解鎖時自動交卷，事件順序是先 `found` 再 `over`。
  - `match` 回 `{ hint }` 時算 `wrong`，訊息就是那段 `hint`，`entry.hint` 也記這段文字。
  - 計時只在 `started && !over && game === current` 時走。
  - 提示只對存在、未解鎖、未公布、未交卷、而且 `rules.hints` 存在的項目有效，層數上限是提示段數；無效時回 `undefined`、不發事件。

- [ ] Step 1：寫失敗的測試，用一個兩題的假 `rules`（`a` 1 分；`b` 是 Bonus，2 分、`counted` false；答案分別是 `甲`、`乙`；`a` 有 2 段提示）與可控的 `now`：
  - `correct guess unlocks, scores and reports counted totals`
  - `already and wrong do not score`
  - `empty text and guess after finish return wrong without events`
  - `bonus does not change found or total and does not finish`
  - `the last counted item finishes the game after the found event`
  - `timer runs only for the current started game`
  - `restart clears only that game`
  - `host guess is credited to LOCAL_PLAYER`
  - `hint levels stop at the number of hints and skip found items`
  - `reveal finishes first and lists every missed item`
  - `snapshot rebuilds the state the events described`
  - `check is true for found answers too`
  - `seq increases across games`
  另外一個整合測試用真的 `games/universities/rules.js` 與 `answers.json`：`room.guess('政大', '甲')` 回 `{ game: 'universities', status: 'correct', gained: 1, message: '✓ 國立政治大學', found: 1, total: 139 }`。
- [ ] Step 2：預期 FAIL。
- [ ] Step 3：實作。
- [ ] Step 4：全過；Commit，message `Add LocalRoom for single-machine games`。

### Task 8：shell 接上本機房間，大專校院改成 `gameView`

Files:
- Create: `games/shared/standalone.js`
- Modify: `games/shell/index.html:8-9`（`shell.js` 改成 `type="module"`；`gamekit.js` 維持 `defer` 並留在它前面）
- Modify: `games/shell/shell.js`（`answer` 68-81、`knows` 84-88、`onFrameLoad` 112-124、`select` 200-215、啟動 255-286）
- Modify: `games/universities/index.html:518-521`（`game.js` 改成 `type="module"`）
- Modify: `games/universities/game.js`（改寫成只負責呈現）
- Modify: `tests/test_webserver.py`（新增 content type 檢查）
- Modify（只在 Step 1 的測試失敗時）：`webserver.py:38-40`

Interfaces:
- Consumes: `createLocalRoom`、`LocalRoom` 的型別（Task 7）；`games/universities/rules.js`（Task 4）。
- Produces: 遊戲頁的 `window.gameView`（Task 9、10、11 照用）：
  - `key: string`
  - `ready: Promise<void>`：`public.json` 與地圖載入完成。
  - `load(snapshot: Snapshot, host: { send(cmd): Promise<Result | undefined> }): void`：清掉畫面、依快照重畫，不播動畫。
  - `apply(event: RoomEvent): void`：依事件更新畫面；漣漪與 toast 只在這裡播。收到 `reset` 時呼叫 `location.reload()`。
  - `setActive(active: boolean): void`：只處理焦點與顯示，不管計時。
  - `setStatus(text: string, kind: '' | 'on' | 'off'): void`
- Produces: `games/shared/standalone.js` → `export async function runStandalone(view, { key }): Promise<void>`：頁面不在 iframe 裡時，自己建 `LocalRoom`，`import(new URL('rules.js', location.href))` 與 `fetch('answers.json')` 後 `room.add`，等 `view.ready` 後 `view.load(room.snapshot(key), host)`、`room.subscribe((e) => e.game === key && view.apply(e))`，再呼叫 `GameKit.connectBridge({ getGame: () => key, onGuess: (t, a) => room.guess(t, a), onCheck: (t) => room.check(t), onStatus: view.setStatus })`。
- shell 的行為：
  - 啟動時 `createLocalRoom({ current })`；`select(key)` 時送 `room.command({ action: 'switch', game: key })`。
  - `onFrameLoad`：iframe 有 `gameView` 時走新路徑。還沒 `room.has(key)` 就 `import(\`${path}rules.js\`)` 並 `fetch(\`${path}answers.json\`)` 後 `room.add`；`gameView.ready` 與房間資料都就緒才 `gameView.load(room.snapshot(key), host)`，之後只把 `game === key` 的事件轉給它（`load` 之前的事件不轉，快照已經包含）。沒有 `gameView` 時照原本的 `gameApi` 路徑。
  - `answer(text, author)`：目前遊戲走新路徑時，房間資料或頁面還沒就緒回 `{ error: 'game is loading' }`，任一失敗回 `{ error: 'game failed to load' }`，否則回 `room.guess(text, author)`。`knows` 同理改用 `room.check`。
  - `host.send(cmd)` 回 `Promise.resolve(room.command({ ...cmd, game: key }))`。
- 大專校院頁面：
  - 只載入 `public.json` 與 `counties-10t.json`；`drawMap`、`renderBlocks`、`renderCounts` 只用公開欄位。點、泡泡、標籤、tooltip 的校名只在 `found` 事件、快照的 `found` 或 `missed` 帶來 `reveal` 資料後才寫進 DOM。
  - 移除頁面裡的 `found`、`scores`、`feed`、計時欄位與 `guess`、`has`；原本狀態與畫面混在一起的 `unlock`、`addFeed`、`finish`、`reveal`、`setActive` 拆成只畫畫面的函式，由 `load`、`apply` 呼叫。
  - 本機輸入框送出時 `host.send({ action: 'guess', text })`：結果是 `correct` 就清空輸入框，否則選取文字並加 shake（照 `game.js:570-580`）。第一次輸入時送 `{ action: 'start' }`。交卷、公布解答、重新開始改送 `finish`、`reveal`、`restart`，確認對話框照舊。
  - 計時顯示：在跑（`runStart !== null` 而且沒有 `stoppedMs`）時每秒重算一次；和房間時鐘的差用 `snapshot.now` 與本機 `Date.now()` 算。
  - 不在 iframe 裡時呼叫 `runStandalone(window.gameView, { key: 'universities' })`。

- [ ] Step 1：在 `tests/test_webserver.py` 加測試：`/universities/rules.js` 與 `/shared/localroom.js` 回 200，`Content-Type` 是 `text/javascript` 或 `application/javascript`。ES module 的 MIME 不對時瀏覽器會直接不執行，這個測試把它鎖定。兩個檔在 Task 4、7 已建立，aiohttp 依 Python 的 `mimetypes` 判斷，在 WSL 上預期直接 PASS。若 FAIL，在 `no_stale_cache` 比照 `.webp` 的寫法對 `.js` 設 `text/javascript`，再跑到 PASS。
- [ ] Step 2：動手前先用 Step 4 的 replay 跑一次改寫前的版本，記下 dev server 印出的 `result` 當對照。然後寫 `standalone.js`，改寫 shell 與大專校院頁面；live house、音樂祭維持舊路徑。
- [ ] Step 3：pytest 與 `node --test` 全過。
- [ ] Step 4：開 dev server（`--replay "政大:甲" "政大:乙" "某某:丙" "臺大:甲"`），在 `http://127.0.0.1:18766/#universities` 逐項確認並在回報裡列出結果：
  - 四則 replay 依序是答對、重複、答錯、答對；dev server 印出的 `result` 欄位和改寫前相同。
  - 在頁面輸入框打 `清大`：解鎖，本場排行出現「本機」；dev server 沒有收到這則。
  - DevTools 把網路調成 Slow 3G 後重新整理：頁面還在載入時 replay 的答案回 `game is loading`（Review Focus 1）。
  - 切到 live house 再切回來：大專校院的計時在離開期間停住、回來後接著跑；live house 照舊能答題。
  - 在大專校院 iframe 裡按 F5：已解鎖、本場排行、即時作答、計時都還在（Review Focus 5）。
  - 按重新開始：只有大專校院清空，live house 的進度還在。
  - 交卷、公布解答、成績單、複製成績、區域快速切換、縮放都正常。
  - 在 iframe 文件的 DevTools Elements 搜尋一個還沒答出的校名（例如「國立清華大學」）找不到；iframe 文件的 Network 沒有 `answers.json` 請求（shell 那一筆屬於上層文件）。
  - 直接開 `http://127.0.0.1:18766/universities/`（不經 shell）也能接 bridge 答題。
- [ ] Step 5：Commit，message `Drive universities from LocalRoom through gameView`。

### Task 9：live house 改成 `gameView`

Files:
- Modify: `games/livehouses/index.html:746-749`（`game.js` 改成 `type="module"`）
- Modify: `games/livehouses/game.js`

Interfaces:
- Consumes: `gameView` 與 `runStandalone`（Task 8）、live house 的 `rules`（Task 5）。
- 頁面差異（其餘同 Task 8 的大專校院）：
  - 地圖標籤文字來自 `reveal(...).label`；`#brandExample` 來自 `snapshot.info.brandExample`。`indexVenues` 裡的品牌、標籤、答案表邏輯已搬進 `rules.js`，頁面不再處理。
  - 點地圖要提示：送 `host.send({ action: 'hint', item })`；提示卡在收到 `hint` 事件時打開並顯示 `event.hints`。目前開著哪張提示卡（`hintId`）是頁面自己的狀態，關閉提示只影響畫面。快照的 `hints` 用來還原各點「已看過提示」的樣式。
  - 只打品牌名的 `wrong` 事件：即時作答顯示「要分店名」標記（`entry.hint` 不是 null 時，對應 `game.js:666-668`）。
  - 金門小框照舊。

- [ ] Step 1：改寫頁面。
- [ ] Step 2：pytest 與 `node --test` 全過。
- [ ] Step 3：dev server（`--replay "Legacy:甲" "Legacy台中:乙" "Legacy 台中:丙"`）在 `#livehouses` 確認：第一則答錯並顯示「請打分店名，例如 LegacyMAX」與「要分店名」標記；第二則答對；第三則重複。點一個未解鎖的點三次，依序看到三段提示；按 F5 後，看過提示的點樣式還在。Task 8 Step 4 的其餘項目照做一次（校名改用場地名稱檢查）。
- [ ] Step 4：Commit，message `Drive livehouses from LocalRoom through gameView`。

### Task 10：音樂祭改成 `gameView`

Files:
- Modify: `games/festivals/index.html:825-828`（`game.js` 改成 `type="module"`）
- Modify: `games/festivals/game.js`

Interfaces:
- Consumes: `gameView` 與 `runStandalone`（Task 8）、音樂祭的 `rules`（Task 6）。
- 頁面差異：
  - 公開資料只有正式題。Bonus 題的點在 `found` 事件或 `missed` 裡第一次出現時才建立（新增 `addPin(item)`）；`isShown`、`unseen` 樣式不再需要，地圖上有的點都可見。
  - 手環圖片路徑來自 `reveal(...).image` 與 `image_pos`；圖片載入失敗時改回類型顏色的手環（照舊）。
  - 進度與題數用房間給的 `found`、`total`（只算正式題）。
  - 提示同 Task 9。

- [ ] Step 1：改寫頁面。
- [ ] Step 2：pytest 與 `node --test` 全過。
- [ ] Step 3：dev server（第一則用 `FE-A-014` 的任一答案，接著 `"野台開唱:乙"`）在 `#festivals` 確認：Bonus 點出現、得 2 分、題數與進度不變（Review Focus 3）；野台開唱答對、手環印出圖片或類型顏色；公布解答後 18 個 Bonus 點都出現。Task 8 Step 4 的其餘項目照做一次。
- [ ] Step 4：Commit，message `Drive festivals from LocalRoom through gameView`。

### Task 11：移除舊路徑、更新說明

Files:
- Modify: `games/shell/shell.js`（移除 `gameApi` 路徑：`apiOf`、`callGame`、以 `gameApi` 為鍵的 `readiness`）
- Modify: `games/shared/gamekit.js`（移除 `norm`；開頭的介面說明改寫成 `gameView`、`host.send` 與事件，`Snapshot`、`RoomEvent` 的欄位指向 `games/shared/localroom.js`）
- Modify: `tests/fixtures/fake_game/index.html`，Create: `tests/fixtures/fake_game/rules.js`、`tests/fixtures/fake_game/answers.json`、`tests/fixtures/fake_game/public.json`（測試遊戲改成 `gameView`，答案仍是 `甲`、`乙`；`?slow=1` 讓 `ready` 晚 3 秒、`?fail=1` 讓 `ready` 失敗，照舊）
- Modify: `tests/test_dev_server.py`（若有檢查測試遊戲的檔案清單）
- Modify: `README.md`（「bot 自己的遊戲」的運作方式、「本機試頁面」、「測試」；寫明在遊戲 iframe 裡重新整理不再歸零，重新整理整個分頁頁面才會歸零，重新開始要按按鈕）

Interfaces:
- Consumes: Task 8–10 的 `gameView` 與 shell 新路徑。
- Produces: 單一路徑；`grep -rn "gameApi\|GameKit.norm" games tests tools` 沒有結果。

- [ ] Step 1：改寫測試遊戲並移除舊路徑。
- [ ] Step 2：pytest 與 `node --test` 全過；上面的 grep 沒有結果。
- [ ] Step 3：dev server `--with-fake-game`：`#fake` 正常答題；`?slow=1` 時先顯示載入中、replay 的答案回 `game is loading`；`?fail=1` 時顯示失敗說明、replay 的答案回 `game failed to load`。三個正式遊戲各答對一題。
- [ ] Step 4：README 更新；中文內容跑 zh-style A 表 grep 到 0 筆。
- [ ] Step 5：Commit，message `Remove the gameApi path and document gameView`。
