# 水球收件匣（`message_inbox.js`）

動 `message_inbox.js`、`components/MessageInbox` 或 `App.onData` 的水球解析前先讀。

## 是什麼

這次連線收到的水球、系統廣播與新信提示留在一份清單裡。還沒收到任何一則時畫面上什麼都不多；收到後桌機右上角（手機在 App Bar 右端）出現鈴鐺，帶未讀數，點開列出寄件人、時間、內容（新的在前）。開關 `enableMessageInbox`（預設開）。

## 規則

- **一個 byte 都不送**：只看收到的資料，所以不在安全模式名單內。點鈴鐺、點清單都不是點終端機（mousedown preventDefault 不搶 `#t` 焦點；`App._onUploadLayer` 認 `#messageInbox`）。
- **認不出 ⇒ 不收**：格式見 `string_util.js`（`WATERBALL_SCAN_RE`／`BROADCAST_SCAN_RE`，依據 mbbsd/kaede.c#outmsg 與 doupdate 的廣播列），畫面照原生顯示，收件匣只是多留一份。
- **每包都解析**：`App.onData` 每個 chunk 都餵 `noteData`。失焦通知與 App 的系統通知用同一份（`App.notifyMessages`）；收件匣的開關關掉照樣通知。收件匣故障停用時通知一起停。
- **也讀畫面上那一列**（`_noteRow`）：同一個人連丟、上一則還在底列時，pfterm 只送有變的格子（`doupdate`；「wb1」→「wb2」只送「2」，而且長得像廣播），位元組裡沒有完整的一則 ⇒ 讀底列的格子（`waterball_row.readFooterWaterball`）。
  - 什麼時候讀：響鈴（`chat.c` 的 `outmsg` → `bell()`，先畫完才響；`TermBuf.onBell`）與畫面停下。同一包擠了好幾則也每則都讀到。
  - 一列可能分幾包到 ⇒ 游標停在內文後面才算畫完（`outmsg` 最後游標就在那裡），沒畫完不收。
  - 跟上一則同人同字不再收（還在底列的那一則）；同一包裡位元組也掃到的用 `mergeRowMessages` 併成一則。底列是水球時，從第 2 欄以後開始的「廣播」是有變的那幾格，丟掉。
- **跨包接續**：WebSocket 會在任意位元組切塊。最後一則之後若有開頭標記（`ESC[1;33;46m`／`ESC[1;37;46m`／`ESC[24;`）但還沒有 `ESC[m` 收尾，就把 raw 從標記起留到下一包（最多 `CARRY_LIMIT`）。標記只用 ASCII 的 ESC 序列：b2u 不會吃掉或生出 ESC，raw 與轉碼後的字串裡找到的是同一個標記；★ 在 Big5 線路上是兩個 byte，不能當標記。
- **重畫去重**：^L 會把還在畫面上的水球列再送一次 ⇒ 跟最後一則同類、同人、同字且在 `REPAINT_WINDOW_MS` 內就不收。代價是十分鐘內有人連丟兩次一模一樣的字只留一則（第二次 PTT 只響鈴、畫面一格都沒變，跟按錯鍵的響鈴分不出來）。防閒置自己送的 ^L（`server_wake.js`）重畫的那一則不受十分鐘限制，也不再跳通知（`waterball_row.isOwnRedraw`）。
- **跟著連線走**：只放記憶體，`App.onClose` 清空（含沒收尾的半則）；不寫 localStorage、不上雲。最多 `INBOX_LIMIT` 則。pref 中途關掉 ⇒ 已收的當下一起收掉（`App.onPrefChange`；別的分頁改的則等下一包資料）。
- **位置**：桌機 fixed 右上角，文章工具側欄展開時讓到它左邊（不蓋住收合鈕）；手機由 `MobileAppBar` 以 `inline` 渲染，浮動版不畫。z-index 160：低於 Mantine overlay（200）。

## 清空與復原

- 按「清空」（`clearByUser`）馬上清掉，右下角跳「已清空 N 則水球」小卡，`UNDO_MS`（10 秒）內可以復原。留的那份只在記憶體（`_held`），state 只給則數（`cleared`）。
- 斷線、pref 關掉、故障停用走 `clear()`：不留，已經出現的小卡一起收，不會把上一次連線的水球帶到下一次。
- 復原（`mergeCleared`）：這段時間內新收到的留著、排在前面，合起來最多 `INBOX_LIMIT` 則（留最新的）。清掉的都看過了（清空鈕在打開的清單裡）⇒ 未讀只算新收到的。清空後 ^L 重畫會把還在畫面上的那則再收一次，復原時照重畫去重。
- 10 秒內又清空一次 ⇒ 兩次的併在一起、重新計時。
- 小卡外殼 `components/UndoCard` 跟加入黑名單那張（`docs/list-row-filter.md`）共用，計時與內容各管各的；兩張同時在就在 `.undoCards` 裡上下排。

## 新信提示

- 依據：`mbbsd/menu.c#redraw_title` 在 `ISNEWMAIL` 時把標題列中段換成「你有新信件」（主選單、看板列表、文章列表共用這條標題列；手機 App Bar 的新信點也讀它，`mobile_app_bar.NEW_MAIL_MARK`）。
- 收法：`screenSettled` 只讀 row 0（`noteScreen`）。row 0 認得出是標題列（`【X】`或看板標題）、且不是文章時才更新「有沒有新信」；文章、prompt、編輯器這類沒有標題列的畫面不動狀態（看不到不代表沒有新信）。由無變有時收一則（`kind: 'mail'`，寄件人欄寫「信箱」，沒有回覆鈕），一直亮著不重收；看得出提示消失（讀完信）才重新武裝，再來一封會再收一則。登入時就有新信 ⇒ 第一個看得到標題列的畫面收一則。斷線清空時一起歸零。
- 一個 byte 都不送：不幫使用者開信箱（那要送 Ctrl+Z m，畫面會被換掉）。

## 回覆

- 每一則水球都有「回覆」鈕（廣播、新信提示沒有）。送的都是 `view.sendKeyAsUser('r', { ctrlKey: true })`，跟使用者自己按 Ctrl+R 同一條路（含序列化閘門），清單收起，之後全是 PTT 原生的回覆畫面。
- **第一下指向誰**：pttbbs `wmsg.c` 兩種水球模式第一下 ^R 都指向 `swater[0]` —— 一般模式（`wmsg_handle_ctrl_r_default`，watermode −1）回 `swater[0]` 最後一則的寄件人（沒收過他的就是他本人）；一對一模式（`UF_PAGER_OFO`，`ofo_my_write`）預設選 `swater[0]`。`swater_get_slot` 每收一則就把寄件人提到 `swater[0]`，**自己丟出水球（`my_write` 送出後）也把收件人提上來** ⇒ 使用者剛丟過別人時，第一下指向那個人，不是清單裡最新的寄件人。所以連最新一位都要認畫面（舊版只按一下就交給使用者，打的字會送給剛丟過的那個人）。
- **換人**（`waterball_reply.js`，回任何一位都走這條）：按第一下後，每次畫面停下都認一次畫面，沒對上就再按一下 ^R —— 兩種模式換人都是 ^R：
  - 一對一模式：row 0 `丟<id>:`（`PROMPT_OFO`）＋row 1「↑反擊對象↓」名單（`ofo_init_screen`，最多 5 人）；^R＝`ofo_switch_user(1)`，row 0 換成下一位。
  - 一般模式：第一下 row 0 `訊息傳過去: `（`PROMPT_TO`）、底列 outmsg「★<對象> <上一則>」（讀不出 ★ 才退回「第一下＝最新一位寄件人」的假設）；再按 ^R 在 row 1 畫「訊息回顧」面板（`wmsg_show_panel_new`），row 3 起最近 `MAX_REVIEW`=7 則，選中那則行首 `>`＋寄件人；每按一下往舊的選一則，送出時對象是選中那則的寄件人（`my_write_get_input` 的 watermode > 0 分支）。
  - **chat.c 訊息視窗**（upstream d5d1a74 起，PTT 實跑哪一版不一定 ⇒ 新舊都認）：^R 開全螢幕視窗（`chat_ui_message`），row 0 標題「聊天訊息 … tester → <id>」、row 1 分頁列（` 全部 `／`[全部]`，選中的對象是 `[id]`／`[id*]`）、底列 footer 也是「聊天訊息」；打開時停在第一位有未讀的對象。一般模式換人送 **Tab**（`msg_ui_switch_tab`）：在對象分頁上再按 ^R 什麼都不做，送 ^R 會一直換不到人。一對一模式（4c674d3 起 `UF_CHAT_OFO`）先選對象，footer「(^R/↓)下一位」，換人照樣 ^R（`msg_ui_ofo_peek_key`）。換人的鍵由 `switchKey` 依認出的畫面決定。
  - **每按一下要等到真的換了才按下一下**（`replyPosition`）：等回應時畫面會為了別的事再停（來了別人的訊息、一頁分兩包到），還停在按下前那一格就不送，否則多換一位、回錯人。「那一格」不只看 id：回顧面板看第幾列，訊息視窗看同名分頁裡的第幾個（分頁以 userid＋pid 為單位）。一直沒換（只有一個對象）就由 3 秒逾時收手。
  - 對上就停手，交給使用者打字。**認不出 ⇒ 不送鍵**：等下一次畫面停下（按第一下時好讀切原生鏡像會先停一次舊畫面），3 秒內一直認不出就收手（小天使提示等）；換滿 8 下還沒對上（對方不在名單、超過回顧則數）也收手。收手時使用者停在 PTT 原生回覆畫面，可以自己換人或 ← 取消。
- 一般模式第一下 ^R 會用 `outmsg` 把「★id 上一則內容」再畫一次（同水球格式）：那正是清單最新一則 ⇒ 被重畫去重擋掉，不會多收一則。
- 不經閱讀紀錄：`my_write`／`ofo_my_write` 前後是 `scr_dump`／`scr_restore`，回覆完原畫面原樣回來，使用者的位置沒變。

## 測試

unit：`waterball_reply.test.js`（兩種模式的畫面認法、換人、還沒回應不多送、認不出等待／逾時、換滿收手）、`message_inbox_row.test.js`（連丟只送有變的格子、切包、擠在一包、重畫、通知）、`message_inbox.test.js`（解析、跨包、去重、上限、斷線清空、pref、新信提示的認法與由無變有）、`message_inbox_undo.test.js`（清空的復原、逾時、期間新收到的、斷線、關設定）、`message_inbox_ui.test.jsx`（照 state 畫、復原小卡、不搶焦點、點外面收起、桌機／手機只畫一個、讓開側欄、新信那則的寫法）。回覆畫面的認法另由 upstream 原始碼產的畫面守（`ptt_src_screens.test.js` 的 `waterball_default`／`waterball_ofo`，見 `docs/ptt-src-screens.md`）。offline e2e：`message_inbox.offline.spec.js`（真 onData → 鈴鐺、真滑鼠點開不送鍵、點終端機收起、斷線清空、清空後復原、pref 關；回較早寄件人時模擬一對一模式的回覆畫面，只送兩下 ^R 就停手）、`mobile_bottom_overlay.offline.spec.js`（手機上兩張復原卡不互相蓋住、不壓到推文列）。
