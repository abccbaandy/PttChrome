# 記住 PTT 的「限速中」（`activity_slow.js`）

動 `activity_slow.js`、`components/ActivitySlowNotice`，或新增「使用者沒按就進板／開文／#AID／搜尋」的功能前先讀。

## 是什麼

PTT 判定帳號動作太頻繁時，在進板、開文、#AID、搜尋之前畫一整頁「使用限制　限速中」（認法與「看到就停手」見 `activity_alert.js` 檔頭），之後這些動作每一次都被延遲。這裡把它記住：畫面上標出「限速中」（PTT 有給時間就加「到 14:30」），這段時間自動的動作先停。一個 byte 都不送 ⇒ 不在安全模式名單內；沒有設定開關，提示點開就能關掉。

## 什麼時候記、什麼時候清

- 記：每次 `screenSettled` 看標題列 ⇒ 使用者自己按鍵碰到也算。
- **換連線不清**：限速是帳號的（`include/activity.h`，服務用 userid 認）；PTT「通知過了沒」（`activity.c#act_pause` 的 static `told`）是每個連線的 mbbsd 行程各一份 ⇒ 重新登入後第一個動作會再通知一次，用新的那次更新。
- 換帳號登入清（選單底列的帳號不同）；到點清；使用者按「關掉提示」清，自動動作跟著恢復。
- 只在記憶體：重新整理頁面就忘了 ⇒ 重新整理後的「開站回到上次的地方」仍會出發一次，由 PTT 再通知一次、`aid_navigation` 看到就停手。
- PTT 把同一次限速延長時不再通知 ⇒ 顯示的時間可能比實際早。

## 到幾點

理由本文由站方私有服務給（註解只說「why and until when」），原始碼看不到格式，repo 的素材是自己填的假字 ⇒ `parseSlowUntil` 認幾種寫法（`14:30`、`14 時 30 分`、前面可帶 `2026/12/26`、`12/26`、`12/26/2026`、`12月26日`、`明天`），**必須緊鄰「到／至／until／解除／為止…」、在合理範圍內、整段只有一個答案**，否則當沒給。一律台北時間。沒給時間 ⇒ 只寫「PTT 限速中」，`SLOW_FALLBACK_MS`（30 分鐘，我們訂的）後自己消失。拿到真的理由文字時，把寫法補進 `tests/unit/activity_slow.test.js`。

## 先停的自動動作

| 動作 | 限速中 |
|---|---|
| 斷線重連後回到原處、開站回到上次的地方（`reconnect_resume._depart`） | 不出發，提示給「還是回去／不用了」 |
| AI 工具 `ptt_list_articles`／`ptt_read_article`／`ptt_send_keys` | 直接回報錯誤，一個 byte 都不送；`ptt_read_screen` 不擋 |

使用者自己按的一律不擋（包括點連結、deep link、讀完接著讀）。盤點過不必停的：首頁自動抓我的最愛（`Ctrl+Z f` 只開看板列表，不經 `enter_board`）、換網路自動重連（只登入）、好讀自動翻頁與列表預讀（都在 pager／列表裡，不記動作）。新增自動的進板／開文／#AID／搜尋時，出發前問 `slowNow(core)`。

## 提示放哪裡

桌機只用終端機以外的空白，不蓋 PTT 的字、不改終端機大小（`slowNoticeSlot`）：上方空白 ≥24px 放一行 → 左邊空白 ≥170px 放一行、≥30px 直排 → 都不夠就放終端機右緣沒有字的那條縫（只寫「限速中」）。雙欄閱讀的左欄畫著時放在它最下面、左欄縮短讓位；首頁儀表板開著時放左上角、內容往下讓。手機在 App Bar 標題左邊。

## 測試

unit：`activity_slow.test.js`（偵測用 upstream 原始碼產的畫面、時間解析、過期、清除、位置）、`activity_slow_ui.test.jsx`、`reconnect_resume_open.test.js`「限速中」、`agent_tools.test.js`「限速中」。offline e2e：`activity_slow_alert.offline.spec.js`（桌機各種寬度不蓋終端機）、`mobile_prompt_choices.offline.spec.js`「整頁通知（限速中）」。
