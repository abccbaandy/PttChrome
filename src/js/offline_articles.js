// @ts-check
// 「離線文章」清單頁（components/OfflineArticles）：連不上時從斷線提示打開，列出這台裝置上存過的文章，
// 點了疊唯讀頁。設計見 docs/saved-articles.md「連不上時的入口」。一個 byte 都不送，也不需要連線。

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

export class OfflineArticles {
  /** @param {any} core */
  constructor(core) {
    this._core = core;
    /** items＝null：還沒讀到。 @type {{ open: boolean, items: any[] | null }} */
    this.state = { open: false, items: null };
    /** @type {Set<(s: any) => void>} */
    this._listeners = new Set();
  }

  available() {
    const saved = this._core.savedArticles;
    return !!saved && saved.enabled();
  }

  /** 有幾篇可以看（斷線提示用：一篇都沒有就不放按鈕）。 */
  async count() {
    return this.available() ? (await this._core.savedArticles.list()).length : 0;
  }

  open() {
    if (!this.available()) return false;
    this._set({ open: true, items: null });
    this._core.savedArticles.refresh().then((/** @type {any[]} */ items) => {
      if (this.state.open) this._set({ open: true, items });
    });
    return true;
  }

  close() {
    if (this.state.open) this._set({ open: false, items: null });
  }

  /** 開一篇：唯讀頁疊在清單上面，關掉就回到清單。 @param {any} item */
  read(item) {
    return this._core.savedArticles.open(item.key);
  }

  /** @param {(s: any) => void} fn */
  onChange(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => {
      this._listeners.delete(fn);
    };
  }

  /** @param {{ open: boolean, items: any[] | null }} next */
  _set(next) {
    this.state = next;
    this._listeners.forEach((fn) => fn(next));
  }
}
