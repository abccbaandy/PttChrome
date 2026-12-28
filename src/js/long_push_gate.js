// 「這個推文鍵要不要改開長推文輸入框？」——攔截端與右鍵選單共用的述詞。
//
// 抽成模組而不是寫在呼叫端：三條使用者入口分屬兩層（term_view 是舊式 prototype
// 物件、pttchrome 是 App、ContextMenu 是 React），純函式吃 App-ish 值三邊都能直接
// 呼叫，unit 也不必造實例。同一慣例見 serialized_op_gate.js / function_key_plan.js
// / mouse_gates.js。
//
// **只讀 e.key / ctrlKey / altKey / metaKey**，不讀 e.code / e.target / e.isTrusted
// ——term_view.sendKeyAsUser 合成的 KeyboardEvent 沒有那些欄位（見該函式的硬規則
// 2），在這裡讀就會讓合成事件靜默走上不同分支。
//
// **文章列表刻意不攔**（pageState 2）。不只是範圍取捨：LongPushSession.start() 的
// 游標錨點要從**文章標頭**（作者／標題兩行）取，在列表啟動時那兩行不在畫面上 ⇒
// 只剩落地幀的弱錨點，等於拆掉唯一擋住「推到別篇」的機制（docs/long-push.md
// 「游標錨定」）。列表按 X 一律維持 PTT 原生行為。

import { parsePagerFooterContext, parseStatusRow } from './string_util';
import { isLiveStatusRow } from './live_mode';
import { PAGE_STATE, screenOf } from './screen_model';

// CONFIRMED（pttbbs mbbsd/more.c:90-93）：pager 的 key handler 只有這兩個 case 回
// RET_DORECOMMEND ⇒ 只有它們是「推文鍵」。**小寫 x 不是**（pager 完全沒綁，列表
// 是 NULL，站內信才是轉寄）。底列的 (X%)推文 會被 footer_keys.tokenizeKeyGroup 拆
// 成兩顆按鈕（keyBytes 各為 'X' / '%'），所以功能鍵那條也要吃同一個集合。
export function isPushKey(key) {
  return key === 'X' || key === '%';
}

// 「現在這個畫面按 X 推得了文嗎」——右鍵選單項目要不要出現、攔截的第一段，
// 兩處共用**同一個**呼叫（push_screen 的分歧前車之鑑，見 docs/image-upload.md）。
//
// 站內信（currstat == RMAIL）的 pager 把 X 當別的快捷鍵，送過去等於亂按。
// parsePagerFooterContext 只能單向推論，所以用「不是 mail」而非「是 reading」——
// footer 會因為寬度不夠整段消失（string_util.js 的說明）。
// 看板精華區開的文章（pagerFromEssence，TermBuf.pagerContext）footer 有「推文」，
// 但 X 只會退回精華區選單 ⇒ 同樣不給。
// 官方推文實況（底列是實況狀態列，pageState 也是 3）：X 是實況自己的「留言」，推完留在實況裡；
// 長推文假設推完回列表再重開、取 AID 要按 Q（實況裡 Q 是「離開」）⇒ 不給。
export function longPushAvailable(opts) {
  const o = opts || {};
  return !!(o.prefs || {}).enableLongPush && isPagerStatusOfBoardPost(o);
}

// 上面那段的畫面條件：正在讀看板上的文章（不是信、精華區、推文實況）。修改留言（comment_edit.js）共用。
export function isPagerStatusOfBoardPost(o) {
  return (
    o.pageState === PAGE_STATE.READING &&
    !o.pagerFromEssence &&
    parsePagerFooterContext(o.lastRowText) !== 'mail' &&
    !isLiveStatusRow(o.lastRowText)
  );
}

// 「pageState 3 是**這一幀**的事實，還是上一幀留下來的？」
//
// term_buf.setPageState 沒有 reset 分支：prompt 幀（s 切板／/ 搜尋／# 打 AID，底列
// 被 prompt 蓋掉且非空）三條判斷全不命中 ⇒ 沿用上一幀的 3。少了這道，使用者按 s
// 打看板名 XBOX 的第一個字就會被吞去開長推文輸入框。
// 用的正是 setPageState 判 READING 的同一個函式，不是第二套判準。
export function atPagerStatusRow(lastRowText) {
  return !!parseStatusRow(lastRowText || '');
}

// 文章的狀態列是不是新留言系統的（bbs.c#read_post_cmds：CONFIG_RATING 時 '%' 標「評分」、X 標「留言」）。
// 80 欄放不下時 cmd bar 會丟掉優先度低的「(%)評分」，只剩「(X)留言」⇒ 兩種都認；只看「評分」的話，
// 開放評分的看板按 % 會打開長推文，使用者沒有辦法評分。
export function isRatingFooter(lastRowText) {
  return /評分|\(X\)留言/.test(String(lastRowText || ''));
}

// key：鍵盤傳 e.key，功能鍵按鈕傳 keyBytes，IME 傳上字的文字——三條入口同一個判準。
//
// **shiftKey 刻意不看**：X 與 % 本來就要按 Shift，把它列入排除條件等於整個功能失效。
export function shouldInterceptPushKey(opts) {
  const o = opts || {};
  if (!isPushKey(o.key)) return false;
  if (o.ctrlKey || o.altKey || o.metaKey) return false;
  // 新留言系統（CONFIG_RATING）的 % 是**評分**，不是推文（bbs.c#read_post_cmds 的 '%' 標「評分」，
  // 開放評分的看板走 vote_post_prompt，沒開放的就是留言）⇒ 不攔 %，照原生送出。
  if (o.key === '%' && isRatingFooter(o.lastRowText)) return false;
  const prefs = o.prefs || {};
  // 新開關從屬於 enableLongPush：longPushAvailable 第一項就是總開關，關掉總開關時
  // 攔截必定失效，不靠兩處各記一次。
  if (!prefs.pushKeyOpensLongPush) return false;
  if (!longPushAvailable({
    prefs, pageState: o.pageState, lastRowText: o.lastRowText, pagerFromEssence: o.pagerFromEssence
  }))
    return false;
  // pmore 自己的 prompt（`/` 搜尋、`:`／`;`／數字跳行跳頁，pmore.c#pmore_do_goto 等）畫在
  // b_lines-1，**狀態列留在底列** ⇒ 上一條照樣成立，使用者在 prompt 裡打的 X 會被吞去開
  // 長推文。游標在反白輸入欄＝正在打字，一律不攔。
  if (o.cursorOnInputField) return false;
  return atPagerStatusRow(o.lastRowText);
}

// 長推文開不起來時的提示（語系鍵）。block＝LongPushSession.preflightBlock 的結果；resume＝錯誤框的
// 「改成只送剩下的」：送了幾則才失敗的人一定停在文章列表（推完 PTT 就退出文章）⇒ 告訴他怎麼接著送。
// 'busy' 的實際原因（在等誰、PTT 在等輸入）由 article_search.submitBlockedHint 換成更準的字。
export function longPushBlockedKey(block, resume) {
  if (block === 'disconnected') return 'longPushError_disconnected';
  if (block === 'live') return 'longPushError_live';
  if (block !== 'notArticle') return 'longPushError_busy';
  return resume ? 'longPushError_resumeNotArticle' : 'longPushError_notArticle';
}

// App-ish 物件 → 上面幾個純函式要的畫面事實（形狀比照 serializedOpHint(core)）。
// 讀 buf 不讀 DOM（DOM 慢一幀，docs/enhanced-addon.md 踩坑 A）。
// buf 還沒建起來／假 ctx 沒有 getRowText 時回 null ＝ 不攔截（攔不到的退化結果就是
// 今天的原生行為，永遠不會壞事）。
export function pushGateFacts(core) {
  const buf = core && core.buf;
  if (!buf || typeof buf.getRowText !== 'function') return null;
  // 這一幀的畫面物件（screen_model.js）：與返回手勢的守門（nav_key_gate）讀同一份事實。
  const screen = screenOf(buf);
  return {
    pageState: screen.pageState,
    lastRowText: screen.lastRowText,
    cursorOnInputField: screen.cursorOnInputField,
    pagerFromEssence: !!buf.pagerFromEssence
  };
}
