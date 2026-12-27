// 離線文章（原「存到本機」，P64）：存下好讀模式讀到的整篇，之後不連線也能讀。設計見
// docs/saved-articles.md —— 改這支之前先讀它。
//
// 三條規則：
//   1. **存的時候一個 byte 都不送**：內容只取好讀累積頁（buf.pageLines），身分取自文末網址列
//      （aid_navigation.findLocalPostAid，不按 Q）；讀不到網址列、不在好讀文章裡就不能存。
//   2. **打開＝同一頁疊一層唯讀頁**（iframe 載 `?saved=<key>`，components/SavedReaderOverlay）：
//      那一頁不 connect()（view.conn 恆 undefined ⇒ 送不出任何鍵），畫面走 term_view.showStaticArticle
//      （同一個 #mainContainer、同一條 _renderScreenLines），不會跟活連線搶畫面、也不佔 PTT 連線名額。
//      「前往線上版本」＝關掉它、用後面的連線開那一篇（openOnline）。
//   3. **只存在這台裝置**（IndexedDB，saved_articles_store.js），不同步。要跨裝置的是「稍後閱讀」
//      （recent_articles.js＋read_later_sync.js）。
import {
  buildSavedArticle,
  decodeRows,
  buildSavedExport,
  parseSavedExport,
  savedExportFileName,
} from './saved_article_codec';
import { SavedArticlesStore } from './saved_articles_store';
import { ReadArticlesStore } from './read_articles_store';
import { rowsFromText } from './read_article_rows';
import { HINT_ERROR } from './status_hint';
import { i18n } from './i18n';
import { readEffectivePrefs } from './pref_storage';
import { PAGE_STATE } from './screen_model';

export const SAVED_QUERY_KEY = 'saved';
// 看過的文章（read_articles.js 記的純文字）也用同一個唯讀頁，只差網址參數與資料來源。
export const READ_QUERY_KEY = 'read';
const HINT_MS = 2500;

// 唯讀頁的網址（同一個站、只多一個 query）。base 是目前頁面的網址。
export function savedReaderUrl(base, key, param = SAVED_QUERY_KEY) {
  const u = new URL(base);
  u.hash = '';
  u.search = '';
  u.searchParams.set(param, key);
  return u.toString();
}

// 這一頁是不是唯讀頁：回傳 key 或 null。key 的形狀＝saved_article_codec.savedArticleKey。
export function savedReaderKeyFrom(search, param = SAVED_QUERY_KEY) {
  let v = null;
  try {
    v = new URLSearchParams(search || '').get(param);
  } catch (e) {
    return null;
  }
  return v && /^[0-9a-z_.-]+\/[0-9A-Za-z_-]{8}$/.test(v) ? v : null;
}

// 現在能不能存（純判斷，給入口決定要不要出現）：好讀開著、在文章裡、不在 functionMode、
// 累積頁非空、讀得到本篇網址列。
export function savableArticle(core) {
  const view = core && core.view;
  const buf = core && core.buf;
  const er = core && core.easyReading;
  if (!view || !buf || !er) return null;
  if (!view.useEasyReadingMode || buf.pageState !== PAGE_STATE.READING || !er._enabled) return null;
  if (buf.easyReadingFunctionMode) return null;
  if (!buf.pageLines || !buf.pageLines.length) return null;
  const nav = core.aidNavigation;
  const hit = nav && typeof nav.findLocalPostAid === 'function' ? nav.findLocalPostAid() : null;
  if (!hit || !hit.board || !hit.aid) return null;
  return hit;
}

// store：IndexedDB 存檔（unit 給假的）。
export function SavedArticles(core, store) {
  this._core = core;
  this._store = store || new SavedArticlesStore();
  // 清單摘要（首頁「離線文章」畫這份）。null＝還沒讀過；refresh() 讀 IndexedDB 後通知。
  this.state = null;
  this._listeners = [];
  // 頁內唯讀頁：正在開的那篇 { key, url, board, aid, title }，null＝沒開。components/SavedReaderOverlay 照它畫。
  this.reader = null;
  this._readerListeners = new Set();
}

SavedArticles.prototype = {
  // pref enableSavedArticles（預設開）。關掉＝入口全部不出現；已存的不刪，打開唯讀頁照常。
  enabled: function () {
    return readEffectivePrefs().enableSavedArticles !== false;
  },

  canSave: function () {
    return this.enabled() && !!savableArticle(this._core);
  },

  onChange: function (fn) {
    this._listeners.push(fn);
    const self = this;
    return function () {
      self._listeners = self._listeners.filter((l) => l !== fn);
    };
  },

  // 重讀清單並通知（首頁打開時、存／刪之後）。別的分頁存的，下次 refresh 就看得到。
  refresh: async function () {
    const list = await this._store.list();
    this.state = list;
    this._listeners.forEach((fn) => fn(list));
    return list;
  },

  // 存目前這一篇。回傳 store.put 的結果（{ ok, replaced } 或 { ok:false, reason }），並提示。
  saveCurrent: async function () {
    const core = this._core;
    const hit = savableArticle(core);
    if (!hit) return this._hint({ ok: false, reason: 'notArticle' });
    const buf = core.buf;
    const acc = buf.pageLines;
    const texts = new Array(acc.length);
    for (let r = 0; r < acc.length; ++r) texts[r] = buf.getRowText(r, 0, buf.cols, acc);
    const rec = buildSavedArticle({
      rows: acc,
      rowTexts: texts,
      board: hit.board,
      aid: hit.aid,
      url: hit.url || '',
      cols: buf.cols,
    });
    const res = rec ? await this._store.put(rec) : { ok: false, reason: 'invalid' };
    if (res.ok) this.refresh();
    return this._hint(res);
  },

  _hint: function (res) {
    const view = this._core && this._core.view;
    if (view && view.flashListHint) {
      if (res.ok) view.flashListHint(i18n(res.replaced ? 'saved_updated' : 'saved_done'), HINT_MS);
      else view.flashListHint(i18n('saved_failed_' + res.reason), HINT_MS, HINT_ERROR);
    }
    return res;
  },

  list: function () {
    return this._store.list();
  },

  // 整篇紀錄（首頁按 ✕ 前先留一份，復原要用）；讀不到回 null。
  load: function (key) {
    return this._store.get(key);
  },

  remove: async function (key) {
    const res = await this._store.remove(key);
    await this.refresh();
    return res;
  },

  // 首頁剛按 ✕ 的「復原」：整篇原樣寫回（savedAt 照舊 ⇒ 回到原來的位置）。這段時間內又存了一次
  // ⇒ 留新的那份。寫不回去照存檔失敗提示，不裝作成功。
  restore: async function (rec) {
    if (await this._store.has(rec.key)) return { ok: true };
    const res = await this._store.put(rec);
    if (!res.ok) return this._hint(res);
    await this.refresh();
    return res;
  },

  // 打開唯讀頁：**同一頁疊一層全螢幕 iframe**（closeReader 關掉），iframe 載 `?saved=<key>`。
  // 不另開分頁：APK 的 WebView 開不了（window.open 被 MainActivity#onCreateWindow 轉交外部瀏覽器，
  // 本站網址又被 App Link 解析回 App ⇒ 點了沒反應）；疊在頁內也才有「前往線上版本」（openOnline）
  // 可以直接用後面這條連線開。iframe 同源（同一個 IndexedDB）、唯讀頁不 connect() ⇒ 活連線不動。
  open: function (key, win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    const id = parseSavedKey(key);
    if (!w || !id) return false;
    const meta = (this.state || []).find((m) => m.key === key);
    this._setReader({
      key: key,
      url: savedReaderUrl(w.location.href, key),
      board: (meta && meta.board) || id.board,
      aid: id.aid,
      title: (meta && meta.title) || '',
    });
    return true;
  },

  // 看過的文章（離線文章清單頁點的；item＝read_articles_store 的摘要）：同一個唯讀頁。
  openRead: function (item, win) {
    const w = win || (typeof window !== 'undefined' ? window : null);
    if (!w || !parseSavedKey(item.key)) return false;
    this._setReader({
      key: item.key,
      url: savedReaderUrl(w.location.href, item.key, READ_QUERY_KEY),
      board: item.board,
      aid: item.aid,
      title: item.title || '',
    });
    return true;
  },

  closeReader: function () {
    if (this.reader) this._setReader(null);
  },

  // 「前往線上版本」：關掉唯讀頁，用後面的連線開這篇（同「稍後閱讀」開回去，deep link）。
  // 開不了（沒連線、忙）回 false，唯讀頁留著。
  openOnline: function () {
    const r = this.reader;
    const dl = this._core && this._core.deepLinkController;
    if (!r || !dl || typeof dl.request !== 'function') return false;
    const res = dl.request({ board: r.board, aid: r.aid }, { quietLanding: true });
    if (!res) return false;
    this._setReader(null);
    // 從離線文章清單頁打開的：清單也收掉，才看得到開好的那一篇。
    if (this._core.offlineArticles) this._core.offlineArticles.close();
    return true;
  },

  onReaderChange: function (fn) {
    this._readerListeners.add(fn);
    fn(this.reader);
    const set = this._readerListeners;
    return function () {
      set.delete(fn);
    };
  },

  _setReader: function (r) {
    this.reader = r;
    this._readerListeners.forEach((fn) => fn(r));
  },
};

// 存檔的 key（「看板小寫/AID」）→ { board, aid }；形狀不對回 null。
export function parseSavedKey(key) {
  const m = /^([0-9a-z_.-]+)\/([0-9A-Za-z_-]{8})$/.exec(String(key || ''));
  return m ? { board: m[1], aid: m[2] } : null;
}

// 頁內唯讀頁（iframe）裡按 Esc ⇒ 請外面那一頁關掉（components/SavedReaderOverlay 收）。
export const SAVED_READER_CLOSE_MESSAGE = 'pttchrome:closeSavedReader';

// 匯出／匯入（設定 → 備份「本機收藏」）。設定頁拿不到 App，直接開同一個 IndexedDB；首頁的清單
// 下次出現時自己重讀。回傳 { count } 匯出了幾篇（0 篇不下載）。
export async function exportSavedArticles(download, store, now) {
  const s = store || new SavedArticlesStore();
  const records = await s.all();
  if (!records.length) return { count: 0 };
  const payload = buildSavedExport(records, now);
  await download(savedExportFileName(now), JSON.stringify(payload), 'application/json');
  return { count: payload.articles.length };
}

// 回傳 { ok:false, reason:'badJson'|'badFormat' } 或 { ok:true, added, replaced, skipped, full }：
// 同一篇＝覆蓋；放不下（200 篇上限）的算 full，不自動刪舊的。
export async function importSavedArticles(text, store) {
  const parsed = parseSavedExport(text);
  if (!parsed.ok) return parsed;
  const s = store || new SavedArticlesStore();
  const res = { ok: true, added: 0, replaced: 0, skipped: parsed.skipped, full: 0 };
  for (const rec of parsed.records) {
    const r = await s.put(rec);
    if (r.ok) res[r.replaced ? 'replaced' : 'added']++;
    else if (r.reason === 'full') res.full++;
    else res.skipped++;
  }
  return res;
}

// 唯讀頁的按鍵：這一頁沒有連線，任何鍵都送不到 PTT ⇒ 只拿來捲動（鍵位照 pmore：
// 空白／PgDn／f 下一頁、PgUp／b 上一頁、↓／j／Enter 下一列、↑／k 上一列、Home／g／0 頂、
// End／G／$ 底）。回傳：{ top } 捲到哪；{ top: null } 吞掉（不是捲動鍵，免得被當成打字）；
// null 不管（Ctrl／Alt／Meta 組合鍵留給瀏覽器：Ctrl+F、複製…）。
// m：{ scrollTop, scrollHeight, clientHeight, lineHeight }。
export function staticReaderKey(e, m) {
  if (!e || e.ctrlKey || e.altKey || e.metaKey) return null;
  const max = Math.max(0, (m.scrollHeight | 0) - (m.clientHeight | 0));
  const page = Math.max(1, Math.round((m.clientHeight | 0) * 0.9));
  const line = Math.max(1, m.lineHeight | 0);
  const at = (t) => ({ top: Math.min(max, Math.max(0, Math.round(t))) });
  switch (e.key) {
    case 'Home':
    case 'g':
    case '0':
      return at(0);
    case 'End':
    case 'G':
    case '$':
      return at(max);
    case ' ':
    case 'PageDown':
    case 'f':
      return at(m.scrollTop + page);
    case 'PageUp':
    case 'b':
      return at(m.scrollTop - page);
    case 'ArrowDown':
    case 'j':
    case 'Enter':
      return at(m.scrollTop + line);
    case 'ArrowUp':
    case 'k':
      return at(m.scrollTop - line);
    default:
      return { top: null };
  }
}

// 唯讀頁開機：讀存檔 → 還原 → 畫。找不到／壞掉 ⇒ 畫一行說明（不連線、不 throw）。
// 回傳 'shown' | 'missing'。
export async function bootSavedReader(core, key, store) {
  const s = store || new SavedArticlesStore();
  const rec = await s.get(key);
  return showReader(core, rec, rec ? decodeRows(rec.body, Object.getPrototypeOf(core.buf.attr)) : null);
}

// 同上，看過的文章（`?read=<key>`）：只記了文字，還原成列再畫。
export async function bootReadReader(core, key, store) {
  const s = store || new ReadArticlesStore();
  const rec = await s.get(key);
  return showReader(core, rec, rec && rec.text ? rowsFromText(rec.text) : null);
}

function showReader(core, rec, rows) {
  if (typeof document !== 'undefined') {
    document.documentElement.classList.add('savedReader');
    if (rec && rec.title) document.title = rec.title + ' - ' + i18n('saved_readerTitle');
  }
  if (!rows || !rows.length) {
    if (core.view && core.view.flashListHint)
      core.view.flashListHint(i18n('saved_missing'), 600000, HINT_ERROR);
    return 'missing';
  }
  core.view.showStaticArticle(rows);
  // 開在別頁的 iframe 裡（SavedReaderOverlay）：Esc ＝請外面那一頁關掉。按鍵本來就被唯讀頁吞掉，
  // 外面那一頁收不到。
  if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
    window.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.ctrlKey || e.altKey || e.metaKey) return;
      try {
        window.parent.postMessage({ type: SAVED_READER_CLOSE_MESSAGE }, window.location.origin);
      } catch (err) {
        // 外面不同源（不該發生）就算了。
      }
    });
  }
  // 手機底部導覽／App Bar 換成唯讀頁的版本（mobile_toolbar.staticReaderContext）：這一頁不會有
  // screenSettled，自己通知一次。
  if (typeof core._refreshScreenContext === 'function') core._refreshScreenContext();
  if (core.recentArticles) core.recentArticles.followReader(rec.key);
  return 'shown';
}
