// @ts-check
// 清單的「已移除…　復原」：按 ✕ 照舊馬上刪，被刪的那筆在記憶體留 REMOVED_ROW_MS，
// 那一列原地換成「復原」⇒ 下面的列不往上跳，連點也不會刪到下一筆。
// 首頁的稍後閱讀／離線文章與圖片上傳紀錄共用；怎麼寫回去由各自的資料層負責。
// 這段時間內關掉網頁＝真的刪掉。

export const REMOVED_ROW_MS = 6000;
// 「復原」就畫在剛才 ✕ 的位置：連點的第二下會落在它上面，太快的一律不算。
export const UNDO_GUARD_MS = 400;

/**
 * @template T
 * @typedef {{ key: string, item: T, data: any, at: number }} RemovedRow
 */

/** @template T */
export class RemovedRows {
  /** @param {(list: RemovedRow<T>[]) => void} [onChange] */
  constructor(onChange) {
    this.onChange = onChange || (() => {});
    /** @type {RemovedRow<T>[]} */
    this.list = [];
    /** @type {Map<string, ReturnType<typeof setTimeout>>} */
    this._timers = new Map();
  }

  /**
   * @param {string} key
   * @param {T} item 清單上那一筆（畫標題、算位置用）
   * @param {any} [data] 復原時要寫回去、清單上沒有的東西（例：離線文章整篇）
   */
  add(key, item, data) {
    this._clearTimer(key);
    this._timers.set(
      key,
      setTimeout(() => this.drop(key), REMOVED_ROW_MS)
    );
    this._set([...this.list.filter((r) => r.key !== key), { key, item, data, at: Date.now() }]);
  }

  /**
   * 按了「復原」：回那一筆；已經收掉、或是連點的第二下 ⇒ null。寫回去之後由呼叫端 drop。
   * @param {string} key
   */
  pick(key) {
    const row = this.list.find((r) => r.key === key);
    return row && Date.now() - row.at >= UNDO_GUARD_MS ? row : null;
  }

  /** @param {string} key */
  drop(key) {
    this._clearTimer(key);
    if (this.list.some((r) => r.key === key)) this._set(this.list.filter((r) => r.key !== key));
  }

  clear() {
    this._timers.forEach((t) => clearTimeout(t));
    this._timers.clear();
    if (this.list.length) this._set([]);
  }

  /** @param {string} key */
  _clearTimer(key) {
    clearTimeout(this._timers.get(key));
    this._timers.delete(key);
  }

  /** @param {RemovedRow<T>[]} list */
  _set(list) {
    this.list = list;
    this.onChange(list);
  }
}

/**
 * 插回「新的在前」的清單：排在第一筆比它舊的前面。
 * @template T
 * @param {T[]} list
 * @param {T} item
 * @param {(e: T) => number} timeOf
 * @returns {T[]}
 */
export function insertByTime(list, item, timeOf) {
  const i = list.findIndex((e) => timeOf(e) < timeOf(item));
  const at = i < 0 ? list.length : i;
  return [...list.slice(0, at), item, ...list.slice(at)];
}

/**
 * 畫清單用：還在的＋剛移除的，剛移除的留在原位。同一筆兩邊都有 ⇒ 當成已移除
 * （正在刪、還沒刪完，或正在寫回去）。
 * @template T
 * @param {T[]} list 新的在前
 * @param {RemovedRow<T>[]} removed
 * @param {(e: T) => string | null} keyOf
 * @param {(e: T) => number} timeOf
 * @returns {{ key: string | null, item: T, removed: boolean }[]}
 */
export function mergeRemovedRows(list, removed, keyOf, timeOf) {
  const gone = new Set(removed.map((r) => r.key));
  /** @type {{ key: string | null, item: T, removed: boolean }[]} */
  const live = list.map((item) => ({ key: keyOf(item), item, removed: false }));
  return removed.reduce(
    (rows, r) => insertByTime(rows, { key: r.key, item: r.item, removed: true }, (x) => timeOf(x.item)),
    live.filter((x) => x.key === null || !gone.has(x.key))
  );
}
