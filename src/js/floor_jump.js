// 點留言裡的 >>12 跳到那一樓（pref enableFloorJump，預設開；設計見 docs/comment-floor-jump.md）。
//
// 只有新留言系統的留言。官方寫法（mbbsd/bbs.c 第一次留言時的說明）：「>>5」「>>5-8」「>>1, 4, 7」，寫在留言開頭。
//   1. **一個 byte 都不送**：只捲好讀的視口。
//   2. **那一樓已經載入、而且沒被藏起來**（黑名單、推文篩選）才可以點，其餘照舊是普通文字。
//      判斷在標註時做（comment_parse#annotateModernComment 的 floorRefs，寫法由 floor_refs.js 認：thread.floors 記著看過的樓號）。
//   3. 跳過去之後上緣出現「回到剛才的位置（#31）」，點了回來；自己捲回那一則、離開文章就收掉。
import { PAGE_STATE } from './screen_model';
import { FLOOR_RANGE_LIMIT } from './floor_refs';
import { offsetTopWithin } from './scroll_anchor';
import { renderChunksAround } from '../render/screen_chunk';

// 目標上面留幾列，看得到它前面在說什麼。
const CONTEXT_ROWS = 2;
const FLASH_MS = 2200;

const headOf = (el) => !el.hasAttribute('data-pusher-cont');
const floorOf = (el) => Number(el.getAttribute('data-pusher-floor'));

export function FloorJump(core) {
  this._core = core;
  this._stack = []; // 來源：{ row, floor, offset }（offset ＝那一列離視口頂端多遠）
  this._inst = null;
  this._listeners = new Set();
  this._state = { visible: false, floor: null };
  const self = this;
  this._onScroll = function() {
    if (self._stack.length) self._dropSeen();
  };
  this._onSettle = function() {
    self.refresh();
  };
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'enableFloorJump',
      disable: () => self._clear(),
    });
}

FloorJump.prototype = {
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

  _project: function() {
    const top = this._stack[this._stack.length - 1];
    const next = { visible: !!top, floor: top ? top.floor : null };
    if (next.visible === this._state.visible && next.floor === this._state.floor) return;
    this._state = next;
    this._listeners.forEach(function(fn) {
      fn(next);
    });
  },

  _disp: function() {
    return (this._core.view || {}).mainDisplay || null;
  },

  _inEasyArticle: function() {
    const { buf, easyReading: er } = this._core;
    return !!(buf && buf.pageState === PAGE_STATE.READING && er && er._enabled && !er._functionMode && (buf.pageLines || []).length);
  },

  _listen: function(on) {
    const disp = this._disp();
    if (!disp || !disp.addEventListener || this._listening === on) return;
    this._listening = on;
    if (on) disp.addEventListener('scroll', this._onScroll, { passive: true });
    else disp.removeEventListener('scroll', this._onScroll);
  },

  _clear: function() {
    this._stack = [];
    this._listen(false);
    this._project();
  },

  // 換了一篇、離開文章 ⇒ 收掉。
  refresh: function() {
    if (!this._stack.length) return;
    if (!this._inEasyArticle() || (this._core.view || {})._articleInstanceId !== this._inst) this._clear();
  },

  _rowNode: function(row) {
    const view = this._core.view;
    if (view.componentScreen && view.componentScreen.syncRowIndex) view.componentScreen.syncRowIndex();
    return view.mainContainer.querySelector('[type="bbsrow"][srow="' + row + '"]');
  },

  // 高過視口的卡片（手機多行留言）只要求看得到上半。
  _isInView: function(el) {
    const disp = this._disp();
    const top = offsetTopWithin(el, disp) - disp.scrollTop;
    return top >= 0 && top + Math.min(el.offsetHeight, disp.clientHeight / 2) <= disp.clientHeight;
  },

  // 自己捲回那一則了（或那一列不見了）⇒ 那一層不用再留。
  _dropSeen: function() {
    while (this._stack.length) {
      const el = this._rowNode(this._stack[this._stack.length - 1].row);
      if (el && !this._isInView(el)) break;
      this._stack.pop();
    }
    if (!this._stack.length) this._listen(false);
    this._project();
  },

  // 那幾樓在畫面上的列（含多行留言的第二行以後）。同一篇可能有兩份樓號（轉錄進來的留言）⇒ 取點的那一則之前最近的那一份。
  _targetRows: function(source, from, to) {
    const all = Array.from(this._core.view.mainContainer.querySelectorAll('[type="bbsrow"][data-pusher-floor]'));
    const until = all.slice(0, all.indexOf(source));
    for (let n = from; n <= Math.min(to, from + FLOOR_RANGE_LIMIT - 1); ++n) {
      let i = until.length - 1;
      while (i >= 0 && !(floorOf(until[i]) === n && headOf(until[i]))) --i;
      if (i < 0) continue;
      const rows = [];
      for (; i < until.length; ++i) {
        const f = floorOf(until[i]);
        if (f > to || (rows.length && f < n)) break;
        rows.push(until[i]);
      }
      return rows;
    }
    return [];
  },

  // link ＝點到的那個 <a>。
  go: function(from, to, link) {
    const view = this._core.view;
    const disp = this._disp();
    const source = link && link.closest && link.closest('[type="bbsrow"][data-pusher-floor]');
    if (!disp || !source || !this._inEasyArticle()) return false;
    if (view.componentScreen && view.componentScreen.syncRowIndex) view.componentScreen.syncRowIndex();
    const rows = this._targetRows(source, from, to);
    if (!rows.length) return false;
    if (view._articleInstanceId !== this._inst) this._stack = [];
    this._inst = view._articleInstanceId;
    renderChunksAround(rows[0]);
    if (!this._isInView(rows[0])) {
      const back = {
        row: Number(source.getAttribute('srow')),
        floor: floorOf(source),
        offset: offsetTopWithin(source, disp) - disp.scrollTop,
      };
      this._scroll(offsetTopWithin(rows[0], disp) - CONTEXT_ROWS * rows[0].offsetHeight);
      this._stack.push(back);
      this._listen(true);
      this._dropSeen();
    }
    rows.forEach(flash);
    return true;
  },

  // 從文章外面的清單跳過來（文章工具的「整理留言」）：捲過去、整則亮一下。清單還留在旁邊 ⇒ 不記來源、
  // 不出現「回到剛才的位置」。那一列沒畫出來（篩選、黑名單）⇒ false。
  showRow: function(row) {
    if (!this._inEasyArticle()) return false;
    const rows = [this._rowNode(row)];
    if (!rows[0]) return false;
    for (let el; (el = this._rowNode(row + rows.length)) && !headOf(el); ) rows.push(el);
    renderChunksAround(rows[0]);
    if (!this._isInView(rows[0])) this._scroll(offsetTopWithin(rows[0], this._disp()) - CONTEXT_ROWS * rows[0].offsetHeight);
    rows.forEach(flash);
    return true;
  },

  back: function() {
    const at = this._stack.pop();
    if (at && this._inEasyArticle()) {
      const el = this._rowNode(at.row);
      if (el) {
        renderChunksAround(el);
        this._scroll(offsetTopWithin(el, this._disp()) - at.offset);
      }
    }
    if (!this._stack.length) this._listen(false);
    this._dropSeen();
  },

  _scroll: function(top) {
    // 按過 End 的長文黏在文末（bottom_stick.js）：先放開，不然行內圖片一長高就被拉回去。
    const er = this._core.easyReading;
    if (er && typeof er.releaseBottomStick === 'function') er.releaseBottomStick();
    this._disp().scrollTop = Math.max(0, top);
  },
};

// 亮一下再淡掉。不寫 class／style（捲動錨點的祖先不可以有 inline style，見 scroll_anchor.js）。
function flash(el) {
  if (typeof el.animate !== 'function') return;
  el.animate([{ backgroundColor: 'rgba(80, 150, 255, 0.55)' }, { backgroundColor: 'rgba(80, 150, 255, 0)' }], {
    duration: FLASH_MS,
    easing: 'ease-in',
  });
}

export default FloorJump;
