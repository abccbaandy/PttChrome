// 讀過的文章全文（pref enableReadArticleSearch）的儲存層：IndexedDB，一篇一筆純文字。
// 設計見 docs/read-article-search.md。
//
// 規則：
//   1. **只存在這個瀏覽器**，不上雲、不進設定備份。
//   2. **滿了自動丟最舊的**（跟離線文章相反：這是自動累積的紀錄，不是使用者留下的東西）。
//   3. 同一篇再讀一次＝更新讀到的時間；這次讀到的比上次短（只看了一半）就留上次那份內文。
//   4. 各帳號分開：一篇只存一份內文，`owners` 記哪些帳號什麼時候讀的（readAt）；上限所有帳號合計。
//   5. IndexedDB 不能用（私密視窗、被封鎖、沒空間）⇒ 記不進去就算了、搜尋回空清單，不 throw、不提示。
import { INDEXED_DB_NAMES } from './user_data_keys';
import { matchReadArticle } from './read_article_match';

export const READ_DB_NAME = INDEXED_DB_NAMES.readArticles;
export const READ_DB_VERSION = 1;
export const READ_ARTICLES_LIMIT = 500;
// 沒空間時一次丟掉幾篇最舊的再試。
const QUOTA_EVICT = 50;

const req2promise = (r) =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const txDone = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('transaction aborted'));
  });

// 這個帳號什麼時候讀的；沒讀過 ⇒ null。沒有 owners 的是以前存的，算 legacy 那個帳號的（read_articles.js#_claim）。
// 不知道現在是誰 ⇒ 不篩。
export function readAt(rec, account, legacy) {
  if (!account) return rec.at;
  if (!rec.owners) return !legacy || legacy === account ? rec.at : null;
  return Object.hasOwn(rec.owners, account) ? rec.owners[account] : null;
}

function mergeOwners(old, rec, legacy) {
  const before = old ? old.owners || (legacy ? { [legacy]: old.at } : {}) : {};
  if (rec.owner) return { ...before, [rec.owner]: rec.at };
  return old && old.owners;
}

const anyone = (rec) => rec.at;

export class ReadArticlesStore {
  constructor(opts = {}) {
    this._idb = opts.indexedDB !== undefined ? opts.indexedDB : globalThis.indexedDB;
    this._name = opts.name || READ_DB_NAME;
    this._limit = opts.limit || READ_ARTICLES_LIMIT;
    this._db = null;
  }

  _open() {
    if (this._db) return this._db;
    this._db = new Promise((resolve, reject) => {
      if (!this._idb) {
        reject(new Error('indexedDB unavailable'));
        return;
      }
      const r = this._idb.open(this._name, READ_DB_VERSION);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('articles', { keyPath: 'key' }).createIndex('at', 'at');
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
      r.onblocked = () => reject(new Error('indexedDB blocked'));
    });
    // 開失敗不留著壞掉的 Promise：下次再試。
    this._db.catch(() => {
      this._db = null;
    });
    return this._db;
  }

  // rec：{ key, board, aid, title, at, text, lines, owner }（owner＝誰讀的，不知道就不給）。回有沒有寫進去。
  async put(rec, legacy) {
    try {
      await this._put(rec, legacy);
      return true;
    } catch (e) {
      if (!e || e.name !== 'QuotaExceededError') return false;
    }
    try {
      await this._evict(QUOTA_EVICT);
      await this._put(rec, legacy);
      return true;
    } catch (_e) {
      return false;
    }
  }

  async _put({ owner, ...rec }, legacy) {
    const db = await this._open();
    const tx = db.transaction('articles', 'readwrite');
    const done = txDone(tx);
    done.catch(() => {});
    const store = tx.objectStore('articles');
    const old = await req2promise(store.get(rec.key));
    const next =
      old && old.lines > rec.lines
        ? { ...old, at: rec.at, title: rec.title || old.title }
        : { ...rec, title: rec.title || (old && old.title) || '' };
    const owners = mergeOwners(old, { owner, at: rec.at }, legacy);
    if (owners) next.owners = owners;
    store.put(next);
    if (!old) {
      const over = (await req2promise(store.count())) - this._limit;
      if (over > 0) await this._deleteOldest(store, over);
    }
    await done;
  }

  async _deleteOldest(store, n) {
    const keys = await req2promise(store.index('at').getAllKeys(null, n));
    keys.forEach((k) => store.delete(k));
  }

  async _evict(n) {
    const db = await this._open();
    const tx = db.transaction('articles', 'readwrite');
    const done = txDone(tx);
    done.catch(() => {});
    await this._deleteOldest(tx.objectStore('articles'), n);
    await done;
  }

  // 新讀的在前，湊滿 limit 篇就停。stale() 回 true（使用者又打了字）⇒ 中途停手、回已經找到的。
  // at(rec)：這一筆要給的時間，null ⇒ 不是這個帳號讀的，跳過。
  async search(terms, limit, stale, at = anyone) {
    if (!terms.length) return [];
    try {
      const db = await this._open();
      const index = db.transaction('articles', 'readonly').objectStore('articles').index('at');
      return await new Promise((resolve, reject) => {
        const out = [];
        const r = index.openCursor(null, 'prev');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const cur = r.result;
          if (!cur || out.length >= limit || (stale && stale())) {
            resolve(out);
            return;
          }
          const when = at(cur.value);
          const hit = when != null && matchReadArticle(cur.value, terms);
          if (hit) out.push({ ...hit, at: when });
          cur.continue();
        };
      });
    } catch (_e) {
      return [];
    }
  }

  // 摘要（不含內文），新讀的在前，最多 limit 篇。
  async list(limit = Infinity, readWhen = anyone) {
    try {
      const db = await this._open();
      const index = db.transaction('articles', 'readonly').objectStore('articles').index('at');
      return await new Promise((resolve, reject) => {
        const out = [];
        const r = index.openCursor(null, 'prev');
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const cur = r.result;
          if (!cur || out.length >= limit) return resolve(out);
          const { key, board, aid, title } = cur.value;
          const at = readWhen(cur.value);
          if (at != null) out.push({ key, board, aid, title, at });
          cur.continue();
        };
      });
    } catch (_e) {
      return [];
    }
  }

  // 整筆紀錄；沒有、讀不到 ⇒ null。
  async get(key) {
    try {
      const db = await this._open();
      return (await req2promise(db.transaction('articles', 'readonly').objectStore('articles').get(key))) || null;
    } catch (_e) {
      return null;
    }
  }

  async count() {
    try {
      const db = await this._open();
      return await req2promise(db.transaction('articles', 'readonly').objectStore('articles').count());
    } catch (_e) {
      return 0;
    }
  }

  // 回有沒有清成功。
  async clear() {
    try {
      const db = await this._open();
      const tx = db.transaction('articles', 'readwrite');
      const done = txDone(tx);
      tx.objectStore('articles').clear();
      await done;
      return true;
    } catch (_e) {
      return false;
    }
  }

  close() {
    const p = this._db;
    this._db = null;
    if (p) p.then((db) => db.close(), () => {});
  }
}
