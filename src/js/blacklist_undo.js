// @ts-check
// 加入黑名單、加入或取消關注後的「復原」小卡（畫面在 components/BlacklistUndo）。
//
// 黑名單點了就生效、那個人的文章和推文當場不見，點錯了連自己藏了誰都看不到 ⇒ 加完跳一張卡，
// UNDO_MS 內按「復原」就把那一行拿掉。只改本機顯示，不送任何鍵給 PTT。
//
// 加入關注也跳：手機從名片加的時候，畫面上沒有別的東西會變，不跳就不知道有沒有加進去。
//
// 取消關注是反方向：列上的顏色當場不見（開著「只看關注」時整列都收起），復原＝把那一行加回去。
//
// 復原一律在**目前**的名單上增減那一行（removeBlacklistEntry／restoreBlacklistEntry），不寫回
// 先前的舊名單：這段時間內設定頁、別的分頁、雲端同步的改動都要留著。

import { removeBlacklistEntry, restoreBlacklistEntry } from './comment_parse';
import { readValuesWithDefault, writeValues } from './pref_storage';
import * as prefSync from './pref_sync';

export const BLACKLIST_UNDO_ID = 'blacklistUndo';
export const UNDO_MS = 10000;

/**
 * 名單類設定的存檔管線：localStorage → 雲端同步（沒登入＝不做事）→ 套用到畫面。
 * @param {any} core
 * @param {Record<string, any>} values
 */
export function savePrefValues(core, values) {
  writeValues(values);
  prefSync.savePrefs(values);
  core.onValuesPrefChange(values);
}

/**
 * removedFrom：拿掉前的名單（取消關注；只用來找那一行原本的寫法與位置），null ＝ 這張卡是「加入」。
 * @typedef {{
 *   prefKey: 'blacklist' | 'titleBlacklist' | 'followList' | 'followTitleList',
 *   entry: string,
 *   removedFrom: string | null,
 * }} BlacklistUndoState
 */

export class BlacklistUndo {
  /** @param {any} core */
  constructor(core) {
    this._core = core;
    /** @type {BlacklistUndoState | null} */
    this.state = null;
    /** @type {Set<(s: BlacklistUndoState | null) => void>} */
    this._listeners = new Set();
    /** @type {ReturnType<typeof setTimeout> | null} */
    this._timer = null;
  }

  /**
   * @param {(s: BlacklistUndoState | null) => void} fn
   * @returns {() => void}
   */
  onChange(fn) {
    this._listeners.add(fn);
    return () => {
      this._listeners.delete(fn);
    };
  }

  /**
   * 剛加了（或拿掉了）一筆。連續好幾筆時卡片換成最新那筆、重新計時。
   * @param {BlacklistUndoState['prefKey']} prefKey
   * @param {string} entry
   * @param {string | null} [removedFrom]
   */
  show(prefKey, entry, removedFrom = null) {
    this._set({ prefKey, entry: entry.trim(), removedFrom });
    this._timer = setTimeout(() => this.dismiss(), UNDO_MS);
  }

  dismiss() {
    this._set(null);
  }

  undo() {
    const s = this.state;
    if (!s) return;
    this.dismiss();
    const values = readValuesWithDefault();
    const current = values[s.prefKey];
    const next =
      s.removedFrom === null
        ? removeBlacklistEntry(current, s.entry)
        : restoreBlacklistEntry(current, s.entry, s.removedFrom);
    // 別處已經刪掉（或加回來）⇒ 沒東西要存，收卡就好。
    if (next === null) return;
    savePrefValues(this._core, { ...values, [s.prefKey]: next });
  }

  /** @param {BlacklistUndoState | null} next */
  _set(next) {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this.state = next;
    this._listeners.forEach((fn) => fn(next));
  }
}

/**
 * 「復原」小卡（黑名單／關注，和水球收件匣清空的那張：同一個元件 UndoCard）。
 * @param {any} el
 */
export function isUndoCardTarget(el) {
  return !!(el && el.closest && el.closest('.undoCard'));
}
