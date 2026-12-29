// PTT 推文流程的**畫面判讀**（無 DOM／無網路，unit 守護：tests/unit/push_screen.test.js）。
//
// 「server 這一幀在等我們做什麼」——把 24 列純文字分類成呼叫端看得懂的事件。
// 消費者兩個，刻意共用同一套判斷（**不要在任何一邊另寫 regex**）：
//   long_push_session.js  逐則送出時決定下一步送什麼鍵
//   image_upload.js       上傳完的網址要送進推文輸入列，還是只複製到剪貼簿
// 分歧的代價實錄（2026-08-28）：image_upload 當年自己判「推文列」時只認 '→ id:'，
// 而 prompt 的型別符有 推／噓／→ 三種 ⇒ 最常按的 1.值得推薦 一律判不到，症狀是
// 「上傳完都說不在推文框」。
//
// ---- PTT 推文互動序列（反查 3rd_script/pttbbs，逐字比對 Big5 原始碼）----
// 進入點 bbs.c 的 `X`（'%' 同）；文章內按 X 走 more.c#pager_cmd_comment → RET_DOCOMMENT
// → bbs.c#read_post → comment()（2026-10 前叫 recommend()／RET_DORECOMMEND，流程與字串
// 不變，CONFIRMED @ 908bb063）。行號隨 upstream 漂，以函式名為準。畫面序列（底列＝b_lines）：
//
//   0  擋人橫幅   vmsg/vmsgf → " ◆ <訊息>" ＋右靠 " [按任意鍵繼續]"
//                 （include/vtuikit.h 的 VMSG_MSG_PREFIX / VMSG_MSG_FLOAT 巨集）
//                 vtuikit.c#vmsg 經 vkey_any() 等一個按鍵才消失。
//   1a 型別選單   "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只加→註解 [1]? "
//                 （bbs.c#comment；禁噓板不印 "2."（舊名 BRD_NOBOO，upstream
//                 BRD_NO_DOWNVOTE），"3." 仍是 3）。同函式 `type = vkey()` ⇒ **送單一 byte，絕不可帶 Enter**
//                 （Enter 會被下一個 getdata 吃掉 → 空內容 → 整則靜默取消）。
//   1b 作者本人   row b_lines-1 "作者本人, 使用 → 加註方式"（bbs.c#comment is_file_owner 分支）
//   1c 時間太近   row b_lines-1 "時間太近, 使用 → 加註方式"（bbs.c#comment，
//                 time4_diff(now, lastcomment) < 90，寫死 90 秒；舊名 lastrecommend）
//                 1a/1b/1c 是 if/else if/else **互斥**：1b/1c 沒有型別選單，
//                 這時送 "1" 會直接變成推文內容。第 2 段起 90 秒內一定走 1c。
//   2  警告橫幅   匿名板／特殊列表模式（bbs.c#comment），不需輸入。
//   2.5 小天使    "要使用小天使匿名推文嗎？ [Y/n]: "（bbs.c#comment，vans → 要 Enter，
//                 **空 Enter ＝ 匿名 YES**，所以要明確送 n）。
//   3  內容輸入   "推 <id>:" ＋ maxlength 格反白欄（bbs.c#comment getdata）。
//                 送 Big5 內容 ＋ Enter；空字串 ＝ 取消整則。
//   4  確認       "… 確定[y/N]:"（bbs.c#comment）。sizeof(ans)==2 ⇒ 只吃一個字元，
//                 送 y ＋ Enter。（原始碼的 :w / zz 分支打不進去，是死碼。）
//   5  寫檔後 return FULLUPDATE（caller bbs.c#read_post 也是）⇒ 回文章列表。
//      **但 term.ptt.cc 有私有 commit**（docs/pttbbs-screen-protocol.md §12），
//      落地也可能仍在文章 —— 兩者都可以直接再按 X 推同一篇（列表按 X 推的是
//      游標所在文章，recommend 不移動游標），所以狀態機對兩種落地都免疫。
//
// 詳見 docs/long-push.md 與 docs/pttbbs-screen-protocol.md §11.3。
//
// ---- 新留言系統（CONFIG_NEST，issue 578；PTT2 2026-11-28 上線、PTT1 預訂 2027-01-09）----
// 同一個 bbs.c#comment 的 CONFIG_NEST 分支（CONFIG_RATING 跟著開 ⇒ COMMENT_STR＝「留言」，
// 所有訊息裡的「推文」都換成「留言」）。新舊並存是常態 ⇒ 兩套字串都認：
//
//   1a' 型別選單  只有「傳統推文模式」(UF_LEGACY_RECOMMEND) ＋開放評分的看板才有，
//                 "您覺得這篇文章 1.值得推薦 2.給它噓聲 3.只留言 [1]? "（1/2 是留言後另外評分）；
//                 評過分之後不再問，line prompt 前面多一列「已評分過，使用留言方式」。
//                 其餘一律**沒有型別選單**，按 X 直接進下面的 3'。沒有「作者本人／時間太近」。
//   3' 內容輸入   vtuikit.c#vtextarea 的單行模式（vta_line）：line prompt 由上往下畫到底列之上
//                 （可選「已評分過…」、第一則才有的 3 列「◆若要回覆前面留言…」說明、最後一列
//                 "請輸入留言 (Tab/Ctrl-I 改為多行)"），底列是 "<id>:" ＋一格空白＋vgetstring 的
//                 反白欄（len＝寬度＋1 ⇒ 反白欄寬－1＝可打的欄數，跟舊的 getdata 同一個算法）。
//                 打超過一行或按 Tab ⇒ 轉進多行文字區（見 textArea），Enter 在那裡是換行不是送出。
//   4' 確認       vta_ask 畫在**底列的上一列**（蓋掉 line prompt）："確定要送出嗎？[y/N]: "，
//                 vgets 收 y＋Enter。底列還是 "<id>: 內容"。
//   多行文字區    提示 "請輸入留言 (Enter換行, ^Y刪行, ^X送出, ^C取消)"；^X 之後 vans 在底列問
//                 "確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄: "；有字時 ^C 先問
//                 "確定要放棄嗎？[y/N]: "。
//   評分選單      % 在開放評分的看板（bbs.c#vote_post_prompt）：
//                 "您覺得這篇文章 1.值得推薦(推) 2.不喜歡(噓) 0.取消評分 V.評分明細 [1]? "
//                 開頭跟型別選單一樣，**不是**推文流程（送 1 是評分，不會進輸入列）。

import { COMMENT_TIME_RE } from './string_util';

// vmsg 橫幅的前綴／後綴（include/vtuikit.h VMSG_MSG_PREFIX／VMSG_MSG_FLOAT）。
const VMSG_PREFIX = '◆';
const VMSG_FLOAT = '[按任意鍵繼續]';

// 「等冷卻就會過」的訊息。秒數一律由 parseCooldownSeconds 從訊息本文取，
// 這裡只決定「這是可以等的」還是「等了也沒用」。
//
// 後兩條（與下面的「您被設退文」）是 check_cooldown 的訊息，上游 92228430（2026-09-25）
// 已整段移除；PTT 實跑的是私有 commit，舊 server 仍可能送 ⇒ 保留做新舊相容，認得到
// 也只是多一種「可以等」的分類，不會誤判。
// 「推文」在新留言系統（CONFIG_RATING）一律是「留言」（config.h#COMMENT_STR），兩種都認。
const COOLDOWN_RE = [
  /本板禁止快速連續(?:推文|留言)/, // bbs.c#comment  板主可設 5-240 秒
  /本文已過長, ?禁止快速連續(?:推文|留言)/, // bbs.c#comment  >100KiB 文章固定 10 秒
  /冷靜一下吧/, // 舊 bbs.c#check_cooldown BRD_COOLDOWN
  /間隔太近囉/ // 舊 bbs.c#check_cooldown REJECT_FLOOD_POST
];

// 有秒數但**等完照樣擋**（舊 check_cooldown 的 posttimesof == 0xf 懲罰狀態，見上），
// 以及使用者定案要中止的「同一分鐘 >60 則」（bbs.c#comment）。
const FATAL_WITH_TIME_RE = [/您被設退文/, /系統禁止短時間內大量(?:推文|留言)/];

// 內容輸入列／確認列的共同前綴：型別符 ＋ 空白 ＋ id ＋（可選補空白）＋ ':'。
// id 規則同 comment_parse.js 的 COMMENT_RE（common/bbs/names.c#is_validuserid：
// 首字 isalpha、其餘 isalnum、長度 2..IDLEN(12)）。
const PUSH_PROMPT_RE = /^(推|噓|→) ([A-Za-z][0-9A-Za-z]{1,11}) *:/;

// 確認列（bbs.c#comment，注意 "確定" 前面那個空白是格式的一部分）。
const CONFIRM_TEXT = ' 確定[y/N]:';

// 禁推板上的板主（upstream db2e6d86，bbs.c#recommend）：按 X 不再是「抱歉, 禁止推薦」橫幅，
// 而是 vans("此板目前禁推，要以管理身份強制推文嗎？ [y/N]: ")。強制推文會寫進看板的 modlog
// ⇒ 一定要使用者自己決定，我們不答 y；Ctrl-C 收掉（vans 回 0 ⇒ FULLUPDATE 回原畫面）。
// 不認的話這一幀是 'other' ⇒ 按 X 那一步逾時，prompt 留在畫面上、錯誤訊息寫「沒有回應」。
// 之後 upstream 改成 "此板目前禁止" COMMENT_STR "，要以管理身份強制" COMMENT_STR "嗎？"（COMMENT_STR＝
// 推文／新留言系統的留言）⇒ 三種寫法都認。
const FORCE_COMMENT_RE = /^此板目前禁(?:推|止(?:推文|留言))，要以管理身份強制(?:推文|留言)嗎？/;
export const FORCE_COMMENT_MESSAGE = '此板目前禁推。要以板主身份強制推文，請在原生畫面按 X 自己回答。';

// 封存文章（upstream 77d7fac 起，bbs.c#archive_agree）：推文前先問 vans("文章已封存，推文要付 10 Ptt幣，確定嗎？
// [y/N]: ")。要花使用者的錢 ⇒ 同樣不替他答；錢不夠是 vmsg，走 fatal。
const ARCHIVE_FEE_RE = /^文章已封存，(\S+?)要付 (\d+) (\S+?)，確定嗎？\s*\[y\/N\]/;

// 送出後在等檔案鎖（post.c#comment_wait：move(b_lines, 0) 後 prints，每秒一次、最多 5 次）。
// 還沒有結果：最後可能寫進去，也可能是「◆ 錯誤: 檔案正被它人編輯中，無法寫入。」。只認開頭那句。
const COMMENT_WAIT_TEXT = '==> 檔案正被它人編輯中';

// 已完成的推文列（判 IP 記錄板用）。時間戳前若有一個獨立的 IPv4 token，
// 這塊看板就是 BRD_IPLOGRECMD（或使用者是 guest）——欄位知識同
// comment_merge.js#commentContentCells，那邊逐格掃 TermChar，這裡只看純文字。
const DONE_COMMENT_RE =
  /^(?:推|噓|→) [A-Za-z][0-9A-Za-z]{1,11} *:.*?(?:\s(\d{1,3}(?:\.\d{1,3}){3}))?\s\d{1,2}\/\d{2} \d{2}:\d{2}\s*$/;

// 掃畫面上已完成的推文列，判斷這塊看板記不記 IP。
// 回 true/false；一列都認不出來回 null（呼叫端保守當 true）。
export function detectIpLogged(rowTexts) {
  if (!rowTexts) return null;
  let seen = null;
  for (let i = 0; i < rowTexts.length; ++i) {
    const m = DONE_COMMENT_RE.exec(rowTexts[i] || '');
    if (!m) continue;
    if (m[1]) return true; // 看到一列有 IP 就確定了
    seen = false;
  }
  return seen;
}

// 掃畫面上已完成的推文列，判斷這塊看板是不是 BRD_ALIGNEDCMT（推文 id 對齊）。
// bbs.c#recommend：aligncmt 時 `SNPRINTF(buf, "%-*s", IDLEN, myid)` ⇒ id 一律補空白到
// 12 格，冒號固定在 text index 2+12。id 恰好 12 字的列兩種看板長得一樣，跳過。
// 回 true/false；一列都判不出來回 null。
const COMMENT_ID_RE = /^(?:推|噓|→) ([A-Za-z][0-9A-Za-z]{1,11})( *):/;
export function detectAlignedComments(rowTexts) {
  if (!rowTexts) return null;
  let seen = null;
  for (let i = 0; i < rowTexts.length; ++i) {
    const text = rowTexts[i] || '';
    if (!DONE_COMMENT_RE.test(text)) continue;
    const m = COMMENT_ID_RE.exec(text);
    if (!m || m[1].length >= 12) continue;
    if (m[1].length + m[2].length === 12) return true;
    seen = false;
  }
  return seen;
}

// ---------------------------------------------------------------------------
// 畫面分類
// ---------------------------------------------------------------------------

// " ◆ 訊息 …            [按任意鍵繼續]" → "訊息"；不是 vmsg 橫幅回 null。
export function parseVmsgText(rowText) {
  const raw = String(rowText == null ? '' : rowText);
  const at = raw.indexOf(VMSG_PREFIX);
  if (at < 0 || raw.slice(0, at).trim() !== '') return null;
  let msg = raw.slice(at + VMSG_PREFIX.length);
  const floatAt = msg.indexOf(VMSG_FLOAT);
  if (floatAt >= 0) msg = msg.slice(0, floatAt);
  return msg.trim();
}

// "請再等 N 秒"（bbs.c#comment 的 fastcomment_pause／過期文冷卻）與 "(限制 M 分 S 秒)"
// （舊版 bbs.c check_cooldown；upstream 已查無此字串，保留做相容）
// 兩種寫法 → 秒數；認不出來回 null。
export function parseCooldownSeconds(msg) {
  const s = String(msg == null ? '' : msg);
  let m = /請再等\s*(\d+)\s*秒/.exec(s);
  if (m) return parseInt(m[1], 10);
  m = /限制\s*(\d+)\s*分\s*(\d+)\s*秒/.exec(s);
  if (m) return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  return null;
}

// 內容檢查擋下（upstream 254a21b，mbbsd/contentcheck.c#content_alert）：推文在按 X 時
// （content_precheck）或確定[y/N] 之後（content_check）問站方的內容檢查服務，擋下來時
//   row 0     vs_hdr2(" 內容檢查 ", " 未送出")
//   row 2..   理由（服務給的，每列前面兩格空白、可多列）
//             「有問題的內容:」＋內容（可選）、etc/content/alert 的說明（可選）
//   b_lines   pressanykey()＝vmsg(NULL) 的「▄▄ 請按任意鍵繼續 ▄▄」（不是 ◆ 橫幅）
// 推文**沒有寫進去**，按鍵後 scr_restore 再 return FULLUPDATE。不認的話確認步驟會把它當成
// 「已離開推文流程」＝送出成功，接著按 X 被 pressanykey 吃掉。服務也可以不畫畫面
// （CONTENT_UI_NONE）直接回列表，那種從畫面上分不出來。
// 兩要素：標題列＋底列的 pressanykey；理由本文是私有服務給的，不認字樣。
const CONTENT_HDR_RE = /^\s*內容檢查\s+未送出\s*$/;
const PAUSE_TEXT = '請按任意鍵繼續';
export function parseContentDenied(rowTexts, rows) {
  const n = rows == null ? (rowTexts ? rowTexts.length : 0) : rows;
  if (!rowTexts || n < 3) return null;
  if (!CONTENT_HDR_RE.test(String(rowTexts[0] || ''))) return null;
  const last = String(rowTexts[n - 1] || '');
  if (last.indexOf(PAUSE_TEXT) < 0 || last.indexOf(VMSG_PREFIX) >= 0) return null;
  const reason = [];
  for (let y = 2; y < n - 1; ++y) {
    const t = String(rowTexts[y] || '').trim();
    if (!t) break;
    reason.push(t);
  }
  return reason.length ? '內容檢查未送出：' + reason.join(' ') : '內容檢查未送出';
}

// ---------------------------------------------------------------------------
// 新留言系統（CONFIG_NEST）的輸入畫面（bbs.c#comment → vtuikit.c#vtextarea）
// ---------------------------------------------------------------------------

// 單行模式的 line prompt 最後一列（bbs.c#comment 的 line_prompt：請輸入 COMMENT_STR＋說明）。
const MODERN_LINE_PROMPT_RE = /^請輸入(?:留言|推文) \(Tab\/Ctrl-I 改為多行\)\s*$/;
// 多行文字區的提示（bbs.c#comment 的 prompt）。畫在文字區上方，列號隨行數變。
const MODERN_AREA_PROMPT_RE = /^請輸入(?:留言|推文) \(Enter換行, \^Y刪行, \^X送出, \^C取消\)\s*$/;
// 同一個 vtextarea 的其他用途（bbs.c#report_post「請輸入檢舉理由」、psb.c#pvcm_cmd_edit「請編輯留言內容」、
// poll.c「請問您對這次投票有什麼寶貴的意見？(最多三行)」（沒有 ^C取消）、預設的「請輸入內容」）：說明的按鍵串
// 都一樣。只給 term_buf.promptKind 用（使用者正在打字 ⇒ 不替他送鍵）；classifyPushScreen 不認這些，
// 長推文在那裡不可以當成留言流程來收尾。
const TEXT_AREA_PROMPT_RE = /^請\S.* \(Enter換行, \^Y刪行, \^X送出(?:, \^C取消)?\)\s*$/;
// vta_ask（單行模式按 Enter 之後，畫在底列的上一列）。
const MODERN_CONFIRM_TEXT = '確定要送出嗎？[y/N]:';
// 多行文字區 ^X 之後的 vans（底列）。
const MODERN_AREA_CONFIRM_TEXT = '確定要送出嗎? (Y/S)送出 [N/E]繼續編輯 (Q/A)放棄:';
// 多行文字區有字時 ^C 的 vans（底列）。
const MODERN_GIVE_UP_TEXT = '確定要放棄嗎？[y/N]:';
// 底列：line_prefix "%.*s:"（id，對齊板補的空白已經去掉）＋ 一格空白 ＋ 反白欄。
// 小天使匿名時是小天使暱稱（不是合法 id）⇒ 冒號前收任何不含空白的字，帳號另外驗。
const MODERN_INPUT_RE = /^(\S{1,40}?): /;
const USER_ID_RE = /^[A-Za-z][0-9A-Za-z]{1,11}$/;
// 評分選單（bbs.c#vote_post_prompt）：跟型別選單同樣以「您覺得這篇文章 」開頭，靠「0.取消評分」分開。
const RATING_MENU_TEXT = '0.取消評分';
// 傳統推文模式的型別選單第 3 項（bbs.c#comment 的 CONFIG_RATING 分支）。
const COMMENT_ONLY_TEXT = '3.只留言';

// 新留言系統的單行輸入列 → { userId, typed }；認不出回 null。
// 兩要素：底列的上一列是 line prompt 的最後一列、底列是 "<名字>: "。
// userId：名字是合法帳號才給（小天使暱稱給 null）；typed：反白欄裡已經打的字（去掉尾端空白）。
export function parseModernCommentInput(rowTexts, rows) {
  const n = rows == null ? (rowTexts ? rowTexts.length : 0) : rows;
  if (!rowTexts || n < 2) return null;
  if (!MODERN_LINE_PROMPT_RE.test(String(rowTexts[n - 2] || ''))) return null;
  const last = String(rowTexts[n - 1] || '');
  const m = MODERN_INPUT_RE.exec(last);
  if (!m) return null;
  return {
    userId: USER_ID_RE.test(m[1]) ? m[1] : null,
    typed: last.slice(m[0].length).replace(/\s+$/, '')
  };
}

// 新留言系統的 line prompt 佔了底列之上幾列（含「請輸入留言」那一列）——列表推文列要蓋住它們。
// 往上收「已評分過，使用留言方式」與第一則才有的「◆若要回覆前面留言…」三列說明；
// 認不出的列就停（最少 1 列）。不是新留言系統的輸入列回 0。
const MODERN_HINT_ROW_RES = [
  /^已評分過，使用留言方式\s*$/,
  /^◆若要回覆前面(?:留言|推文)，/,
  /^ {2}如 >>5 或 >>5-8 /,
  /^ {2}此類標註在網頁上會變成連結。\s*$/
];
// 按 X 的這一幀說已經評過分（傳統推文模式的人在評過分的文章：PTT 不再問推噓，這一則只是留言）。
function hasRatedHint(rowTexts, n) {
  const from = n - 1 - modernPromptRowCount(rowTexts, n);
  for (let y = Math.max(0, from); y < n - 1; ++y) if (MODERN_HINT_ROW_RES[0].test(String(rowTexts[y] || ''))) return true;
  return false;
}

export function modernPromptRowCount(rowTexts, rows) {
  const n = rows == null ? (rowTexts ? rowTexts.length : 0) : rows;
  if (!parseModernCommentInput(rowTexts, n)) return 0;
  let count = 1;
  for (let y = n - 3; y >= 0; --y) {
    const t = String(rowTexts[y] || '');
    if (!MODERN_HINT_ROW_RES.some((re) => re.test(t))) break;
    ++count;
  }
  return count;
}

function hasModernAreaPrompt(rowTexts, n) {
  for (let y = 0; y < n - 1; ++y) if (isModernAreaPromptRow(rowTexts[y])) return true;
  return false;
}

function isModernAreaPromptRow(rowText) {
  return MODERN_AREA_PROMPT_RE.test(String(rowText || ''));
}

export function isTextAreaPromptRow(rowText) {
  return TEXT_AREA_PROMPT_RE.test(String(rowText || ''));
}

// server 這一幀在等我們做什麼？rowTexts ＝ 原生 24 列的純文字（facts.rowTexts）。
// 回 { kind, ... }：
//   'typeMenu'    型別選單（booAllowed ＝ 這塊板讓不讓噓；commentOnly ＝ 新留言系統的傳統推文模式，
//                 第 3 項是「只留言」）
//   'inputPrompt' 內容輸入列（userId ＝ 從 prompt 讀到的自己的帳號；modern ＝ 新留言系統的單行
//                 輸入列，type 是 null；alreadyRated ＝ 上面寫著「已評分過，使用留言方式」）
//   'confirm'     確定[y/N]／新留言系統的「確定要送出嗎？[y/N]」（modern）
//   'angel'       小天使匿名詢問
//   'forceComment' 禁推板問板主要不要強制推文、封存文章問要不要付費（message；不能替使用者答，Ctrl-C 收掉）
//   'cooldown'    可以等的冷卻（waitSec / message）
//   'fatal'       等了也沒用的擋人訊息（message）
//   'busy'        確定之後 PTT 在等檔案鎖（還沒有結果；不可以送鍵，繼續等）
//   'ratingMenu'  % 的評分選單（不是推文流程；Ctrl-C 收掉）
//   'textArea'    新留言系統的多行文字區（Ctrl-C 離開）
//   'areaConfirm' 多行文字區 ^X 之後的「確定要送出嗎? (Y/S)…」
//   'giveUp'      多行文字區有字時 ^C 的「確定要放棄嗎？[y/N]」
//   'other'       都不是（呼叫端自行判斷是不是已經回到文章／列表）
// 新留言系統的確認列與輸入列要看底列的上一列 ⇒ 呼叫端要給整個畫面（至少最後兩列）。
export function classifyPushScreen(rowTexts, rows) {
  const n = rows == null ? (rowTexts ? rowTexts.length : 0) : rows;
  const last = String((rowTexts && rowTexts[n - 1]) || '');
  const above = String((rowTexts && n >= 2 && rowTexts[n - 2]) || '');

  const denied = parseContentDenied(rowTexts, n);
  if (denied !== null) return { kind: 'fatal', message: denied };

  const vmsg = parseVmsgText(last);
  if (vmsg !== null) {
    const fatalTimed = FATAL_WITH_TIME_RE.some((re) => re.test(vmsg));
    const waitSec = fatalTimed ? null : parseCooldownSeconds(vmsg);
    if (!fatalTimed && COOLDOWN_RE.some((re) => re.test(vmsg)))
      return {
        kind: 'cooldown',
        waitSec: waitSec == null ? 10 : waitSec,
        message: vmsg
      };
    // 未知的 ◆ 訊息一律當致命：亂猜著繼續送鍵比停下來危險得多。
    return { kind: 'fatal', message: vmsg };
  }

  if (last.indexOf('您覺得這篇文章 ') === 0) {
    if (last.indexOf(RATING_MENU_TEXT) >= 0) return { kind: 'ratingMenu' };
    const menu = { kind: 'typeMenu', booAllowed: last.indexOf('2.') >= 0 };
    if (last.indexOf(COMMENT_ONLY_TEXT) >= 0) menu.commentOnly = true;
    return menu;
  }

  if (/要使用小天使匿名(?:推文|留言)嗎？/.test(last)) return { kind: 'angel' };

  if (FORCE_COMMENT_RE.test(last) && last.indexOf('[y/N]') > 0)
    return { kind: 'forceComment', message: FORCE_COMMENT_MESSAGE };

  const fee = ARCHIVE_FEE_RE.exec(last);
  if (fee)
    return {
      kind: 'forceComment',
      message: '這篇已經封存，' + fee[1] + '要付 ' + fee[2] + ' ' + fee[3] + '。要付的話，請在原生畫面按 X 自己回答。'
    };

  // 要在確認列之前：那一列的尾巴可能還留著沒蓋掉的「確定[y/N]:」。
  if (last.indexOf(COMMENT_WAIT_TEXT) === 0) return { kind: 'busy' };

  if (last.indexOf(CONFIRM_TEXT) >= 0) return { kind: 'confirm' };

  // 新留言系統（vtuikit.c#vtextarea）。vans 的兩種都在底列；vta_ask 在底列的上一列。
  if (last.indexOf(MODERN_AREA_CONFIRM_TEXT) === 0) return { kind: 'areaConfirm' };
  if (last.indexOf(MODERN_GIVE_UP_TEXT) === 0) return { kind: 'giveUp' };
  if (above.indexOf(MODERN_CONFIRM_TEXT) === 0 && MODERN_INPUT_RE.test(last))
    return { kind: 'confirm', modern: true };
  const modern = parseModernCommentInput(rowTexts, n);
  if (modern) {
    const r = { kind: 'inputPrompt', type: null, modern: true, userId: modern.userId, typed: modern.typed };
    if (hasRatedHint(rowTexts, n)) r.alreadyRated = true;
    return r;
  }
  if (rowTexts && hasModernAreaPrompt(rowTexts, n)) return { kind: 'textArea' };

  // 內容輸入列：型別符 + id + ':' 且**沒有行尾時間戳**（有時間戳的是已完成的推文
  // 列，不是可以打字的地方——舊的 parsePushInitText（已移除）當年漏了這條，把第一則 → 推文
  // 誤認成輸入列）。
  const m = PUSH_PROMPT_RE.exec(last);
  if (m && !COMMENT_TIME_RE.test(last))
    return { kind: 'inputPrompt', type: m[1], userId: m[2] };

  return { kind: 'other' };
}
