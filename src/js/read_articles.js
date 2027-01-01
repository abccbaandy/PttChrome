// 搜尋讀過的文章（pref enableReadArticleSearch，預設開）：好讀看過的文章把文字（內文＋推文）自動記在
// 這台裝置，指令面板打字找得到。設計見 docs/read-article-search.md —— 改這支之前先讀它。
//
// 三條規則：
//   1. **一個 byte 都不送**：文字取自好讀已經累積的整頁（buf.pageLines），身分取自文末網址列
//      （aid_navigation.findLocalPostAid，跟最近讀過同一條）；讀不到網址列（站內信、還沒讀到文末）就不記。
//   2. 讀的時候只把新的列轉成文字（每次 settle 幾十列），閒下來才寫 IndexedDB；離開文章、切到背景時馬上寫。
//   3. 開回去走最近讀過同一條（recentArticles.open）。
// 各帳號分開（同最近讀過）：搜尋與清單只給現在登入的帳號讀過的；設定頁的「已記 N 篇」與「清空」是整台裝置的。
import { ReadArticlesStore, readAt } from './read_articles_store';
import { defaultStorage, readJson, writeJson } from './user_data';
import { readQueryTerms } from './read_article_match';
import { recentKey } from './recent_articles';
import { readEffectivePrefs } from './pref_storage';
import { screenOf } from './screen_model';

// 內容停止變多這麼久才寫（自動往下讀的途中不必每頁寫一次）。
export const WRITE_IDLE_MS = 3000;
// 一篇最多記幾個字：超長文（上萬則推文）只記前面這些。
export const READ_TEXT_MAX = 400000;
export const READ_SEARCH_LIMIT = 8;

export class ReadArticles {
  constructor(core, store, now, storage = defaultStorage()) {
    this._core = core;
    this._storage = storage;
    this._store = store || new ReadArticlesStore();
    this._now = now || Date.now;
    // 正在讀的這篇：{ key, board, aid, title, inst, rows, lines, dirty }。
    this._cur = null;
    this._timer = null;
    this._searchId = 0;
    this._onSettle = () => this._onSettled();
    if (core && core.buf && core.buf.addEventListener)
      core.buf.addEventListener('screenSettled', this._onSettle, {
        feature: 'enableReadArticleSearch',
        disable: () => this._drop()
      });
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') this.flush();
      });
  }

  enabled() {
    return !!readEffectivePrefs().enableReadArticleSearch;
  }

  // 現在登入的帳號；還沒登入 ⇒ 最近讀過認得的上一個帳號（離線時照樣搜得到）。都不知道 ⇒ ''。
  _account() {
    const { view, recentArticles } = this._core;
    return String((view && view._selfId) || (recentArticles && recentArticles.account && recentArticles.account()) || this._legacy() || '').toLowerCase();
  }

  // 分帳號之前記的算誰的：更新後第一個登入的帳號（同最近讀過）。只記名字，不必重寫每一筆。
  _legacy() {
    return readJson('readArticlesLegacyOwner', this._storage) || '';
  }

  _claim() {
    const id = this._core.view && this._core.view._selfId;
    if (!id || this._claimed) return;
    this._claimed = true;
    if (!this._legacy()) writeJson('readArticlesLegacyOwner', String(id).toLowerCase(), this._storage);
  }

  _readWhen() {
    const account = this._account();
    const legacy = this._legacy();
    return (rec) => readAt(rec, account, legacy);
  }

  _drop() {
    clearTimeout(this._timer);
    this._timer = null;
    this._cur = null;
  }

  _onSettled() {
    if (!this.enabled()) {
      this._drop();
      return;
    }
    this._claim();
    const { buf, view, aidNavigation } = this._core;
    const inst = (view || {})._articleInstanceId;
    if (this._cur && (this._cur.inst !== inst || !screenOf(buf).inArticle)) {
      this.flush();
      this._cur = null;
    }
    const rows = buf.pageLines;
    if (!screenOf(buf).inArticle || !view || !view.useEasyReadingMode || !rows || !rows.length) return;
    if (!this._cur) {
      const hit = aidNavigation && aidNavigation.findLocalPostAid ? aidNavigation.findLocalPostAid() : null;
      const key = hit && recentKey(hit.board, hit.aid);
      if (!key) return;
      this._cur = { key, owner: this._account(), board: hit.board, aid: hit.aid, title: '', inst, rows: [], lines: [], dirty: false };
    }
    this._cur.title = view._articleTitle || this._cur.title;
    if (this._sync(rows)) {
      this._cur.dirty = true;
      clearTimeout(this._timer);
      this._timer = setTimeout(() => this.flush(), WRITE_IDLE_MS);
    }
  }

  // 累積頁的列物件不會原地改（改了就是新的物件，screen_annotate_cache.js）⇒ 比參考就知道哪些列要重轉。
  _sync(rows) {
    const c = this._cur;
    if (rows === c.rows) return false;
    const { buf } = this._core;
    let changed = rows.length !== c.rows.length;
    const lines = new Array(rows.length);
    for (let i = 0; i < rows.length; ++i) {
      if (rows[i] === c.rows[i]) lines[i] = c.lines[i];
      else {
        lines[i] = buf.getRowText(i, 0, buf.cols, rows).replace(/\s+$/, '');
        changed = changed || lines[i] !== c.lines[i];
      }
    }
    c.rows = rows;
    c.lines = lines;
    return changed;
  }

  // 有還沒寫的就寫。回 Promise（測試等它）。
  flush() {
    clearTimeout(this._timer);
    this._timer = null;
    const c = this._cur;
    if (!c || !c.dirty) return Promise.resolve(false);
    c.dirty = false;
    return this._store.put({
      key: c.key,
      board: c.board,
      aid: c.aid,
      title: c.title,
      at: this._now(),
      text: c.lines.join('\n').slice(0, READ_TEXT_MAX),
      lines: c.lines.length,
      owner: c.owner
    }, this._legacy());
  }

  // 離線文章清單頁（offline_articles.js）：摘要，新讀的在前。
  list(limit) {
    return this._store.list(limit, this._readWhen());
  }

  // 設定頁的「已記 N 篇」與「清空」：所有帳號合計。
  count() {
    return this._store.count();
  }

  // 正在讀的這篇也不再補寫（之後內容又變多才會重新記）。
  clear() {
    clearTimeout(this._timer);
    this._timer = null;
    if (this._cur) this._cur.dirty = false;
    return this._store.clear();
  }

  // 面板、離線文章清單頁打字時呼叫。後一次的搜尋會讓前一次提早停手。
  search(query, limit = READ_SEARCH_LIMIT) {
    const id = ++this._searchId;
    const terms = this.enabled() ? readQueryTerms(query) : [];
    if (!terms.length) return Promise.resolve([]);
    return this._store.search(terms, limit, () => id !== this._searchId, this._readWhen());
  }
}

export default ReadArticles;
