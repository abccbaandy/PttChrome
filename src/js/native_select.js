// @ts-check
// Android App 的原生選字：長按哪裡交給系統選字、選字列上多放哪些項目。
// 規則與理由見 docs/mobile.md「App 長按選字」；原生端 android/…/SelectionWebView.kt。
//
// 選取本身（長按、把手、放大鏡、複製、分享）全部是系統的，這裡只決定要不要放行，不模擬。
// 只有認得 bridge 'selectMenu' 的 App 有（androidCanSelectMenu）；舊版 App 與瀏覽器照舊。

import { androidCanSelectMenu, androidSetSelectMenu } from './android_bridge';
import { i18n } from './i18n';
import { readEffectivePrefs, readValuesWithDefault } from './pref_storage';
import {
  buildQuickSearchUrl,
  normalizeQuickSearchQuery,
  quickSearchLabel,
  visibleQuickSearchItems
} from './quick_search';

// ---- 長按哪裡選字 ----

/** 長按直接選字的區塊。推文卡片的標頭（帳號、樓號、時間）、文章檔頭的作者列不在裡面：長按那一行開選單。 */
const SELECT_REGIONS = Object.freeze(['body', 'comment']);
/** 推文的列：單行、合併塊、新留言系統的續行都帶 data-pusher；小天使匿名推文沒有，靠卡片的 class。 */
const COMMENT_ROW = '#mainContainer [data-pusher], #mainContainer .commentCard';

/**
 * 手指下是好讀文章的哪一種文字；null ＝不是文章文字（連結、按鈕、圖片、列表、選單、浮層…）。
 * @param {Element | null | undefined} target
 * @param {{ reflow: boolean }} env reflow＝term_view.reflow（手機好讀文章的換行版面）
 * @returns {'body' | 'comment' | 'commentHead' | 'author' | null}
 */
export function articleTextRegion(target, { reflow }) {
  if (!reflow || !target || typeof target.closest !== 'function') return null;
  if (target.closest('a, button, [role="button"], img, video, iframe, [data-own-contextmenu], [data-own-control]'))
    return null;
  if (!target.closest('#mainContainer [data-type="bbsline"]')) return null;
  if (target.closest('.commentCardHead, .commentCardFollowMark')) return 'commentHead';
  if (target.closest('.articleMeta--author')) return 'author';
  return target.closest(COMMENT_ROW) ? 'comment' : 'body';
}

/** 選取範圍的一端 → 那裡的元素。 @returns {Element | null} */
function elementAt(/** @type {Node} */ node, /** @type {number} */ offset) {
  const at = node.nodeType === 1 ? node.childNodes[offset] || node : node;
  return at.nodeType === 1 ? /** @type {Element} */ (at) : at.parentElement;
}

/**
 * 選取整段落在推文裡 ⇒ 起點所在的元素（＝「這則推文」要開選單的對象，在連結裡就往外一層，免得開成
 * 連結的選單）；否則 null。
 * @param {Range | null} range
 * @returns {Element | null}
 */
export function selectedComment(range) {
  if (!range || range.collapsed) return null;
  const start = elementAt(range.startContainer, range.startOffset);
  const end = elementAt(range.endContainer, range.endOffset);
  if (!start || !start.closest(COMMENT_ROW) || !end || !end.closest(COMMENT_ROW)) return null;
  const link = start.closest('a');
  return link ? link.parentElement : start;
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

/** 「App 長按選字」現在有沒有作用。 @param {{ appLongPressSelect?: boolean }} prefs */
export function nativeSelectEnabled(prefs) {
  return !!prefs.appLongPressSelect && androidCanSelectMenu();
}

/**
 * 「更多」要不要拿掉「選取模式」：這個畫面不用它也選得到字（好讀文章長按就選字、列表卡片有「選取文字」）。
 * 其他畫面（選單、信箱、終端機原樣的畫面）長按仍是我們的選單 ⇒ 留著；模式正開著時也留著，才關得掉。
 * @param {any} core App
 */
export function selectModeHidden(core) {
  const view = core && core.view;
  if (!view || core.mobileSelectMode || !nativeSelectEnabled(readEffectivePrefs())) return false;
  return !!view.reflow || (!!view.listCards && !!core.selectTextPage?.enabled());
}

// ---- 選字列的項目 ----

/** 「這則推文」的 id（快速搜尋的 id 是 google／pixiv-…／自訂的亂數，不會撞）。 */
const COMMENT_ITEM = '__comment';

/**
 * 選到這段文字時選字列要多放的項目，照設定的順序。沒有選取（text 空）⇒ 回「一般文字」那一份：
 * 清單要在長按之前就在原生那邊，選到數字時才再補上只收數字的項目。
 * @param {Record<string, unknown>} values prefs
 * @param {string} text
 * @param {boolean} [comment] 選的是推文 ⇒ 多一顆「這則推文」
 */
export function selectMenuItems(values, text, comment = false) {
  const query = normalizeQuickSearchQuery(text) || 'a';
  const items = visibleQuickSearchItems(values, query).map(it => ({ id: it.id, title: quickSearchLabel(it) }));
  // 排第一個（緊接在「複製」後面），才不會被快速搜尋擠進「⋮」。
  return comment ? [{ id: COMMENT_ITEM, title: i18n('selectMenu_comment') }, ...items] : items;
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
 * isReflow：現在是不是好讀文章的換行版面；openCommentMenu：開長按推文的那個選單。
 * @param {{
 *   win?: any, readText: () => string, isReflow?: () => boolean,
 *   openCommentMenu?: (at: { target: Element, x: number, y: number }) => void,
 * }} opts
 */
export function installNativeSelectMenu({ win = window, readText, isReflow = () => false, openCommentMenu }) {
  /** @type {Record<string, unknown>} */
  let values = {};
  let sent = '';
  // 最後一次手指按下的地方是不是推文的字。
  let fingerOnComment = false;

  const rangeOf = (/** @type {any} */ sel) =>
    sel && sel.rangeCount && !sel.isCollapsed ? /** @type {Range} */ (sel.getRangeAt(0)) : null;

  // pressing：手指剛按下去。「這則推文」這時就要送到原生那邊，等選到字才送會晚一步跳出來；
  // 還有舊的選取在別處時也先加上，不拿掉（只是捲動的話，那條選字列還開著）。
  const push = (pressing = false) => {
    const sel = win.getSelection();
    const range = rangeOf(sel);
    const comment =
      isReflow() && nativeSelectEnabled(values) &&
      (range ? !!selectedComment(range) || (pressing && fingerOnComment) : fingerOnComment);
    const items = selectMenuItems(values, sel ? sel.toString() : '', comment);
    const key = JSON.stringify(items);
    if (key !== sent && androidSetSelectMenu(items)) sent = key;
  };
  const refresh = () => {
    if (!androidCanSelectMenu()) return;
    values = readValuesWithDefault();
    push();
  };

  const openComment = () => {
    const sel = win.getSelection();
    const range = rangeOf(sel);
    const target = selectedComment(range);
    if (!range || !target || !openCommentMenu) return;
    const { left: x, top: y } = range.getClientRects()[0] || target.getBoundingClientRect();
    sel.removeAllRanges();
    openCommentMenu({ target, x, y });
  };

  if (androidCanSelectMenu()) {
    win.pttSelectAction = (/** @type {string} */ id) => {
      if (id !== COMMENT_ITEM) return selectActionUrl(values, id, readText());
      openComment();
      return null;
    };
    const passive = { capture: true, passive: true };
    win.document.addEventListener('selectionchange', () => push());
    win.document.addEventListener('pointerdown', (/** @type {PointerEvent} */ e) => {
      const target = /** @type {Element | null} */ (e.target);
      fingerOnComment = articleTextRegion(target, { reflow: isReflow() }) === 'comment';
      push(true);
    }, passive);
    for (const type of ['pointerup', 'pointercancel'])
      win.document.addEventListener(type, () => push(), passive);
    refresh();
  }
  return { refresh };
}
