// 「這一幀有沒有一個滑鼠關得掉的框」—— 純函式，零 DOM、零狀態。
//
// PTT 停在「等一個按鍵」的畫面時（進版畫面收尾、vmsg 橫幅、vgetstring 輸入欄），
// 滑鼠原本沒有任何出口：resolveMouseRegion 對 pageState 5 走 default → NONE，
// 對 inputPrompt 更是整幀早退。使用者只能去鍵盤敲一下。這個模組決定「點空白處
// 要送哪個 byte」。
//
// ---- pttbbs 事實（逐條讀 3rd_script/pttbbs 原始碼，非畫面反推）----
//
// A. pressanykey：include/proto.h `#define pressanykey() vmsg(NULL)`
//    → mbbsd/vtuikit.c#vshowmsg(NULL) 在**最後一列**（move(b_lines,0)）畫
//    VMSG_PAUSE_PAD("▄") 填滿 ＋ 正中央 VMSG_PAUSE(" 請按任意鍵繼續 ")，
//    配色 VCLR_PAUSE = ANSI_COLOR(1;37;44)（include/vtuikit.h#VCLR_PAUSE）。
//
// B. vmsg 橫幅：同一支 vshowmsg 帶訊息時印 VMSG_MSG_PREFIX(" ◆ ") ＋訊息＋
//    右靠 VMSG_MSG_FLOAT(" [按任意鍵繼續]")（vtuikit.h#VMSG_MSG_FLOAT）。判讀共用
//    push_screen.parseVmsgText，**不要在這裡另寫一份 regex**。
//
// A/B 的等待都是 vtuikit.c#vmsg → io.c#vkey_any 的
// `do { ch = vkey(); } while (ch == 0 || ch == I_TIMEOUT || ch == I_OTHERDATA);`
// ⇒ **任何真的按鍵**都收得掉。但 `\f`(Ctrl-L) 不算：mbbsd/io.c#system_key_hook
// （經 io.c#vkey_dispatch_hooks）對 Ctrl('L') 回 KEY_INCOMPLETE，不會成為一個按鍵
// ⇒ 用它關框會整串位移一格（docs/pttbbs-screen-protocol.md §6 有實錯記錄）。
// 所以一律用**空白鍵**。
//
// C. vgetstring 輸入欄：vtuikit.c#vgetstring_sz `case Ctrl('C'): rt.icurr=rt.iend=0;
//    buf[0]=0; abort=1;` ⇒ getdata 回 0、答案是空字串。指紋沿用
//    term_buf.isCursorOnInputField()（游標所在格白底黑字、且該列不是從 col 0
//    就反白），source 校準見該函式的註解。
//    **空答案不一定是取消**：呼叫端拿空字串走預設值。`[y/N]`、`[Q]` 的預設是不做，
//    但 edit.c#write_file 的「確定要儲存檔案嗎？」空答案落到 switch 之外＝[S] 存檔／發文／
//    發信，`[Y/n]` 是 Y、暫存檔的 `(0-9)[0]` 是讀進 0 號。所以只有提示看得出空答案＝不做
//    才送 ^C（emptyAnswerCommits），其餘不關（認不出 ⇒ 原生，使用者自己按鍵）。
//
// D. 底列指令列（psb.c#cmd_footer_select，screen_captions.footerSelectCaption）：Ctrl-Z「快速切換」、新留言
//    系統的 Q「文章資訊」。vkey() 一次，沒綁的鍵＝取消並丟掉。兩邊都沒綁空白 ⇒ 一樣送空白關掉。
//    **不可以送 q**：「文章資訊」不分大小寫比對，q＝Q＝切換成價格列表。
//
// ---- 為什麼不可以「點空白就送一個安全鍵」----
// **沒有安全鍵**。`Ctrl-C` 在文章列表是 ClearTagList()（mbbsd/read.c#read_cmds → read_cmd_clear_tag，
// 清掉標記清單）；空白鍵在文章裡是翻頁。所以一定要先確定框存在，
// resolveDismiss 回 null 就是「什麼都不做」。
//
// ---- 為什麼不用 pageState === 5 當判準 ----
// pageState 5 有第二條完全不同的來源（term_buf.setPageState 的
// `isUnicolor(lastRow,28,53) && cur_y==lastRow && cur_x==cols-1` 啟發式），
// 那條畫面不保證在等按鍵；反過來 vmsg 橫幅根本不會讓 setPageState 轉 5。
//
// 消費端：pttchrome.App.mouse_click（送鍵）、mouse_regions.resolveMouseRegion
// （只換指標）。unit 守護 tests/unit/screen_dismiss.test.js。

import { parseVmsgText } from './push_screen';
import { footerSelectCaption } from './screen_captions';

// vgetstring 的 Ctrl-C：清空 buf 並 abort（vtuikit.c#vgetstring_sz）⇒ getdata 回 0
// ⇒ 呼叫端當取消，不寫入任何東西。
export const KEY_ABORT = '\x03';
// vmsg 的 `do { i = vkey(); } while (i == 0);` 要一個真的按鍵才消得掉；
// Ctrl-L 會被 io.c#system_key_hook 吃掉，所以用空白。
export const KEY_DISMISS = ' ';

export const DISMISS_ANY_KEY = 'anyKey';
export const DISMISS_INPUT = 'inputField';
export const DISMISS_FOOTER_SELECT = 'footerSelect';

// include/vtuikit.h#VMSG_PAUSE。padding 是 VMSG_PAUSE_PAD("▄")，這裡只比對
// 訊息本體（用 indexOf，不管左右填了幾格、也不管 `▄` 在 b2u 之後長什麼樣）。
const PAUSE_TEXT = '請按任意鍵繼續';
// fork 沿用：term_buf.setPageState 從 PttChrome 時代就同時認這一句（Maple 系
// BBS 的寫法，**不在 pttbbs 原始碼裡**）。它字面就指名空白鍵，收尾鍵與 A 相同。
const PAUSE_TEXT_ALT = '請按 空白鍵 繼續';

// edit.c#write_file：getdata(2, 0, "確定要儲存檔案嗎？ ", …)，[S] 寫在第 1 列不在提示裡。
const SAVE_FILE_PROMPT_RE = /確定要儲存檔案嗎/;
// 提示裡最後一個 [..]：getdata 慣例把預設答案寫在這裡（`[y/N]`、`[Q]`、`[S]`、`[0]`）。
const DEFAULT_BRACKET_RE = /\[([^\[\]]{1,16})\][^\[\]]*$/;

// 提示尾巴的 [..] 是切換鍵、不是預設答案：read.c#ask_score_predicate（新留言系統的 Z 搜尋），空答案＝取消。
const SCORE_SEARCH_KEYS_RE = /\[C留言數 V推噓數\]:?\s*$/;

// 圓括號的 y/n 選擇題：`(Y/n)`、`(y/N)`、`(Y/N/Q)`。只收 y/n[/q]，`(N:目錄)`、`(0-9)` 這類說明不算。
// 方括號 `[..]` 沒命中時才看它（`(Y/N)？[N]` 以 `[N]` 為準）。
const YES_NO_PAREN_RE = /\(\s*([yY])\s*\/\s*([nN])(?:\s*\/\s*[qQ])?\s*\)/g;

// y/n 選擇題的預設答案：大寫那個；兩個同大小寫 ⇒ ''（提示看不出預設）。
// prompt_choices 的 yesNo 面板也用它決定哪個鈕是預設，兩邊同一個判準。
export function yesNoDefault(y, n) {
  const yUp = y === 'Y';
  const nUp = n === 'N';
  if (yUp === nUp) return '';
  return yUp ? 'y' : 'n';
}

// 輸入欄的提示看得出「空答案（^C）會照預設值做事」嗎？做事＝不可以拿 ^C 關。
//   [a/B] 形式 ⇒ 預設是大寫那個；[X] 形式 ⇒ 預設就是 X；預設是 N／Q（不做）才算安全。
//   (Y/n) 形式（沒有 [..]）⇒ 大寫 N 才安全；看不出預設 ⇒ 認不出，當作會做事（不送 ^C）。
//     例：bbs.c#good_post `vans("收入看板文摘?(Y/n)")` 只在 == 'n' 才取消，^C＝空答案＝照做。
//   都沒有的自由輸入（搜尋字串、看板名）⇒ 空答案＝放棄，安全。
export function emptyAnswerCommits(promptText) {
  const p = String(promptText == null ? '' : promptText);
  if (SAVE_FILE_PROMPT_RE.test(p)) return true;
  if (SCORE_SEARCH_KEYS_RE.test(p)) return false;
  const m = DEFAULT_BRACKET_RE.exec(p);
  if (!m) {
    let yn = null;
    for (const g of p.matchAll(YES_NO_PAREN_RE)) yn = g;
    return yn ? yesNoDefault(yn[1], yn[2]) !== 'n' : false;
  }
  const inner = m[1].trim();
  let def;
  if (inner.indexOf('/') >= 0) {
    const caps = inner.split('/').map(s => s.trim()).filter(s => /^[A-Z]$/.test(s));
    if (caps.length === 0) return false; // [y/n]：沒有預設
    def = caps[0];
  } else {
    def = inner;
  }
  return !/^[NnQq]$/.test(def);
}

// 「任何鍵都等於同意」的提問：畫面印著 (Y/N)，實際只 vkey() 一次、不是輸入欄，N 以外的鍵（含 ←、空白）
// 一律照做。逐一查過全部的 vkey()／vmsg()（清單見 docs/pttbbs-screen-protocol.md「任何鍵＝同意」），
// 現行 pttbbs 會做出收不回來的事的只有一處：
//   mail.c#mail_ui_send_internet（站外信寫完）：clear() 後
//     prints("信件即將寄給 %s\n標題為：%s\n確定要寄出嗎? (Y/N) [Y]") → vkey()，N／n 以外都寄出。
// 認三個要素：第 0 列開頭、提問獨佔一列而且後面還沒有答案（回答後會補印「Y」）、它下面直到底列都是空的。
// 不看游標：水球蓋住底列時游標會停在那裡，PTT 等的仍是這一題。底列是狀態列／編輯器 ⇒ 那是內文，不算。
//   getRowText(y)、rows；footerFree＝底列是空的或水球（呼叫端給）。
const MAIL_OUT_HEAD_RE = /^信件即將寄給 \S/;
const MAIL_OUT_ASK_RE = /^確定要寄出嗎\? \(Y\/N\) \[Y\]\s*$/;
export function isAnyKeyAgreesScreen(getRowText, rows, footerFree) {
  if (!MAIL_OUT_HEAD_RE.test(getRowText(0)) || !footerFree) return false;
  let ask = -1;
  for (let y = 1; y < rows - 1; ++y) {
    const t = getRowText(y);
    if (ask < 0) {
      if (MAIL_OUT_ASK_RE.test(t)) ask = y;
    } else if (t.trim()) return false;
  }
  return ask > 0;
}

// 這一幀「有沒有一個滑鼠關得掉的框」。
//   lastRowText         buf.getRowText(rows - 1, 0, cols)
//   cursorOnInputField  buf.isCursorOnInputField()
//   inputPromptText     buf.inputPromptText()（輸入欄左邊的提示字）
// 回 null ＝沒有框（**預設就是什麼都不做**）。
//
// 判斷順序刻意讓**輸入欄優先**：vans/getdata 的提示（` 確定[y/N]:`、
// `要使用小天使匿名推文嗎？ [Y/n]:`）畫在同一列，光看文字分不出來，
// 但游標在不在反白欄裡是確定的。空答案會做事的輸入欄回 null（見 C）。
export function resolveDismiss(input) {
  const o = input || {};
  if (o.cursorOnInputField)
    return emptyAnswerCommits(o.inputPromptText) ? null : { kind: DISMISS_INPUT, bytes: KEY_ABORT };
  const last = String(o.lastRowText == null ? '' : o.lastRowText);
  if (last.indexOf(PAUSE_TEXT) >= 0 || last.indexOf(PAUSE_TEXT_ALT) >= 0)
    return { kind: DISMISS_ANY_KEY, bytes: KEY_DISMISS };
  if (parseVmsgText(last) !== null)
    return { kind: DISMISS_ANY_KEY, bytes: KEY_DISMISS };
  if (footerSelectCaption(last))
    return { kind: DISMISS_FOOTER_SELECT, bytes: KEY_DISMISS };
  return null;
}

// 這一「點」算不算點在空白處。**與 resolveDismiss 分開**：前者只看畫面、
// 後者還要看滑鼠落在哪一格 —— 分開才兩邊都測得動，也才不會有人把 clickRow
// 塞進畫面判斷裡搞出兩個真相源。
//
// 游標所在那一列**排除**（使用者 2026-09 定案）：輸入欄開著時那一列是使用者
// 正在打的字，點它就取消太意外；pressanykey 的 `▄` 橫幅也在那一列
// （vshowmsg 一律 move(b_lines,0)，游標就停在那裡），留給它「不是空白」比較一致。
export function dismissClickAllowed(input) {
  const o = input || {};
  return o.clickRow !== o.cursorRow;
}
