// 「寫文章」頁的控制器（pref enableComposePage，設計見 docs/compose-page.md；畫面在 components/ComposePage）。
//
// 文章在自己的頁面寫，邊寫邊存成草稿（compose_drafts.js），不必先進 PTT 的編輯器、沒連線也能寫。
// 這支只管「開著哪一篇、存了沒」：
//   1. **寫的時候一個 byte 都不送**：開頁、寫、存、複製都不碰連線；只有確認「發出去」之後才由 compose_post.js 送鍵。
//   2. **關掉不會丟字**：停手 SAVE_DELAY_MS 就存；關頁、換一篇、分頁切走或關掉的當下先把還沒存的存起來。
//      存不進去的那一篇（容量滿、草稿滿了）離開時留在記憶體（_unsaved），清單照樣列出、重開還在。
//   3. 看板名稱只在文章列表開頁時帶入（畫面第一列認得出看板名），認不出就留白給使用者填。

import { readEffectivePrefs } from './pref_storage';
import { BOARD_RE } from './aid_codec';
import { boardNameFromKey, parseBoardKey } from './screen_titles';
import { newDraft, readDrafts, removeDraft, saveDraft, draftIsEmpty } from './compose_drafts';
import { ComposePost, postProblem, preparePost } from './compose_post';
import { i18n } from './i18n';

export const SAVE_DELAY_MS = 400;

const CLOSED = Object.freeze({ open: false, draft: null, drafts: [], save: null, removed: null, post: null });

export function ComposePage(core, deps) {
  this._core = core;
  this._now = (deps && deps.now) || (() => Date.now());
  this._listeners = new Set();
  // draft：正在寫的那一篇；null ＝停在草稿清單。
  // save：{ result, at }（compose_drafts.saveDraft 的結果）；null ＝這一篇還沒存過。
  // removed：剛刪掉的那一篇（復原用）。
  // post：發文走到哪。null ＝沒在發；{ phase: 'confirm' | 'running' | 'done' | 'failed', message, note }。
  this._state = CLOSED;
  this._timer = null;
  this._unsaved = null;
  this._poster = new ComposePost(core);
  const flush = () => this.flush();
  if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flush();
    });
  }
}

ComposePage.prototype = {
  get state() {
    return this._state;
  },

  onChange: function(fn) {
    this._listeners.add(fn);
    fn(this._state);
    return () => this._listeners.delete(fn);
  },

  _set: function(patch) {
    this._state = Object.assign({}, this._state, patch);
    this._listeners.forEach((fn) => fn(this._state));
  },

  available: function() {
    return !!readEffectivePrefs().enableComposePage;
  },

  // 現在這個畫面的看板（文章列表、文章好讀底下的那一列也行）；認不出 ⇒ ''。
  _boardNow: function() {
    const buf = this._core.buf;
    if (!buf || typeof buf.getRowText !== 'function') return '';
    const name = boardNameFromKey(parseBoardKey(buf.getRowText(0, 0, buf.cols)));
    return name && BOARD_RE.test(name) ? name : '';
  },

  get posting() {
    return !!this._state.post && this._state.post.phase === 'running';
  },

  // 有草稿就先列出來（可能是要接著寫），沒有就直接開一篇新的。
  open: function() {
    if (this._state.open || !this.available()) return false;
    const drafts = this._list();
    this._set({ open: true, drafts: drafts, draft: null, save: null, removed: null });
    if (!drafts.length) this.startNew();
    return true;
  },

  close: function() {
    if (!this._state.open || this.posting) return;
    this._leave();
    this._set(CLOSED);
  },

  _list: function() {
    const u = this._unsaved;
    return u ? [u].concat(readDrafts().filter((d) => d.id !== u.id)) : readDrafts();
  },

  // 離開正在寫的這一篇（換一篇、回清單、關頁）之前。
  _leave: function() {
    this.flush();
    const d = this._state.draft;
    if (!d) return;
    const save = this._state.save;
    if (!draftIsEmpty(d) && save && save.result !== 'ok') this._unsaved = d;
    else if (this._unsaved && this._unsaved.id === d.id) this._unsaved = null;
  },

  startNew: function() {
    this._leave();
    this._set({ draft: newDraft(this._now(), { board: this._boardNow() }), save: null, removed: null, post: null });
  },

  openDraft: function(id) {
    this._leave();
    const d = this._list().find((x) => x.id === id);
    if (!d) this.showList();
    else {
      const result = d === this._unsaved ? saveDraft(d) : 'ok';
      this._set({ draft: d, save: { result: result, at: d.at }, removed: null, post: null });
    }
  },

  showList: function() {
    this._leave();
    this._set({ draft: null, drafts: this._list(), save: null, post: null });
  },

  // patch：{ board?, kind?, title?, body? }
  edit: function(patch) {
    const d = this._state.draft;
    if (!d || this.posting) return;
    // 發出去之後又改 ⇒ 是新的一份稿子，不再算已發出。
    this._set({ draft: Object.assign({}, d, patch, { at: this._now(), postedAt: 0 }), post: null });
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), SAVE_DELAY_MS);
  },

  // 還沒存的現在存。沒有等著存的 ⇒ 不動（別的分頁可能剛把這篇刪了，不要寫回去）。
  flush: function() {
    if (this._timer == null) return;
    clearTimeout(this._timer);
    this._timer = null;
    const d = this._state.draft;
    if (!d) return;
    const result = saveDraft(d);
    this._set({ save: result === 'removed' ? null : { result: result, at: d.at }, drafts: this._list() });
  },

  // 按「發到〇〇板」：先問一次（用使用者的帳號公開貼出去，收不回來）。填得不夠當場說。
  askPost: function() {
    const d = this._state.draft;
    if (!d || this.posting) return;
    this.flush();
    const problem = postProblem(preparePost(d));
    this._set({ post: problem ? { phase: 'failed', message: i18n(problem), note: '' } : { phase: 'confirm' } });
  },

  cancelPost: function() {
    if (!this.posting) this._set({ post: null });
  },

  confirmPost: function() {
    const d = this._state.draft;
    if (!d || !this._state.post || this._state.post.phase !== 'confirm') return;
    this._set({ post: { phase: 'running', message: '', note: '' } });
    this._poster.start(
      d,
      (key) => this._set({ post: { phase: 'running', message: i18n(key), note: '' } }),
      (r) => {
        if (r.ok) {
          const posted = Object.assign({}, d, { postedAt: this._now() });
          saveDraft(posted);
          const message = i18n('compose_posted').replace('#board#', () => d.board.trim());
          this._set({ draft: posted, drafts: this._list(), post: { phase: 'done', message: message, note: '' } });
          return;
        }
        const note = r.unsure ? '' : i18n(r.takeover ? 'compose_failTakeover' : 'compose_failKept');
        this._set({ post: { phase: 'failed', message: r.message, note: note } });
      }
    );
  },

  onDisconnect: function() {
    this._poster.onDisconnect();
  },

  remove: function(id) {
    const d = this._list().find((x) => x.id === id);
    if (this._unsaved && this._unsaved.id === id) this._unsaved = null;
    removeDraft(id);
    // 剛騰出位子：之前存不進去的那一篇再試一次。
    if (this._unsaved && saveDraft(this._unsaved) === 'ok') this._unsaved = null;
    this._set({ drafts: this._list(), removed: d || null });
  },

  undoRemove: function() {
    const d = this._state.removed;
    if (!d || draftIsEmpty(d)) return;
    if (saveDraft(d) !== 'ok') return;
    this._set({ drafts: this._list(), removed: null });
  }
};

export default ComposePage;
