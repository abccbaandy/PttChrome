// 修改、刪除自己的留言（新留言系統）：替使用者走完「文章 E → 我的留言 → 那一則 → 文字區」，原文交給輸入框，
// 按送出才換掉內容。刪除走同一條路到那一則為止，問過使用者才送 d。規則、畫面序列、為什麼這樣停手見 docs/comment-edit.md；畫面判讀在 comment_edit.js。
//
// 輸入框開著時 PTT 就停在文字區（使用者還沒按送出，什麼都沒改）⇒ 整段 active 都是 true，線路歸我們。
// 每一步都看到預期的畫面才走下一步；任何一步不對就照原路退回文章，使用者打的字留在框裡。

import { u2b } from './string_util';
import { i18n } from './i18n';
import { PAGE_STATE } from './screen_model';
import { isReversedCell } from './term_buf';
import { isLiveStatusRow } from './live_mode';
import { atPagerStatusRow } from './long_push_gate';
import { articleAnchor, checkCursorAnchor } from './long_push_anchor';
import { recordFor } from './reading_record';
import { holdWireWhile } from './wire_lease';
import { disconnectedNow, promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { LIVE_REPEAT_DECLINE } from './open_prompt';
import { KEY_ABORT, KEY_DISMISS } from './screen_dismiss';
import { waterballGuardKey } from './waterball_row';
import { classifyEditScreen, commentListRows, isGoneText, readArea, sameContent, stepToFloor, tidyComment } from './comment_edit';
import { classifyPostEditScreen } from './post_edit_doc';

const KEY_LEFT = '\x1b[D';
const KEY_PGUP = '\x1b[5~';
const STEP_MS = 5000;
const STEP_HARD_MS = 12000;
const MAX_LIST_STEPS = 60; // 一頁二十則 ⇒ 一千多則
const MAX_BACK_STEPS = 10;
const KIND = 'commentedit';
// 自己的文章上已經沒有自己的留言（別處刪掉了、看板不給改留言）⇒ E 不問、直接進文章的編輯器（bbs.c#edit_post）。
// 走到這幾張就照這樣退出來，什麼都不改。
const POST_EDIT_BACK = { abandon: 'y', editor: '\x11', markdown: 'q\r', paid: 'n\r' };

export function CommentEditSession(core, view, termBuf, queue) {
  this._core = core;
  this._view = view;
  this._termBuf = termBuf;
  this._queue = queue;
  this.active = false;
  // 框的狀態（null＝沒開）：{ phase: 'opening'|'editing'|'confirm'|'sending'|'closing'|'error', floor, deleting, text, message, fromPtt }
  this.state = null;
  this.onChange = null;
  this._reset();
  holdWireWhile(core, 'commentEdit', () => (this.active ? i18n('commentEdit_busy') : null));
}

CommentEditSession.prototype = {
  _reset: function() {
    this._floor = 0;
    this._userid = '';
    this._deleting = false;
    this._original = '';
    this._clears = 0;
    this._anchor = null;
    this._bookmark = null;
    this._facts = null;
    this._cancelled = false;
    this._pages = 0;
    this._backSteps = 0;
    this._after = null; // 退回文章之後要顯示的（error 狀態或提示字）
    this._committing = false; // 會改到留言的鍵送出去了、還沒看到回答
  },

  _emit: function(patch) {
    this.state = patch && Object.assign({ floor: this._floor, deleting: this._deleting, text: null, message: '', fromPtt: false }, patch);
    if (this.onChange) this.onChange(this.state);
  },

  // 現在開得起來嗎：回提示用的語系鍵，可以就回 null（同 LongPushSession.preflightBlock）。
  blocked: function() {
    const buf = this._termBuf;
    if (disconnectedNow(this._core)) return 'longPushError_disconnected';
    if (this.active || serializedOpHint(this._core)) return 'longPushError_busy';
    if (buf.pageState !== PAGE_STATE.READING) return 'longPushError_notArticle';
    const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
    if (isLiveStatusRow(last) || !atPagerStatusRow(last) || promptPendingNow(this._core)) return 'longPushError_busy';
    return null;
  },

  // 使用者按了「修改」「刪除」（選單、剛送出的留言下面的鈕）：開得起來就開，不行就說原因。
  openOrHint: function(target) {
    const blocked = this.blocked();
    if (blocked) this._view.flashListHint(i18n(blocked), 5000);
    else this.open(target);
  },

  // deleting：true＝刪除（停在 'confirm' 等使用者按刪除），否則是修改。
  open: function({ floor, userid, deleting }) {
    if (this.blocked()) return false;
    this._reset();
    this._floor = floor;
    this._userid = userid;
    this._deleting = !!deleting;
    this.active = true;
    // 書籤與標頭要在切到原生鏡像之前取（同 LongPushSession._prologue）。
    this._bookmark = recordFor(this._core).begin('long-push', { view: this._view, buf: this._termBuf });
    this._anchor = articleAnchor(this._headRows());
    const er = this._core.easyReading;
    if (er && er._enterFunctionMode) er._enterFunctionMode();
    for (const s of [this._core.listSession, this._core.boardListSession])
      if (s && s.beginExternalNavigation) s.beginExternalNavigation();
    this._emit({ phase: 'opening' });
    this._step({
      keys: waterballGuardKey(this._termBuf) + 'E',
      accept: (s) => s.kind === 'ownChoice' || s.kind === 'list' || s.kind === 'notice' || s.kind in POST_EDIT_BACK,
      done: (s) => (s.kind === 'ownChoice' ? this._chooseMine() : this._onList(s)),
      failKey: 'commentEdit_errNoEdit'
    });
    return true;
  },

  _headRows: function() {
    const buf = this._termBuf;
    const acc = buf.pageLines && buf.pageLines.length ? buf.pageLines : null;
    const out = [];
    for (let r = 0; r < Math.min(6, acc ? acc.length : buf.rows); ++r)
      out.push(acc ? buf.getRowText(r, 0, buf.cols, acc) : buf.getRowText(r, 0, buf.cols));
    return out;
  },

  _classify: function(rowTexts, curY) {
    const buf = this._termBuf;
    const post = classifyPostEditScreen({
      rowTexts: rowTexts,
      rows: buf.rows,
      curY: curY,
      curX: buf.cur_x,
      typing: buf.isEditorTypingNow()
    });
    return post.kind in POST_EDIT_BACK ? { kind: post.kind } : classifyEditScreen(rowTexts, buf.rows);
  },

  _step: function({ keys, accept, done, failKey, commits }) {
    this._committing = !!commits;
    this._queue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_MS,
      hardTimeoutMs: STEP_HARD_MS,
      expect: (snapshot, facts) => {
        const s = this._classify(facts.rowTexts, facts.curY);
        if (!accept(s, facts)) return false;
        this._facts = facts;
        this._committing = false;
        return s;
      },
      onDone: (s) => {
        if (!this.active) return;
        if (this._cancelled && !commits) return this._back(null);
        done(s);
      },
      onFail: () => {
        if (!this.active) return;
        this._facts = null;
        this._error(i18n(failKey || 'commentEdit_errScreen'));
      },
      onFlushed: () => {
        if (this.active) this._finish(this._errorState(i18n(commits ? 'commentEdit_errUnsure' : 'commentEdit_errScreen')));
      }
    });
  },

  _chooseMine: function() {
    this._step({
      keys: '2\r',
      accept: (s) => s.kind === 'list' || s.kind === 'notice',
      done: (s) => this._onList(s)
    });
  },

  _onList: function(s) {
    if (s.kind === 'notice') return this._error(s.message, true);
    if (s.kind !== 'list') return this._error(i18n('commentEdit_errNotFound'));
    const list = commentListRows(this._facts.rowTexts, this._facts.rows);
    const next = stepToFloor(list, this._floor, this._userid);
    if (!next || ++this._pages > MAX_LIST_STEPS) return this._error(i18n('commentEdit_errNotFound'));
    if (next.here) {
      const mine = list.find((r) => r.current);
      if (isGoneText(mine.text)) return this._error(i18n('commentEdit_errNotFound'));
      return this._deleting ? this._emit({ phase: 'confirm', text: mine.text }) : this._openArea();
    }
    const before = JSON.stringify(list);
    this._step({
      keys: next.keys,
      accept: (t, facts) => t.kind === 'list' && JSON.stringify(commentListRows(facts.rowTexts, facts.rows)) !== before,
      done: (t) => this._onList(t),
      failKey: 'commentEdit_errNotFound'
    });
  },

  _openArea: function() {
    this._step({
      keys: '\r',
      accept: (s) => s.kind === 'line' || s.kind === 'area' || s.kind === 'notice',
      done: (s) => {
        if (s.kind === 'notice') return this._error(s.message, true);
        if (s.kind === 'area') return this._onArea(s);
        this._step({ keys: '\t', accept: (t) => t.kind === 'area', done: (t) => this._onArea(t) });
      }
    });
  },

  _readArea: function(promptRow) {
    const buf = this._termBuf;
    return readArea(
      (y, x) => ({ ch: buf.lines[y][x].ch, rev: isReversedCell(buf.lines[y][x]) }),
      (y, from, to) => buf.getRowText(y, from, to),
      promptRow,
      buf.rows
    );
  },

  _onArea: function(s) {
    const area = this._readArea(s.row);
    if (!area) return this._error(i18n('commentEdit_errScreen'));
    this._original = area.text;
    this._clears = area.clears;
    this._emit({ phase: 'editing', text: area.text });
  },

  // 使用者按了送出。text 已經濾掉 PTT 打不出來的字；沒改就當取消。
  send: function(raw) {
    if (!this.active || !this.state || this.state.phase !== 'editing') return;
    const text = tidyComment(raw);
    if (!text) return;
    if (text === this._original) return this.cancel();
    this._emit({ phase: 'sending', text: text });
    // 整則換掉：回到開頭、每段一個 ^Y（多按只會響鈴），再打新內容；段落用 Enter。
    this._step({
      keys: KEY_PGUP + '\x19'.repeat(this._clears + 1) + text.split('\n').map((l) => u2b(l)).join('\r'),
      accept: (s) => {
        if (s.kind !== 'area') return false;
        const area = this._readArea(s.row);
        return !!area && sameContent(area.text, text);
      },
      done: () => this._submit(text),
      failKey: 'commentEdit_errTyped'
    });
  },

  _submit: function(text) {
    this._step({
      keys: '\x18',
      accept: (s) => s.kind === 'areaConfirm',
      done: () =>
        this._step({
          keys: 'y\r',
          commits: true,
          accept: (s, facts) => s.kind === 'notice' || s.kind === 'list' || facts.kind === 'clean-list',
          done: (s) => {
            if (s.kind !== 'notice') return this._error(i18n('commentEdit_errUnsure'));
            if (!/已修改(?:。|，)/.test(s.message)) return this._error(s.message, true);
            this._back({ hint: s.message, text: text });
          },
          failKey: 'commentEdit_errUnsure'
        })
    });
  },

  // 使用者在確認框按了刪除。游標還停在給他看的那一則才送 d；PTT 自己會再問一次，由我們答 y。
  remove: function() {
    if (!this.active || !this.state || this.state.phase !== 'confirm') return;
    const text = this.state.text;
    const now = commentListRows(this._liveRows(), this._termBuf.rows).find((r) => r.current);
    if (!now || now.floor !== this._floor || now.text !== text) return this._error(i18n('commentEdit_errScreen'));
    this._emit({ phase: 'sending', text: text });
    this._step({
      keys: 'd',
      accept: (s) => s.kind === 'deleteConfirm' || s.kind === 'notice',
      done: (s) => {
        if (s.kind === 'notice') return this._error(s.message, true);
        this._step({
          keys: 'y\r',
          commits: true,
          accept: (t) => t.kind === 'notice',
          done: (t) => (/已刪除。/.test(t.message) ? this._back({ hint: t.message }) : this._error(t.message, true)),
          failKey: 'commentEdit_errUnsure'
        });
      }
    });
  },

  _liveRows: function() {
    const buf = this._termBuf;
    const out = [];
    for (let y = 0; y < buf.rows; ++y) out.push(buf.getRowText(y, 0, buf.cols));
    return out;
  },

  // 取消（輸入框的取消鈕）。開到一半：等這一步回來再退；送出途中不給取消；錯誤框：關掉。
  cancel: function() {
    if (!this.state) return;
    if (this.state.phase === 'error') return this._emit(null);
    if (this.state.phase === 'opening') this._cancelled = true;
    if (this.state.phase === 'editing' || this.state.phase === 'confirm') this._back(null);
  },

  _errorState: function(message, fromPtt) {
    const s = this.state || {};
    return { error: { phase: 'error', text: s.text, message: message, fromPtt: !!fromPtt } };
  },

  _error: function(message, fromPtt) {
    if (this._cancelled) return this._back(null);
    this._back(this._errorState(message, fromPtt));
  },

  // 照原路退回文章：一次只收掉眼前這一層，畫面換了才收下一層。
  _back: function(after) {
    this._after = after;
    this._emit({ phase: 'closing', text: this.state && this.state.text });
    this._backStep(this._facts ? this._facts.kind : null);
  },

  _backStep: function(factsKind) {
    const buf = this._termBuf;
    const rowTexts = this._liveRows();
    const now = this._classify(rowTexts, buf.cur_y);
    const inArticle = atPagerStatusRow(rowTexts[buf.rows - 1]);
    const onList = now.kind === 'other' && factsKind === 'clean-list';
    let keys = {
      ...POST_EDIT_BACK,
      notice: KEY_DISMISS,
      ownChoice: 'q\r',
      areaConfirm: 'q\r',
      giveUp: 'y\r',
      deleteConfirm: 'n\r',
      area: KEY_ABORT,
      line: KEY_ABORT,
      list: KEY_LEFT,
      liveRepeat: LIVE_REPEAT_DECLINE
    }[now.kind];
    if (!keys && inArticle) {
      // 已經回到文章；一開始就沒離開過的（E 沒反應）請 pmore 重畫一次，好讀才會接回來。
      if (this._backSteps) return this._finish(this._after, true);
      keys = '\f';
    }
    // 列表游標不綁文章：停著的還是這一篇才替使用者開回去（long_push_anchor.js 檔頭）。
    if (!keys && onList && checkCursorAnchor(this._facts, this._anchor) === 'ok') keys = '\r';
    if (!keys || ++this._backSteps > MAX_BACK_STEPS) return this._finish(this._after, false);
    const wanted = keys === '\f';
    this._queue.enqueue({
      kind: KIND,
      keys: keys,
      fullRepaint: false,
      probe: false,
      timeoutMs: STEP_MS,
      hardTimeoutMs: STEP_HARD_MS,
      expect: (snapshot, facts) => {
        const s = this._classify(facts.rowTexts, facts.curY);
        const moved =
          s.kind !== now.kind ||
          s.message !== now.message ||
          (s.kind === 'other' && (wanted || facts.kind !== 'clean-list' || !onList));
        if (!moved || (s.kind === 'other' && facts.kind !== 'clean-list' && !atPagerStatusRow(facts.rowTexts[facts.rows - 1])))
          return false;
        this._facts = facts;
        return { kind: facts.kind };
      },
      onDone: (r) => this.active && this._backStep(r.kind),
      onFail: () => this.active && this._finish(this._after, false),
      onFlushed: () => this.active && this._finish(this._after, false)
    });
  },

  // after：null＝安靜收工；{ hint }＝改好了；{ error }＝錯誤框。landed：真的回到文章才還原閱讀位置。
  _finish: function(after, landed) {
    const rec = recordFor(this._core);
    rec.end(this._bookmark || { feature: 'long-push' }, landed ? 'cancel' : 'fail', {
      only: 'article',
      article: { lineIndex: this._bookmark && this._bookmark.article ? this._bookmark.article.lineIndex : null }
    });
    rec.releaseExternal();
    this.active = false;
    this._emit((after && after.error) || null);
    if (after && after.hint && this._view.flashListHint) this._view.flashListHint(after.hint, 5000);
    // 輸入框開著時佇列是空的，自動翻頁被擋下來也不會自己醒（同 LongPushSession._releaseWire）。
    const er = this._core.easyReading;
    if (er && er.onWireIdle) er.onWireIdle({ force: true });
  },

  onDisconnect: function() {
    if (!this.active) return;
    // 已經在退回文章的路上 ⇒ 結果早就知道了，照那個說。
    const leaving = this.state && this.state.phase === 'closing';
    const message = this._committing ? 'commentEdit_errUnsure' : 'longPushError_disconnected';
    this._finish(leaving ? this._after : this._errorState(i18n(message)), false);
    this._queue.flushKind(KIND);
  }
};

export default CommentEditSession;
