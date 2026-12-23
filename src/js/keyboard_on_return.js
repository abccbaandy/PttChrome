// 手機：切出 App（或切到別的分頁）再回來，軟鍵盤不可以自己跳出來。
//
// `#t` 平常一直有焦點，靠 inputmode="none" 不叫鍵盤（docs/mobile.md）。但**系統**不看 inputmode：
// 使用者往前進到 adjustResize 的視窗時，只要有焦點的 View 是文字輸入，Android 就自己把鍵盤叫出來
// （ImeVisibilityStateComputer 的 STATE_UNSPECIFIED＋forward navigation；WebView 的
// onCheckIsTextEditor 只看輸入框的類型）。所以離開時鍵盤若沒開著，就先讓輸入框失去焦點，
// 回來、視窗拿到焦點之後再放回 `#t`。
//
// - **離開的通知，App 裡只有 visibilitychange**：WebView 不聽 Activity 狀態（AwContents 建
//   ActivityWindowAndroid 時 listenToActivityState=false），切出去網頁收不到 blur。瀏覽器版才有 blur，
//   而且比較早，所以兩個都掛。
// - **光是離開時失焦不夠**：WebView 要到畫面幀的結尾才把「現在有沒有輸入框」告訴系統
//   （WidgetBase::DidBeginMainFrame），看不見之後沒有幀 ⇒ 系統記得的還是「有輸入框」，回來照樣叫鍵盤。
//   回來就立刻放回的話，WebView 從頭到尾看不出焦點離開過，鍵盤會一直開著。所以回來先讓它出幾幀、報出
//   「沒有輸入框」（它收到這個也會主動收鍵盤，ImeAdapterImpl.updateState），再等 PUT_BACK_MS 讓系統
//   決定完才放回；App 的視窗拿到焦點比頁面變成可見晚，而網頁看不到那一刻，只能用等的
//   （模擬器量到晚約 0.5 秒）。
//   等的時候按了實體鍵盤 ⇒ 立刻放回，那個字不會漏。
// - **最後一道：鍵盤自己出現就收掉**。鍵盤高度從 0 變成有，而沒有人要它（softKeyboard 為假、焦點不在
//   別的輸入框、不是實體鍵盤剛按過鍵）⇒ 失焦、過兩幀、再放回，讓 WebView 收掉。連續最多 MAX_CLOSES 次，
//   不會反覆開關。
// - 收起來之後、回來之前，背景裡的事（斷線、重連、提示關閉）不可以又把焦點放回去：
//   App.setInputAreaFocus 看 App._focusParked。
// - 離開時鍵盤正開著（使用者打字到一半）⇒ 什麼都不動，回來由系統還原。途中鍵盤一定會先消失，
//   不可以當成使用者收掉了（App._keyboardAway）；回來 SETTLE_MS 之後才照實際狀況結算。

import { keyboardSample } from './debug_recorder';

export const SETTLE_MS = 1000;
export const PUT_BACK_MS = 1000;
export const MAX_CLOSES = 2;
// 沒人要的鍵盤多久沒再出現，才算另一次。放回焦點若會再引出鍵盤，一兩百毫秒內就看得到；
// 設太長的話，使用者幾秒內切出切回第三次就沒人收了。
export const QUIET_MS = 1500;
// 實體鍵盤剛按過鍵：這時出現的是輸入法自己的視窗（選字列）。
export const HARD_KEY_MS = 2000;
// 收一次之後隔多久看它真的關了沒（鍵盤動畫約 0.3 秒）。
export const RECHECK_MS = 600;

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
  let lastInset = 0;
  let suspect = false; // 鍵盤剛出現，還沒確定是誰叫的
  let closes = 0;
  let seenAt = -Infinity; // 上次看到沒人要的鍵盤
  let keyAt = -Infinity;
  let recheckTimer = null;
  let settling = null; // 正在等 WebView 回報、還沒放回焦點（App._focusSettling 同步）

  const stopSettling = function() {
    settling = null;
    app._focusSettling = false;
  };

  const putBack = function() {
    stopSettling();
    // 使用者正選著畫面上的字：聚焦會把選取清掉，等他下一次點畫面再說。
    if (isTextEntry(d.activeElement) || !w.getSelection().isCollapsed) return;
    app.setInputAreaFocus();
  };

  // 過兩個畫面幀（第一幀結束時 WebView 才回報，第二幀開始時一定報完了）、再等 ms，才把焦點放回 #t。
  const settleThenFocus = function(ms) {
    const token = (settling = {});
    app._focusSettling = true;
    const finish = () => settling === token && putBack();
    w.requestAnimationFrame(() => w.requestAnimationFrame(() => (ms ? setTimeout(finish, ms) : finish())));
  };

  const clearSuspect = function() {
    suspect = false;
    clearTimeout(recheckTimer);
  };

  const wanted = function() {
    if (!app.mobile || app.softKeyboard || app._keyboardAway) return true;
    const el = d.activeElement;
    if (isTextEntry(el) && el !== app.inputArea) return true;
    return !!(app.view && app.view.isComposition) || Date.now() - keyAt < HARD_KEY_MS;
  };

  const check = function() {
    if (!suspect) return;
    // 正在放回焦點時 WebView 自己就會收 ⇒ 這次先不動，晚點再看。
    if (!settling) {
      if (wanted()) return clearSuspect();
      if (Date.now() - seenAt > QUIET_MS) closes = 0;
      seenAt = Date.now(); // 這次不收也要記：一直冒出來就一直不算安靜
      if (closes >= MAX_CLOSES) return clearSuspect();
      closes++;
      app.debugRecorder?.log('keyboard', keyboardSample(app, 'close', d));
      if (d.activeElement === app.inputArea) app.inputArea.blur();
      settleThenFocus(0);
    }
    clearTimeout(recheckTimer);
    recheckTimer = setTimeout(check, RECHECK_MS);
  };

  // 鍵盤高度變了（App._onVisualViewport）。只看「從沒有變成有」：正在收的鍵盤、換高度都不算出現。
  const onKeyboardInset = function() {
    const rose = app._keyboardInset > 0 && lastInset === 0;
    lastInset = app._keyboardInset;
    if (lastInset === 0) return clearSuspect();
    if (!rose) return;
    suspect = true;
    check();
  };

  const leave = function() {
    if (!app.mobile || away === 'open') return;
    clearSuspect();
    closes = 0;
    const el = d.activeElement;
    if (settling) {
      // 才剛回來、焦點還沒放回就又離開了：維持收起來的狀態。
      stopSettling();
      if (!isTextEntry(el)) {
        away = 'parked';
        app._focusParked = true;
        return;
      }
    }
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
    settleThenFocus(PUT_BACK_MS);
  };

  const onVisibility = () => (d.hidden ? leave() : back());
  const onKeydown = function() {
    keyAt = Date.now();
    if (settling) putBack();
  };
  w.addEventListener('keydown', onKeydown, true);
  w.addEventListener('blur', leave);
  w.addEventListener('focus', back);
  d.addEventListener('visibilitychange', onVisibility);
  const uninstall = function() {
    if (timer) clearTimeout(timer);
    clearSuspect();
    stopSettling();
    w.removeEventListener('keydown', onKeydown, true);
    w.removeEventListener('blur', leave);
    w.removeEventListener('focus', back);
    d.removeEventListener('visibilitychange', onVisibility);
  };
  return { uninstall, onKeyboardInset };
}
