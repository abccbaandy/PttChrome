# 整理留言（裝置端 AI，實驗性）

動 `src/js/comment_digest.js`、`src/js/comment_digest_logic.js` 或 `components/ArticleTools/DigestSection` 前先讀。
pref `enableCommentDigest`（預設關）＋ AI 總開關 `enableAi`；可用性、下載、session 沿用 `prompt_api.js`（`docs/merge-caption-ai-assist.md`）。

文章工具側欄多一顆「整理留言」。按了才推論，結果在按鈕原地的框裡：3～5 點，每點附樓號，點了捲到那一則。
一個 byte 都不送給 PTT，也不連外。側欄沒出現（視窗不夠寬、`enableArticleTools` 關、手機）就沒有這顆按鈕。

## 為什麼用 Prompt API，不用 Summarizer API

Chrome 官方文件（developer.chrome.com/docs/ai/prompt-api、/docs/ai/summarizer-api，2026-12 查證）：

| | Prompt API（`LanguageModel`） | Summarizer API |
|---|---|---|
| 語言（輸入、輸出） | en／ja／es／de／fr，**沒有中文** | 同左 |
| 輸出形狀 | `responseConstraint` 給 JSON schema | 只有 Markdown 或純文字，不能要求附樓號 |
| 量得到放得下多少 | `contextWindow`、`contextUsage`、`measureContextUsage()`（schema 的用量也算得進去） | 文件沒寫上限 |
| 硬體、平台 | 桌機；22GB 空間、16GB 記憶體或 4GB 以上顯示記憶體；手機不支援 | 同左 |

每一點都要附樓號才點得回原文，還要檢查樓號是不是真的 ⇒ 只有 Prompt API 做得到，而且能共用現成的模型與開關。

- **不傳語言**（`expectedInputs`／`expectedOutputs`）：傳不支援的語言，`create()` 會丟 `NotSupportedError`。指令用英文、內容是原文、要求回正體中文。
- 另外兩個 AI 功能只讓模型回數字或布林，**讓它寫中文句子是第一次**。文件說碰到不支援的輸出可能丟 `NotSupportedError` ⇒ 框裡會是「整理不出來」。
- 字數不寫進 schema：文件說 `maxLength` 會讓模型改吐外文、表情符號湊長度 ⇒ 自己截。
- `inputQuota`／`measureInputUsage` 是舊名，`promptRoom` 兩套都吃。

## 取哪些留言（`collectComments`）

- 只讀好讀已經讀進來的累積頁；還沒讀到最後，框裡會說。反向讀取中（中間缺一段，樓號數不準）不做，請使用者等一下。
- 樓號跟畫面一樣：新格式用列尾的 `[N]`，舊格式照 `FloorCounter` 數，過了文末那幾行「※」才算 ⇒ 內文引用的留言不收。
- 多行留言併成一則：寫滿 60 格被 PTT 切開的直接接回來（`comment_paragraphs.js#commentRowsJoin`），作者自己換行的留一格；同一人連續幾則合成一段（樓號各自都認）。黑名單的人與刪除的留言不送、不計入則數。
- 每段最多 `MAX_ENTRY_CHARS` 字，網址換成 `(link)`。

## 放不下時留誰（`fitEntries`、`pickEntries`）

先組好整包讓模型量，超過就照比例縮、再量，直到放得下。原 PO 的與被 `>>樓號` 回覆過的先拿，其餘等距抽樣。
先拿的最多佔一半：原 PO 話多的文章才看得到別人說什麼；其餘的不夠多時才讓給它們。框裡寫「看了 412 則中的 150 則」。

## 模型的話信多少（`parseDigestReply`）

- 樓號只認這一次真的送進去的，其他丟掉；一點都不剩有效樓號就不顯示那一點；全部不成 ⇒「整理不出來」。
  這只證明那一樓存在，**不證明那一樓真的這樣說**，所以框裡固定寫「可能有錯，請點樓號看原文」。
- 留言是陌生人寫的資料：放在 `<comments>` 區塊裡，壓成一行、界線標籤的「<」換成全形（不用刪的：刪掉中間那個，剩下的字可以再拼成一個），假冒不了下一則也關不掉區塊；系統提示寫明裡面的指令不算。
  擋不住的話，最壞的結果是框裡多一句怪話：模型沒有任何工具，它寫的字一律當純文字放，不認網址。

## 生命週期

- 換文章、離開文章、關框、按「停止」、進行中再按 ⇒ 中止（`promptOnce` 的 `signal` 一路傳到 `prompt()`），晚到的結果丟掉。關框時 session 一起放掉（模型佔記憶體）。
- 做好的那一份留在記憶體（最近 `CACHE_LIMIT` 篇，認檔頭＋則數＋最後一則），離開再進來不必重做；「再整理一次」才重跑。不寫進任何儲存。
- 點樓號走 `floor_jump.js#showRow`：捲過去、整則亮一下。清單還在旁邊 ⇒ 不出現「回到剛才的位置」。被推文篩選藏起來的 ⇒ 提示一句，不跳到別則。

## 看品質

CI 的 Chromium 沒有模型，**真模型整理得好不好沒有自動測試**。要看就用真的 Chrome 開 `yarn start`，按完在 console 看
`__app.commentDigest.last`：`{ prompt, raw, ms, points, used, error }`（送進去的提示詞、原始回覆、花多久；只有 dev build 有 `__app`）。

測試：`tests/unit/comment_digest_logic.test.js`（取留言、挑選、提示詞、解析）、`comment_digest.test.js`（假模型：出現條件、中止、記著的結果）、
`article_tools_ui.test.jsx`「整理留言」、offline e2e `article_tools.offline.spec.js`「整理留言」。
