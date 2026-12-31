// 整理我的最愛（pref enableFavOrder）：首頁按「整理」→ 讀整份最上層 → 使用者在自己的頁面排順序 → 按「存回 PTT」
// 才照著搬。每一步等什麼、為什麼這樣停手見 docs/home-dashboard.md「整理我的最愛」；讀畫面、算要搬哪幾個在
// fav_order_doc.js；頁面在 components/FavOrder。
//
// 三條規則：
//   1. **使用者排的時候 PTT 停在主功能表**，不停在清單裡；讀完就離開，存的時候再進去一次。
//   2. **搬之前整份再讀一次，跟打開時一樣才動手；每搬一個就對一次畫面**，搬完再整份讀一次。哪裡不一樣就停，
//      已經搬的留著，使用者排的順序也留著。
//   3. 認不出的畫面一個都不搬：號碼是照畫面算的，少認一列就全部差一。

import { readEffectivePrefs } from './pref_storage';
import { i18n } from './i18n';
import { recordFor } from './reading_record';
import { holdWireWhile } from './wire_lease';
import { classifyBoardListScreen } from './board_list_parse';
import { FAV_MAX_PAGES, isHomeScreen } from './home_dashboard';
import { searchGateFacts } from './article_search';
import { parseVmsgText } from './push_screen';
import { KEY_DISMISS } from './screen_dismiss';
import { PROMPT_PENDING_HINT, disconnectedNow, promptPendingNow, serializedOpHint } from './serialized_op_gate';
import {
  favOrderPage,
  isMovePrompt,
  moveItem,
  orderChanged,
  pageMatches,
  planMoves,
  rebaseOrder,
  sameList,
  withIds
} from './fav_order_doc';

const KIND = 'fav-order';
const ZA_FAVORITE = '\x1af';
const STEP_MS = 3000;
// 一次最多搬幾個（剩的再按一次「存回 PTT」）；最多整理幾頁。
export const MOVE_LIMIT = 20;
export const FAV_ORDER_MAX_PAGES = 10;
const MAX_BACK_STEPS = 6;

const text = (key, map) => i18n(key).replace(/#(\w+)#/g, (m, k) => (map && k in map ? String(map[k]) : m));

export function FavOrder(core) {
  this._core = core;
  this.active = false; // 正在替使用者送鍵。頁面開著、使用者在排的時候是 false。
  // 頁面的狀態（null ＝沒開）：
  //   { phase: 'opening', message } | { phase: 'refused', message }
  //   { phase: 'editing', items, error, note, leaving }   leaving ＝要關掉、還沒存，等使用者確認
  //   { phase: 'saving', items, message }
  // items ＝使用者排的順序 [{ id, kind: 'board' | 'folder' | 'line', name, desc }]。
  this.state = null;
  this._listeners = new Set();
  this._base = []; // PTT 上現在的順序（同一組 id）
  this._kept = null; // 斷線時還沒存的順序 { items, me }，下次打開接回來
  this._trip = null; // 這一趟來回（_begin）
  holdWireWhile(core, 'favOrder', () => (this.active ? i18n('favOrder_busy') : null));
}

FavOrder.prototype = {
  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => this._listeners.delete(fn);
  },

  _set: function(state) {
    this.state = state;
    this._listeners.forEach((fn) => fn(state));
  },

  // 首頁要不要有「整理」。
  available: function() {
    return !!this._core.homeDashboard && !!readEffectivePrefs().enableFavOrder;
  },

  _blocked: function() {
    const core = this._core;
    if (disconnectedNow(core)) return i18n('favOrder_errOffline');
    const busy = serializedOpHint(core);
    if (busy) return busy;
    if (promptPendingNow(core)) return PROMPT_PENDING_HINT;
    // 看面板在不在，不重認畫面：剛改過列數時主功能表還沒重畫，那一幀認不出來。
    return core.homeDashboard.state.visible ? null : i18n('favOrder_errElsewhere');
  },

  _me: function() {
    return String((this._core.view || {})._selfId || '').toLowerCase();
  },

  // ---- 頁面上的操作 ----

  open: function() {
    if (this.state || !this.available()) return false;
    const blocked = this._blocked();
    if (blocked) {
      this._core.view.flashListHint(blocked, 5000);
      return false;
    }
    this._begin(false);
    this._set({ phase: 'opening', message: i18n('favOrder_opening') });
    this._readAll(ZA_FAVORITE, (items) => {
      if (items.length < 2) return this._stop(i18n('favOrder_errFew'));
      this._base = withIds(items);
      this._back();
    });
    return true;
  },

  // 把第 from 個搬到第 to 個（0 起算）。只動頁面，不送鍵。
  move: function(from, to) {
    const s = this.state;
    if (!s || s.phase !== 'editing' || from === to || !s.items[from] || !s.items[to]) return;
    this._set({ phase: 'editing', items: moveItem(s.items, from, to) });
  },

  dirty: function() {
    return !!this.state && !!this.state.items && orderChanged(this._base, this.state.items);
  },

  // 照現在的順序要搬幾個。
  moveCount: function() {
    return this.dirty() ? planMoves(this._base, this.state.items).length : 0;
  },

  keepEditing: function() {
    const s = this.state;
    if (s && s.phase === 'editing') this._set({ phase: 'editing', items: s.items });
  },

  save: function() {
    const s = this.state;
    if (!s || s.phase !== 'editing' || !this.dirty()) return;
    const blocked = this._blocked();
    if (blocked) return this._set({ phase: 'editing', items: s.items, error: blocked });
    const moves = planMoves(this._base, s.items).slice(0, MOVE_LIMIT);
    this._begin(true);
    this._saving('favOrder_stepRead');
    this._readAll(ZA_FAVORITE, (items) => {
      if (!sameList(items, this._base)) return this._changed(items, 'favOrder_errChanged');
      this._moveNext(moves, 0);
    });
  },

  close: function() {
    const s = this.state;
    if (!s || s.phase === 'saving') return;
    if (s.phase === 'editing' && this.dirty() && !s.leaving)
      return this._set({ phase: 'editing', items: s.items, leaving: true });
    if (this.active) this._trip.cancelled = true;
    this._set(null);
  },

  // ---- 送鍵 ----

  _begin: function(saving) {
    this.active = true;
    this._trip = {
      bm: recordFor(this._core).begin('fav-order'),
      saving: saving,
      cancelled: false,
      message: null, // 停手的原因
      cursor: null, // 進清單時 PTT 的游標在第幾項（走之前放回去）
      at: null, // 現在在第幾項
      list: null, // 最近一次整份讀回來的（之後沒有再搬過）
      moved: 0,
      backSteps: 0
    };
  },

  _saving: function(key, map) {
    this._set({ phase: 'saving', items: this.state.items, message: text(key, map) });
  },

  // 送 keys，等 expect(facts) 認得的畫面。每一步要 PTT 整頁重畫一次再判（\f），問次序的那一步除外。
  _step: function(keys, expect, done, opts) {
    const o = opts || {};
    const trip = this._trip;
    this._core.commandQueue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: !o.prompt,
      timeoutMs: STEP_MS,
      expect: (snapshot, facts) => expect(facts),
      onDone: (result) => {
        if (this._trip !== trip) return;
        if (trip.cancelled) this._back();
        else done(result);
      },
      onFail: () => {
        if (this._trip !== trip) return;
        if (o.onFail) o.onFail();
        else this._stop(i18n(o.failKey || (trip.moved ? 'favOrder_errMove' : 'favOrder_errScreen')));
      },
      // 線路沒了：什麼鍵都不再送。
      onFlushed: () => {
        if (this._trip !== trip) return;
        trip.message = i18n(disconnectedNow(this._core) ? 'favOrder_errOffline' : 'favOrder_errScreen');
        this._finish(false);
      }
    });
  },

  // 落在清單某一頁的一步。
  _page: function(keys, ok, done, failKey) {
    this._step(
      keys,
      (facts) => {
        const p = favOrderPage(facts);
        return p && ok(p) ? p : null;
      },
      (p) => {
        this._trip.at = p.cursorNum;
        done(p);
      },
      { failKey: failKey }
    );
  },

  // keys 進到清單，從第 1 頁一頁一頁讀完 → then(items)。跳超過最後一項會被夾回最後一項（stuff.c#search_num）
  // ⇒ 停在同一頁就是沒有下一頁。
  _readAll: function(keys, then) {
    const trip = this._trip;
    const items = [];
    let last = null;
    const done = () => {
      trip.list = items;
      then(items);
    };
    const onPage = (p) => {
      if (p.empty) return done();
      if (trip.cursor == null) trip.cursor = p.cursorNum;
      if (!last && p.topNum !== 1) return this._page('1\r', (q) => q.topNum === 1, onPage);
      if (last && p.topNum === last.topNum) return done();
      items.push(...p.items);
      last = p;
      if (!p.full) return done();
      if (items.length >= FAV_ORDER_MAX_PAGES * p.items.length)
        return this._stop(text('favOrder_errMany', { n: items.length }));
      this._page(
        p.lastNum + 1 + '\r',
        (q) => q.cursorNum === (q.topNum === p.topNum ? p.lastNum : p.lastNum + 1) && (q.topNum === p.topNum || q.topNum === p.lastNum + 1),
        onPage
      );
    };
    this._page(keys, () => true, onPage);
  },

  // 一個一個搬：游標移到它 → M → 輸入次序 → 清單跟預期一樣。
  _moveNext: function(moves, i) {
    if (i === moves.length) return this._verify();
    const trip = this._trip;
    const { from, to } = moves[i];
    const before = this._base;
    const after = moveItem(before, from - 1, to - 1);
    this._saving('favOrder_stepMove', { i: i + 1, n: moves.length });
    const place = () => {
      trip.list = null;
      this._page(
        to + '\r',
        (p) => p.cursorNum === from && pageMatches(p, after),
        () => {
          this._base = after;
          trip.moved++;
          this._moveNext(moves, i + 1);
        },
        'favOrder_errMove'
      );
    };
    const ask = () => this._step('M', isMovePrompt, place, { prompt: true, failKey: 'favOrder_errMove' });
    if (trip.at === from) return ask();
    this._page(from + '\r', (p) => p.cursorNum === from && pageMatches(p, before), ask, 'favOrder_errMove');
  },

  // 搬完整份再讀一次。
  _verify: function() {
    this._saving('favOrder_stepCheck');
    this._readAll('1\r', (items) => (sameList(items, this._base) ? this._back() : this._changed(items, 'favOrder_errMove')));
  },

  // PTT 上的跟這裡記的不一樣：換成讀到的那一份，使用者排的順序接過去，再按一次才存。
  _changed: function(items, key) {
    this._base = withIds(items);
    this._set({ ...this.state, items: rebaseOrder(this.state.items, this._base) });
    this._stop(i18n(key));
  },

  _stop: function(message) {
    this._trip.message = message;
    this._back();
  },

  // 退回主功能表：眼前是哪一張就按什麼，一次收一層。
  _back: function() {
    const trip = this._trip;
    const facts = searchGateFacts(this._core);
    if (isHomeScreen(facts)) return this._finish(true);
    const listOf = (f) => classifyBoardListScreen(f);
    const vmsg = (f) => parseVmsgText(f.rowTexts[f.rows - 1]) !== null;
    let keys;
    let expect = isHomeScreen;
    if (isMovePrompt(facts)) {
      // 空的次序＝「輸入範圍有誤」，沒有搬（board.c#imovefav）。
      keys = '\r';
      expect = (f) => vmsg(f) || (!isMovePrompt(f) && !!listOf(f));
    } else if (vmsg(facts)) {
      keys = KEY_DISMISS;
      expect = (f) => !vmsg(f) && (!!listOf(f) || isHomeScreen(f));
    } else if (listOf(facts)) {
      const cursor = trip.cursor;
      if (cursor != null && trip.at !== cursor) {
        trip.at = cursor; // 只試一次
        keys = cursor + '\r';
        expect = (f) => (listOf(f) || {}).cursorNum === cursor;
      } else keys = 'q';
    }
    if (!keys || ++trip.backSteps > MAX_BACK_STEPS) return this._finish(false);
    const again = () => this._back();
    this._step(keys, expect, again, { onFail: again });
  },

  // landed：真的回到主功能表了。
  _finish: function(landed) {
    const trip = this._trip;
    this._trip = null;
    this.active = false;
    recordFor(this._core).end(trip.bm, !landed ? 'fail' : trip.message || trip.cancelled ? 'cancel' : 'done');
    const home = this._core.homeDashboard;
    // 首頁列到第幾項：跟它自己抓的一樣是 FAV_MAX_PAGES 頁。
    const homeRows = FAV_MAX_PAGES * (this._core.buf.rows - 4);
    if (trip.list)
      home.adoptFavorites(
        trip.list
          .filter((x) => x.kind === 'board' && !x.blocked && x.num <= homeRows)
          .map((x) => ({ name: x.name, desc: x.desc, unread: x.unread }))
      );
    else if (trip.moved) home.markFavoritesStale();
    if (trip.cancelled) return;
    const failed = trip.message && trip.message + (landed ? '' : ' ' + i18n('favOrder_notBack'));
    if (!trip.saving) return failed ? this._set({ phase: 'refused', message: failed }) : this._opened();
    const items = this.state.items;
    if (failed) {
      const moved = trip.moved ? text('favOrder_partly', { n: trip.moved }) + ' ' : '';
      return this._set({ phase: 'editing', items: items, error: moved + failed });
    }
    const left = this.moveCount();
    if (left) return this._set({ phase: 'editing', items: items, note: text('favOrder_more', { n: trip.moved, left: left }) });
    this._set(null);
    this._core.view.flashListHint(i18n('favOrder_saved'), 5000);
  },

  _opened: function() {
    const kept = this._kept;
    this._kept = null;
    if (!kept || kept.me !== this._me()) return this._set({ phase: 'editing', items: this._base });
    this._set({ phase: 'editing', items: rebaseOrder(kept.items, this._base), note: i18n('favOrder_keptBack') });
  },

  // 斷線：頁面收掉（重新連線的框在它下面），還沒存的順序留著。回的話寫在斷線提示框裡。
  onDisconnect: function() {
    const items = this.dirty() ? this.state.items : null;
    if (this.active) {
      this._trip.cancelled = true;
      this._finish(false);
    }
    this._set(null);
    if (!items) return null;
    this._kept = { items: items, me: this._me() };
    return i18n('favOrder_kept');
  }
};

export default FavOrder;
