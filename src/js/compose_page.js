// 「寫文章」頁的控制器（pref enableComposePage，設計見 docs/compose-page.md；畫面在 components/ComposePage）。
//
// 文章在自己的頁面寫，邊寫邊存成草稿（compose_drafts.js），不必先進 PTT 的編輯器、沒連線也能寫。
// 這支只管「開著哪一篇、存了沒」：
//   1. **寫的時候一個 byte 都不送**：開頁、寫、存、複製都不碰連線；只有確認「發出去」之後才由 compose_post.js 送鍵。
//   2. **關掉不會丟字**：停手 SAVE_DELAY_MS 就存；關頁、換一篇、分頁切走或關掉的當下先把還沒存的存起來。
//      存不進去的（容量滿、草稿滿了）離開時留在記憶體（_unsaved，可以不只一篇），清單照樣列出、重開還在。
//   3. 看板名稱只在文章列表開頁時帶入（畫面第一列認得出看板名），認不出就留白給使用者填。

import { readEffectivePrefs } from './pref_storage';
import { BOARD_RE } from './aid_codec';
import { boardNameFromKey, parseBoardKey } from './screen_titles';
import { newDraft, readDrafts, removeDraft, saveDraft, draftIsEmpty } from './compose_drafts';
import { ComposePost, postProblem, preparePost } from './compose_post';
import { buildReplyQuote, toggleQuote } from './compose_reply';
import { currentMail, newMail, sameMail } from './compose_mail';
import { PAGE_STATE } from './screen_model';
import { i18n } from './i18n';

export const SAVE_DELAY_MS = 400;

const CLOSED = Object.freeze({ open: false, draft: null, drafts: [], replyTo: null, save: null, removed: null, post: null });

export function ComposePage(core, deps) {
  this._core = core;
  this._now = (deps && deps.now) || (() => Date.now());
  this._listeners = new Set();
  // draft：正在寫的那一篇；null ＝停在草稿清單。
  // save：{ result, at }（compose_drafts.saveDraft 的結果）；null ＝這一篇還沒存過。
  // removed：剛刪掉的那一篇（復原用）。
  // replyTo：開頁當下在讀的那一篇 { board, aid, title }、那一封信 { mail, title }（可以回它）；認不出 ⇒ null。
  // post：發文走到哪。null ＝沒在發；{ phase: 'confirm' | 'running' | 'done' | 'failed', message, note }。
  this._state = CLOSED;
  this._timer = null;
  this._unsaved = new Map(); // id → 草稿
  this._knownAt = new Map(); // id → 這一頁上次讀到或寫進去的那一版（saveDraft 的 knownAt）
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

  // 正在讀、可以回的那一篇：要好讀的累積頁（引言從那裡來）、認得出 #AID（發的時候靠它回到同一篇）。
  _replyTarget: function() {
    const core = this._core;
    const buf = core.buf;
    const nav = core.aidNavigation;
    const view = core.view;
    const mail = currentMail(core);
    if (mail) return { mail: mail, title: mail.title };
    if (!buf || buf.pageState !== PAGE_STATE.READING || !(buf.pageLines || []).length || !view || !view._articleTitle) return null;
    const own = nav && typeof nav.findLocalPostAid === 'function' ? nav.findLocalPostAid() : null;
    if (!own || !BOARD_RE.test(own.board)) return null;
    return { board: own.board, aid: own.aid, title: view._articleTitle.trim() };
  },

  get posting() {
    return !!this._state.post && this._state.post.phase === 'running';
  },

  // 有草稿、或正在讀一篇可以回的文章就先列出來（接著寫、回這篇、寫新的），都沒有就直接開一篇新的。
  open: function() {
    if (this._state.open || !this.available()) return false;
    const drafts = this._list();
    const replyTo = this._replyTarget();
    this._set({ open: true, drafts: drafts, draft: null, replyTo: replyTo, save: null, removed: null });
    if (!drafts.length && !replyTo) {
      const buf = this._core.buf;
      if (buf && buf.isMailListScreen && buf.isMailListScreen()) this.startNewMail('');
      else this.startNew();
    }
    return true;
  },

  // 寫一封新的信（docs/compose-page.md「寫一封新的信」）。to 空白＝還不知道寄給誰（信箱的「寫信」）。
  // 寫到一半還沒寄的：同一個人 ⇒ 接著寫；沒指定人 ⇒ 先列清單讓使用者挑。
  openNewMail: function(to) {
    if (this._state.open || !this.available()) return false;
    const drafts = this._list();
    const waiting = drafts.filter((d) => !d.postedAt && d.mail && d.mail.fresh);
    const kept = to && waiting.find((d) => d.mail.to.toLowerCase() === to.toLowerCase());
    this._set({ open: true, drafts: drafts, draft: null, replyTo: null, save: null, removed: null });
    if (kept) this.openDraft(kept.id);
    else if (to || !waiting.length) this.startNewMail(to || '');
    return true;
  },

  // 讀信時按「回信」：直接開這封信的回信；寫到一半的接著寫。認不出是哪一封、功能關掉 ⇒ false，呼叫端照舊送 y。
  openMailReply: function() {
    const mail = currentMail(this._core);
    if (!mail || this._state.open || !this.available()) return false;
    const kept = this._list().find((d) => !d.postedAt && sameMail(d.mail, mail));
    this._set({ open: true, drafts: this._list(), draft: null, replyTo: { mail: mail, title: mail.title }, save: null, removed: null });
    if (kept) this.openDraft(kept.id);
    else this.startReply();
    return true;
  },

  close: function() {
    if (!this._state.open || this.posting) return;
    this._leave();
    this._set(CLOSED);
  },

  _list: function() {
    const kept = this._unsaved;
    return [...kept.values()].reverse().concat(readDrafts().filter((d) => !kept.has(d.id)));
  },

  _save: function(d) {
    const result = saveDraft(d, this._knownAt.get(d.id));
    if (result === 'ok') this._knownAt.set(d.id, d.at);
    return result;
  },

  // 離開正在寫的這一篇（換一篇、回清單、關頁）之前。
  _leave: function() {
    this.flush();
    const d = this._state.draft;
    if (!d) return;
    const save = this._state.save;
    this._unsaved.delete(d.id);
    if (!draftIsEmpty(d) && save && save.result !== 'ok') this._unsaved.set(d.id, d);
  },

  startNew: function() {
    this._leave();
    this._set({ draft: newDraft(this._now(), { board: this._boardNow() }), save: null, removed: null, post: null });
  },

  startNewMail: function(to) {
    this._leave();
    this._set({ draft: Object.assign(newDraft(this._now()), { mail: newMail(to) }), save: null, removed: null, post: null });
  },

  // 新的信改收信人（回信的收信人由那封信決定，改不了）。
  editTo: function(to) {
    const d = this._state.draft;
    if (d && d.mail && d.mail.fresh) this.edit({ mail: newMail(to.trim()) });
  },

  // 回正在讀的那一篇：標題照 PTT 的「Re: 」，內文先放好引言（使用者自己刪改）。引言只有好讀已經讀到的部分。
  startReply: function() {
    const t = this._state.replyTo;
    if (!t) return;
    const same = this._replyTarget();
    if (!same || same.aid !== t.aid || (t.mail && !sameMail(same.mail, t.mail))) {
      this._set({ replyTo: null });
      return;
    }
    const buf = this._core.buf;
    const rows = buf.pageLines.map((_, r) => buf.getRowText(r, 0, buf.cols, buf.pageLines));
    const quote = buildReplyQuote(rows, buf.cols).join('\n');
    this._leave();
    const draft = Object.assign(
      newDraft(this._now(), { board: t.board }),
      { title: 'Re: ' + t.title.replace(/^(Re:\s*)+/i, ''), body: quote ? quote + '\n\n' : '' },
      t.mail ? { mail: Object.assign({ quote: quote }, t.mail) } : { reply: { aid: t.aid, quote: quote } }
    );
    this._set({ draft: draft, save: null, removed: null, post: null });
  },

  toggleQuote: function() {
    const d = this._state.draft;
    const from = d && (d.reply || d.mail);
    if (from && from.quote) this.edit({ body: toggleQuote(d.body, from.quote) });
  },

  openDraft: function(id) {
    this._leave();
    const d = this._list().find((x) => x.id === id);
    if (!d) this.showList();
    else {
      const result = this._unsaved.has(id) ? this._save(d) : 'ok';
      if (result === 'ok') this._knownAt.set(id, d.at);
      this._set({ draft: d, save: { result: result, at: d.at }, removed: null, post: null });
    }
  },

  showList: function() {
    this._leave();
    this._set({ draft: null, drafts: this._list(), save: null, post: null });
  },

  // patch：{ board?, kind?, title?, body?, mail? }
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
    const result = this._save(d);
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
          this._save(posted);
          const message = d.mail
            ? i18n('compose_mailed').replace('#to#', () => d.mail.to)
            : i18n('compose_posted').replace('#board#', () => d.board.trim());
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
    this._unsaved.delete(id);
    removeDraft(id);
    // 剛騰出位子：之前存不進去的再試一次。
    for (const u of this._unsaved.values()) if (this._save(u) === 'ok') this._unsaved.delete(u.id);
    this._set({ drafts: this._list(), removed: d || null });
  },

  undoRemove: function() {
    const d = this._state.removed;
    if (!d || draftIsEmpty(d)) return;
    // 位子可能已經被別篇補走：存不進去就跟其他還沒存的一樣留在清單上，不可以按了沒反應。
    if (saveDraft(d) !== 'ok') this._unsaved.set(d.id, d);
    this._set({ drafts: this._list(), removed: null });
  }
};

export default ComposePage;
