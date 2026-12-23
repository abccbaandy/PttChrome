// 狀態提示（term_view.flashListHint／setListLoading）的分級與外觀。
//
// 兩級：
//   - 一般（預設，level 省略）：「讀取中」「已切至原生操作」「推文已送出」這類說明
//     當下發生什麼事的提示。受 pref `showStatusHints` 控制，熟手可以整組關掉。
//   - HINT_ERROR：操作失敗／逾時被迫切原生／畫面偏離被迫退回原生。**永遠顯示**，
//     而且用紅底跟一般提示區分 —— 這類情況使用者必須知道，關掉提示也不能吞。
//
// 判準：「事情沒照使用者要的發生」＝錯誤；「照著發生了、只是告訴你一聲」＝一般。
// 「指令處理中，請稍候…」這類吞鍵提示屬一般：鍵被擋是設計，不是失敗。

import { DISMISS_ANY_KEY, resolveDismiss } from './screen_dismiss';
import { aboveStackCss } from './bottom_stack';

export const HINT_ERROR = 'error';

export function isErrorHint(level) {
  return level === HINT_ERROR;
}

// 這則提示要不要顯示。showStatusHints 只有明確 false 才關（未設定＝預設開）。
// underDialog：設定頁這類蓋滿畫面的對話框開著（term_view.setHintDialogCover）⇒ 使用者正在
// 看對話框，背景的一般提示壓在上面只是擋字，先不顯示；錯誤照常（使用者必須知道）。
export function shouldShowHint(level, showStatusHints, underDialog) {
  if (isErrorHint(level)) return true;
  return showStatusHints !== false && !underDialog;
}

// 底部浮動提示的 CSS bottom 值。平常讓開終端機的底部 inset（手機的底部工具列＋safe-area
// ＋軟鍵盤，App._onVisualViewport 寫 --term-bottom-inset），工具列的 z-index 比提示高，
// 不讓開就整個被蓋住；推文列畫著時也讓開它（bottom_stack.aboveStackCss，桌機推文列離視窗底比 48px 高）。對話框蓋滿畫面時工具列被藏在它後面，再讓位就是停在畫面中間
// 壓住對話框的字 ⇒ 貼到畫面最底（只讓 safe-area）。
export function hintBottomCss(px, underDialog) {
  return underDialog
    ? 'calc(var(--safe-bottom, 0px) + 16px)'
    : aboveStackCss(px);
}

// PTT 正在問問題（本幀 buf.isPromptPending：輸入欄、推文型別選單）時，提問就畫在畫面最底下
// 幾列 —— 剛好是底部提示的位置（例：手機上按「發文」，「已切至原生操作」整條蓋在「種類：1.問題
// 2.建議…」上面）。這時提示改到畫面上方（手機讓開 App Bar）。對話框蓋滿畫面時照舊貼底。
export const HINT_TOP_CSS = 'calc(var(--safe-top, 0px) + 60px)';
export function hintPlacement(promptPending, underDialog) {
  return promptPending && !underDialog ? 'top' : 'bottom';
}

// 「PTT 正在等使用者回應」：除了輸入欄／選單（buf.isPromptPending），還有停在「請按任意鍵
// 繼續」或 vmsg 橫幅（screen_dismiss.resolveDismiss 的 DISMISS_ANY_KEY）—— 那一列也在最底下，
// 手機上還會浮出「繼續」面板（文章資訊 Q 是「複製網址／複製 AID／分享／繼續」四顆），
// 提示貼底就整條躲在面板後面、只露出半行。判準跟面板與點空白處關框同一套，不另寫字串。
// 舊版一對一水球名單（promptKind 'ofoReply'）、站外信的確認（'anyKeyAgrees'）提問在畫面**最上面** ⇒ 照舊貼底。
export function bottomPromptShown(buf) {
  if (!buf) return false;
  const kind = typeof buf.promptKind === 'function' ? buf.promptKind() : null;
  if (kind === 'ofoReply' || kind === 'anyKeyAgrees') return false;
  if (typeof buf.isPromptPending === 'function' && buf.isPromptPending()) return true;
  if (typeof buf.getRowText !== 'function') return false;
  const d = resolveDismiss({
    cursorOnInputField: false,
    lastRowText: buf.getRowText(buf.rows - 1, 0, buf.cols)
  });
  return !!d && d.kind === DISMISS_ANY_KEY;
}

// 底色／字色。錯誤用明顯的紅底白字；一般維持原本的深灰底。
export function hintColors(level) {
  return isErrorHint(level)
    ? { background: 'rgba(176,24,24,.94)', color: '#fff' }
    : { background: 'rgba(20,20,20,.88)', color: '#eee' };
}
