// @ts-check
// Android App 的原生選字：長按哪裡交給系統選字、選字列上多放哪些項目。
// 規則與理由見 docs/mobile.md「App 長按選字」；原生端 android/…/SelectionWebView.kt。
//
// 選取本身（長按、把手、放大鏡、複製、分享）全部是系統的，這裡只決定要不要放行，不模擬。
// 只有認得 bridge 'selectMenu' 的 App 有（androidCanSelectMenu）；舊版 App 與瀏覽器照舊。

import { androidCanSelectMenu, androidSetSelectMenu } from './android_bridge';
import { readValuesWithDefault } from './pref_storage';
import {
  buildQuickSearchUrl,
  normalizeQuickSearchQuery,
  quickSearchLabel,
  visibleQuickSearchItems
} from './quick_search';

// ---- 長按哪裡選字 ----

/** 長按直接選字的區塊。推文還沒有（照舊開我們的選單）。 */
const SELECT_REGIONS = Object.freeze(['body']);

/**
 * 手指下是好讀文章的哪一種文字；null ＝不是文章文字（連結、按鈕、圖片、列表、選單、浮層…）。
 * @param {Element | null | undefined} target
 * @param {{ reflow: boolean }} env reflow＝term_view.reflow（手機好讀文章的換行版面）
 * @returns {'body' | 'comment' | null}
 */
export function articleTextRegion(target, { reflow }) {
  if (!reflow || !target || typeof target.closest !== 'function') return null;
  if (target.closest('a, button, [role="button"], img, video, iframe, [data-own-contextmenu], [data-own-control]'))
    return null;
  if (!target.closest('#mainContainer [data-type="bbsline"]')) return null;
  return target.closest('[data-pusher], [data-pusher-cont], .commentCard, .commentCardCont') ? 'comment' : 'body';
}

/**
 * 這次 contextmenu 要不要放行給原生選字。
 * Chromium 長按是先選字、後發 contextmenu ⇒ 有沒有選到字這時已經知道；沒選到（空白處）就照舊。
 * 不是觸控的那種＝拖完選取把手後系統補發的（pointerType 'mouse'，docs/mobile.md「長按選單與選取模式」）：
 * 只要還有選取就放行，不看落在哪裡——把手可以從內文拖進推文。我們自己開選單的路徑會先清掉選取，
 * 所以這時還在的選取一定是原生那條路來的。
 * @param {{ enabled: boolean, touch: boolean, hasSelection: boolean, region: string | null }} p
 */
export function longPressSelects({ enabled, touch, hasSelection, region }) {
  if (!enabled || !hasSelection) return false;
  return !touch || (region !== null && SELECT_REGIONS.includes(region));
}

/** 「App 長按內文選字」現在有沒有作用。 @param {{ appLongPressSelect?: boolean }} prefs */
export function nativeSelectEnabled(prefs) {
  return !!prefs.appLongPressSelect && androidCanSelectMenu();
}

// ---- 選字列的項目 ----

/**
 * 選到這段文字時選字列要多放的項目，照設定的順序。沒有選取（text 空）⇒ 回「一般文字」那一份：
 * 清單要在長按之前就在原生那邊，選到數字時才再補上只收數字的項目。
 * @param {Record<string, unknown>} values prefs
 * @param {string} text
 */
export function selectMenuItems(values, text) {
  const query = normalizeQuickSearchQuery(text) || 'a';
  return visibleQuickSearchItems(values, query).map(it => ({ id: it.id, title: quickSearchLabel(it) }));
}

/** 按了某一項 ⇒ 要開的網址；項目不在了或沒有字 ⇒ null。 */
export function selectActionUrl(/** @type {Record<string, unknown>} */ values, /** @type {string} */ id, /** @type {string} */ text) {
  const query = normalizeQuickSearchQuery(text);
  const item = query && visibleQuickSearchItems(values, query).find(it => it.id === id);
  return item ? buildQuickSearchUrl(item.urlTemplate, query) : null;
}

/**
 * 裝上選字列的項目。回傳 { refresh }：設定變了就呼叫（App.onValuesPrefChange）。
 * readText：讀選取文字（screen_chunk.readSelectionText，含收起的長引言），按下去才用；
 * 選取變動時只用便宜的 getSelection().toString()（只為了判斷是不是數字）。
 * @param {{ win?: any, readText: () => string }} opts
 */
export function installNativeSelectMenu({ win = window, readText }) {
  /** @type {Record<string, unknown>} */
  let values = {};
  let sent = '';

  const push = () => {
    const sel = win.getSelection();
    const items = selectMenuItems(values, sel ? sel.toString() : '');
    const key = JSON.stringify(items);
    if (key !== sent && androidSetSelectMenu(items)) sent = key;
  };
  const refresh = () => {
    if (!androidCanSelectMenu()) return;
    values = readValuesWithDefault();
    push();
  };

  if (androidCanSelectMenu()) {
    win.pttSelectAction = (/** @type {string} */ id) => selectActionUrl(values, id, readText());
    win.document.addEventListener('selectionchange', push);
    refresh();
  }
  return { refresh };
}
