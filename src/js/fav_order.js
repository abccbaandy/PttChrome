// 整理我的最愛（pref enableFavOrder）：首頁按「整理」→ 讀整份最上層 → 使用者在自己的頁面排順序、刪、加目錄與分隔線、
// 改目錄名、把看板搬進目錄 → 按「存回 PTT」才照著做。每一步等什麼、為什麼這樣停手見 docs/home-dashboard.md「整理我的最愛」；讀畫面、
// 算要做哪幾步在 fav_order_doc.js；頁面在 components/FavOrder。
//
// 五條規則：
//   1. **使用者改的時候 PTT 停在主功能表**，不停在清單裡；讀完就離開，存的時候再進去一次。
//   2. **動手之前整份再讀一次，跟打開時一樣才做；每做一步就對一次畫面**，做完再整份讀一次。哪裡不一樣就停，
//      已經做的留著，使用者改的也留著。
//   3. 認不出的畫面什麼都不做：號碼是照畫面算的，少認一列就全部差一。
//   4. **刪除沒有復原**（目錄連裡面的看板一起）：看到問句、而且上面標著的正是要刪的那一項，才答 y（canConfirmDelete）。
//   5. **搬進目錄搬的是整個我的最愛裡所有標記的** ⇒ 先全部清掉，標完整份看過、只有要搬的有標記，才進目錄去搬；
//      中途停手也要把標記清掉（_moveInto、_back）。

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
  anyTagged,
  applyStep,
  canConfirmDelete,
  favListUnder,
  favOrderPage,
  folderName,
  folderMoves,
  isDeletePrompt,
  isMovePrompt,
  moveItem,
  nextId,
  pageMatches,
  planSteps,
  rebaseEdits,
  renamePrompt,
  sameList,
  stepsSize,
  takeSteps,
  withIds
} from './fav_order_doc';

const KIND = 'fav-order';
const ZA_FAVORITE = '\x1af';
const KEY_TAG = 't';
const KEY_UNTAG_ALL = '\x05'; // ^E
const KEY_ADD_TAGGED = '\x01'; // ^A
const STEP_MS = 3000;
// 一次最多做幾步（剩的再按一次「存回 PTT」）；最多整理幾頁。
export const MOVE_LIMIT = 20;
export const FAV_ORDER_MAX_PAGES = 10;
const MAX_BACK_STEPS = 6;

const text = (key, map) => i18n(key).replace(/#(\w+)#/g, (m, k) => (map && k in map ? String(map[k]) : m));

const quoted = (names) => names.map((n) => '「' + n + '」').join('');

export function FavOrder(core) {
  this._core = core;
  this.active = false; // 正在替使用者送鍵。頁面開著、使用者在排的時候是 false。
  // 頁面的狀態（null ＝沒開）：
  //   { phase: 'opening', message } | { phase: 'refused', message }
  //   { phase: 'editing', items, error, note, leaving, naming, picking, confirming }
  //       leaving ＝要關掉、還沒存，等使用者確認；confirming ＝要存、裡面有刪除，等使用者確認
  //       naming ＝正在打目錄名稱 { id, name }，id 是 null ＝新的目錄；picking ＝正在選要把它搬進哪個目錄（id）
  //   { phase: 'saving', items, message }
  // items ＝使用者要的樣子 [{ id, kind: 'board' | 'folder' | 'line', name, desc, removed, into }]；要刪的（removed）、要搬進
  // 目錄的（into ＝目錄的 id）留在原位，可以復原。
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

  // 選目錄：把 id 這個看板搬進哪一個。
  askFolder: function(id) {
    const s = this.state;
    const item = s && s.phase === 'editing' && s.items.find((x) => x.id === id);
    if (item && folderMoves(s.items).movable(item)) this._set({ phase: 'editing', items: s.items, picking: id });
  },

  // 搬進 folderId 那個目錄；null ＝不搬了。
  setInto: function(id, folderId) {
    this._edit((list) => list.map((x) => (x.id === id ? { ...x, into: folderId } : x)));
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
    return stepsSize(this._steps());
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
    this._begin(true);
    this._saving('favOrder_stepRead');
    this._readAll(ZA_FAVORITE, (items) => {
      if (!sameList(items, this._base)) return this._changed(items, 'favOrder_errChanged');
      this._unseen = null;
      this._plan();
    });
  },

  close: function() {
    const s = this.state;
    if (!s || s.phase === 'saving') return;
    if (s.naming || s.picking != null || s.confirming) return this.keepEditing();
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
      tagged: false, // PTT 上可能有我們標的
      depth: 0, // 現在在哪一層：0 最上層、1 目錄裡；null ＝進出的鍵送出去了、還沒看到結果（畫面上看不出來）
      untagTried: false, // 停手時只清一次
      tops: [], // 最上層可能的樣子：搬之前、搬之後
      inside: null, // 現在這個目錄裡的整份
      already: [], // 目錄裡本來就有、沒有搬的 { name, folder }
      done: 0, // 做完幾項
      total: 0, // 這次要做幾項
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
        else this._stop(i18n(o.failKey || (trip.done || trip.tagged ? 'favOrder_errMove' : 'favOrder_errScreen')));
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

  // keys 進到最上層，整份讀完 → then(items)。
  _readAll: function(keys, then) {
    const trip = this._trip;
    this._page(keys, () => true, (p) => {
      if (trip.cursor == null && !p.empty) trip.cursor = p.cursorNum;
      this._readFrom(p, (items) => {
        trip.list = items;
        trip.size = items.length;
        then(items);
      });
    });
  },

  // 現在在 page 這一頁：從第 1 頁一頁一頁讀完 → then(items)。跳超過最後一項會被夾回最後一項（stuff.c#search_num）
  // ⇒ 停在同一頁就是沒有下一頁。
  _readFrom: function(page, then) {
    const items = [];
    let last = null;
    const done = () => then(items);
    const onPage = (p) => {
      if (p.empty) return done();
      if (!last && p.topNum !== 1) return this._page('1\r', (q) => q.topNum === 1, onPage);
      if (last && p.topNum === last.topNum) return done();
      items.push(...p.items);
      last = p;
      if (!p.full) return done();
      if (items.length >= FAV_ORDER_MAX_PAGES * p.items.length)
        return this._stop(text(this._trip.depth ? 'favOrder_errManyInside' : 'favOrder_errMany', { n: items.length }));
      this._page(
        p.lastNum + 1 + '\r',
        (q) => q.cursorNum === (q.topNum === p.topNum ? p.lastNum : p.lastNum + 1) && (q.topNum === p.topNum || q.topNum === p.lastNum + 1),
        onPage
      );
    };
    onPage(page);
  },

  // 排出還要做的（一次最多 MOVE_LIMIT 項）→ 開始做。
  _plan: function() {
    const trip = this._trip;
    const steps = takeSteps(this._steps(), MOVE_LIMIT - trip.done);
    trip.total = trip.done + stepsSize(steps);
    this._next(steps, 0);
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
    this._saving('favOrder_step', { i: trip.done + 1, n: trip.total });
    const landed = () => {
      this._base = after;
      this._unseen = null;
      trip.renaming = null;
      trip.size = after.length;
      trip.done += stepsSize([step]);
      if (step.do === 'delete' || step.do === 'into') {
        const left = new Set(after.map((x) => x.id));
        const gone = new Set(before.map((x) => x.id).filter((id) => !left.has(id)));
        // 刪掉的目錄以後 id 可能換別人用。
        const items = this.state.items.filter((x) => !gone.has(x.id)).map((x) => (gone.has(x.into) ? { ...x, into: null } : x));
        this.state = { ...this.state, items: items };
      }
      this._next(steps, i + 1);
    };
    // 做完游標留在原來那個編號；刪掉最後一項就往前一項。
    const land = (keys, opts) => {
      trip.list = null;
      this._page(keys, (p) => pageMatches(p, after) && (p.empty || p.cursorNum === Math.min(at, after.length)), landed, opts || failed);
    };
    if (step.do === 'into') return this._moveInto(step, after, landed);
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

  // 把幾個看板搬進目錄（board.c#board_cmd_tag、fav_cmd_add_tagged，fav.c#fav_add_all_tagged_item）：清掉全部標記 →
  // 一個一個標 → 整份看一次，只有要搬的有標記 → 進目錄、整份讀一次 → ^A（接在最後面，照最上層的先後）→ 再讀一次 →
  // 回最上層，少的就是那幾個。目錄裡已經有的不搬（PTT 不查重複，會變兩個）。
  _moveInto: function(step, after, landed) {
    const trip = this._trip;
    const top = this._base;
    trip.tops = [top, after];
    trip.inside = null;
    const { at, boards } = step;
    const moving = boards.map((n) => top[n - 1]);
    const failed = { failKey: 'favOrder_errMove' };
    const stop = () => this._stop(i18n('favOrder_errMove'));
    const go = (n, then) =>
      trip.at === n ? then() : this._page(n + '\r', (p) => p.cursorNum === n && pageMatches(p, top), then, failed);
    const untag = (then) =>
      this._page(
        KEY_UNTAG_ALL,
        (p) => pageMatches(p, top) && !p.items.some((x) => x.tagged),
        () => {
          trip.tagged = false;
          then();
        },
        failed
      );
    const only = (items, tagged) => items.every((x) => x.tagged === tagged.includes(x.num));
    // 標完游標往下一項，最後一項之後回到第一項。
    const tag = (k) => {
      if (k === boards.length) {
        const check = (items) => (sameList(items, top) && only(items, boards) ? go(at, enter) : stop());
        return this._page('1\r', (p) => p.topNum === 1, (p) => this._readFrom(p, check), failed);
      }
      go(boards[k], () => {
        trip.tagged = true;
        this._page(
          KEY_TAG,
          (p) => p.cursorNum === (boards[k] % top.length) + 1 && pageMatches(p, top) && only(p.items, boards.slice(0, k + 1)),
          () => tag(k + 1),
          failed
        );
      });
    };
    const enter = () => {
      trip.depth = null;
      this._page(
        '\r',
        (p) => p.empty || (p.cursorNum === 1 && !pageMatches(p, top)),
        (p) => {
          trip.depth = 1;
          this._readFrom(p, add);
        },
        failed
      );
    };
    const leave = (list, then) => {
      trip.depth = null;
      this._page(
        'q',
        (p) => p.cursorNum === Math.min(at, list.length) && pageMatches(p, list),
        () => {
          trip.depth = 0;
          then();
        },
        failed
      );
    };
    const add = (inside) => {
      trip.inside = inside;
      const has = new Set(inside.map((x) => x.key));
      const already = moving.filter((x) => has.has(x.key));
      if (already.length) return leave(top, () => untag(() => this._skip(already, top[at - 1].name)));
      const filled = inside.concat(moving);
      trip.list = null;
      this._page(
        KEY_ADD_TAGGED,
        (p) => pageMatches(p, filled),
        (p) =>
          this._readFrom(p, (items) => {
            if (!sameList(items, filled) || items.some((x) => x.tagged)) return stop();
            trip.inside = filled;
            leave(after, () => {
              trip.tagged = false;
              landed();
            });
          }),
        failed
      );
    };
    untag(() => tag(0));
  },

  // 目錄裡已經有的留在最上層、不搬，其餘重新排過再做。
  _skip: function(boards, folder) {
    const ids = new Set(boards.map((x) => x.id));
    this.state = { ...this.state, items: this.state.items.map((x) => (ids.has(x.id) ? { ...x, into: null } : x)) };
    this._trip.already.push(...boards.map((x) => ({ name: x.name, folder: folder })));
    this._plan();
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

  // 回要告訴使用者的話（改名的目錄找不到了、要搬進目錄的對不上了）。
  _rebase: function(edited, base, fresh, unseen) {
    const r = rebaseEdits(edited, base, fresh, unseen);
    this._base = r.base;
    this._unseen = null;
    this.state = { ...this.state, items: r.items };
    return [['favOrder_errGone', r.gone], ['favOrder_errAway', r.away], ['favOrder_errStuck', r.stuck]]
      .filter(([, names]) => names.length)
      .map(([key, names]) => text(key, { names: quoted(names) }));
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
      const page = favOrderPage(facts);
      const onTop = (p) => trip.tops.some((list) => pageMatches(p, list));
      // 進出目錄的鍵沒看到結果：內容跟哪一層對得上就是在哪一層。
      if (trip.depth === null && onTop(page)) trip.depth = 0;
      if (trip.depth === 1 || (trip.depth === null && trip.inside && pageMatches(page, trip.inside))) {
        trip.depth = null;
        keys = 'q';
        expect = (f) => {
          const p = favOrderPage(f);
          if (!onTop(p)) return false;
          trip.depth = 0;
          trip.at = p.cursorNum;
          return true;
        };
      } else if (trip.tagged && !trip.untagTried) {
        // 哪一層按都是清全部（fav.c#fav_remove_all_tag）；回到最上層才按，清掉了沒有看得到。
        trip.untagTried = true;
        keys = KEY_UNTAG_ALL;
        expect = (f) => {
          if (!listOf(f) || anyTagged(f)) return false;
          trip.tagged = false;
          return true;
        };
      } else if (trip.depth === 0) {
        const cursor = trip.size == null ? trip.cursor : Math.min(trip.cursor, trip.size);
        if (cursor && trip.at !== cursor) {
          trip.at = cursor; // 只試一次
          keys = cursor + '\r';
          expect = (f) => (listOf(f) || {}).cursorNum === cursor;
        } else keys = 'q';
      } // 不知道在哪一層：不再按。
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
    const already = trip.already.map((x) => text('favOrder_already', x)).join(' ');
    const failed =
      trip.message &&
      [trip.message, already, !landed && i18n('favOrder_notBack'), trip.tagged && i18n('favOrder_tagged')].filter(Boolean).join(' ');
    if (!trip.saving) return failed ? this._set({ phase: 'refused', message: failed }) : this._opened();
    const items = this.state.items;
    if (failed) {
      const part = trip.done ? text('favOrder_partly', { n: trip.done }) + ' ' : '';
      return this._set({ phase: 'editing', items: items, error: part + failed });
    }
    const left = this.stepCount();
    if (left || already) {
      const more = left ? text('favOrder_more', { n: trip.done, left: left }) : i18n('favOrder_saved');
      return this._set({ phase: 'editing', items: items, note: [more, already].filter(Boolean).join(' ') });
    }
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
