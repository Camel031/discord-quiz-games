# 音樂祭新增別名：歧義候選與打不出來的現有名稱

對應檔案：`festival_aliases.csv`（同一個資料夾）。來源 `data/review/festivals.csv` 沒有修改。

## 摘要

- 名單共 117 列，每一列都有新增別名，合計 397 個（keep=N 的 18 列也有）。
- 歧義候選 17 個，沒有指派給任何一列，見第一節。
- 已指派但可能有爭議的別名 6 個，見第二節。
- 現有名稱或別名打不出來的共 35 筆，分布在 27 列；其中 2 列的現有名稱與別名全部打不出來，見第三、四節。
- 檢查方式：每個新增別名都要 `scores.parse_guesses(別名) == [別名]`；`textnorm.norm` 後不可與其他列的名稱、現有別名、新增別名相同，也不可只是本列現有名稱改大小寫或空白；不收單獨的類型詞或縣市名。

## 一、歧義候選（未指派）

這些簡稱同時符合兩列以上，依規則不算答案。若要指定給某一列，把它加到該列的 extra_aliases 即可。

| 候選 | 可能對應 | 說明 |
|---|---|---|
| 爵士音樂節 | FE-B-010 臺中爵士音樂節、FE-B-011 臺北爵士音樂節、FE-U-107 臺南爵士嘉年華 | 臺中、臺北爵士音樂節去掉城市名；臺南爵士嘉年華的英文也是 Jazz Festival。 |
| 爵士節 | FE-B-010 臺中爵士音樂節、FE-B-011 臺北爵士音樂節、FE-U-107 臺南爵士嘉年華 | 同上。 |
| Jazz Festival | FE-B-010 臺中爵士音樂節、FE-B-011 臺北爵士音樂節、FE-U-107 臺南爵士嘉年華 | 三列的英文別名去掉城市名。 |
| 臺南音樂節 | FE-B-019 臺南夏日音樂節-將軍吼、FE-B-036 臺南國際音樂節、FE-U-203 臺南城市音樂節 | 臺南夏日、臺南國際、臺南城市音樂節去掉中間的詞。 |
| 諸羅 | FE-A-007 諸羅搖滾音樂祭、FE-U-202 諸羅祭 | 諸羅搖滾音樂祭與諸羅祭都會縮成「諸羅」。 |
| 諸羅音樂祭 | FE-A-007 諸羅搖滾音樂祭、FE-U-202 諸羅祭 | 諸羅祭加上音樂祭，也像諸羅搖滾音樂祭少了搖滾。 |
| 無限自由 | FE-U-204 無限自由音樂藝術節、FE-A-005 搖滾台中 | 無限自由音樂藝術節去掉字尾；FE-A-005 舊名是搖滾台中無限自由音樂節。 |
| 啤酒音樂節 | FE-G-018 高雄啤酒音樂節、FE-A-012 龜山啤酒搖滾音樂節 | 高雄啤酒音樂節與龜山啤酒（搖滾）音樂節去掉地名。 |
| Beer Rock Festival | FE-G-018 高雄啤酒音樂節、FE-A-012 龜山啤酒搖滾音樂節 | 高雄的英文別名去掉 Kaohsiung，也正好是龜山啤酒搖滾音樂節的英譯。 |
| 管樂節 | FE-B-033 嘉義市國際管樂節、FE-G-021 桃園管樂嘉年華 | 嘉義市國際管樂節與桃園管樂嘉年華。 |
| 中央大學音樂祭 | FE-B-030 卡卡音樂祭、FE-G-036 上岸音樂節 | 卡卡音樂祭與上岸音樂節都是中央大學的學生音樂祭。 |
| 吶喊 | FE-A-002 春天吶喊、FE-G-002 搖旗吶喊音樂節 | 春天吶喊與搖旗吶喊。 |
| 海洋音樂節 | FE-A-003 貢寮海洋音樂祭、FE-B-023 雲西海洋音樂季、FE-G-023 桃園好客海洋音樂季、FE-G-024 新月沙灣海洋音樂祭 | 貢寮已有別名「海洋音樂祭」；把「祭」打成「節」時也可能指雲西、好客、新月沙灣。 |
| Chill Fest | FE-A-011 濱海搖滾音樂祭、FE-G-007 禾火OUT音樂節、FE-G-015 台秋祭 | OurSea Chill Fest、Chill Out Festival、TaiChill City Festival。 |
| 墾丁音樂祭 | FE-A-002 春天吶喊、FE-A-018 台灣祭、FE-A-021 春浪音樂節、FE-B-018 泡泡音樂節、FE-U-208 恆春熱 | 春天吶喊、台灣祭、春浪、泡泡音樂節、恆春熱都在墾丁。 |
| 原民音樂節 | FE-B-013 原住民族國際音樂節 PASIWALI、FE-B-012 阿米斯音樂節、FE-B-014 斜坡上的藝術節、FE-B-015 祭義 Lregiyan Senay 音樂祭 | PASIWALI 的別名有「原民國際音樂節」，其他三列也是原住民音樂活動。 |
| 夏日音樂節 | FE-B-019 臺南夏日音樂節-將軍吼、FE-B-021 花蓮夏戀嘉年華、FE-B-032 東石海之夏 | 臺南夏日音樂節、花蓮夏戀（Hualien Summer Festival）、東石海之夏（Dongshi Summer）。 |

## 二、已指派但可能有爭議

| 別名 | 指派給 | 也可能聯想到 | 說明 |
|---|---|---|---|
| 春浪 | FE-A-021 春浪音樂節 | FE-B-005 日落春浪電子音樂節 | 春浪音樂節去掉字尾；日落春浪名稱裡也有春浪。 |
| 海洋祭 | FE-A-003 貢寮海洋音樂祭 | FE-B-023 雲西海洋音樂季、FE-G-023 桃園好客海洋音樂季、FE-G-024 新月沙灣海洋音樂祭 | 現有別名「海洋音樂祭」的縮寫；名稱含海洋的還有雲西、好客、新月沙灣。 |
| 追風音樂節 | FE-B-024 澎湖追風音樂燈光節 | FE-A-014 逐風音樂祭 | 澎湖追風音樂節去掉澎湖；與逐風音樂祭字義相近。 |
| 覺醒 | FE-A-006 覺醒音樂祭 | FE-B-008 醒醒音樂節 | 覺醒音樂祭去掉字尾；醒醒音樂節的英文是 Awaken。 |
| 嘉義搖滾音樂祭 | FE-A-007 諸羅搖滾音樂祭 | FE-A-006 覺醒音樂祭 | 嘉義市搖滾音樂祭少了「市」；覺醒音樂祭也是嘉義的搖滾音樂祭。 |
| 無限自由音樂祭 | FE-U-204 無限自由音樂藝術節 | FE-A-005 搖滾台中 | 無限自由音樂節的祭／節互換；FE-A-005 舊名含無限自由音樂節。 |

## 三、現有名稱與別名全部打不出來的列

這些列在遊戲裡只能靠新增別名作答（除非建置時保留原文的 norm，讓去空白的打法也能對上）。

| id | keep | 名稱 | 去空白或轉半形後可對上的打法 | 新增別名 |
|---|---|---|---|---|
| FE-G-019 | Y | WATERBOMB Kaohsiung 水炸彈音樂節 | WATERBOMBKaohsiung水炸彈音樂節、WATERBOMB高雄、2026WATERBOMB高雄 | WATERBOMB、WATERBOMB Kaohsiung、水炸彈、水炸彈音樂節、水炸彈音樂祭 |
| FE-G-038 | Y | CENTRAL MUSIC & ENTERTAINMENT FESTIVAL in Taipei | 無 | CENTRAL、CENTRAL MUSIC、CENTRAL MUSIC FESTIVAL、CENTRAL MUSIC&ENTERTAINMENT FESTIVAL |

## 四、所有打不出來的現有名稱與別名

「去空白或轉半形後」一欄：把空白拿掉（必要時全形轉半形）後若能打出、且 norm 結果與原文相同，就列出那個打法；這種打法在遊戲比對 norm 時本來就會對上，所以沒有另外加進新增別名。

| id | 打不出來的文字 | 原因 | 去空白或轉半形後 |
|---|---|---|---|
| FE-B-001 | ULTRA Taiwan 超世代音樂節 | 中英之間有空白，會被切成 ULTRA Taiwan、超世代音樂節 | ULTRATaiwan超世代音樂節 |
| FE-B-002 | S2O Taiwan 潑水音樂節 | 中英之間有空白，會被切成 S2O Taiwan、潑水音樂節 | S2OTaiwan潑水音樂節 |
| FE-B-003 | Creamfields Taiwan 奶油田電音節 | 中英之間有空白，會被切成 Creamfields Taiwan、奶油田電音節 | CreamfieldsTaiwan奶油田電音節 |
| FE-B-004 | 樂托邦 Looptopia | 中英之間有空白，會被切成 樂托邦、Looptopia | 樂托邦Looptopia |
| FE-B-007 | MONSTER E-TIYALAND 台東電音派對 | 中英之間有空白，會被切成 MONSTER E-TIYALAND、台東電音派對 | MONSTERE-TIYALAND台東電音派對 |
| FE-G-001 | 台南 July Jam | 中英之間有空白，會被切成 台南、July Jam | 台南JulyJam |
| FE-G-001 | 台南 June Jam | 中英之間有空白，會被切成 台南、June Jam | 台南JuneJam |
| FE-G-007 | 禾火ＯＵＴ | 含全形字元 Ｏ Ｔ Ｕ | 禾火OUT |
| FE-G-013 | 赤聲躁動 CARNIVAL FEVER | 中英之間有空白，會被切成 赤聲躁動、CARNIVAL FEVER | 赤聲躁動CARNIVALFEVER |
| FE-G-030 | PAWER LOVE MUSIC FESTIVAL 流浪祭 | 中英之間有空白，會被切成 PAWER LOVE MUSIC FESTIVAL、流浪祭 | PAWERLOVEMUSICFESTIVAL流浪祭 |
| FE-B-013 | 原住民族國際音樂節 PASIWALI | 中英之間有空白，會被切成 原住民族國際音樂節、PASIWALI | 原住民族國際音樂節PASIWALI |
| FE-B-015 | 祭義 Lregiyan Senay 音樂祭 | 中英之間有空白，會被切成 祭義、Lregiyan Senay、音樂祭 | 祭義LregiyanSenay音樂祭 |
| FE-A-020 | Simple Urban+ | 含不能打的符號 + | 無 |
| FE-A-020 | Simple Life 簡單生活節 | 中英之間有空白，會被切成 Simple Life、簡單生活節 | SimpleLife簡單生活節 |
| FE-B-018 | 墾丁南灣 2012 Foam Party 瘋派對 | 含單獨的數字 2012 | 墾丁南灣2012FoamParty瘋派對 |
| FE-B-019 | 臺南夏日音樂節-將軍吼 | 中文詞裡有 - | 無 |
| FE-B-024 | Penghu Chasing Wind Music and Light Festival | 英文超過 40 字 | PenghuChasingWindMusicandLightFestival |
| FE-G-022 | Taoyuan Pearl Coast International Music Festival | 英文超過 40 字 | 無 |
| FE-B-037 | Taiwan International Percussion Convention | 英文超過 40 字 | TaiwanInternationalPercussionConvention |
| FE-G-019 | WATERBOMB Kaohsiung 水炸彈音樂節 | 中英之間有空白，會被切成 WATERBOMB Kaohsiung、水炸彈音樂節 | WATERBOMBKaohsiung水炸彈音樂節 |
| FE-G-019 | WATERBOMB 高雄 | 中英之間有空白，會被切成 WATERBOMB、高雄 | WATERBOMB高雄 |
| FE-G-019 | 2026 WATERBOMB 高雄 | 含單獨的數字 2026 | 2026WATERBOMB高雄 |
| FE-G-038 | CENTRAL MUSIC & ENTERTAINMENT FESTIVAL in Taipei | 單獨的 & 會讓整則訊息被忽略 | 無 |
| FE-G-038 | CENTRAL MUSIC＆ENTERTAINMENT FESTIVAL in TAIPEI | 含全形字元 ＆；英文超過 40 字 | 無 |
| FE-A-010 | 愛嶼搖滾LOVE ROCK音樂節 | 中英之間有空白，會被切成 愛嶼搖滾LOVE、ROCK音樂節 | 愛嶼搖滾LOVEROCK音樂節 |
| FE-U-001 | 北醫音樂祭 安慰診療室 | 中英之間有空白，會被切成 北醫音樂祭、安慰診療室 | 北醫音樂祭安慰診療室 |
| FE-U-103 | 本色音樂季-水某音樂節 | 中文詞裡有 - | 無 |
| FE-U-105 | Oh! Shake It! | 含不能打的符號 ! | 無 |
| FE-U-105 | Oh! Shake it! Music Festival | 含不能打的符號 ! | 無 |
| FE-U-106 | JAM JAM ASIA 亞洲音樂節 | 中英之間有空白，會被切成 JAM JAM ASIA、亞洲音樂節 | JAMJAMASIA亞洲音樂節 |
| FE-U-106 | 潮臺北 JAM JAM ASIA | 中英之間有空白，會被切成 潮臺北、JAM JAM ASIA | 潮臺北JAMJAMASIA |
| FE-U-109 | 自由路上音樂節 x 人權市集 | 單獨一個英文字母 x 不算答案 | 自由路上音樂節x人權市集 |
| FE-U-202 | 諸羅祭 Jurassic Festival | 中英之間有空白，會被切成 諸羅祭、Jurassic Festival | 諸羅祭JurassicFestival |
| FE-U-207 | 呼聲 VOICES | 中英之間有空白，會被切成 呼聲、VOICES | 呼聲VOICES |
| FE-U-207 | 呼聲 VOICES 2026 | 含單獨的數字 2026 | 呼聲VOICES2026 |

## 五、其他建議

- 恆的異體字：`norm` 只把「台」轉成「臺」。有人會用「恆」的異體字（U+6052，大陸與香港常用）打恆春，目前對不上恆春民謠音樂節與恆春熱。可比照台／臺在 `norm` 把 U+6052 轉成「恆」；這份清單沒有加這種寫法，因為那個字形是大陸的標準字。
- 全形英數：`docs/2026-11-02-phase1-notes.md` 已列「`parse_guesses` 先做 Unicode NFKC」為待辦。做了之後，禾火ＯＵＴ這類全形別名就能直接打。
- 單獨的 &：同一份筆記也列為待辦。CENTRAL MUSIC & ENTERTAINMENT FESTIVAL in Taipei 即使修好 &，英文仍超過 40 字。
- 字尾互換：名稱以音樂節、音樂祭、音樂季結尾的列，大多加了一個祭／節互換的寫法，因為玩家常記錯字尾；不需要的話可整批刪除。

