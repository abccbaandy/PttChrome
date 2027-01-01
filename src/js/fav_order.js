// 整理我的最愛（pref enableFavOrder）：首頁按「整理」→ 讀整份最上層 → 使用者在自己的頁面排順序、刪、加目錄與分隔線、
// 改目錄名 → 按「存回 PTT」才照著做。每一步等什麼、為什麼這樣停手見 docs/home-dashboard.md「整理我的最愛」；讀畫面、
// 算要做哪幾步在 fav_order_doc.js；頁面在 components/FavOrder。
//
// 四條規則：
//   1. **使用者改的時候 PTT 停在主功能表**，不停在清單裡；讀完就離開，存的時候再進去一次。
//   2. **動手之前整份再讀一次，跟打開時一樣才做；每做一步就對一次畫面**，做完再整份讀一次。哪裡不一樣就停，
//      已經做的留著，使用者改的也留著。
//   3. 認不出的畫面什麼都不做：號碼是照畫面算的，少認一列就全部差一。
//   4. **刪除沒有復原**（目錄連裡面的看板一起）：看到問句、而且上面標著的正是要刪的那一項，才答 y（canConfirmDelete）。

import { readEffectivePrefs } from './pref_storage';
import { i18n } from './i18n';
import { recordFor } from './reading_record';
import { holdWireWhile } from './wire_lease';
import { classifyBoardListScreen } from './board_list_parse';
import { FAV_MAX_PAGES, isHomeScreen } from './home_dashboard';
import { searchGateFacts } from './article_search';
import { parseVmsgText } from './push_screen';
import { KEY_ABORT, KEY_DISMISS } from './screen_dismiss';
import { titleKeys } from './post_edit_doc';
import { PROMPT_PENDING_HINT, disconnectedNow, promptPendingNow, serializedOpHint } from './serialized_op_gate';
import {
  applyStep,
  canConfirmDelete,
  favListUnder,
  favOrderPage,
  folderName,
  isDeletePrompt,
  isMovePrompt,
  moveItem,
  nextId,
  pageMatches,
  planSteps,
  rebaseEdits,
  renamePrompt,
  sameList,
  withIds
} from './fav_order_doc';

const KIND = 'fav-order';
const ZA_FAVORITE = '\x1af';
const STEP_MS = 3000;
// 一次最多做幾步（剩的再按一次「存回 PTT」）；最多整理幾頁。
export const MOVE_LIMIT = 20;
export const FAV_ORDER_MAX_PAGES = 10;
const MAX_BACK_STEPS = 6;

const text = (key, map) => i18n(key).replace(/#(\w+)#/g, (m, k) => (map && k in map ? String(map[k]) : m));

export function FavOrder(core) {
  this._core = core;
  this.active = false; // 正在替使用者送鍵。頁面開著、使用者在排的時候是 false。
  // 頁面的狀態（null ＝沒開）：
  //   { phase: 'opening', message } | { phase: 'refused', message }
  //   { phase: 'editing', items, error, note, leaving, naming, confirming }
  //       leaving ＝要關掉、還沒存，等使用者確認；confirming ＝要存、裡面有刪除，等使用者確認
  //       naming ＝正在打目錄名稱 { id, name }，id 是 null ＝新的目錄
  //   { phase: 'saving', items, message }
  // items ＝使用者要的樣子 [{ id, kind: 'board' | 'folder' | 'line', name, desc, removed }]；removed 的留在原位，可以復原。
  this.state = null;
  this._listeners = new Set();
  this._base = []; // PTT 上現在的樣子（同一組 id）
  this._unseen = null; // 加的鍵送出去了、還沒看到結果的那一項（id）
  this._kept = null; // 斷線時還沒存的 { items, base, unseen, me }，下次打開接回來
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
      this._base = withIds(items);
      this._unseen = null;
      this._back();
    });
    return true;
  },

  // 下面這幾個只動頁面，不送鍵。

  _edit: function(change) {
    const s = this.state;
    if (s && s.phase === 'editing') this._set({ phase: 'editing', items: change(s.items) });
  },

  // 把第 from 個搬到第 to 個（0 起算）。
  move: function(from, to) {
    const items = (this.state || {}).items;
    if (from !== to && items && items[from] && items[to]) this._edit((list) => moveItem(list, from, to));
  },

  // 刪掉／復原。
  setRemoved: function(id, removed) {
    this._edit((list) => list.map((x) => (x.id === id ? { ...x, removed: removed } : x)));
  },

  addLine: function() {
    this._add('line', '');
  },

  _add: function(kind, name) {
    this._edit((list) => [...list, { id: nextId(list, this._base), kind: kind, name: name, desc: '' }]);
  },

  // 打目錄名稱：id 不給 ＝加新的目錄。
  askName: function(id) {
    const s = this.state;
    if (!s || s.phase !== 'editing') return;
    const item = s.items.find((x) => x.id === id);
    this._set({ phase: 'editing', items: s.items, naming: item ? { id: item.id, name: item.name } : { id: null, name: '' } });
  },

  setName: function(text) {
    const naming = (this.state || {}).naming;
    const { name } = folderName(text);
    if (!naming || !name) return;
    if (naming.id === null) this._add('folder', name);
    else this._edit((list) => list.map((x) => (x.id === naming.id ? { ...x, name: name } : x)));
  },

  _steps: function() {
    const items = (this.state || {}).items;
    return items ? planSteps(this._base, items) : [];
  },

  dirty: function() {
    return !!this.stepCount();
  },

  // 存回去要做幾步。
  stepCount: function() {
    return this._steps().length;
  },

  // PTT 上有、使用者要刪的。
  removals: function() {
    const there = new Set(this._base.map((x) => x.id));
    return this.state.items.filter((x) => x.removed && there.has(x.id));
  },

  // 收掉頁面下方的詢問，回去繼續改。
  keepEditing: function() {
    this._edit((list) => list);
  },

  save: function() {
    const s = this.state;
    if (!s || s.phase !== 'editing' || !this.dirty()) return;
    const blocked = this._blocked();
    if (blocked) return this._set({ phase: 'editing', items: s.items, error: blocked });
    if (this.removals().length && !s.confirming) return this._set({ phase: 'editing', items: s.items, confirming: true });
    const steps = this._steps().slice(0, MOVE_LIMIT);
    this._begin(true);
    this._saving('favOrder_stepRead');
    this._readAll(ZA_FAVORITE, (items) => {
      if (!sameList(items, this._base)) return this._changed(items, 'favOrder_errChanged');
      this._unseen = null;
      this._next(steps, 0);
    });
  },

  close: function() {
    const s = this.state;
    if (!s || s.phase === 'saving') return;
    if (s.naming || s.confirming) return this.keepEditing();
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
      size: null, // 清單現在幾項
      list: null, // 最近一次整份讀回來的（之後沒有再動過）
      renaming: null, // 提問裡正在改的名字 { old, typed }
      done: 0, // 做完幾步
      backSteps: 0
    };
  },

  _saving: function(key, map) {
    this._set({ phase: 'saving', items: this.state.items, message: text(key, map) });
  },

  // 送 keys，等 expect(facts) 認得的畫面。每一步要 PTT 整頁重畫一次再判（\f），停在提問的那幾步除外。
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
        else this._stop(i18n(o.failKey || (trip.done ? 'favOrder_errMove' : 'favOrder_errScreen')));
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
  _page: function(keys, ok, done, opts) {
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
      opts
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
      trip.size = items.length;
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

  // 一步一步做：游標移到那一項 → 按鍵，有提問的答完 → 清單跟預期一樣才做下一步。
  _next: function(steps, i) {
    if (i === steps.length) return this._verify();
    const trip = this._trip;
    const step = steps[i];
    const { at } = step;
    const before = this._base;
    const after = applyStep(before, step);
    const failed = { failKey: 'favOrder_errMove' };
    const asked = { ...failed, prompt: true };
    this._saving('favOrder_step', { i: i + 1, n: steps.length });
    const landed = () => {
      this._base = after;
      this._unseen = null;
      trip.renaming = null;
      trip.size = after.length;
      trip.done++;
      if (step.do === 'delete') {
        const gone = before[at - 1].id;
        this.state = { ...this.state, items: this.state.items.filter((x) => x.id !== gone) };
      }
      this._next(steps, i + 1);
    };
    // 做完游標留在原來那個編號；刪掉最後一項就往前一項。
    const land = (keys, opts) => {
      trip.list = null;
      this._page(keys, (p) => pageMatches(p, after) && (p.empty || p.cursorNum === Math.min(at, after.length)), landed, opts || failed);
    };
    const act = {
      move: () => this._step('M', isMovePrompt, () => land(step.to + '\r'), asked),
      delete: () => this._step('d', (f) => canConfirmDelete(f, before, at), () => land('y\r'), asked),
      rename: () => {
        const old = before[at - 1].name;
        const fieldIs = (name) => (f) => (renamePrompt(f) || {}).field === name;
        trip.renaming = { old: old, typed: false };
        this._step(
          'T',
          fieldIs(old),
          () => {
            trip.renaming.typed = true;
            this._step(titleKeys(step.name), fieldIs(step.name), () => land('\r'), asked);
          },
          asked
        );
      },
      add: () => {
        this._unseen = step.item.id;
        // 滿了（分隔線、目錄各 64，全部 1024）：PTT 說一句就回清單。
        land(step.item.kind === 'line' ? 'L' : 'g', { ...failed, onFail: () => this._stop(this._pttSays() || i18n('favOrder_errMove')) });
      }
    }[step.do];
    if (!before.length || trip.at === at) return act();
    this._page(at + '\r', (p) => p.cursorNum === at && pageMatches(p, before), act, failed);
  },

  // 底列 PTT 說的那一句。
  _pttSays: function() {
    const f = searchGateFacts(this._core);
    const said = parseVmsgText(f.rowTexts[f.rows - 1]);
    return said && text('favOrder_errSaid', { said: said });
  },

  // 做完整份再讀一次（空的就是剛剛看到的那一頁）。
  _verify: function() {
    if (!this._base.length) {
      this._trip.list = [];
      return this._back();
    }
    this._saving('favOrder_stepCheck');
    this._readAll('1\r', (items) => (sameList(items, this._base) ? this._back() : this._changed(items, 'favOrder_errMove')));
  },

  // PTT 上的跟這裡記的不一樣：換成讀到的那一份，使用者改的接過去，再按一次才存。
  _changed: function(items, key) {
    this._stop([i18n(key), ...this._rebase(this.state.items, this._base, items, this._unseen)].join(' '));
  },

  // 回要告訴使用者的話（改名的目錄找不到了）。
  _rebase: function(edited, base, fresh, unseen) {
    const r = rebaseEdits(edited, base, fresh, unseen);
    this._base = r.base;
    this._unseen = null;
    this.state = { ...this.state, items: r.items };
    return r.gone.length ? [text('favOrder_errGone', { names: r.gone.map((n) => '「' + n + '」').join('') })] : [];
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
    const noFoot = (f) => !f.rowTexts[f.rows - 1].trim() && !!favListUnder(f);
    const naming = renamePrompt(facts);
    let keys;
    let expect = isHomeScreen;
    if (isMovePrompt(facts)) {
      // 空的次序＝「輸入範圍有誤」，沒有搬（board.c#imovefav）。
      keys = '\r';
      expect = (f) => vmsg(f) || (!isMovePrompt(f) && !!listOf(f));
    } else if (isDeletePrompt(facts)) {
      // ^C 連打了一半的都清掉才結束，一定不是 y（vtuikit.c#vgetstring_sz）。
      keys = KEY_ABORT;
      expect = (f) => !isDeletePrompt(f) && !!listOf(f);
    } else if (naming && trip.renaming) {
      // 這個提問沒有「不改」：怎麼結束都會寫回去，空的就變成沒有名字（board.c#fav_cmd_edit_title）⇒ 先打回舊名字。
      const { old, typed } = trip.renaming;
      const dirty = typed && naming.field !== old;
      keys = dirty ? titleKeys(old) : '\r';
      expect = dirty ? (f) => (renamePrompt(f) || {}).field === old : (f) => !renamePrompt(f) && !!listOf(f);
    } else if (vmsg(facts)) {
      keys = KEY_DISMISS;
      expect = (f) => !vmsg(f) && (!!listOf(f) || noFoot(f) || isHomeScreen(f));
    } else if (noFoot(facts)) {
      // 「新增失敗」按掉之後底列是空的，PTT 不重畫（board.c#fav_cmd_add_folder）⇒ 跳號會補回底列。
      trip.at = null;
      keys = '1\r';
      expect = (f) => !!listOf(f);
    } else if (listOf(facts)) {
      const cursor = trip.size == null ? trip.cursor : Math.min(trip.cursor, trip.size);
      if (cursor && trip.at !== cursor) {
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
    else if (trip.done) home.markFavoritesStale();
    if (trip.cancelled) return;
    const failed = trip.message && trip.message + (landed ? '' : ' ' + i18n('favOrder_notBack'));
    if (!trip.saving) return failed ? this._set({ phase: 'refused', message: failed }) : this._opened();
    const items = this.state.items;
    if (failed) {
      const part = trip.done ? text('favOrder_partly', { n: trip.done }) + ' ' : '';
      return this._set({ phase: 'editing', items: items, error: part + failed });
    }
    const left = this.stepCount();
    if (left) return this._set({ phase: 'editing', items: items, note: text('favOrder_more', { n: trip.done, left: left }) });
    this._set(null);
    this._core.view.flashListHint(i18n('favOrder_saved'), 5000);
  },

  _opened: function() {
    const kept = this._kept;
    this._kept = null;
    if (!kept || kept.me !== this._me()) return this._set({ phase: 'editing', items: this._base });
    const gone = this._rebase(kept.items, kept.base, this._base, kept.unseen);
    this._set({ phase: 'editing', items: this.state.items, note: [i18n('favOrder_keptBack'), ...gone].join(' ') });
  },

  // 斷線：頁面收掉（重新連線的框在它下面），還沒存的留著。回的話寫在斷線提示框裡。
  onDisconnect: function() {
    const kept = this.dirty() && { items: this.state.items, base: this._base, unseen: this._unseen, me: this._me() };
    if (this.active) {
      this._trip.cancelled = true;
      this._finish(false);
    }
    this._set(null);
    if (!kept) return null;
    this._kept = kept;
    return i18n('favOrder_kept');
  }
};

export default FavOrder;
