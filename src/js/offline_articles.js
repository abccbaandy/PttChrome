// @ts-check
// 「離線文章」清單頁（components/OfflineArticles）：連不上時從斷線提示打開，列出這台裝置上存過的
// （saved_articles.js）與看過的（read_articles.js）文章，點了疊唯讀頁。設計見 docs/saved-articles.md
// 「連不上時的入口」。一個 byte 都不送，也不需要連線。

// 打字時從內文找看過的文章，最多列幾篇。
const READ_HITS = 50;

/**
 * 清單照關鍵字過濾：空白隔開的每個詞都要在標題、看板或作者裡。
 * @param {ReadonlyArray<any>} list
 * @param {string} query
 */
export function filterOfflineArticles(list, query) {
  const terms = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  return list.filter((e) => {
    const hay = [e.title, e.board, e.author].join(' ').toLowerCase();
    return terms.every((t) => hay.includes(t));
  });
}

/**
 * saved／read 兩組，新的在前；存過的那篇不在「看過的」再列一次。
 * @typedef {{ saved: any[], read: any[] }} OfflineItems
 */

export class OfflineArticles {
  /** @param {any} core */
  constructor(core) {
    this._core = core;
    /** items＝null：還沒讀到。 @type {{ open: boolean, items: OfflineItems | null }} */
    this.state = { open: false, items: null };
    /** @type {Set<(s: any) => void>} */
    this._listeners = new Set();
  }

  // 兩個來源各自的開關（enableSavedArticles、enableReadArticleSearch）。
  _on() {
    const { savedArticles: saved, readArticles: read } = this._core;
    return { saved: !!saved && saved.enabled(), read: !!read && read.enabled() };
  }

  available() {
    const on = this._on();
    return on.saved || on.read;
  }

  /**
   * 斷線提示要的：有幾篇可以看（一篇都沒有就不放按鈕）、最後看的是哪一篇（「接著看」）。
   * @returns {Promise<{ count: number, last: any }>}
   */
  async summary() {
    const on = this._on();
    const { savedArticles, readArticles } = this._core;
    const [saved, read, last] = await Promise.all([
      on.saved ? savedArticles.list() : [],
      on.read ? readArticles.count() : 0,
      on.read ? readArticles.list(1) : [],
    ]);
    return { count: saved.length + read, last: last[0] || null };
  }

  open() {
    if (!this.available()) return false;
    this._set({ open: true, items: null });
    this._load().then((items) => {
      if (this.state.open) this._set({ open: true, items });
    });
    return true;
  }

  /** @returns {Promise<OfflineItems>} */
  async _load() {
    const on = this._on();
    const { savedArticles, readArticles } = this._core;
    const [saved, read] = await Promise.all([
      on.saved ? savedArticles.refresh() : [],
      on.read ? readArticles.list() : [],
    ]);
    const has = new Set(saved.map((/** @type {any} */ e) => e.key));
    return { saved, read: read.filter((/** @type {any} */ e) => !has.has(e.key)) };
  }

  /**
   * 打字找。存過的比標題、看板、作者；看過的連內文、推文一起找，符合的帶那一行（snippet／ranges）。
   * @param {string} query
   * @returns {Promise<OfflineItems>}
   */
  async search(query) {
    const all = this.state.items || { saved: [], read: [] };
    const read = filterOfflineArticles(all.read, query);
    const listed = new Set(read.map((e) => e.key));
    const known = new Set(all.read.map((e) => e.key));
    const hits = this._on().read ? await this._core.readArticles.search(query, READ_HITS) : [];
    return {
      saved: filterOfflineArticles(all.saved, query),
      read: read.concat(hits.filter((/** @type {any} */ h) => known.has(h.key) && !listed.has(h.key))),
    };
  }

  close() {
    if (this.state.open) this._set({ open: false, items: null });
  }

  /** 開一篇：唯讀頁疊在清單上面，關掉就回到清單。 @param {'saved' | 'read'} source @param {any} item */
  read(source, item) {
    const saved = this._core.savedArticles;
    return source === 'saved' ? saved.open(item.key) : saved.openRead(item);
  }

  /** @param {(s: any) => void} fn */
  onChange(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => {
      this._listeners.delete(fn);
    };
  }

  /** @param {{ open: boolean, items: OfflineItems | null }} next */
  _set(next) {
    this.state = next;
    this._listeners.forEach((fn) => fn(next));
  }
}
