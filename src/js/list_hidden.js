// @ts-check
// 列表好讀把黑名單的文章整列收掉：這一段剛好全是他們的，就只剩一片空白 ⇒ 說原因、給一顆到黑名單設定的鈕
// （畫面在 components/ListHidden，docs/list-row-filter.md「一列都不剩」）。只看已經抓到的列，不送鍵。
//   - 開著「只看關注」時由那一顆鈕說（follow_only.js）；全是刪除的文章不是黑名單的事，不說。
//   - 補頁途中常常只是還沒補到看得見的 ⇒ 空了 SHOW_AFTER_MS 還是空的才說。
import { OWNER_ARTICLE_LIST } from './list_render_owner';
import { PAGE_STATE } from './screen_model';
import { blacklistHit, listFilterOf } from './list_row_filter';
import { rowToText } from './comment_parse';

export const LIST_HIDDEN_ID = 'listHiddenNote';
export const SHOW_AFTER_MS = 400;

/** @param {any} el */
export function isListHiddenTarget(el) {
  return !!(el && typeof el.closest === 'function' && el.closest('#' + LIST_HIDDEN_ID));
}

/** @typedef {{ visible: boolean, left: number, top: number, width: number }} ListHiddenState */

/** @type {ListHiddenState} */
const HIDDEN = { visible: false, left: 0, top: 0, width: 0 };

export class ListHidden {
  /** @param {any} core */
  constructor(core) {
    this._core = core;
    /** @type {ListHiddenState} */
    this.state = HIDDEN;
    /** @type {Set<(s: ListHiddenState) => void>} */
    this._listeners = new Set();
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._timer = null;
    core.buf?.addEventListener?.('screenSettled', () => this.refresh(), {
      feature: 'enableEasyReadingList',
      disable: () => this._hide(),
    });
    if (typeof window !== 'undefined') window.addEventListener('resize', () => this.refresh());
  }

  /** @param {(s: ListHiddenState) => void} fn */
  onChange(fn) {
    this._listeners.add(fn);
    fn(this.state);
    return () => {
      this._listeners.delete(fn);
    };
  }

  /** @param {ListHiddenState} next */
  _set(next) {
    const s = this.state;
    if (next.visible === s.visible && next.left === s.left && next.top === s.top && next.width === s.width) return;
    this.state = next;
    this._listeners.forEach((fn) => fn(next));
  }

  _hide() {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this._set(HIDDEN);
  }

  // 抓到的列一列都看不到，而且有黑名單藏的。
  _allHidden() {
    const { buf, view, listSession } = this._core;
    if (buf.listRenderMode !== 'buffer' || buf.listRenderOwner !== OWNER_ARTICLE_LIST || buf.pageState === PAGE_STATE.READING) return false;
    if (!buf.listLines?.length || view.listFollowOnly?.() || listSession.visibleRowCount() > 0) return false;
    const { blacklist, titleKeywords } = listFilterOf(view);
    return buf.listLines.some((/** @type {any} */ row) => blacklistHit(rowToText(row), blacklist, titleKeywords));
  }

  refresh() {
    if (!this._allHidden()) return this._hide();
    if (this.state.visible) return this._show();
    this._timer ??= setTimeout(() => {
      this._timer = null;
      if (this._allHidden()) this._show();
    }, SHOW_AFTER_MS);
  }

  // 量整個畫面，不量列表的捲動視口：一列都不剩時 term_view 照原生格線畫，那個視口不在。
  _show() {
    const r = document.getElementById('mainContainer')?.getBoundingClientRect();
    if (!r?.height) return this._hide();
    this._set({ visible: true, left: Math.round(r.left), top: Math.round(r.top + r.height / 4), width: Math.round(r.width) });
  }
}
