# 長推文一鍵發送

輸入一大段話 → 依 PTT 單則推文的 Big5 byte 上限自動分段 → 逐則跑完完整的推文互動
送出。撞到冷卻自動等待，全程有進度遮罩與取消。

**開輸入框之前會先探路**：送一個 X 問 PTT「這篇推得了嗎」，推不了就直接
把 PTT 的原話顯示出來，一個字都不必打。見下面「探路（preflight）」。

**入口有兩個**：右鍵選單的「長推文一鍵發送」，以及**在文章裡按推文鍵（`X`／`%`）**
——後者預設**取代**原生推文（pref `pushKeyOpensLongPush`，見下面「攔截推文鍵」）。

PTT 端的協定事實（畫面序列、每個字串、冷卻分類）全部整理在
`docs/pttbbs-screen-protocol.md` **§11.3**，**動這個功能前先讀那一節**；本文只寫 client
這側的結構與不變量。

## 檔案地圖

| 檔案 | 責任 |
|---|---|
| `src/js/long_push.js` | 送出端純邏輯：`stripNonBig5` / `big5ByteLength` / `pushMaxBytes` / `splitPushSpans`(+`splitPushSegments`) / `findUrlSpans` |
| `src/js/push_screen.js` | **共用**的畫面判讀：`classifyPushScreen` / `detectIpLogged` / `parseVmsgText` / `parseCooldownSeconds`。另一個消費者是圖片上傳（`image_upload.js#decideInsertMode`）⇒ 改這裡要同時想兩邊，也**不准**任一邊自己另寫 regex（分歧實錄見 `docs/image-upload.md`） |
| `src/js/long_push_draft.js` | 草稿暫存（localStorage，**自帶 key、不進 `pttchrome.pref.v1`** ⇒ 推文內容不會被雲端同步／設定匯出帶走）：`readDraft` / `writeDraft` / `clearDraft` / `keepInDraft`（接在原有草稿後面，不蓋掉）。單一份、不綁文章 |
| `src/js/long_push_anchor.js` | **游標錨定**純邏輯：`articleAnchor` / `captureCursorAnchor` / `checkCursorAnchor` / `findAnchorRowNum` / `subjectMatches`。檔頭有完整的 pttbbs 推導 |
| `src/js/long_push_session.js` | 狀態機（形狀比照 `aid_navigation.js`）：**三階段** `preflight` → `armed` → `sending`，每一步一個 `CommandQueue` command。`active`＝線路上有命令在飛、`busy`＝這個功能還握著畫面（含 armed 與冷卻倒數） |
| `src/components/ContextMenu/LongPushModal.jsx` | 輸入框（Textarea ＋ 類型 ＋ 即時則數 ＋ 濾字提示 ＋ >20 則二次確認 ＋ 圖片上傳，見下節）。手機改 bottom sheet 外殼、按鈕列放 sheet footer（鍵盤不擋送出鍵，見 `docs/mobile.md` Phase 9） |
| `src/components/ContextMenu/LongPushProgressModal.jsx` | 送出中／探路中的全版遮罩（真 modal，唯一出口是取消） |
| `src/components/ContextMenu/LongPushErrorModal.jsx` | 推不出去時的錯誤框：**PTT 原文照錄** ＋ 來源標示 ＋ 已送出則數 ＋ 剩餘內容（唯讀 Textarea，按了才複製）＋已送出幾則時「改成只送剩下的」（P43，按了才換草稿、重開推文框） |
| `src/components/ContextMenu/index.jsx` | gating、handler、`modalOpen` 推導、`longPush.onChange`／`onPreflight`／`onResult`／`onSent` 掛接 |
| `src/js/pttchrome.jsx` | `new LongPushSession(...)`（與 aidNavigation 共用同一條 CommandQueue）＋ `onFunctionKey`／`onPasteDone` 守門 |
| `src/js/term_view.js` | `onKeyDown`／`onTextInput` 守門 |
| `src/js/serialized_op_gate.js` | `serializedOpHint(core)`＝**四條送字入口共用**的述詞（`aidNavigation.active` / `longPush.active` → 提示字串，否則 null）。呼叫端負責吞輸入＋`flashListHint`。守護 `tests/unit/serialized_op_gate.test.js` |
| `src/js/long_push_gate.js` | **攔截推文鍵**的述詞：`isPushKey` / `longPushAvailable`（選單與攔截共用）/ `atPagerStatusRow` / `shouldInterceptPushKey` / `pushGateFacts` |
| `src/js/comment_bar.js` ＋ `src/components/CommentBar/` | 好讀文章底部常駐推文列（見「底部常駐推文列」節） |
| pref | `enableLongPush`（**預設 `true`**）＋ `pushKeyOpensLongPush`、`enableCommentBar`（**皆預設 `true`**，從屬於前者），設定 → 一般 → 右鍵選單 |

## 資料流

```
右鍵選單（gating: longPushAvailable）／按 X･% （gating: shouldInterceptPushKey）
  → ContextMenu.openLongPush（= App.openLongPushModal 注入的實作，兩個入口共用）
  → LongPushSession.startPreflight()  ── 回 true ＝ 我接手了這次按鍵
        序幕：取閱讀位置＋文章標頭錨點（ORDER INVARIANT：都要在
              _enterFunctionMode() 之前）→ easyReading._enterFunctionMode()
              → listSession.beginExternalNavigation()
              → aidNavigation.resolvePostAid()（免費路徑落空就按 Q）
        探路：X → classifyPushScreen → 收尾（Ctrl-C／␣）→ [守門] → ⏎ 回文章
              ＋ requestScrollRestore
  → onPreflight(result)
        blocked → LongPushErrorModal（PTT 原文照錄）        【結束，一個字都不必打】
        可以推 → armed（active=false，線路還給使用者）
  → LongPushModal：stripNonBig5 → splitPushSegments(校正過的 maxBytes) → 即時則數
                   ＋ 探路帶回來的事實（禁噓／已被降級成 →／冷卻剩幾秒）
  → onConfirm({ text已過濾, type })
  → LongPushSession.start()  ── **沿用 _armed 的錨點／閱讀位置／AID，不重採**
  → 每則：[守門] → X → [型別鍵] → 內容+RET → y+RET （全部走 commandQueue.enqueue）
  → onChange(progress) → ContextMenu state → LongPushProgressModal
  → 失敗／取消 → onResult → LongPushErrorModal
  → **整段送完** → onSent → clearDraft()（唯一清草稿的時機）
```

單則上限的**權威來源是推文輸入列的反白欄寬**（＝`maxlength`，`term_buf.inputFieldWidth`；
實測與推導見 `docs/pttbbs-screen-protocol.md` §11.3 末）。量測點都不多送鍵：

| 路徑 | 哪一幀 |
|---|---|
| 探路・型別選單 | 收尾第一個 Ctrl-C 被 `vkey()` 當預設「推」落到的輸入列（`_enqueueAbort` → `_onAbortPrompt`） |
| 探路・降級（作者本人／90 秒內） | 探路 X 的回應本身（`_afterProbeX`） |
| 送出 | 每則的輸入列（`_enqueueContent`） |

⇒ 輸入框打開時的即時則數就已經是精確值。量到後存在 `_fieldWidth`，`start()` 從 `_armed.screen`
沿用；之後量不到的幀（落回列表、假 buf）不會退回保守值。唯一計算點 `_calibrate`。

**量不到才退回公式**（`pushMaxBytes` 的 userId／ipLogged）：帳號取 prompt 上的 id，IP 取畫面上既有推文列
有沒有 IP 欄，判不出來當 IP 板（較短）。對齊推文板（`BRD_ALIGNEDCMT`，`bbs.c#recommend` 先把 id
`%-*s` 補到 IDLEN 再 strlen）一律扣 12 而不是 id 實際長度，由 `push_screen.detectAlignedComments`
從畫面上既有推文列的冒號位置判斷（`alignedCmt`）。**使用者回報的「非 IP 板尾巴固定空 15 格」就是這條退路**：
停在文章開頭或推完落回列表時看不到推文列。開輸入框前的第一個估值是
`pushMaxBytes({ userId: prefs.autoLoginUser })`，探路回來就會被取代。

## 位移模型（`_text` / `_offset`）

session 存的是**使用者打的原文**與「已送出到哪個 index」，不是切好的段落陣列。每次要送
就拿 `_text.slice(_offset)` 現切（`splitPushSpans` 回 `{ text, end }`）。三個好處：

- 上限中途變準時，剩下的內容依新上限**重切**（變大會合併、變小會再切），段落不會愈接愈碎；
- 中止／取消時交給剪貼簿的是原文的一段 slice，不是切開又接回去的版本；
- 總則數可以隨時重算。

## 決策表（`push_screen.js#classifyPushScreen` → 動作）

| kind | 判準（底列） | 動作 | preflight 時的動作 |
|---|---|---|---|
| `typeMenu` | 以 `您覺得這篇文章 ` 開頭 | 送**單一 byte** 型別鍵（`1`/`2`/`3`），**不帶 `\r`**。選了噓但選單沒有 `2.`（探路遇到冷卻就讀不到禁噓）⇒ 不送、不改型別：Ctrl-C 收掉，報「本板禁止噓文」（照送 `2` 會變 →，新系統甚至變推） | **收尾退出**（Ctrl-C ×2）→ 可以推，順便帶回 `booAllowed` |
| `inputPrompt` | `^(推\|噓\|→) <id> *:` 且**無**行尾時間戳 | 送 `u2b(內容)+'\r'`；順便讀 userId 校正上限 | **收尾退出**（Ctrl-C ×1）→ 可以推，帶回「已被降級成 →」與 `userId` |
| `confirm` | 含 ` 確定[y/N]:` | 送 `y\r` | （探路走不到這一格） |
| `angel` | 含 `要使用小天使匿名推文嗎？` | 送 `n\r`（空 Enter＝匿名 YES） | **收尾退出** → 可以推（匿名板），同樣沒有型別選單 |
| `forceComment` | 以 `此板目前禁推，要以管理身份強制推文嗎？` 開頭且含 `[y/N]`（禁推板上的板主，upstream db2e6d86 `bbs.c#recommend`；舊版是「抱歉, 禁止推薦」橫幅） | **不答 `y`**（強制推文會寫 modlog，只能使用者自己決定）：Ctrl-C 收掉 → 中止，剩餘交給錯誤框，訊息叫他在原生畫面按 X 自己答 | Ctrl-C 收掉 → **不能推** |
| `cooldown` | ◆ 橫幅 ∈ 可等清單 | 送 `' '` 消橫幅 → 遮罩倒數 `waitSec+1s` → 重送 `X` | 送 `␣` 消橫幅 → **不算不能推**，把秒數帶回輸入框提示 |
| `fatal` | 其他所有 ◆ 橫幅（**含認不得的**） | 中止，剩餘交給錯誤框 | 送 `␣` 消橫幅 → **不能推**，PTT 原文交給錯誤框 |
| `fatal`（內容檢查） | row 0「內容檢查 未送出」＋底列 pressanykey（`parseContentDenied`，upstream 254a21b `contentcheck.c#content_alert`；按 X 時的 precheck 與確定之後都可能出現） | 同上：這則**不算送出**，被擋的那段留在剩餘內容 | 同上 |
| `busy` | 以 `==> 檔案正被它人編輯中` 開頭（`post.c#comment_wait`：等檔案鎖，每秒畫一次、最多 5 次） | 確定之後**還沒有結果** ⇒ 不送鍵、繼續等：寫進去（離開這一列）或 `fatal`「無法寫入」。等到逾時 ⇒ 停手，訊息寫「不確定有沒有送出」，不算送出、草稿不清、不重送 | （探路走不到這一格） |
| `other` | 都不是 | 步驟 1 視為沒回應；`confirm` 之後視為「已離開推文流程」＝該則送出成功 | （`accept` 擋掉，不會進 done） |

### 新留言系統（issue 578，CONFIG_NEST）

PTT 換新資料庫後推文改成「留言」＋獨立的「評分」（PTT2 2026-11-28 上線、PTT1 預訂 2027-01-09）。字串與流程照
upstream `bbs.c#comment` 的 CONFIG_NEST 分支與 `vtuikit.c#vtextarea`（畫面序列寫在 `push_screen.js` 檔頭）；
新舊並存，兩套都認。upstream 的畫面產生器沒開 CONFIG_NEST，這一節的畫面都是照原始碼手建的，**沒有跟真 PTT 對過**。

| kind | 判準 | 動作 | preflight |
|---|---|---|---|
| `inputPrompt`（`modern`） | 底列 `<id>: `＋**上一列**是 line prompt「請輸入留言 (Tab/Ctrl-I 改為多行)」（`parseModernCommentInput`；上面可能還有「已評分過」與第一則才有的三列 `>>No` 說明） | 同舊的輸入列：送 `u2b(內容)+'\r'`；沒有型別選單是常態 | Ctrl-C ×1 → 可以推，回報 `modern`（**不是** `degraded`） |
| `confirm`（`modern`） | `vta_ask` 蓋在**底列的上一列**：「確定要送出嗎？[y/N]:」 | 送 `y\r` | — |
| `typeMenu`（`commentOnly`） | 傳統推文模式＋開放評分的看板才有，第 3 項是「只留言」（1／2＝留言之後另外評分） | 照舊送單一 byte 型別鍵 | Ctrl-C ×1 直接離開（CONFIG_RATING 分支不落到輸入列），回報 `modern` |
| `ratingMenu` | `您覺得這篇文章 ` 開頭但含「0.取消評分」（`%` 的 `vote_post_prompt`） | 按 X 不該出現 ⇒ Ctrl-C 收掉、停手 | 收掉、算不能推 |
| `textArea`／`areaConfirm`／`giveUp` | 多行文字區的提示列「(Enter換行, ^Y刪行, ^X送出, ^C取消)」、^X 的「確定要送出嗎? (Y/S)…」、^C 的「確定要放棄嗎？[y/N]」 | 一則多行（下面）；收尾時 Ctrl-C／`q\r`／`y\r`（`abortKeyFor`） | 同左 |

- **單則上限 60**：vtextarea 的寬度是 `COMMENT_LINE_LEN`（60），反白欄寬－1 的算法照樣成立；量不到欄寬時
  `pushMaxBytes({ modern: true })` 直接給 60，量到的再大也不超過 60。**多打一個字 PTT 就把輸入切進多行文字區**，
  那裡 Enter 是換行 ⇒ 每則絕對不能超過。
- 「推文」字樣一律換成 COMMENT_STR（留言）：冷卻、致命、小天使、強制留言都兩種都認。
- 收尾（`_enqueueAbort`）改看整個畫面：新的輸入列／確認列要看底列的上一列。
- 列表上（P90）：按 X 直接是空的單行輸入列 ⇒ `listPushTarget` 回 `arrowOnly`＋`modern`（留言不帶推噓，跟只有 → 同一條路），
  `coverRows`＝line prompt 佔的列數，推文列整塊蓋住；說明由推文列自己寫（i18n `commentBar_modernNotice`）。
- `%`：狀態列寫著「評分」或「(X)留言」（`read_post_cmds`；80 欄時「(%)評分」常常放不下）⇒ `shouldInterceptPushKey` 不攔 %，照原生評分。
- **一則多行**（第 2 批）：分則改用 `splitModernCommentSpans`（段落整段放進一則，`mbs_wrap_row` 的折法算列數，
  每則 ≤ 15 列；一段本身超過 15 列才依 (60－1)×15 bytes 切，網址／標點規則同 `splitPushSpans`）。一列放得下
  （`fitsModernLine`：沒換行、≤ 60 欄，塞滿又以全形結尾的不算）走單行模式；其餘 **Tab → 看到文字區才打字**
  （`_enqueueAreaOpen`）→ 段落以 `\r` 接、尾巴 `^X`（`_enqueueAreaContent`）
  → vans 答 `y\r`（`_enqueueAreaConfirm`）。這一則走哪套由**這一幀**的輸入列決定（`_enqueueContent` 每次重設 `_modern`）。
- 長推文輸入框：探路回報 `modern` 且不是傳統推文模式選單（`commentOnly`）⇒ 不畫型別選擇、送出記成 →，改顯示
  `longPushModal_modernNote`；則數、網址過長警告照一則多行算。推文列的「剩 N 字／會分成 N 則」、`quickPushPlan`、
  `listPushPlan` 知道是新系統時（探路結果、列表的 `modern`、文章底列）也照多行算。
- 文章底部的推文列：底列寫「(X)留言」（`modernArticleFooter`；看不出來就沿用上一次）⇒ `modern`＋`arrowOnly`，只給 →、
  寫「留言不帶推噓」。**傳統推文模式（`UF_LEGACY_RECOMMEND`）的底列一樣是「(X)留言」**（`COMMENT_STR` 是編譯時決定的），
  分不出來 ⇒ 看 `LongPushSession.legacyTypeMenu`（最近一次按 X 有沒有出現「3.只留言」選單）：有就照給推／噓／→；
  還不知道時探路遇到那個選單，`quickPushPlan` 退回輸入框讓使用者選（`chooseType`）。
  反過來選了推／噓、PTT 沒有型別選單 ⇒ 也退回（`noRating`），不會不聲不響變成一般留言；評過分的文章
  （line prompt 上面「已評分過，使用留言方式」，`alreadyRated`）選推照樣直接送，同 `degraded`。
- **評分不自動化**：開放評分的看板按 % 才是評分選單，其餘看板 % 等同留言（`bbs.c#vote_post`）⇒ 替使用者送 % 再答 1／2
  在沒開評分的板上會變成把「1」打進留言；推／噓請使用者自己在文章裡按 %（原生），手機按「評分」（`docs/mobile.md`「評分」）。
- 「以下是新推文」、列表「+N」在新系統的規則見 `docs/new-comments.md`；剛推的那幾則認新留言的標頭列時間（下面「剛推的那幾則」）。

## 游標錨定（為什麼每次按 X 之前都要先驗）

**CONFIRMED（pttbbs source）**：`read_post` 在文章內按 `X` → pmore 回
`RET_DOCOMMENT` → `comment(ent, fhdr, direct); return FULLUPDATE;`
（`mbbsd/bbs.c#read_post`；2026-10 前叫 `RET_DORECOMMEND`／`recommend()`，行為相同）⇒ **推完必定離開 pager 回到文章列表**。所以：

- **第 1 則**的 `fhdr` 是進文章那一刻 `i_read_key` 傳給 `read_post` 的快取 ⇒ 必定推對。
- **第 2 則起**的 `X` 是**在列表**按的，`i_read_key` 現場取 `&headers[crs_ln - top_ln]`
  （`mbbsd/read.c:1007`）。

而列表游標 `crs_ln` 是 **`.DIR` 的純行號，不綁任何文章身分**
（`include/pttstruct.h#keeploc_t`）：`cursor_pos()` 只做上下界 clamp（`read.c:171`），
`PARTUPDATE` 偵測到篇數變動時也只是 `recbase = -1` 重讀 headers、**`crs_ln` 原地不動**
（`read.c:1198-1221`），唯一修正是 `crs_ln > last_line` 時夾到最後一列。一般刪文
（`common/sys/record.c#delete_record2`）把後面每一筆 index 往前搬、置底區
（`.DIR.bottom` 的虛擬延伸）隨 `bottom_line` 整批位移 ⇒ **同編號 ≠ 同一篇**，
第 2 則就推到別篇（使用者實測，熱門版）。

### 錨點

| 欄位 | 來源 | 用途 |
|---|---|---|
| `aid` / `board` | `start()` 時 `aidNavigation.resolvePostAid()`（免費路徑 → 落空按 `Q`） | `#<aid>⏎` 重新定位（`read.c#select_by_aid`），**權威** |
| `author` / `subject` | `start()` 時從**文章標頭**（`作者` / `標題` 兩行）取 | 列表上唯一比對得到的身分（`bbs.c#readdoent` 只印 編號/型別/推文數/日期/作者/標題） |

**基準一定要在還在文章裡的時候取**：第 1 則落地那一幀已經是 `i_read` 重讀 headers
之後的畫面，游標列可能早就換人，拿它當基準等於把污染當成正確值。文章標頭讀不到時
才退而求其次用**第一次**落地幀採（弱，但比完全不比對好）。

`author` 是身分 key，不是帳號（`comment_parse.ownerKey`）：系統文章 owner 是 `[系統]`
（`syspost.c#post_msg2`），線上文章標頭印 `[系統]`、列表印 `系統` ⇒ 剝外層 `[]` 後比對；
列表欄位依**格**切（作者欄有寬字時標題區會位移）。讀不出作者 ⇒ 守門恆 unknown ⇒ 每步都要
`#AID` 重新定位，`MAX_RELOCATIONS` 用完就整篇推不了。

主題比對必須**容忍截斷**：`readdoent` 印標題時
`if (strlen(title) > w) { outns(title, w-2); outs("…"); }`（w = `t_columns - 34`）。

### 決策表（每次要在列表上動游標所指的文章之前 → `_gate`）

| 當下畫面 | 動作 |
|---|---|
| `facts.kind !== 'clean-list'` | 直接進行（人在文章內，X 推的就是當前這篇） |
| clean-list、錨點相符、這一頁只有這一列相符 | 直接進行，**不多送任何鍵** |
| clean-list、錨點相符但這一頁有兩列以上相符（`anchorMatchCount`；同一人在同一串的原文＋回文，主題剝掉 Re: 後相同） | 有 aid ⇒ `#<aid>⏎`（同下）；沒有 ⇒ 停手。`findAnchorRowNum` 遇到多列相符也回 null，不挑第一個 |
| clean-list、還沒有 author/subject 錨點 | 從這一幀採，然後進行 |
| clean-list、對不上或讀不出，**有 aid** | `#<aid>⏎` → 落地是**權威**的 ⇒ 重採錨點 → 進行 |
| clean-list、對不上，**無 aid** 但原篇在同一頁 | `<編號>⏎` → 落地**再驗一次身分**（編號沒有身分保證）→ 進行 |
| 以上皆不成立 / 每則額度（`MAX_RELOCATIONS = 1`）用完 | **中止**，剩餘進剪貼簿，提示「文章位置已變動」 |

`_enqueueReopen`（全部送完後回文章的那個 `⏎`）**套用同一張表**——開錯文章比推錯更糟。

**重開文章撞上實況提示 ⇒ 替使用者答 `n⏎`**（`open_prompt.isLiveRepeatPrompt`／`LIVE_REPEAT_DECLINE`）：
`more.c#live_check_repeat` 數「同一篇連續開幾次」（每個 session、換篇歸零），滿 10 次的下一次開文前
在列表殘影底列 vans「要直接進入實況模式看新推文嗎？ [Y/n]: 」（新留言系統是「看新留言嗎」）。長推文每段都要開回去一次（探路一次、收工一次），
推幾段就撞上。那個 `⏎` 是我們按的、目的就是回文章 ⇒ 答 n 繼續落地（答過計數歸零，同一趟只答一次，
再問就當回不去）。使用者自己的開文（列表好讀、AID 跳文／重新整理）仍照 `open_prompt.js` 停手讓他答。
守護 `long_push_flow.test.js`／`long_push_preflight.test.js`「要不要進實況」。

**轉錄文**：內文標頭是**原文**作者、列表上印的是轉錄者 ⇒ 第一次比對必定 `moved`，
靠 `#AID` 定位後重採錨點自癒（`_afterRelocate`），不會每則都重複定位。

## 攔截推文鍵（`long_push_gate.js`）

pref `pushKeyOpensLongPush`（預設開，從屬於 `enableLongPush`）。**在文章裡**按推文鍵
時不把 byte 送給 PTT，改開長推文輸入框。

### 為什麼是三條入口

| 入口 | 路徑 | 攔截點 |
|---|---|---|
| 鍵盤 | `term_view.onKeyDown` → `term_keyboard.onKeyPress` → `view._send` | `onKeyDown`，三道自訂 hotkey 之後、`easyReading._onKeyDown` 之前 |
| 底列功能鍵按鈕 | 元素 `onClick` → `App.onFunctionKey` → `view._send` | `onFunctionKey`，`serializedOpHint` 之後、`noteListNativeInput` 之前 |
| IME | `input` 事件 → `term_view.onTextInput` → `_convSend` | `onTextInput`，`serializedOpHint` 之後、`noteTextInput` 之前 |

鍵盤與 IME 先問 `typed_ahead.screenBehindKeys`：上一個鍵 PTT 還沒回應（按 `s` 馬上打 `XBOX`）就不攔，見 `docs/article-search.md`。

三條在應用層**沒有交會點**（唯一匯流在 `telnet.js` 傳輸層，太低），所以各攔一次。
IME 那條非補不可：IME 開著時 keydown 的 `keyCode` 是 229，被 `keyEventFilter` 擋在
`onKeyDown` 之外 ⇒ 少了它，「中文輸入法開著按 X」會得到原生推文（`easy_reading.js`
`noteTextInput` 的註解早就把這個情境列為 case (a)）。

### 判準（`shouldInterceptPushKey`）

`isPushKey` ∧ 無 ctrl/alt/meta ∧ `pushKeyOpensLongPush` ∧ `longPushAvailable` ∧
`atPagerStatusRow` ∧ 游標不在輸入欄。五個容易踩的點：

1. **`X` 與 `%` 都要攔，小寫 `x` 不可以**。`more.c:90-93` 只有這兩個 case 回
   `RET_DORECOMMEND`；`x` 在 pager 沒綁定、在文章列表是 NULL、在信件列表是轉寄。
   底列 `(X%)推文` 被 `footer_keys.tokenizeKeyGroup` 拆成**兩顆**按鈕，漏掉 `%`
   就會變成「點這顆是長推文、點旁邊那顆是原生」。
2. **`shiftKey` 絕不可列入排除條件** —— `X` 與 `%` 本來就要按 Shift，一加整個功能失效。
3. **`pageState === 3` 會過期**。`term_buf.setPageState` 沒有 reset 分支，prompt 幀
   （`s` 切板／`/` 搜尋／`#` 打 AID，底列被 prompt 蓋掉且非空）三條判斷全不命中 ⇒
   沿用上一幀的 3。所以要加 `atPagerStatusRow`（＝ `setPageState` 判 READING 用的
   同一個 `parseStatusRow`，不是第二套判準），否則按 `s` 打 `XBOX` 的第一個字會被
   吞去開輸入框。**不可**改用 `parsePagerFooterContext === 'reading'`：那個推論只能
   單向（part3 會整段消失）。
4. **pmore 自己的 prompt 不蓋狀態列**：`/` 搜尋、`:`／`;`／數字跳行跳頁都是
   `getdata(b_lines-1)`，底列的 footer 留著 ⇒ 第 3 點照樣成立。所以再加「游標不在反白
   輸入欄」（`buf.isCursorOnInputField()`，經 `pushGateFacts` 帶進來），否則在文章裡
   搜尋 `XBOX` 的第一個字會被吞。
5. **文章列表（`pageState 2`）刻意不攔**，即使 `bbs.c:4595` 那裡按 X 也是推文：
   `start()` 的錨點要從**文章標頭**取（見上一節），在列表上取不到 ⇒ 攔了等於拆掉
   唯一擋住「推到別篇」的機制。

`longPushAvailable` 是**選單顯示條件與攔截共用的同一個函式**（`ContextMenu/index.jsx`
直接呼叫它），兩處不可能分歧。刻意的不對稱只有 `atPagerStatusRow`：攔截更嚴格，因為
**吞掉按鍵比多畫一個選單項嚴重**，而攔不到的退化結果就是原生推文＝今天的行為。

**官方推文實況裡不給**（底列是實況狀態列，pageState 一樣是 3）：`more.c#live_run` 的 X 是「留言」，
推完 scr_restore 回實況、**不回列表**；取 AID 的 `Q` 在實況裡是「離開」。長推文的前提都不成立 ⇒
`longPushAvailable` 回 false、`LongPushSession.startPreflight/start` 也拒絕（底部推文列在實況中不出現）。
實況裡按 X 走原生的實況留言（好讀切鏡像畫出推文 prompt）。

### 開輸入框的橋接

`App.prototype.openLongPushModal`，預設 `noop`，由 `ContextMenu` 的 `useEffect` 注入
真實作（比照 `onLiveHelperEndKey`）。**回傳值就是合約**：`true` ＝
**我接手了這次按鍵**，呼叫端才可以 `preventDefault()`／不送 byte。ContextMenu 還沒
mount、已 unmount、以及 `startPreflight` 接不下來（線路上已經有別的序列化操作、PTT 正在等使用者輸入）都回
falsy ⇒ 三條入口自動退回原生推文。工具列、右鍵選單、手機「更多」、推文列的 Enter 不經過鍵盤／滑鼠的
序列閘門，**只有 `startPreflight` 擋得到**；提示用 `submitBlockedHint`。`startFromList`／`dismissListMenu`
接手的就是 PTT 開著的 prompt，不加 prompt 那道。

**`true` 不等於「輸入框已經開了」**：接手之後先跑探路，輸入框或錯誤框
要等答案回來才開，中間蓋一層遮罩。線路上仍然只有那一個 X。右鍵選單那條入口拿到
falsy 時要 `flashListHint` 說一聲——吞掉動作又沒反應是這個功能最嚴重的失敗模式。

`maxBytes` 在**開輸入框那一刻**現算（`pushMaxBytes({ userId: prefs.autoLoginUser })`）
——攔截這條沒有「開右鍵選單」那一刻，沿用開選單時算好的值會拿到保守預設，則數高估。

### 探路（preflight）

#### 為什麼問得到

`mbbsd/bbs.c#comment()`（舊名 `recommend()`）的**每一種**擋人判斷都在 `getdata` 讀內容
**之前**做完，而且一律 `vmsg`/`vmsgf` 印 ◆ 橫幅後 `return FULLUPDATE`：

| 擋人條件 | 出處 | 訊息（原文） |
|---|---|---|
| `BRD_NORECOMMEND` ／ `L` 開頭檔名 ／ 已解決的標記文 | bbs.c:2845 | `抱歉, 禁止推薦` |
| `CheckPostPerm2` 不過 ／ guest | bbs.c:2850 | `無法推文: <reason>` |
| `BN_ONLY_OP_CAN_ADD_COMMENT` | bbs.c:2862 | `本板推文限定管理人員使用。` |
| 已刪除文 | bbs.c:2870 | `本文已刪除` |
| `get_board_restriction_reason` | bbs.c:2884 | `未達看板發文限制: <msg>` |
| `BRD_NOFASTRECMD` | bbs.c:2894 | `本板禁止快速連續推文，請再等 N 秒` |
| 同一分鐘 > 60 則 | bbs.c:2913 | `系統禁止短時間內大量推文` |
| 檔案 > 5MB ／ > 100KB 的 10 秒冷卻 | bbs.c:2924 / 2931 | `檔案太大…` ／ `本文已過長, 禁止快速連續推文…` |
| 舊 `check_cooldown`（上游 `92228430` 已移除，PTT 私有 commit 可能仍有 ⇒ 保留相容） | 舊 bbs.c | `冷靜一下吧！…` ／ `您被設退文！…` ／ `間隔太近囉！…` |

⇒ **送一個 X 就問得到答案**，而且答案是 PTT 自己的字。

#### 為什麼可以白按一次

| 事實 | 出處 |
|---|---|
| `lastcomment = now`（舊名 `lastrecommend`）只在**成功寫檔之後**才更新 | `bbs.c#comment` |
| 舊 `check_cooldown()` 是唯讀的（只有 `diff<0` 時清 bit） | 舊 bbs.c |
| 唯一的足跡：`recommend_in_minute++` 在所有檢查**之前**（上限 60/分鐘） | bbs.c:2905-2914 |

所以探路的 X ＋ Ctrl-C **不會**害真正送出時被降級成 →、也不會把冷卻計時器往後推。

#### 為什麼不算「在使用者決定之前就動線路」

**使用者已經按了 X**，
那個 byte 本來就要上線；攔截只是把它從「直接轉送」換成「交給 CommandQueue 送、
並讀回答案」。線路上仍然只有那一個 X，淨效果與原生按 X 一致（原生被擋也是看到
◆ 橫幅並回到文章列表，我們還多按一個 ⏎ 幫他回原文章、還原閱讀位置）。

#### 旁證

BePTT（`3rd_script/BePTT`，7.1.6 的 `classes.dex` 字串常數）內含「無法推文」「抱歉」
「禁止快速」「按任意鍵繼續」等**畫面字串的硬比對** ⇒ 同一條路（解析終端機畫面）是
client 端唯一解法，沒有別的 API。

#### 三階段與交棒

| 階段 | `active` | `busy` | 線路 | 畫面 |
|---|---|---|---|---|
| `preflight` | true | true | 我們的命令在飛 | 探路遮罩 |
| `armed` | **false** | true | **空著**（使用者在打字） | 輸入框 |
| `sending` | true | true | 我們的命令在飛 | 進度遮罩 |

`armed` 的 `active` 必須是 false，否則 `serializedOpHint` 會吞掉使用者正在打的字；
但 `busy` 必須是 true，否則 `easy_reading._wireBusy()` 會讓自動翻頁插進線路——探路
收尾按 ⏎ 回文章那一幀正好會讓 `functionMode` 退出，等於把翻頁重新打開。

#### 錯誤訊息一律原文透傳

`classifyPushScreen` 的 `message` 就是畫面那一行（已剝掉 `◆` 與 `[按任意鍵繼續]`），
`LongPushErrorModal` **不做任何字串處理、不對照翻譯、不套自己的說法**，只在下面用
一行 dimmed 小字標示「這句話是 PTT 說的」還是「這是本程式的判斷」。理由：PTT 的擋人
訊息會隨站方設定與版本變（`無法推文: <reason>` 的 reason 更是動態的），任何硬寫的
對照表都會在改版那天靜默壞掉。守護：`tests/unit/long_push_error_modal.test.jsx`
（含一條「沒看過的新訊息也照樣轉達」）與 `long_push_preflight.test.js`。

本程式自己的判斷（逾時、畫面已變更、文章位置已變動…）集中在
`long_push_session.js` 的 `MSG` 常數，**刻意不 import i18n**（會把整包語系表拉進
unit test 的冷載入成本）；錯誤框的外框文案才走 i18n。

### 型別配色（`PUSH_TYPE_COLOR`）

輸入框的「推／噓／→」比照 PTT 原生。pttbbs 裡有**兩組不同的配色**，別拿錯：

| 出處 | 推 | 噓 | → | 用在哪 |
|---|---|---|---|---|
| `bbs.c:2822-2826` `ctype_attr` | `1;33` 亮黃 | `1;31` 亮紅 | `1;37` 亮白 | 型別選單（`bbs.c:2993`）＋推文輸入列前綴（`bbs.c:3085`） |
| `comments.c:21` `ctype_attr2` | `1;37` 亮白 | `1;31` 亮紅 | `1;31` 亮紅 | 寫進檔案、文章裡看到的推文列（`FormatCommentString`） |

採用**前者**（`ctype_attr`）：這個浮層取代的就是那個型別選單，而且三色互不相同。
term.ptt.cc 送來的實錄（`\e[1m` 已開著所以選單上
只補 `33`／`31`）：

```
您覺得這篇文章 [33m1.值得推薦 [31m2.給它噓聲 [0;1;37m3.只加→註解 [m[1]?
```

色碼取 `term_buf.js#termColors` 的 bright 槽位 11/9/15（＝終端機自己畫出來的同一份），
常數放在 `long_push.js`（純邏輯，**不 import `term_buf`**，避免 DOM 耦合的大模組進到
每個 unit test 的冷載入），一致性由 `tests/unit/long_push_type_color.test.js` 守。

呈現成**黑底小色塊**而不是單純把文字染色：Mantine 的色彩主題可切（設定頁），亮色主題
下亮黃與亮白等於看不見；黑底同時解決可讀性與「跟終端機長得一樣」。禁噓板時「噓」那一項
是 `disabled`，**不上色**——內聯 `color` 會蓋掉 Mantine 用來表示 disabled 的調暗樣式。

## 不變量

1. **推文流程之內不用 `fullRepaint`、不用 `probe`**（兩者都送 `\f`）。型別選單是 `vkey()` 取單一 byte，
   非數字一律當「推」——萬一 `\f` 沒被 `io.c#system_key_hook` 完全吃掉，就是在使用者沒選的
   情況下推出去。這個功能會把內容寫進公開看板，**送錯遠比失敗嚴重**，所以逾時直接失敗。
   界線是「**推文流程之內**」：人在列表／文章時沒有 `vkey()` 在等單一 byte，
   `longpush-orient` 與 `longpush-relocate-*` 用 `fullRepaint` 是既有且安全的作法。
2. **未知畫面一律停手**。在 PTT 上盲送鍵等於亂按快捷鍵。
3. **段末是全形字時少收 1 byte**。`vgetstring` 的 DBCS 保護是
   `c > 0x80 && vkey_is_ready() && len - iend < 3 → vkey_purge()`，Big5 的第二個 byte 常常
   也 > 0x80，踩到就會把後面那個 `\r` **一起清掉** ⇒ 推文停在輸入列、整條序列卡死。
   **每一則都算，含整段（或換行前）的最後一則**：每則都是「內容＋`\r`」同一包送出。
   upstream caaa9c4e（2026-09）改成只擋落單的前半 byte，PTT 線上未必已上，舊版照防。
   推文列的「剩 N 字」因此從 `maxBytes - 1` 算全形字（`comment_bar.commentBarCounter`）。
4. **非 Big5 字元一定要先濾掉**（`stripNonBig5`）。`u2b` 對它們回 `'\xFF\xFD'`，`0xFF` 就是
   telnet IAC。**傳輸層已修**（`telnet.js#_sendEscaped` 對資料路徑加倍 IAC，守護
   `tests/unit/telnet_iac.test.js`）⇒ 現在濾掉的理由只剩顯示：那些字 PTT 畫不出來，
   而且使用者不會知道自己打的字被吃了，所以要濾掉**並回報濾了什麼**。
   判準是 `string_util.isPttDrawable`：UTF-8 線路上、且已證實 server 內部是 UTF-8
   （`unicode_cells.serverIsUnicodeNative`）時，Big5 以外的 BMP 字畫得出來就不濾；
   emoji（BMP 以外）一律濾——pfterm 的 16-bit ftchar 會把它換成 U+FFFD。
5. **每個 command 都要有 `onFlushed`**（`command_queue.js` 的硬性要求）：queue 被別人 flush
   時若不釋放 `active`，整頁再也收不到鍵盤。
6. **列表上按 X 之前一律先過 `_gate`**（見上節）。這是唯一擋住「推到別篇」的東西，
   而且它只能**保守**：讀不出身分就當成飄掉，絕不放行。
7. **分段盡量不切斷 URL**。切斷＝PTT 上兩則各一半，圖／連結**永遠開不起來**
   （`url_wrap.js` 那套跨列接合是「讀」別人推文用的，救不了自己送出去的）。
   `BREAK_AFTER_RE` 本來就含 `.` 和 `:` ⇒ 不保護的話，回退找斷點會直接停在
   `https://i.urusai.cc/ab.png` 的 `.` 後面。細節見下面「URL 保護與硬切」。
8. **進度遮罩必須是 modal**。使用者在序列途中打字會插進 X → 型別 → 內容 的中間，pttbbs 的
   typeahead 會把中間那幀吞掉。`modalShown` 由 `ContextMenu` 的 render state 推導
   （`showsLongPush || longPushProgress || longPushError`），**不可手動賦值**。
   交棒那一瞬間（探路完 → 開輸入框／錯誤框）必須落在**同一次 `update()`**，否則
   `modalShown` 會 true→false→true，中間那一幀終端機會把焦點搶回隱藏 input `#t`。
9. **攔截時不可以提前 `_enterFunctionMode()`**。那個函式結尾的同步 redraw 會把
   `mainDisplay.scrollTop` 歸零，而序幕的 ORDER INVARIANT 要在那之前用 scrollTop
   算閱讀位置、並讀文章標頭錨點 ⇒ 提前進入＝探路／取消後回不到原閱讀位置。這就是三個
   攔截點都排在各自分派鏈**最前面**的原因（`startPreflight()` 自己會在正確時機
   呼叫它）。
10. **沒接手就不准 `preventDefault()`／吞 byte**。順序永遠是「先接手成功、再吞」，
    見上面的橋接合約。吞掉按鍵又什麼都不做＝使用者按 X 完全沒反應，是這個功能最嚴重
    的失敗模式。
10b. **回文章時的落點**（`_enqueueReopen`）：**送完推文**＝`requestScrollToBottom`（落在文末看自己
    剛推的，等同按 End：讀取中走反向讀取，判斷排在 forward 送 PageDown 之前，見
    `easy_reading._onViewUpdated`）；**探路／被擋／送到一半取消**＝`requestScrollRestore(閱讀位置)`。
    最後那個 `⏎` 沒有真的落在文章（逾時、停在列表）⇒ 兩種都不下（書籤用 `fail` 收）：要求會掛到下一次進文章，
    套在使用者接著開的別篇上。
    守護 `long_push_flow.test.js`、`easy_reading_reverse.test.js`「推完回文章」。
11. **ORDER INVARIANT 的採樣權屬於 `startPreflight()`**：閱讀位置、文章標頭錨點與
    **AID** 都只在那裡採一次，`start()` 一律沿用 `_armed`、**絕不重採**（那時畫面早就
    進過 functionMode，scrollTop 已歸零、游標列可能換人，重採等於把污染當成基準）。
    AID 尤其不能留到 `start()`：`aid_navigation.findLocalPostAid` 要 `pageState === 3`，
    那時人可能已經在列表上，免費路徑必落空 ⇒ 退回按 `Q`，而在列表按 Q 是別的功能。
12. **`armed` 期間 `active` 必須是 `false`、`busy` 必須是 `true`**。前者是因為線路
    真的空著、使用者正在打字（`serializedOpHint` 吞掉他的鍵就是 bug）；後者是因為
    `easy_reading._wireBusy()` 只看 `inFlightKind` 會漏掉這段（以及冷卻倒數那段最長
    240 秒的空窗），自動翻頁會插進線路。
    線路空著也代表外部連結跳文、AI 助理可能在這段時間把畫面帶走 ⇒ `start()` 出發前再確認一次：線路被佔、
    PTT 在等輸入、文章檔頭三列（`headKey`；按 X 時檔頭不在畫面上就取探路重開落地那一幀）跟探路時不同，都不送鍵、內容交給錯誤框（`_refuseStart`）；
    人在列表上就走 `_enqueueOrient` 過守門。守護 `long_push_start_gate.test.js`。
13. **剩餘內容不得自動覆寫剪貼簿**。交給 `LongPushErrorModal` 的唯讀 Textarea，
    使用者按了「複製剩餘內容」才走 `App.doCopy`。
14. **草稿只有整段成功送完才清**（`_finish({kind:'done'})` → `onSent`）。送到一半失敗、
    被 PTT 擋下來、使用者取消，草稿一律留著——那是他打的字，我們沒有替他丟掉的權力。
    已知取捨（2026-09-17 使用者拍板）：失敗時草稿留的是**整段原文**，重開直接送會把
    已送出的前幾則再推一次；錯誤框另有「剩餘內容」可以複製。**不要自作主張把草稿
    改寫成 `rest`**。P43（2026-10-26 使用者同意）：錯誤框在「已送出 ≥1 則且還有剩」時多一顆
    「改成只送剩下的」，**使用者按了**才 `writeDraft(rest)` 並走 `openLongPush` 重開（同一條探路、
    開框讀回草稿、型別照不變量 15 回到推）。送過幾則才失敗的人一定在文章列表 ⇒ 由 `resumeFromList` 替他開回去：按掉還留著的橫幅 →
    `\f` 看清楚列表 → 游標列還是原來那篇、而且這一頁只有它對得上才按 X 探路 → ⏎ 進文章、開框（使用者 2026-12-24 同意；
    **不重新定位**，只開游標停著的那一篇；換過連線不接手）。守護 `long_push_resume_from_list.test.js`。
    接不下來 ⇒ 錯誤框留著、閃提示（草稿已換成剩下的，提示叫他打開原來那篇再按長推文；為什麼開不起來由 `LongPushSession.preflightBlock`＋`long_push_gate.longPushBlockedKey` 決定，
    各入口共用，不在文章裡不可以說成「正在處理另一個操作」）。一則都沒送時不給（草稿本來就是整段）。
15. **型別每次開框都重設為「推」**。以前刻意不重置，於是上次選的噓會沿用到下一次開框；
    按 X 的預期一律是推，而噓錯了收不回來（PTT 沒有撤回 API）。禁噓板那條 effect
    （`booAllowed` false 且 type==='boo' → 推）照舊並存。
16. **序列進行中不可以有第三者往線路送 byte**：`serializedOpHint` 管四條使用者入口＋滑鼠（`App._mouseSendBlocked`）。
    anti-idle **不需要**守門：已改送 `IAC DO TIMING-MARK`，server 在 telnet 層就吃掉
    （`common/sys/telnet.c` IAC_WAIT_OPT default 分支），不進 vkey（見 `docs/pttbbs-screen-protocol.md` §1.3）。
17. **序列的每一步送完都要讓 server 的 vtkbd 回到 `VK_NORMAL`**。這是「機器送出一律
    化解懸空 ESC 態」那條守門能安全的前提：化解只會發生在序列的**第一個**命令（人在
    pager／列表，多出來的 `KEY_ESC` 是 no-op），不會落在型別選單或 ◆ 橫幅那兩格。
    守護 `tests/unit/long_push_flow.test.js`，各畫面的反應表見
    `docs/pttbbs-screen-protocol.md` §1.2。
18. **`busy` 翻 false 時必須主動通知好讀**（`_releaseWire()`，掛在 `disarm()` —— `busy`
    唯一的共同出口）。`easy_reading._wireBusy()` 的三個來源裡，`longPush.busy` 是**唯一
    一個 CommandQueue 管不到的**：`armed`（使用者在輸入框打字）與冷卻倒數（最長 240 秒）
    期間 queue 空著、`onIdle` 早就發過了，`busy` 卻要等到關框才翻 false ⇒ 那一刻沒有第
    二次 idle 能叫醒好讀被延後的自動翻頁。少了它的症狀：按 X 叫出長推文再取消，文章
    永遠停在當前頁、怎麼捲都不會讀到結尾（沒送鍵就沒有新幀，不會再評估第二次 ⇒ 死結，
    只能離開文章再進；錄製檔指紋是最後幾筆 `easyReading.pageDown` 全是 `{action:"blocked", inFlightKind:null}`）。
    通知走 `easyReading.onWireIdle({ force: true })`：`force` 是因為待補送的鍵未必還在
    （取消路徑會退出文章再 ⏎ 重開，那個文章邊界的 `_resetPagingState` 就把
    `_deferredPageDownKeys` 清成 null 了），要不要真的送鍵仍由 `nextPageDownDecision` 決定。
    守護 `tests/unit/long_push_wire_release.test.js`、
    `tests/unit/easy_reading_send_gate.test.js`、
    `tests/e2e/offline/long_push.offline.spec.js`「取消長推文之後，好讀的自動翻頁要接得回去」。

## 圖片上傳（`target` 插入模式）

輸入框開著時把自己註冊成 `ImageUploadController` 的插入目標，上傳完的 `url_direct`
就插進 **Textarea 的游標處**。合約與三個入口見 `docs/image-upload.md`；這裡只記
長推文這側的規則：

- **絕不可以是 `send`**：這個 modal 開著時底下的畫面是文章／文章列表，`send` 走
  `App.onPasteDone` → 終端機 ⇒ 網址每個字元都變成列表快捷鍵。`decideInsertMode` 的
  `target` 因此**優先於** `pageState===6` 與 `inputPrompt`，不是並列的第三分支。
- `closeOnClickOutside={false}`：上傳浮層是另一個 React root（`#imageUploadReact`，
  portal 在 body 上），對 Mantine Modal 而言算「點外面」⇒ 少了這行，打了一大段話點
  一下「開啟上傳紀錄」就整段沒了（`LongPushProgressModal` 早就有，這裡當年漏了）。
- 插入前後視情況各補一個空白，讓網址獨立成 token ⇒ `splitPushSpans` 的 URL 保護才
  有機會把它整條留在同一則。
- `enableImageUpload` 關閉時**不註冊**目標、也不出現「插入圖片」鈕。

### URL 保護與硬切（`splitPushSpans`）

`findUrlSpans`（零件與 `url_join.js` 共用 `SCHEME_RE` / `URL_CHAR_RE`，**不另寫 regex**）
算出每條網址的 `[start, end)`，然後：

1. step 1 的硬切點落在某條網址**內部** → 退到該網址的**起點**（整條落進下一則），
   並跳過 step 3 的回退；
2. step 3 回退找斷點時，落在網址內部的位置一律不算斷點。

**例外只有一種**：網址本身就比單則上限長（IP 板＋長 id ⇒ `pushMaxBytes` 可能只有
33 bytes，而 `https://i.urusai.cc/<id>.png` 約 30–34 bytes）。此時網址起點在 `cursor`
之前，退不動 ⇒ 照 step 1 **硬切**繼續前進——退到 `cursor` 等於原地不動，會變成無限
迴圈。使用者 2026-09-02 拍板：**硬切＋事先警告，不擋送出**（`longPushModal_urlTooLong`
的 `Alert`；二次確認那條是給「會跑好幾分鐘」用的，這裡攔下來反而礙事）。

modal 用來判斷的 `maxBytes` 是探路量到的欄寬（量不到時才是公式預估），送出時每則還會再量一次
⇒ 仍可能有出入，文案一律寫「可能」。

## 取消

我們的鍵還在路上時，`cancel()` **不 flush、不送任何鍵**，只立 `_cancelling`（遮罩立刻變「正在收尾…」），
等那一步的回應或逾時才收尾：手上的畫面是送出之前的，拿它選鍵會送錯（`y\r` 已經寫檔回到列表，多送的
`q\r` ＝離開看板再開別的板），已寫進去的那則也會被算成沒送出。

| 取消時 | 等到什麼 | 之後 |
|---|---|---|
| `y\r` 在路上（`_step` 的 `commits`） | 離開確認列 ⇒ 照常記帳（`_sent`／`_offset`） | 還有剩 ⇒ 收尾、回報已取消；沒有剩 ⇒ 沒東西可取消，照整段送完收工 |
| 同上，但逾時 | — | 不知道寫了沒有 ⇒ **一個鍵都不送**，回報失敗、草稿留著 |
| 其他步驟在路上（X、型別、內容…） | 那一步的回應，或逾時 | `_windDown`：依畫面送收尾鍵 |
| 探路中 | 探路剩下的步驟本來就是退出 ⇒ 走完、人送回文章（Q 還在路上就不再按 X） | 回報已取消，不開輸入框 |
| 沒有鍵在路上（冷卻倒數） | — | 直接依畫面收尾 |

收尾依當下畫面送鍵，最多 `MAX_ABORT_STEPS(4)` 次（認不出畫面就不送）：

- 輸入列／確認列 → `\x03`（Ctrl-C：`vgetstring` 清空 + abort ⇒ `getdata` 回 0 ⇒
  `comment()` 什麼都不寫就 return）
- ◆ 橫幅 → `' '`
- 已回到文章／列表 → 不送收尾鍵

**收乾淨之後回到原來那篇**（`_canReturnToArticle` → `_enqueueReopen(…, { cancelled: true })`）：`comment()` 的每一條
出口（getdata 被 Ctrl-C、確定答非 y、`vtextarea` 放棄、寫完、橫幅）回到 `read_post` 都是 `FULLUPDATE`，新舊推文系統
相同 ⇒ 人在列表、游標行號不動。以下**全部**成立才替使用者按**一個** `⏎` 並還原原列，少一項就一個鍵都不送、停在原地，
錯誤框照舊：

- 從文章發起（不是列表推文列）、收尾的每一步都有等到回應（逾時的那一步可能遲到：遲到的 `X` 會打開類型選單，
  那時 `⏎`＝選「推」）；
- 最後一幀是乾淨列表、現在的畫面跟那一幀逐列相同（冷卻倒數中取消時那一幀是幾秒前的）、不是實況、PTT 沒在等輸入；
- 佇列是空的、線路使用權沒有別人拿著（`wireLeaseHint(core, { exceptOwner: 'longPush' })`）；
- 游標那列的作者＋標題跟錨點相符，而且這一頁只有這一列相符。不符就停，**不**用 `#AID`／編號找回來（取消是要停手；
  轉錄文第一則就取消因此會停在列表）。

重開途中的實況提示照 `_enqueueReopen` 既有作法答 n；回不去（逾時、斷線、被 flush）照取消收工、不還原。
**失敗不回文章**：畫面停在哪不確定，也要讓使用者看得到發生什麼事。

型別選單**沒有取消**（任何非數字都會被當成預設值），所以那一步是先進到輸入列再 Ctrl-C
出來。`MAX_ABORT_STEPS` 是 **4**：小天使板（`BRD_ANGELANONYMOUS`）上 Ctrl-C 會被 `vans`
當成「非 n」＝匿名 YES，比一般情況多一步。同一個迴圈也是**探路**退出推文流程用的
（`_enqueueAbort(onSettled, onLost)`：`onLost` 是收尾鍵逾時／被 flush 的出口，那時畫面
狀態未知，**不可以**再往下送 ⏎）。

已經送出的推文收不回來——PTT 沒有這種 API，遮罩上寫明了。剩餘內容**不再自動寫進
剪貼簿**（使用者定案：那會無聲蓋掉他手上的東西），改由 `LongPushErrorModal`
顯示在唯讀 Textarea，要不要複製由他按。

### 斷線

`App.onClose` → `onDisconnect()`（在列表 session 清佇列**之前**）：停倒數、丟掉在途步驟、放掉 `active`，
內容交回錯誤框（草稿不清），之後不再送任何鍵。不能只靠 queue 的 `onFlushed`：冷卻倒數（最長 240 秒）與
`armed` 期間 queue 是空的 ⇒ 倒數完會在重連後的登入畫面按 X。`armed` 時斷線、重連後才按送出 ⇒ `start()`
不送鍵、直接回報（`_armedLost`；重新按 X 探路就恢復）。斷線之後才按推文列的 Enter 或「長推文」⇒
`preflightBlock` 回 `disconnected`（列表推文列是 `submitList`，見下面 P90「斷線」），不探路，推文列留著字。確定的 `y` 在路上時訊息會說「不確定有沒有送出」。

收工的每一條路（關框 `disarm`、送出失敗 `_finish`、送出取消、斷線）都會把 `busy`
翻成 false，而那一刻**必須主動叫醒好讀**（不變量 18）。

### 關框那一下的 Esc（已擋住）與多按的那一下（靠化解）

**關框那一下已擋住（`modal_key_gate.js`）**：Mantine Modal 的 Escape handler 掛在
window capture、比 `term_view` 先跑，等 term_view 看到時 `modalShown` 已翻成 false ⇒ 讀狀態擋不住。
改比**事件時間**：`App.setModalOpen` 在最後一個來源關閉時記 `modalClosedAt = performance.now()`，
`term_view` 的 keydown／keypress 丟掉 `e.timeStamp <= modalClosedAt` 的事件（按給 modal 的）。
**Esc／點擊兩條取消路徑必須等價**（漏網的 keydown 會把 reopen 排好的 `_pendingScrollRestore` 當成「使用者接手」清掉，
Esc 取消就回不到閱讀進度），守護 `tests/e2e/offline/long_push.offline.spec.js`「Esc 關長推文輸入框：那一下按鍵不落到終端機」。

框關掉之後**順手多按的那一下**仍是合法終端機輸入、照送 ⇒ server 的 vtkbd 停在
`VKSTATE_ESC` 仍會發生，下面的化解照樣必要。不化解的兩種症狀：下一個方向鍵跳到同主題的上一篇
（`[` ＝ `RELATE_PREV`），或探路送出的第一個機器 byte 被吃成 esc_arg ⇒ 畫面零輸出 ⇒ CommandQueue
判 `miss`（「讀不到文章代碼」，取消長推文之後立刻再按 X 特別容易觸發）。

修法是把送出端守門的**預設反轉**（`vtkbd_send_state.js`）：`conn.send`／`convSend`
（機器路徑）停在 `ESC` 態就一律補一個 ESC 化解；ESC 組合鍵的保護縮到
`conn.sendUserKey`／`convSendUserKey`，而那兩個**只有 `term_view._send`／`_convSend`
會叫**。界線是**送出入口不是位元組內容** ⇒ 日後新增的送出路徑預設就是安全的那一邊。
推導、各畫面對多出來的 `KEY_ESC` 的反應表、與不變量 17 的關係見
`docs/pttbbs-screen-protocol.md` §1.2；入口靜態守護
`tests/unit/user_key_send_wiring.test.js`。

### 鍵盤送出（Ctrl+Enter）

輸入框的 `<form>` 掛 `onKeyDown`（不是掛 Textarea ⇒ 游標在型別選單／按鈕上也送得出去），
與送出鍵共用同一個 `trySubmit()`（二次確認語意因此自動一致）。三條硬規則：

| 規則 | 為什麼 |
|---|---|
| 收 `ctrlKey \|\| metaKey`，**不偵測平台** | 同 `term_keyboard.js:236-242` 的立場：判錯的人不是退化成沒快捷鍵，而是按了沒反應 |
| `nativeEvent.isComposing` / `keyCode === 229` 一律放行 | 組字中的 Enter 屬於 IME 上字 |
| 命中就 `preventDefault()`，但**不** `stopPropagation()` | 前者擋 textarea 自己插的換行；後者不需要——`modalShown` 已經讓 `term_view` 的 global keydown 整組噤聲（`shouldAcceptInput()`） |

按鈕上的提示由 `src/js/platform.js#modEnterShortcutLabel` 決定（Mac `⌘Enter`／其他
`Ctrl+Enter`）。**該模組只准用於文案**，行為端永遠兩個修飾鍵都收。快捷鍵字串硬寫、
不進 i18n（同 `DropdownMenu.jsx` 的 `rightSection={<span>Ctrl+C</span>}`）。

提示那個 `span` **必須 `aria-hidden`**：否則它會被算進送出鍵的 accessible name，
`getByRole('button', { name: i18n('longPushModal_confirm') })` 這種完整字串比對（unit 與
offline e2e 各有數處）會一起靜默失效。輔助技術那份改由 `aria-keyshortcuts` 提供。

## 底部常駐推文列（`comment_bar.js`）

好讀文章最下面常駐一條「推／噓／→＋文字」輸入列（`components/CommentBar`），Enter 送出。
**送出整條沿用長推文管線**：列只負責「何時出現、畫在哪」與「探路回來要不要直接送」。

| 項目 | 規則 | 理由 |
|---|---|---|
| 出現條件 | `enableLongPush && enableCommentBar`（`readEffectivePrefs`，安全模式名單內）＋ pageState 3 ＋好讀開著＋不在 functionMode ＋累積頁非空（同 `article_tools._inEasyArticle`） | 認不出就是原生：原生 pmore、列表、選單一律不出現；送出期間長推文切 functionMode，列自然收起 |
| 位置 | 與終端機同寬，貼在終端機可見內容下緣（好讀 footer 顯示中就在它之上；手機＝底部導覽之上，鍵盤彈出時 `--vv-kb-inset` 把列頂上去）。至少讓出 `view.keyboardInset`（`commentBarGeometry` 的 `bottomInset`）：手機的 `.main` 因列高取整會延伸到導覽列後面幾 px，只看 `.main` 下緣會壓在導覽列上（e2e `mobile_bottom_overlay`） | 疊在終端機上，**不改列數、不送 NAWS**（`docs/terminal-size.md` LOCKED） |
| 被蓋住的那一截 | `html.commentBarShown #mainContainer::after` 留列高的空白（`--comment-bar-h`＝實際列高，打字中長高跟著加高） | 不動 `#mainContainer` 的 `paddingBottom`（那是 term_view 給好讀 footer 的） |
| 長推文看得到全文 | 輸入框是 `textarea`（Enter 照樣送出不換行；貼上的換行由 `commentBarText` 換成空白）。**只在打字中**（聚焦，或手機收合展開中）跟著內容往上長高，最多 `COMMENT_BAR_MAX_LINES` 行，再多框內捲；手機另改上下兩層（`commentBar--stacked`：輸入框獨佔一層吃滿寬，推噓鈕靠左、計數與送出靠右在下層）。沒在打字縮回單行 40px。實際列高由元件 ResizeObserver 回報 `bar.setHeight`；要讓位的功能（下一篇卡片 `next_article._layout`、導覽軸 `articleNavGeometry`）一律問 `commentBarHeight(state)`，不要直接用 `COMMENT_BAR_HEIGHT` | 單行列在手機只剩十來個字寬，長推文打到後面前面就捲出框外。平常縮回單行 ⇒ 不打字時不多吃畫面；列釘下緣往上長，不改終端機列數 |
| 鍵盤／滑鼠 | 輸入框聚焦＝ modal 來源 `commentBar`；keydown 與滑鼠事件一律 `stopPropagation`；`App._onUploadLayer` 認 `#commentBar` 放過 | 打字一個 byte 都不准漏到 PTT；離開（blur／Esc／列收起）焦點回 `#t` |
| 送出 | `App.openQuickPush({text, type})`（ContextMenu 注入）：先 `writeDraft` 再走 `openLongPush` 的探路；探路回來由 `quickPushPlan` 決定 | 內容先進草稿 ⇒ 退回輸入框或送到一半失敗都不丟字 |
| 回覆這則（pref `commentReplyMenu`） | 長按／右鍵推文列（`data-pusher`，整列都算；小天使匿名不給）且推文列可用（`state.available`，收合中也算） ⇒ 選單「回覆 'id'」。按下 `commentBar.prefill({type:'arrow', text:'id '})`：列切成 →、填字、下一幀聚焦且游標在最後（選單關掉會把焦點還給 `#t`，要排在它後面） | 只預填、不送鍵 ⇒ 不在安全模式名單（安全模式下推文列不出現，這項跟著不出現）。請求帶遞增序號：同一個請求重畫不會把使用者改過的字蓋回去 |
| 手機收合（pref `mobileCommentBarFold`，預設開） | 手機（`core.mobile`）上 state 分 `available`（出現條件成立）與 `visible`（真的畫）。收合時平常不畫，底部導覽的「推」呼叫 `commentBar.expand()`（不送 X）：列滑出、下一幀聚焦叫出鍵盤，並以 `App.registerSheetDismiss` 登記成 sheet。收回：送出（輸入框 blur）、離開輸入框（blur／Esc）、收鍵盤（看過 `--vv-kb-inset`>0 後歸零；Android 返回鍵先收鍵盤，不會 blur）、系統返回（`dismissTopSheet`，不送 ←）、離開文章。回覆這則的 `prefill` 會先展開。關掉＝手機也常駐、導覽的「推」照舊送 X | 手機畫面小，常駐列吃掉一列內容；像 App 的留言列，要推才出來。只決定列怎麼出現、不送鍵 ⇒ 不在安全模式名單 |
| 打字計數（pref `commentBarCounter`，預設開） | 輸入框與送出鈕之間顯示「剩 N 字」（全形字，半形算半個）或「會分成 N 則」（`commentBarCounter`，分段與送出同一支 `splitPushSegments`）。上限 `commentBar.maxBytes()`＝帳號（`view._selfId`，退回 `autoLoginUser`）＋累積頁最後 200 列已完成推文認出的 IP 欄／對齊推文（`commentBarMaxBytes`），依累積頁長度快取 | 只算字、不送鍵 ⇒ 不在安全模式名單。不認 IP 欄的話非 IP 板少算 15 byte，一則會顯示成兩則；真正送出時仍由畫面欄寬校正，所以文案只是預估 |
| 直接送 vs 退回輸入框 | `quickPushPlan`：禁噓板選噓、新留言系統沒有型別選單卻選了推／噓（見「新留言系統」節）、有 Big5 收不下的字、超過 20 則 ⇒ 退回長推文輸入框（內容就是草稿）；其餘直接 `session.start`，**PTT 會改成 →（`degraded`：作者本人／90 秒內連推）也直接送** | 退回的幾種都是「使用者該先看一眼」；改成 → 是 PTT 原生行為（原生按 X 也不多問），連推是推文列最常見的用法，退回等於第二則起都要多按一次送出。直接送時探路遮罩直接接到送出進度，`modalOpen` 不閃 false |

`session.start` 不在 `onPreflight` 裡同步呼叫（`setTimeout(0)`）：那一刻還在 session 的
`_preflightDone` 裡，同步重入會讓狀態機在收尾一半時被改掉。

### 列表上的推文列（P90，`list_push.js`＋`comment_bar.js` list 模式）

列表上按 X **不攔**（`long_push_gate` 檔頭的理由不變）：X 照原生送出，PTT 畫推文類型選單；推文列在那一幀才接手。

| 項目 | 規則 | 理由 |
|---|---|---|
| 出現條件 | `listPushEnabled`（推文列開關＋`pushKeyOpensLongPush`，安全模式關）＋長推文不 busy＋`listPushTarget` 認得出：底列**整句**類型選單（bbs.c#recommend，禁噓板少了「2.給它噓聲」）、row 0 反白看板標題、row 2 反白欄位表頭、entry 區**剛好一列** PTT 游標記號（`>`／`●`）且作者＋主題＋日期都讀得出 | 這條會替使用者把字寫進公開看板，而 X 是使用者按的、不是我們探路按的 ⇒ 判讀比 `classifyPushScreen` 嚴。要素缺一照原生（`parse_failure_degrade` 突變矩陣） |
| 位置 | 同文章模式，但上緣對齊終端機最後一列再往上 6px，蓋住類型選單；不加 `.commentBarShown`（列表不需要尾端空白）。手機收合模式也直接展開、聚焦一次 | 使用者剛按 X 就是要打字 |
| 送出 | `bar.submitList` → `LongPushSession.startFromList`：**重讀畫面**，還是同一幀同一篇才接手，第一個鍵是類型鍵（不帶 Enter），之後同文章裡的長推文。錨點帶 `date`（`long_push_anchor` 有日期就連日期一起比）。整段送完停在列表（不按 ⏎ 開文），閱讀紀錄 `list-push`（列表原處） | 第二則起在列表重按 X，同作者同主題的另一篇只差日期 |
| 只有 →（P91） | 作者本人／90 秒內連推時 PTT 不給類型選單，倒數第二列「作者本人／時間太近, 使用 → 加註方式」＋底列空的「→ id:」輸入列（bbs.c#comment）⇒ `listPushTarget` 回 `arrowOnly`：推文列只有 →、PTT 那一行原話排在 → 旁邊，列往上多蓋一列（`coverExtra`）；送出不送類型鍵、直接內容＋y，之後分段的類型鍵也是 →。輸入列已經有字（使用者先在原生列打了）⇒ 認不出、照原生。手機工具列這時不出「開鍵盤輸入」面板（`takesOverListPrompt`） | 連推是推文列最常見的用法；兩個面板疊在一起，點工具列面板會繞過推文列送鍵 |
| 聚焦前打的字 | 認出選單那一刻登記 modal 來源 `commentBarPending` 擋終端機收鍵（字留在 `#t`）；輸入框聚焦時 `takePendingInput` 解除並把字接到輸入框；列收起時一定解除 | 列出現到聚焦隔一次 render＋rAF，這段打的字原本會送 PTT，數字被類型選單當類型（「2」＝噓） |
| 手機工具列「推文」 | 列表推文列開著時 ⇒ `bar.focusList()` 聚焦，不送 X | 類型選單上再送 X 不是使用者要的 |
| 第二則起 | 落地畫面一定要是乾淨列表、且游標那列身分（作者＋主題＋日期）對得上才重按 X；被水球蓋住、footer 對不上、看起來像文章 ⇒ 停手（`_gate` 的 `_fromList` 分支）。同一頁同作者＋同主題＋同日期兩篇（例：同一天自己在同一串的原文與回文，主題比對會剝掉 `Re:`）分不出來、又沒有 AID 可確認 ⇒ 第二則必停（安全方向，剩下的字放錯誤框） | 文章流程「還在文章裡 ⇒ X 推的就是這篇」在列表上不成立 |
| 不再跳出 | 送出、取消之後，或長推文握著畫面期間的任何一幀 ⇒ 看到一幀不是類型選單之前都不出現（`_listSuppressed`）；長推文放手（`_releaseWire`）時用當下畫面再判一次，列表推文關掉時直接解除 | 失敗或收尾沒成功時畫面可能還停在我們按出來的選單，列再出現會把焦點從錯誤框搶走 |
| 換目標 | 文章 ↔ 列表、或列表換一篇 ⇒ 輸入框的字與類型清空 | 列收起時元件 state 留著，不清會把 A 篇的字推到 B 篇 |
| 斷線 | 目標記著讀到它的那條連線（`_listConn`）。斷線當下（`App.onClose` → `onDisconnect`）就把輸入框的字 `keepInDraft`，去哪裡找寫在斷線提示框裡（不用底部提示：自動登入時會被「回到斷線前的位置…」蓋掉）；列與字留著，之後按送出（`submitList` 回 `saved`）或重連後目標消失時再存一次最新的，提示框說過就不再提示。草稿原本有別的內容 ⇒ 接在後面換一行，同一段改過再存只換自己那一段。斷線前使用者自己按 ✕ 取消不存；斷線後才按 ✕，已經說存好的那份留著。重連後選單還留在畫面上的那一刻，送出與取消都不送鍵 | 重連的第一幀是登入畫面，選單與那一篇都沒了：字留在輸入框會推到別篇，只清掉就是白打 |
| 擋下 | emoji 等 Big5 收不下的字、超過 20 則 ⇒ 不送、提示（列表上沒有長推文輸入框可以退回） | 同 `quickPushPlan` 退回的理由 |
| 取消 | ✕／Esc／系統返回 ⇒ `dismissListMenu`：類型選單沒有取消鍵，Ctrl-C（被當成推）進內容列、再 Ctrl-C 放棄 | PTT 原生的取消；不開錯誤框 |
| 錯誤框 | `fromList` 時不給「改成只送剩下的」（那條走文章裡的探路，列表上開不起來）；成功不清草稿（列表模式沒寫草稿） | — |

守護：`list_push_flow.test.js`（含新留言系統）、`comment_bar.test.js`「列表模式」、`ptt_src_screens.test.js`（upstream 產的推文流程）、`parse_failure_degrade.test.js`、offline e2e `list_push_bar`／`mobile_list_push_bar`／`list_push_arrow`。

## 剛推的那幾則（P42，`just_pushed.js`，pref `markJustPushed` 預設開）

整段送完（`_finish({kind:'done'})`，落回文末之後）呼叫 `view.markJustPushed({ userid, count, since })`，
畫面上自己剛推的那幾則淡淡亮一下（CSS `.justPushed` 2 秒淡出，減少動態＝靜態亮 2 秒），「長推文完成」提示照舊。
**只看畫面、一個 byte 都不送** ⇒ 不在安全模式名單。底部推文列走同一條管線，一樣會標。

| 判準 | 規則 | 認不出時 |
|---|---|---|
| 帳號 | 推文輸入列上的 id（`_userId`），沒有就退回 `view._selfId`（選單底列） | 都沒有 ⇒ 不標 |
| 時間 | 推文列尾 `MM/DD HH:mm` 要落在台北時間 [開始送出 − 1 分, 現在 + 1 分]；新留言系統（issue 578）看標頭列右邊的「MM/DD[/YYYY] HH:MM」（`modernCommentMinute`；經典醒目的原PO 標頭列沒有 id，要帶原PO 才認得），續行不算。長留言的標頭列沒有時間（只剩「#N」）⇒ 在文章最後面，或前一則就在窗內才標。同一人 3 分鐘內的下一則會併進上一則、標頭時間不變（`engine.go#AddComment`）⇒ 文章最後一樓往前放寬 42 分（一樓最多 15 行，最多併 14 次），整樓一起亮 | 本機時鐘差太多、新留言的 meta 被擠到只剩時間 ⇒ 不標 |
| 範圍 | 從累積頁最下面往上，最多 `count`（這次送出的則數）則；黑名單藏起來的不算；合併塊標在塊的第一列 | — |
| 生效 | 只在同一篇（`_articleInstanceId`）的好讀累積頁；`JUST_PUSHED_MS` 後清掉重畫 | 離開文章、換文章 ⇒ 不標 |

標註層同 `applyNewCommentsMark`：`applyJustPushedMark` 只寫 `result[row]`，`enhance.justPushed.key` 進
`annotationsKey`（設定、到期各翻一次 ⇒ 那一幀全量重算）。守護 `tests/unit/just_pushed.test.js`。

## 尚待 live 驗證

1. **探路**：禁推板／未達發文限制的實際橫幅字串是否與開源碼一致（term.ptt.cc 有私有
   commit，見 §12）；以及 `BRD_ANGELANONYMOUS` 板上退出推文流程實際要幾步。

## 測試

| 層 | 檔案 | 守什麼 |
|---|---|---|
| unit | `tests/unit/long_push_draft.test.js` | 草稿：round-trip、localStorage 被關掉／存到壞值一律降級不炸、**key 不等於 `pttchrome.pref.v1`**、重複寫同值只寫一次 |
| unit | `tests/unit/vtkbd_send_state.test.js` / `telnet_esc_guard.test.js` / `user_key_send_wiring.test.js` | 機器送出一律化解懸空 ESC 態、真鍵盤仍保留 ESC 組合鍵、**userKey 入口只有 `term_view` 一個**（靜態掃描） |
| unit | `tests/unit/long_push_split.test.js` | 濾字、byte 長度、上限公式、**欄寬優先於公式**、分段（含全形餘裕、標點斷點、**URL 保護與硬切**） |
| unit | `tests/unit/term_buf_input_field.test.js` | `inputFieldWidth`：錄製的原始 bytes（IP 36／非 IP 51 格）、欄內已有字、游標不在欄上／整列反白 → null |
| unit | `tests/unit/push_screen.test.js` | §11.3 每個 PTT 字串一個 case（共用分類器，長推文與圖片上傳都吃它） |
| unit | `tests/unit/long_push_anchor.test.js` | 身分解析／截斷容忍／兩代游標／置底・刪除列 → 一律不得回 `ok` |
| unit | `tests/unit/long_push_flow.test.js` | 真 CommandQueue ＋ 假 buf/view：鍵序、冷卻、取消、flush、上限校正（**欄寬優先、第 2 則起不退回保守值**）、**游標守門與重新定位**、**每一步送完 vtkbd 都回 `VK_NORMAL`**（不變量 17）、**`onSent` 只在整段成功送完響一次**（harness 與畫面常數抽在 `tests/unit/helpers/long_push_harness.js`，與下一列共用） |
| unit | `tests/unit/long_push_preflight.test.js` | **探路**：只送一個 X、各 kind 的收尾鍵序、**收尾中間幀量欄寬（型別選單／降級兩條路）並交給 `start()`**、**PTT 原文逐字照錄**（含沒看過的新訊息）、冷卻不算不能推且不倒數、逾時一個收尾鍵都不送、ORDER INVARIANT（scrollTop 歸零前採樣）、`start()` 不重採錨點也不重解 AID |
| unit | `tests/unit/long_push_error_modal.test.jsx` | 錯誤框：原文照錄、來源標示兩態、已送出則數、剩餘內容唯讀可讀回、**按了才複製** |
| unit | `tests/unit/long_push_reopen_missed.test.js` | 收尾的 `⏎` 沒回到文章（探路、被擋、送完）⇒ 不留捲動還原要求，書籤用 `fail` 收 |
| unit | `tests/unit/long_push_resume_rest.test.jsx` | P43「改成只送剩下的」：只在已送出且有剩時出現、錯誤框出現當下草稿不動、按了才換草稿＋重開探路＋開框內容是剩下的、接不下來錯誤框留著 |
| unit | `tests/unit/long_push_modal.test.jsx` | 即時則數、濾字提示、>20 則二次確認、**插入目標註冊／游標插入／網址過長警告**、**型別每次開框回到推**、**草稿還原／還原提示／清除／開框不覆寫**、**鍵盤送出**（ctrl 與 meta 都收、單獨 Enter 不送、組字中不送、提示不進 accessible name） |
| unit | `tests/unit/comment_bar.test.js` / `comment_bar_ui.test.jsx` / `comment_bar_quick_push.test.jsx` | 底部推文列：`quickPushPlan` 各條退回、打字計數（`commentBarCounter`／`commentBarMaxBytes`）、出現條件與位置、Enter／IME／焦點／事件不外洩、`openQuickPush` 直接送不開輸入框與退回時內容在輸入框、**長推文打字中長高（上限行數）／手機上下兩層／離開縮回單行／列高回報 `setHeight` 與 `--comment-bar-h`** |
| offline e2e | `tests/e2e/offline/comment_bar.offline.spec.js` | 列與終端機同寬、捲到底最後一列不被蓋住、打字計數兩態且不把送出鈕擠出列外、打字不送 byte、Enter 接上探路、Esc 焦點回終端機、原生 pmore／pref 關不出現 |
| unit | `tests/unit/platform_label.test.js` | 快捷鍵提示的平台判斷（userAgentData 優先、UA 退路、拿不到 navigator 不 throw）|
| unit | `tests/unit/dropdown_menu_preview.test.jsx` / `pref_modal_context_menu.test.jsx` | 選單 gating、pref 預設值（含攔截開關的從屬關係與 disabled） |
| unit | `tests/unit/long_push_gate.test.js` | 攔截判準：`x` 不是推文鍵、`shiftKey` 仍要攔、prompt 幀不攔、列表不攔、開關從屬 |
| unit | `tests/unit/push_key_intercept.test.js` | 三條入口各自的分派：不落到 `_keyboard`／`_convSend`／`view._send`、不提前進 functionMode、**沒開成就不吞** |
| unit | `tests/unit/long_push_open_bridge.test.jsx` | `App.openLongPushModal` 注入／回 true／卸載還原 noop、**沒開過右鍵選單也算對 maxBytes** |
| e2e | `tests/e2e/offline/long_push_image_upload.offline.spec.js` | 輸入框開著時拖圖 → 網址進 Textarea、**線路上一個 byte 都沒送**、點「開啟上傳紀錄」modal 不關 |
| e2e | `tests/e2e/offline/long_push.offline.spec.js` | 整條鏈（React → session → queue → WS）、遮罩擋鍵盤、取消、**真 `term_buf` → `list_session._collectFacts` → 守門**（游標飄掉時送 `#AID` 而不是 `X`）、**攔截**（按 X／%、點底列按鈕、關 pref 回原生、列表不攔）、**Ctrl+Enter 送出**（空的時候不插換行、不漏 byte）、**探路**（按 X 只送一個 X 且輸入框要等答案；被擋時錯誤框裡是 Big5 畫面一路解出來的 PTT 原文；被擋之後回到文章）、**關輸入框後漏出去的 Esc 不會吃掉下一次按 X**（真 DOM keydown → `term_view` → `telnet._vkState` → CommandQueue → WS 是唯一交會點，unit 任一層都測不到）|

`function_keys.offline.spec.js` 的 `(X%)` 逐鍵可點與 `pref_close_in_prompt.offline.spec.js`
都**刻意在 prefs 裡關掉 `pushKeyOpensLongPush`**：它們量的是「送出去的 byte」與「原生
鏡像」，預設攔截會讓 X 一個 byte 都不送。改那兩支之前先看它們的註解。
