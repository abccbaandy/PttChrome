// 手機：切出 App（或切到別的分頁）再回來，軟鍵盤不可以自己跳出來。
//
// `#t` 平常一直有焦點，靠 inputmode="none" 不叫鍵盤（docs/mobile.md）。但**系統**不看 inputmode：
// 使用者往前進到 adjustResize 的視窗時，只要有焦點的 View 是文字輸入，Android 就自己把鍵盤叫出來
// （ImeVisibilityStateComputer 的 STATE_UNSPECIFIED＋forward navigation；WebView 的
// onCheckIsTextEditor 只看輸入框的類型）。所以離開時鍵盤若沒開著，就先讓輸入框失去焦點，
// 回來、視窗拿到焦點之後再放回 `#t`。
//
// - **離開要掛在 window blur**：WebView 要到下一幀才把「沒有輸入框了」告訴系統，等 visibilitychange
//   時已經沒有下一幀。visibilitychange 只是沒有 blur 可用時的備援。
// - **放回要等視窗真的有焦點**（document.hasFocus）：畫面先變成可見、視窗後拿到焦點，中間就放回去
//   等於沒做。
// - 收起來之後、回來之前，背景裡的事（斷線、重連、提示關閉）不可以又把焦點放回去：
//   App.setInputAreaFocus 看 App._focusParked。
// - 離開時鍵盤正開著（使用者打字到一半）⇒ 什麼都不動，回來由系統還原。途中鍵盤一定會先消失，
//   不可以當成使用者收掉了（App._keyboardAway）；回來 SETTLE_MS 之後才照實際狀況結算。

export const SETTLE_MS = 1000;

const NOT_TEXT = /^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/i;

export function isTextEntry(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && !NOT_TEXT.test(el.type || 'text');
}

export function installKeyboardOnReturn(app, win, doc) {
  const w = win || window;
  const d = doc || document;
  // null ＝在前景；'open' ＝離開時鍵盤開著；'parked' ＝離開時把焦點收起來了
  let away = null;
  let timer = null;

  const leave = function() {
    if (!app.mobile || away === 'open') return;
    const el = d.activeElement;
    // 組字中（接實體鍵盤）不動它：失去焦點會把還沒選好的字送出去。
    if (!isTextEntry(el) || (app.view && app.view.isComposition)) return;
    if (timer) clearTimeout(timer);
    timer = null;
    const mine = el === app.inputArea;
    if (app._keyboardInset > 0 && (!mine || app.softKeyboard)) {
      away = 'open';
      app._keyboardAway = true;
      return;
    }
    // 鍵盤早就收起來、狀態卻沒跟上：留著 inputmode="text" 的話，回來一拿到焦點就叫出鍵盤。
    if (app.softKeyboard) app.dropSoftKeyboard();
    el.blur();
    away = 'parked';
    app._focusParked = true;
  };

  const back = function() {
    if (!away || d.hidden || !d.hasFocus()) return;
    const was = away;
    away = null;
    app._focusParked = false;
    if (was === 'open') {
      timer = setTimeout(function() {
        timer = null;
        app.settleKeyboard();
      }, SETTLE_MS);
      return;
    }
    // 使用者正選著畫面上的字：聚焦會把選取清掉，等他下一次點畫面再說。
    if (isTextEntry(d.activeElement) || !w.getSelection().isCollapsed) return;
    app.setInputAreaFocus();
  };

  const onVisibility = () => (d.hidden ? leave() : back());
  w.addEventListener('blur', leave);
  w.addEventListener('focus', back);
  d.addEventListener('visibilitychange', onVisibility);
  return function uninstall() {
    if (timer) clearTimeout(timer);
    w.removeEventListener('blur', leave);
    w.removeEventListener('focus', back);
    d.removeEventListener('visibilitychange', onVisibility);
  };
}
