// 編輯器輸入框（P27，設計見 docs/editor-input.md）。
//
// PTT 編輯器（Ctrl+P 發文、y 回文、寄信，pageState 6：底列「編輯文章」＋插入／取代狀態框）在手機上
// 是縮小的 80 欄格線，字小到看不清、不能選取、不能拖游標，打長文幾乎不可能；桌機用輸入法打長段
// 也容易錯。這支在編輯器畫面多一個「輸入框」入口（桌機：終端機右下角的鈕；手機：底部導覽第一格），
// 按下跳出一般文字框（手機是 bottom sheet），用系統原生的鍵盤、輸入法、選字、貼上、拼字修正打字，
// 按「插入」就把整段送進編輯器游標處，可以打一段插一段。存檔、離開照舊用原生 Ctrl+X。
//   1. **送法＝貼上**：插入走 App.onPasteDone（與 Ctrl+V／Shift+Insert 同一條漏斗：序列化操作在途
//      時擋下、normalizePasteText 把換行轉成 Enter、_convSend 轉碼）。送之前先 stripNonBig5 濾掉
//      PTT 畫不出來的字（同長推文），濾掉了什麼告訴使用者。不做顏色（ANSI 色碼照舊用原生 Ctrl+C）。
//   2. **只在編輯器**：pageState 6 是 term_buf.setPageState 的編輯器判準（footer caption＋狀態框兩個
//      要素都要對上）；認不出 ⇒ 入口不出現、插入不送（已開著的框按插入時再判一次）。
//   3. 開關 pref enableEditorInput（預設開）；會替使用者送字 ⇒ 在安全模式名單內。
//   4. **沒插入的字會留著**：每打一個字就存草稿（editorInputDraft），關掉框、關掉網頁、斷線都還在；
//      真的插入了才清。單一份、不綁文章 ⇒ 開框帶回來時要講一聲並給清除鍵（同長推文）。
import { readEffectivePrefs } from './pref_storage';
import { screenOf } from './screen_model';
import { stripNonBig5 } from './long_push';
import { disconnectedNow } from './serialized_op_gate';
import { createTextDraft } from './text_draft';

export const editorInputDraft = createTextDraft('editorInputDraft');

export const EDITOR_INPUT_ID = 'editorInputChip';
export const EDITOR_PAGE_STATE = 6;

export function isEditorInputTarget(el) {
  return !!(el && typeof el.closest === 'function' && el.closest('#' + EDITOR_INPUT_ID));
}

// 這一幀要不要有入口（純函式）。editorNow ＝本幀打字會進內文（buf.isEditorTypingNow）：
// pageState 6 會黏住，編輯器裡跳出的確認 prompt（^Q「結束但不儲存 [y/N]?」）底下還是 6，
// 那時送字＝替使用者回答 prompt（首字 y 就整篇丟掉）；^S 搜尋、F5 跳行這類倒數第二列的
// prompt 連底列的「編輯文章」都還在，只能靠游標在輸入欄上認。
export function editorInputAvailable(facts) {
  const f = facts || {};
  return !!(f.enabled && !f.safeMode && f.pageState === EDITOR_PAGE_STATE && f.editorNow);
}

// 插入前的整理（純函式）：濾掉 PTT 畫不出來的字；只剩空白／換行也算空（不送）。
export function prepareEditorInsert(text) {
  const r = stripNonBig5(text);
  return { text: r.text, dropped: r.dropped, empty: !r.text.replace(/[\s\n]/g, '') };
}

const CLOSED = Object.freeze({ available: false, open: false, mobile: false, right: 0, bottom: 0 });

export function EditorInput(core) {
  this._core = core;
  this._listeners = new Set();
  this._state = CLOSED;
  const self = this;
  // 故障停用（docs/feature-isolation.md）：settle 出錯 ⇒ 入口與框收起、這次連線不再派發。別的入口
  // （resize、App 的 refresh、open、insert）都經 _available，被停用就回 false ⇒ 叫不回來、不送字。
  // 框裡打到一半的字留在元件裡（沒卸載），新連線 enableAllListeners 恢復後再開框還在。
  this._onSettle = function() {
    self.refresh();
  };
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'enableEditorInput',
      disable: () => self._set({ available: false, open: false })
    });
  if (typeof window !== 'undefined' && window.addEventListener)
    window.addEventListener('resize', function() {
      self.refresh();
    });
}

EditorInput.prototype = {
  get state() {
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    const set = this._listeners;
    return function() {
      set.delete(fn);
    };
  },

  _set: function(patch) {
    const next = Object.assign({}, this._state, patch);
    if (Object.keys(next).every((k) => next[k] === this._state[k])) return;
    this._state = next;
    this._listeners.forEach(function(fn) {
      fn(next);
    });
  },

  _disabled: function() {
    const buf = this._core.buf;
    return !!(buf && buf.isListenerDisabled && buf.isListenerDisabled(this._onSettle));
  },

  _available: function() {
    if (this._disabled()) return false;
    const core = this._core;
    const prefs = readEffectivePrefs();
    // 畫面事實讀這一幀的畫面物件（screen_model.js，docs/screen-model.md）。
    const buf = core.buf;
    const screen = buf ? screenOf(buf) : null;
    return editorInputAvailable({
      enabled: !!prefs.enableEditorInput,
      safeMode: !!prefs.nativeSafeMode,
      pageState: screen ? screen.pageState : null,
      editorNow: !!(screen && buf.isEditorTypingNow && screen.editorTyping)
    });
  },

  // 桌機的鈕：終端機右下角、底列（狀態列）上面一列。
  _geometry: function() {
    const view = this._core.view;
    const main = view && view.mainDisplay;
    if (!main || typeof main.getBoundingClientRect !== 'function' || typeof window === 'undefined')
      return { right: 0, bottom: 0 };
    const r = main.getBoundingClientRect();
    const chh = view.chh || 0;
    return {
      right: Math.max(0, Math.round(window.innerWidth - r.right)),
      bottom: Math.max(0, Math.round(window.innerHeight - r.bottom + chh))
    };
  },

  refresh: function() {
    const available = this._available();
    const g = available ? this._geometry() : { right: 0, bottom: 0 };
    this._set({ available: available, mobile: !!this._core.mobile, right: g.right, bottom: g.bottom });
  },

  open: function() {
    this.refresh();
    if (!this._state.available) return false;
    this._set({ open: true });
    return true;
  },

  close: function() {
    this._set({ open: false });
  },

  // 插入：回 { ok, dropped, reason }。ok ＝貼上漏斗真的送了（框收起）；reason 'empty'／
  // 'disconnected'（斷線後畫面還停在編輯器）／'not-editor'／'busy'（別的序列佔著線路）＝沒送
  // （框留著，內容不丟）。
  insert: function(text) {
    const p = prepareEditorInsert(text);
    if (p.empty) return { ok: false, dropped: p.dropped, reason: 'empty' };
    if (disconnectedNow(this._core)) return { ok: false, dropped: p.dropped, reason: 'disconnected' };
    this.refresh();
    if (!this._state.available) return { ok: false, dropped: p.dropped, reason: 'not-editor' };
    if (this._core.onPasteDone(p.text) === false) return { ok: false, dropped: p.dropped, reason: 'busy' };
    this._set({ open: false });
    return { ok: true, dropped: p.dropped };
  }
};

export default EditorInput;
