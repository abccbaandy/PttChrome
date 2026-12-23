// @ts-check
// 加入黑名單後的「復原」小卡（畫面在 components/BlacklistUndo）。
//
// 黑名單點了就生效、那個人的文章和推文當場不見，點錯了連自己藏了誰都看不到 ⇒ 加完跳一張卡，
// UNDO_MS 內按「復原」就把那一行拿掉。只改本機顯示，不送任何鍵給 PTT。
//
// 復原一律從**目前**的名單刪那一行（removeBlacklistEntry），不寫回加入前的舊名單：
// 這段時間內設定頁、別的分頁、雲端同步的改動都要留著。

import { removeBlacklistEntry } from './comment_parse';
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

/** @typedef {{ prefKey: 'blacklist' | 'titleBlacklist', entry: string }} BlacklistUndoState */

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
   * 剛加了一筆。連續加好幾筆時卡片換成最新那筆、重新計時。
   * @param {BlacklistUndoState['prefKey']} prefKey
   * @param {string} entry
   */
  show(prefKey, entry) {
    this._set({ prefKey, entry: entry.trim() });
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
    const removed = removeBlacklistEntry(values[s.prefKey], s.entry);
    // 已經被別處刪掉 ⇒ 沒東西要存，收卡就好。
    if (removed === null) return;
    savePrefValues(this._core, { ...values, [s.prefKey]: removed });
  }

  /** @param {BlacklistUndoState | null} next */
  _set(next) {
    if (this._timer) clearTimeout(this._timer);
    this._timer = null;
    this.state = next;
    this._listeners.forEach((fn) => fn(next));
  }
}

/** @param {any} el */
export function isBlacklistUndoTarget(el) {
  return !!(el && el.closest && el.closest('#' + BLACKLIST_UNDO_ID));
}
