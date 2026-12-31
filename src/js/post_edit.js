// 修改自己發過的文章（pref enablePostEdit）：讀回原文 → 使用者在自己的頁面改 → 只把有改的行與標題換掉、存檔、回到同一篇。
// 畫面判讀、鎖檔頭檔尾、鍵序在 post_edit_doc.js；規則、每一步等什麼、為什麼這樣停手見 docs/post-edit.md；
// 頁面在 components/ComposePage/PostEditPage.jsx。
//
// 三條規則：
//   1. **使用者打字的時候 PTT 不停在編輯器裡**：讀完就放棄離開、回到文章；按「存回去」確認之後才再進去一次。
//   2. **每一步都看到預期的畫面才走下一步**。存檔之前整篇讀兩次：一次確定沒有別人改過，一次確定打進去的跟
//      使用者寫的一樣。哪裡不對就不存檔、放棄離開，使用者打的字留在頁面上。
//   3. 存檔的鍵送出去之後等不到結果 ⇒ 說不確定，不重送。

import { readEffectivePrefs } from './pref_storage';
import { i18n } from './i18n';
import { PAGE_STATE } from './screen_model';
import { isLiveStatusRow } from './live_mode';
import { atPagerStatusRow, isPagerStatusOfBoardPost, pushGateFacts } from './long_push_gate';
import { articleAnchor, checkCursorAnchor, subjectKey } from './long_push_anchor';
import { recordFor } from './reading_record';
import { holdWireWhile } from './wire_lease';
import { PROMPT_PENDING_HINT, disconnectedNow, promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { LIVE_REPEAT_DECLINE } from './open_prompt';
import { KEY_ABORT, KEY_DISMISS } from './screen_dismiss';
import { waterballGuardKey } from './waterball_row';
import { textCellWidth } from './string_util';
import {
  EDIT_MAX_LINES,
  EDIT_MAX_LOCKED,
  EDIT_MAX_WIDE,
  RIGHT,
  bodyHunks,
  classifyPostEditScreen,
  colorCells,
  docIs,
  editedTitle,
  hunkFits,
  hunkKeys,
  joinParts,
  lineLocks,
  lockDoc,
  measureKeys,
  mergePage,
  moveKeys,
  nextDoc,
  pageIs,
  pageRows,
  splitBody,
  titleHunk,
  titleKeys,
  wideLines
} from './post_edit_doc';

const KIND = 'post-edit';
const KEY_BOF = '\x1d'; // ^]
const KEY_EOF = '\x14'; // ^T
const KEY_PGUP = '\x1b[5~';
const KEY_SAVE = '\x18'; // ^X
const KEY_QUIT = '\x11'; // ^Q
const STEP_MS = 5000;
const STEP_HARD_MS = 15000;
// 存檔：CONFIG_SAVE_WAIT 先睡一秒，站方的內容檢查「May take a while」（同 compose_post.js）。
const SAVE_MS = 45000;
const MAX_BACK_STEPS = 10;

// 照原路退回文章時，眼前是哪一張就按什麼。
const BACK_KEYS = {
  abandon: 'y',
  editor: KEY_QUIT,
  save: 'e\r',
  title: KEY_ABORT, // 這一欄的 ^C ＝空的＝標題不改，回到編輯器
  notice: KEY_DISMISS,
  raced: KEY_DISMISS,
  pause: KEY_DISMISS,
  ownChoice: 'q\r',
  markdown: 'q\r',
  paid: 'n\r',
  liveRepeat: LIVE_REPEAT_DECLINE
};

export function PostEdit(core) {
  this._core = core;
  this.active = false; // 正在替使用者送鍵。頁面開著、使用者在改的時候是 false。
  // 頁面的狀態（null ＝沒開）：
  //   { phase: 'opening' | 'saving', message }
  //   { phase: 'refused', message, native }          不能在這裡改；native ＝可以改用 PTT 的編輯器
  //   { phase: 'editing', error, leaving }           leaving ＝要關掉（'native' ＝改用 PTT 的編輯器）、還沒存，等使用者確認
  //   { phase: 'confirm', retitle, changes: [{ line, del, ins }] }   retitle ＝標題的 { del, ins }（null ＝沒改），line ＝內文第幾行
  // 讀完之後每一種都帶 board、title、tail、parts（內文照鎖住的行切成幾段，post_edit_doc.js#splitBody）、texts（每一段
  // 欄位裡的字）、text（接起來的整篇）。title、texts 是使用者正在改的。
  this.state = null;
  this._listeners = new Set();
  this._doc = null; // 讀回來的原文 { lines, locks, parts, head, end, … }
  this._trip = null; // 這一趟來回（_beginTrip）
  holdWireWhile(core, 'postEdit', () => (this.active ? i18n('postEdit_busy') : null));
}

PostEdit.prototype = {
  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => this._listeners.delete(fn);
  },

  _set: function(state) {
    this.state = state;
    this._listeners.forEach((fn) => fn(state));
  },

  // 選單要不要出現：讀看板上的文章（不是信、精華區、實況）、作者是自己。
  available: function() {
    const view = this._core.view;
    const facts = pushGateFacts(this._core);
    if (!facts || !view || !view._selfId || !readEffectivePrefs().enablePostEdit) return false;
    if (!isPagerStatusOfBoardPost(facts) || !atPagerStatusRow(facts.lastRowText)) return false;
    const author = (view.articleAuthorId && view.articleAuthorId()) || (articleAnchor(this._headRows()) || {}).author;
    return String(author || '').toLowerCase() === String(view._selfId).toLowerCase();
  },

  // 文章最前面幾列（好讀的累積頁；原生就是畫面）。
  _headRows: function() {
    const buf = this._core.buf;
    const acc = buf.pageLines && buf.pageLines.length ? buf.pageLines : undefined;
    const out = [];
    for (let r = 0; r < Math.min(6, acc ? acc.length : buf.rows); ++r) out.push(buf.getRowText(r, 0, buf.cols, acc));
    return out;
  },

  // 現在走得了嗎：不行就回原因。
  _blocked: function() {
    const core = this._core;
    const buf = core.buf;
    if (disconnectedNow(core)) return i18n('postEdit_errOffline');
    const busy = serializedOpHint(core);
    if (busy) return busy;
    if (promptPendingNow(core)) return PROMPT_PENDING_HINT;
    const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
    if (buf.pageState !== PAGE_STATE.READING || isLiveStatusRow(last) || !atPagerStatusRow(last))
      return i18n('postEdit_errElsewhere');
    return null;
  },

  // ---- 頁面上的操作 ----

  open: function() {
    if (this.state) return false;
    const blocked = this._blocked();
    if (blocked) {
      this._core.view.flashListHint(blocked, 5000);
      return false;
    }
    const ls = this._core.listSession;
    const bm = this._beginTrip();
    this._article = bm.article;
    this._anchor = articleAnchor(this._headRows());
    this._doc = null;
    this._set({ phase: 'opening', message: i18n('postEdit_opening') });
    // 搜尋結果、文摘裡按 E 沒有反應（bbs.c#edit_post：MODE_SELECT）。
    if (ls && ls.currentAnchor && ls.currentAnchor() && bm.list && bm.list.mode === 'select') {
      this._trip.result = { message: i18n('postEdit_errSearch') };
      this._finish(true);
      return true;
    }
    this._enter((doc) => {
      const locks = lineLocks(doc);
      const parts = splitBody({ ...doc, locks: locks });
      if (parts.filter((p) => p.locked).length > EDIT_MAX_LOCKED) return this._stop(i18n('postEdit_errPieces'), true);
      this._doc = { ...doc, locks: locks, parts: parts };
      this._back();
    });
    return true;
  },

  // i ＝第幾段。
  edit: function(text, i) {
    const s = this.state;
    if (!s || s.phase !== 'editing') return;
    const texts = s.texts.map((t, n) => (n === (i || 0) ? text : t));
    this._set({ ...s, texts: texts, text: joinParts(s.parts, texts), error: '', leaving: false });
  },

  editTitle: function(title) {
    const s = this.state;
    if (s && s.phase === 'editing') this._set({ ...s, title: title, error: '', leaving: false });
  },

  dirty: function() {
    const s = this.state;
    return !!s && !!s.parts && (s.title !== this._doc.title || s.parts.some((p, i) => s.texts[i] !== p.lines.join('\n')));
  },

  // 跟原文不同的標題與行（頁面檢查 PTT 顯示不出來的字）。
  newText: function() {
    const { parts, title, text } = this.state;
    const known = new Set([...parts.flatMap((p) => p.lines), this._doc.title]);
    return [title, ...text.split('\n')].filter((l) => !known.has(l)).join('\n');
  },

  // 按「存回去」：先列出標題與哪幾行改了。
  askSave: function() {
    const s = this.state;
    if (!s || s.phase !== 'editing') return;
    const { hunks, empty } = bodyHunks(s.parts, s.texts);
    const changes = hunks.map((h) => ({ line: h.at - this._doc.head + 1, del: h.del, ins: h.ins }));
    const t = editedTitle(s.title, this._doc.title);
    const problem = t.problem || (empty ? 'compose_needBody' : !changes.length && !t.title ? 'postEdit_same' : '');
    if (problem) return this._set({ ...s, error: i18n(problem).replace('#chars#', () => t.chars), leaving: false });
    const retitle = t.title ? { del: [this._doc.title], ins: [t.title] } : null;
    this._set({ ...this._page('confirm'), retitle: retitle, changes: changes });
  },

  // 回去繼續改（確認框、「還沒存」的框）。
  keepEditing: function() {
    const s = this.state;
    if (s && (s.phase === 'confirm' || s.phase === 'editing')) this._set(this._page('editing'));
  },

  confirmSave: function() {
    const s = this.state;
    if (!s || s.phase !== 'confirm') return;
    const anchor = articleAnchor(this._headRows());
    const here = anchor && this._anchor && anchor.author === this._anchor.author && anchor.subject === this._anchor.subject;
    const blocked = this._blocked() || (here ? null : i18n('postEdit_errElsewhere'));
    if (blocked) return this._set({ ...this._page('editing'), error: blocked });
    this._beginTrip().article = this._article;
    this._trip.saving = true;
    const title = s.retitle && s.retitle.ins[0];
    this._trip.retitle = title;
    this._saving('postEdit_stepRead');
    const was = this._doc;
    // 由下往上換：還沒換的行號都不會變。
    const hunks = s.changes.map((c) => ({ at: was.head + c.line - 1, del: c.del, ins: c.ins })).reverse();
    const touched = hunks.flatMap((h) => h.del.map((_, i) => h.at + i)).sort((a, b) => a - b);
    // 新系統的檔頭會自己跟著新標題變；舊系統的檔頭只是檔案的第二行，要一起換（docs/post-edit.md「標題」）。
    if (title && was.tail) hunks.push(titleHunk(was.lines, title));
    this._enter((doc) => {
      if (!docIs(doc, was)) return this._stop(i18n('postEdit_errChanged'));
      // 內文沒改 ⇒ 什麼都沒打，剛剛讀的那一次就是核對。
      if (!hunks.length) return this._retitle(doc.lines);
      const type = () => {
        this._saving('postEdit_stepType');
        this._type(hunks, was, { head: was.head, end: was.end });
      };
      // 上了顏色的文章，沒有顏色碼的行後面也可能墊著空白、在第 80 欄以後才收掉顏色，畫面上看不出來 ⇒ 要換掉、刪掉
      // 的行先量過，後面有東西就停手。
      if (was.parts.length === 1) return type();
      this._measure(touched.filter((i) => !doc.widths.has(i)), doc, () => {
        const hidden = touched.find((i) => doc.widths.get(i) !== textCellWidth(was.lines[i]));
        if (hidden === undefined) return type();
        this._stop(i18n('postEdit_errHidden').replace('#n#', () => hidden - was.head + 1));
      });
    });
  },

  close: function() {
    const s = this.state;
    if (!s || s.phase === 'saving') return;
    if (s.phase === 'editing' && this.dirty() && !s.leaving) return this._set({ ...s, error: '', leaving: true });
    if (s.phase === 'confirm') return this.keepEditing();
    if (this.active) this._trip.cancelled = true;
    this._set(null);
  },

  // 改用 PTT 的編輯器：就是使用者自己按 E。這裡改過的字不會帶過去，先問。
  useNative: function() {
    const s = this.state;
    if (!s || (s.phase !== 'refused' && s.phase !== 'editing')) return;
    if (this.dirty() && s.leaving !== 'native') return this._set({ ...s, error: '', leaving: 'native' });
    this._set(null);
    const blocked = this._blocked();
    if (blocked) this._core.view.flashListHint(blocked, 5000);
    else this._core.view.sendKeyAsUser('E');
  },

  // 使用者打的字帶著走。
  _page: function(phase) {
    const s = this.state || {};
    return { phase: phase, board: s.board, title: s.title, tail: s.tail, parts: s.parts, texts: s.texts, text: s.text };
  },

  _saving: function(key) {
    this._set({ ...this._page('saving'), message: i18n(key) });
  },

  // ---- 送鍵 ----

  _beginTrip: function() {
    const core = this._core;
    // 看到第幾列要在切到原生鏡像之前量。
    const bm = recordFor(core).begin('post-edit', { view: core.view, buf: core.buf });
    this.active = true;
    this._trip = { bm: bm, saving: false, saved: false, cancelled: false, committing: false, result: null, backSteps: 0 };
    return bm;
  },

  _facts: function(facts) {
    const buf = this._core.buf;
    return {
      field: buf.inputFieldText(),
      rowTexts: facts.rowTexts,
      rows: facts.rows,
      curY: facts.curY,
      curX: buf.cur_x,
      typing: buf.isEditorTypingNow(),
      listed: facts.kind === 'clean-list'
    };
  },

  // 送 keys，等到 kinds 其中一張（ok 另外把關內容）。
  _step: function(keys, kinds, done, opts) {
    const o = opts || {};
    const trip = this._trip;
    this._core.commandQueue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: false,
      // 途中多半是一鍵就生效的提問 ⇒ 不送 \f 探路。
      probe: false,
      timeoutMs: o.timeoutMs || STEP_MS,
      hardTimeoutMs: o.timeoutMs || STEP_HARD_MS,
      expect: (snapshot, facts) => {
        const f = this._facts(facts);
        const s = classifyPostEditScreen(f);
        if (kinds.indexOf(s.kind) < 0 || (o.ok && !o.ok(s, f))) return false;
        return { s: s, f: f };
      },
      onDone: ({ s, f }) => {
        if (!this.active || this._trip !== trip) return;
        if (s.kind === 'editor') this._pos = s;
        if (trip.cancelled) this._back();
        else done(s, f);
      },
      onFail: () => {
        if (!this.active || this._trip !== trip) return;
        // 存檔的鍵已經送出去：畫面還沒換，再按什麼都可能打進下一張畫面。
        if (trip.committing) this._lost();
        else this._stop(i18n(o.failKey || 'postEdit_errScreen'), !o.failKey);
      },
      onFlushed: () => {
        if (this.active && this._trip === trip) this._lost();
      }
    });
  },

  // 線路沒了、或不知道存了沒：什麼鍵都不再送。
  _lost: function() {
    const message = this._trip.committing
      ? 'postEdit_errUnsure'
      : disconnectedNow(this._core)
        ? 'postEdit_errOffline'
        : 'postEdit_errScreen';
    this._trip.result = { message: i18n(message), lost: true };
    this._finish(false);
  },

  // 從文章按 E 走到編輯器，整篇讀回來。then(doc)。
  _enter: function(then) {
    const core = this._core;
    const er = core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    for (const s of [core.listSession, core.boardListSession]) if (s && s.beginExternalNavigation) s.beginExternalNavigation();
    const asked = ['editor', 'markdown', 'paid', 'notice'];
    const fresh = { ok: (s) => s.kind !== 'editor' || (s.line === 1 && s.col === 1 && s.top === 0), failKey: 'postEdit_errNoEdit' };
    const opened = (s, f) => {
      if (s.kind === 'notice') return this._stop(s.message);
      if (s.kind !== 'editor') return this._stop(i18n(s.kind === 'paid' ? 'postEdit_errPaid' : 'postEdit_errMarkdown'), true);
      if (!s.plainMode) return this._stop(i18n('postEdit_errScreen'), true);
      this._read(f, null, then);
    };
    this._step(
      waterballGuardKey(core.buf) + 'E',
      ['ownChoice'].concat(asked),
      (s, f) => (s.kind === 'ownChoice' ? this._step('1\r', asked, opened, fresh) : opened(s, f)),
      fresh
    );
  },

  // 游標在第一行行首、first 是這一頁：讀回整篇 → then({ lines, colored, widths, head, end, … })。
  // region：只有存檔前核對時給（那時的內文範圍已經知道，使用者可能自己打了「※ 發信站:」）。
  _read: function(first, region, then) {
    const doc = { lines: [], colored: [], widths: new Map() };
    let total = 0;
    const add = (f, colored, top) =>
      mergePage(doc.lines, pageRows(f), top, total) && mergePage(doc.colored, colored, top, total);
    const garbled = () => this._stop(i18n('postEdit_errScreen'), true);
    const firstColored = this._colored();
    const more = (s, f) => {
      if (!add(f, this._colored(), s.top)) return garbled();
      if (s.top === 0 || doc.lines[s.top - 1] !== undefined) return done();
      const line = s.line - (f.rows - 2);
      const top = Math.max(0, s.top - (f.rows - 2));
      this._step(KEY_PGUP, ['editor'], more, { ok: (t) => t.line === line && t.top === top });
    };
    const done = () => {
      const locked = lockDoc(doc.lines);
      if (!locked || doc.colored.slice(0, locked.head).some((c) => c !== null)) return this._stop(i18n('postEdit_errHeader'), true);
      Object.assign(doc, locked, region);
      // 有顏色的行反正鎖住，看得到的部分一樣就好，不必量。
      const wides = wideLines(doc.lines, doc.head, doc.end).filter((i) => doc.colored[i] === null);
      if (wides.length > EDIT_MAX_WIDE) return this._stop(i18n('postEdit_errWide'), true);
      this._measure(wides, doc, then);
    };
    this._step(
      KEY_EOF,
      ['editor'],
      (s, f) => {
        total = s.line;
        if (total > EDIT_MAX_LINES) return this._stop(i18n('postEdit_errLong').replace('#n#', () => EDIT_MAX_LINES), true);
        if (!add(first, firstColored, 0)) return garbled();
        more(s, f);
      },
      { ok: (s, f) => s.line > 1 && s.col === 1 && s.y === Math.min(s.line, f.rows - 1) - 1 }
    );
  },

  // 這一頁每一列去掉顏色碼剩下的字；沒有顏色的列是 null。
  _colored: function() {
    const buf = this._core.buf;
    const cell = (y, x) => {
      const c = buf.lines[y][x];
      return { ch: c.ch, fg: c.getFg(), bg: c.getBg() };
    };
    return colorCells(cell, buf.rows, buf.cols).map(
      (keep, y) => keep && keep.map(([from, to]) => buf.getRowText(y, from, to)).join('').trimEnd()
    );
  },

  // 逐一按 End，看底列的欄數。
  _measure: function(todo, doc, then) {
    if (!todo.length) return then(doc);
    const line = todo[0] + 1;
    // 看起來是空行的：End 之後還在第 1 欄，分不出按到了沒 ⇒ 走到行首再按 →，真的空才會到下一行。
    if (!doc.lines[line - 1])
      return this._goto(line, () =>
        this._step(
          RIGHT,
          ['editor'],
          (s) => {
            doc.widths.set(line - 1, s.line === line ? s.col - 1 : 0);
            this._measure(todo.slice(1), doc, then);
          },
          { ok: (s) => s.line === line + 1 || s.col > 1 }
        )
      );
    // 從行首出發，欄數變了就是 End 的結果。
    this._step(
      measureKeys(this._pos.line, line, this._core.buf.rows),
      ['editor'],
      (s) => {
        doc.widths.set(line - 1, s.col - 1);
        this._measure(todo.slice(1), doc, then);
      },
      { ok: (s) => s.line === line && s.col > 1 }
    );
  },

  _goto: function(line, then) {
    if (this._pos.line === line && this._pos.col === 1) return then();
    this._step(moveKeys(this._pos.line, line, this._core.buf.rows), ['editor'], then, {
      ok: (s) => s.line === line && s.col === 1
    });
  },

  // 一段一段換掉（由下往上），再回到開頭整篇讀一次。doc ＝這一刻編輯器裡應該有的 { lines, locks }。
  _type: function(hunks, doc, region) {
    if (!hunks.length) return this._verify(doc, region);
    const h = hunks[0];
    if (!hunkFits(h, doc)) return this._stop(i18n('postEdit_errScreen'));
    const k = hunkKeys(h, doc.lines);
    const after = nextDoc(doc, h);
    region.end += h.ins.length - h.del.length;
    this._goto(k.start, () =>
      this._step(k.keys, ['editor'], () => this._type(hunks.slice(1), after, region), {
        ok: (s, f) => s.line === k.land && s.col === 1 && pageIs(f, s.top, after.lines),
        timeoutMs: STEP_HARD_MS,
        failKey: 'postEdit_errTyped'
      })
    );
  },

  _verify: function(want, region) {
    this._saving('postEdit_stepCheck');
    this._step(
      KEY_BOF,
      ['editor'],
      (s, f) =>
        this._read(f, { head: region.head, end: region.end }, (doc) =>
          docIs(doc, want) ? this._retitle(want.lines) : this._stop(i18n('postEdit_errTyped'))
        ),
      { ok: (s) => s.line === 1 && s.col === 1 && s.top === 0 }
    );
  },

  // 改標題：^X 之後的 t。PTT 只先記著，等 s 才跟內文一起存；標題欄放不下的字會默默不見 ⇒ 看到完整的新標題才按 ⏎。
  _retitle: function(lines) {
    const title = this._trip.retitle;
    if (!title) return this._commit();
    this._saving('postEdit_stepTitle');
    const failed = { failKey: 'postEdit_errTitle' };
    const leave = () =>
      this._step('\r', ['editor'], () => this._commit(), { ...failed, ok: (s, f) => s.col === 1 && pageIs(f, s.top, lines) });
    const type = () => this._step(titleKeys(title), ['title'], leave, { ...failed, ok: (s) => s.field === title });
    // 先回到行首：畫面往右捲著的時候，回到編輯器那一頁沒辦法核對。
    this._goto(this._pos.line, () => this._step(KEY_SAVE, ['save'], () => this._step('t\r', ['title'], type, failed)));
  },

  _commit: function() {
    this._saving('postEdit_stepSave');
    this._step(KEY_SAVE, ['save'], () => {
      this._trip.committing = true;
      // 只有真的寫進看板才會什麼都不說就回到列表（bbs.c#edit_post 的 FULLUPDATE）。
      this._step(
        's\r',
        ['list', 'article', 'raced', 'notice'],
        (s) => {
          this._trip.committing = false;
          if (s.kind === 'raced') return this._stop(i18n('postEdit_errChanged'));
          if (s.kind === 'notice') return this._refused(s.message);
          this._saved(this._trip.retitle);
        },
        { timeoutMs: SAVE_MS }
      );
    });
  },

  _saved: function(title) {
    this._trip.saved = true;
    // 列表上已經是新標題，照舊的找會認不得。
    if (title) this._anchor = { ...this._anchor, subject: subjectKey(title) };
    this._back();
  },

  // s⏎ 之後 PTT 說不行。沒改標題 ⇒ 沒存。有改標題 ⇒ 看按掉之後回到哪裡：編輯器＝沒存；列表＝內文已經存了，只有標題
  // 沒改成（bbs.c#edit_post：「文章已儲存，但標題未能修改」；看板維護中時換成別句話，所以不看字）。
  _refused: function(message) {
    const trip = this._trip;
    if (!trip.retitle) return this._stop(message);
    trip.committing = true;
    this._step(KEY_DISMISS, ['editor', 'list', 'article'], (s) => {
      trip.committing = false;
      if (s.kind === 'editor') return this._stop(message);
      trip.titleKept = true;
      this._saved(null);
    });
  },

  // 停手：說明原因、照原路退回文章。native ＝可以請使用者改用 PTT 的編輯器。
  _stop: function(message, native) {
    this._trip.result = { message: message, native: !!native };
    this._back();
  },

  // 一次只收掉眼前這一層，畫面換了才收下一層。
  _back: function() {
    const trip = this._trip;
    const facts = this._core.listSession.currentFacts();
    const now = classifyPostEditScreen(this._facts(facts));
    let keys = BACK_KEYS[now.kind];
    if (now.kind === 'article') {
      // 一開始就沒離開過的（E 沒有反應）請 pmore 重畫一次，好讀才會接回來。
      if (trip.backSteps) return this._finish(true);
      keys = '\f';
    }
    // 列表游標不綁文章：停著的還是這一篇才替使用者開回去（long_push_anchor.js 檔頭）。
    if (now.kind === 'list' && checkCursorAnchor(facts, this._anchor) === 'ok') keys = '\r';
    if (!keys || ++trip.backSteps > MAX_BACK_STEPS) return this._finish(false);
    const end = () => this.active && this._trip === trip && this._finish(false);
    this._core.commandQueue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_MS,
      hardTimeoutMs: STEP_HARD_MS,
      expect: (snapshot, f) => {
        const s = classifyPostEditScreen(this._facts(f));
        return s.kind !== 'other' && (keys === '\f' || s.kind !== now.kind || s.message !== now.message);
      },
      onDone: () => this.active && this._trip === trip && this._back(),
      onFail: end,
      onFlushed: end
    });
  },

  // landed：真的回到文章了，才還原閱讀位置。
  _finish: function(landed) {
    const trip = this._trip;
    const core = this._core;
    const rec = recordFor(core);
    this.active = false;
    rec.end(trip.bm, landed ? (trip.saved ? 'done' : 'cancel') : 'fail', { only: 'article' });
    rec.releaseExternal();
    this._result(trip, landed);
    const er = core.easyReading;
    if (er && er.onWireIdle) er.onWireIdle({ force: true });
  },

  _result: function(trip, landed) {
    if (trip.saved) {
      this._set(null);
      this._core.view.flashListHint(i18n(trip.titleKept ? 'postEdit_savedNoTitle' : 'postEdit_saved'), 5000);
      return;
    }
    if (trip.cancelled) return;
    const failed = trip.result && trip.result.message + (landed || trip.result.lost ? '' : ' ' + i18n('postEdit_notBack'));
    if (trip.saving) return this._set({ ...this._page('editing'), error: failed || i18n('postEdit_errScreen') });
    if (failed) return this._set({ phase: 'refused', message: failed, native: landed && trip.result.native });
    this._show();
  },

  // 讀完了，給使用者改。
  _show: function() {
    const { board, title, tail, parts } = this._doc;
    const texts = parts.map((p) => p.lines.join('\n'));
    this._set({ phase: 'editing', board: board, title: title, tail: tail, parts: parts, texts: texts, text: joinParts(parts, texts) });
  },

  // 斷線：佇列會通知在飛的那一步（onFlushed），這裡收沒有步驟在飛的情況。
  onDisconnect: function() {
    if (this.active) this._lost();
  }
};

export default PostEdit;
