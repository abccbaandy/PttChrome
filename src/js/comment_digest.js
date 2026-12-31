// 「整理留言」（pref enableCommentDigest，預設關；設計見 docs/comment-digest.md，改之前先讀）：文章工具側欄的
// 一顆按鈕，用裝置端 AI 把留言整理成幾個重點，每一點都能點回原本的留言。
//   1. **按了才做、一個 byte 都不送**：只讀好讀的累積頁，推論在瀏覽器裡（prompt_api.js），不連外。
//   2. **出現條件**：AI 總開關＋本功能都開、availability() 是 'available'、好讀文章、不是手機。
//   3. 換文章、關框、離開文章、再按一次都會中止；結果只留在記憶體。
import { destroyPromptApi, promptApiAvailability, promptOnce, promptRoom } from './prompt_api';
import { readEffectivePrefs } from './pref_storage';
import { HINT_ERROR } from './status_hint';
import { i18n } from './i18n';
import {
  buildDigestPrompt,
  buildEntries,
  collectComments,
  commentCount,
  digestSchema,
  digestSystemPrompt,
  fitEntries,
  parseDigestReply,
} from './comment_digest_logic';

// prompt_api 的 session key：任務框架跟另外兩個 AI 功能不同，各自獨立。
const KEY = 'digest';
// 一次讀幾百則，比另外兩個功能（一段、一行）久得多；使用者隨時按得停。
const TIMEOUT_MS = 120000;
// 留給回覆的 token（5 點 × 一句話＋樓號）。
const OUTPUT_RESERVE = 1000;
const CACHE_LIMIT = 20;

// 一次推論。回傳 { points, used, prompt, raw, ms, error }；失敗、整理不出來 ⇒ points 是 null。
export async function digestComments({ title, entries }, opts = {}) {
  const started = Date.now();
  const out = { points: null, used: 0, prompt: null, raw: null };
  const responseConstraint = digestSchema();
  try {
    let picked = [];
    out.raw = await promptOnce(
      KEY,
      digestSystemPrompt(),
      async (session) => {
        const { room, measure } = promptRoom(session, { responseConstraint });
        picked = await fitEntries(entries, { title, room: room && room - OUTPUT_RESERVE, measure });
        if (!picked.length) throw new Error('no room');
        out.used = commentCount(picked);
        out.prompt = buildDigestPrompt(picked, title);
        return out.prompt;
      },
      { responseConstraint, timeoutMs: TIMEOUT_MS, signal: opts.signal },
    );
    out.points = parseDigestReply(out.raw, picked);
  } catch (e) {
    out.error = (e && e.message) || String(e);
  }
  out.ms = Date.now() - started;
  return out;
}

// status：'idle' 沒開框｜'running'｜'done'（points）｜'failed'（reason：'none' 整理不出來｜'reading' 文章還在讀｜
// 'empty' 沒有留言）。total／used＝這篇幾則、送進去幾則；complete＝文章讀到最後了。
const CLOSED = { status: 'idle', reason: null, points: null, total: 0, used: 0, complete: true };

export function CommentDigest(core) {
  this._core = core;
  this._listeners = new Set();
  this._state = Object.assign({ available: false }, CLOSED);
  this._cache = new Map(); // 內容鍵 → 做好的那一份（同一篇、同樣幾則）
  this._run = null; // 進行中的 AbortController
  this._inst = null;
  this._probe = null; // 'pending'｜availability()；null＝要重問
  // 最近一次送出去的提示詞與模型原始回覆（只在記憶體）：dev build 在 console 看 `__app.commentDigest.last`。
  this.last = null;
  const self = this;
  this._onSettle = function() {
    self._onSettled();
  };
  if (core.buf && core.buf.addEventListener)
    core.buf.addEventListener('screenSettled', this._onSettle, {
      feature: 'enableCommentDigest',
      disable: () => self._leave(),
    });
}

CommentDigest.prototype = {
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
    if (Object.keys(patch).every((k) => patch[k] === this._state[k])) return;
    const next = (this._state = Object.assign({}, this._state, patch));
    this._listeners.forEach(function(fn) {
      fn(next);
    });
  },

  _abort: function() {
    const run = this._run;
    this._run = null;
    if (run) run.abort();
  },

  _leave: function() {
    this.close();
    this._set({ available: false });
  },

  _onSettled: function() {
    const core = this._core;
    const prefs = readEffectivePrefs();
    const tools = core.articleTools;
    if (!prefs.enableAi || !prefs.enableCommentDigest) {
      this._probe = null;
      this._leave();
      return;
    }
    if (core.mobile || !tools || !tools._inEasyArticle()) {
      this._leave();
      return;
    }
    const inst = (core.view || {})._articleInstanceId;
    if (inst !== this._inst) {
      this._inst = inst;
      this.close();
      // 模型可能剛在設定頁下載好：每進一篇再問一次（availability() 不會觸發下載）。
      if (this._probe !== 'available' && this._probe !== 'pending') this._probe = null;
    }
    if (this._probe === null) this._ask();
    else this._set({ available: this._probe === 'available' });
  },

  _ask: function() {
    const self = this;
    this._probe = 'pending';
    promptApiAvailability().then(function(a) {
      if (self._probe !== 'pending') return; // 問到一半關掉了
      self._probe = a;
      const buf = self._core.buf;
      if (buf.isListenerDisabled && buf.isListenerDisabled(self._onSettle)) return;
      self._onSettled();
    });
  },

  // 現在這篇讀進來的留言；反向讀取中（中間還有一段沒讀到，樓號數不準）⇒ null。
  _read: function() {
    const { buf, view, easyReading: er } = this._core;
    if (er._reverse) return null;
    const acc = buf.pageLines || [];
    const lines = [];
    for (let r = 0; r < acc.length; ++r) lines.push(buf.getRowText(r, 0, buf.cols, acc));
    const { title, comments } = collectComments(lines, view.blacklist);
    const last = comments[comments.length - 1];
    return {
      title,
      comments,
      entries: buildEntries(comments),
      complete: !!er.easyReadingReachedPageEnd,
      // 同一篇（檔頭三列）、同樣幾則、最後一則在同一列 ⇒ 同一份結果，離開再進來也認得（列號要對得上才點得到原文）。
      key: lines.slice(0, 3).concat(comments.length, last ? last.row + ' ' + last.text : '').join('\n'),
    };
  },

  // again：不用留著的那一份（模型每次答的不一定一樣）。進行中再按 ⇒ 先中止上一次。
  start: function(again) {
    if (!this._state.available) return;
    this._abort();
    const input = this._read();
    if (!input || !input.entries.length) {
      this._set(Object.assign({}, CLOSED, { status: 'failed', reason: input ? 'empty' : 'reading' }));
      return;
    }
    const kept = !again && this._cache.get(input.key);
    if (kept) {
      // 上次可能還沒讀完；現在讀完了、留言一則都沒多 ⇒ 就是整篇的。
      this._set(Object.assign({}, kept, { complete: input.complete }));
      return;
    }
    const total = input.comments.length;
    const run = (this._run = new AbortController());
    this._set(Object.assign({}, CLOSED, { status: 'running', total, complete: input.complete }));
    const self = this;
    digestComments(input, { signal: run.signal }).then(function(r) {
      if (self._run !== run) return; // 中止了、換了一篇
      self._run = null;
      self.last = r;
      const done = Object.assign({}, CLOSED, {
        status: r.points ? 'done' : 'failed',
        reason: r.points ? null : 'none',
        points: r.points,
        total,
        used: r.used,
        complete: input.complete,
      });
      if (r.points) {
        self._cache.delete(input.key);
        self._cache.set(input.key, done);
        if (self._cache.size > CACHE_LIMIT) self._cache.delete(self._cache.keys().next().value);
      }
      self._set(done);
    });
  },

  // 停止、關框。模型佔記憶體 ⇒ session 一起放掉，下次按再開（同一篇的結果還留著）。
  close: function() {
    this._abort();
    destroyPromptApi(KEY);
    this._set(CLOSED);
  },

  jumpTo: function(row) {
    const { floorJump, view } = this._core;
    if (floorJump && floorJump.showRow(row)) return true;
    // 「只看這個人」篩掉的、列還沒畫出來的。
    if (view && view.flashListHint) view.flashListHint(i18n('digest_floorHidden'), 2500, HINT_ERROR);
    return false;
  },
};

export default CommentDigest;
