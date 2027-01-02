// Terminal View

import { TermKeyboard, isAltRemapEvent } from './term_keyboard';
import * as wire from './wire_send';
import { cursorColorForBg } from './cursor_color';
import { DEFAULT_HIGHLIGHT_BG, cursorHighlightClasses, highlightColStart, resolveHighlightRow, withListOpening } from './cursor_highlight';
import { clickableColStart, DEFAULT_LIST_CLICK_START, DEFAULT_PUSH_CLICK_START, DEFAULT_PUSH_CLICK_END, cursorCss, CUR_BACK, CUR_POINTER, CUR_AUTO, EXIT_COL_END, resolveMouseGates, resolveMouseRegion, visibleHintBand, listViewportScrollable } from './mouse_regions';
import { functionKeyOnly, functionKeyRows, parseFunctionKeys } from './footer_keys';
import { edgeBandRect, exitBandRect } from './mouse_geometry';
import { calcTermSize, termLayoutOffsets, listViewportCut } from './term_size';
import { renderOverlayRow, renderPlainScreen, renderScreen } from './term_ui';
import { leavePlain, redrawWithFallback, releaseTakeover, retryOnNewScreen } from './render_fallback';
import { footerLeftSpan, footerPhase, footerProgressCells, footerProgressTexts, scrollPercent } from './reading_footer';
import { trailingPx } from './reading_record';
import { runIsolated } from './event';
import { i18n } from './i18n';
import { setTimer, TRACE } from './util';
import { textCellWidth, parseStatusRow, statusRowFits, statusSignature, normalizePasteText, parseStatusUserid, u2b } from './string_util';
import { rowToText, parseComment, parseModernCommentHeader, articleHeaderRow, articleContextFromScreen, articleBylineFromScreen, findPageOverlap, resolvePageOverlap, decideAccumulateBranch, classifyPageTransition, isShortPageGrowth, decideReverseBranch, resolveJoinOverlap, locateScreenInPage, pageArticleNums, isPinnedListRow, parseListArticleNumLoose, hasServerCursorMark, COMMENT_TYPE_FILTER_PREFIX, FilterChipCounter, userIdAsWritten } from './comment_parse';
import { mergeListPage, flattenListBuffer, evictListBuffer, listGrowthDir, listNumRange, isHiddenListRow, pinnedRowKey, MAX_LIST_ROWS, MAX_LIST_TOTAL_ROWS, isLastReadStyledListRow, normalizeLastReadListRow, paintLastReadListRow, subjectOfListRow } from './list_session';
import { labelListCursor, pruneListToSegment, LIST_HEADER_ROWS } from './list_window';
import { BRD_HEADER_ROWS, boardListRowNums, classifyBoardListScreen, classifyEssenceListScreen } from './board_list_parse';
import { BOARD_LIST, isArticleListTitleRow, rowHasTitle, parseBoardName } from './screen_titles';
import { isArticleListFooter, isBoardListFooter } from './screen_captions';
import { OWNER_BOARD_LIST } from './list_render_owner';
import { readEffectivePrefs } from './pref_storage';
import { cursorOffsets, paintedRowsAreBufRows } from './cursor_anchor';
import { offsetTopWithin } from './scroll_anchor';
import { internRow } from './term_char_intern';
import { isLiveStatusRow, parseLiveStatusRow, mergeLiveArticle, mergeLiveWindow } from './live_mode';
import { readSelectionText, renderChunksAround, rowsFromScrollTop } from '../render/screen_chunk';
import { cursorGeomSample } from './debug_recorder';
import { isDocumentForeground } from './notification_gate';
import { serializedOpHint } from './serialized_op_gate';
import { bottomPromptShown, hintBottomCss, hintColors, hintPlacement, shouldShowHint, HINT_TOP_CSS } from './status_hint';
import { isPushKey, pushGateFacts, shouldInterceptPushKey } from './long_push_gate';
import { tryOpenSearchModal } from './article_search';
import { screenBehindKeys } from './typed_ahead';
import { isRefreshKeyEvent } from './screen_refresh';
import { mobileCtrlKey, mobileMenuLayout, listViewportGeometry, listFillRows, LIST_CARD_ROWS } from './mobile_layout';
import { PAGE_STATE } from './screen_model';
import { menuBannerMode, readMenuBannerExpanded } from './menu_banner';

// 單獨按下修飾鍵本身（實體鍵盤按 Shift 準備打大寫）不算「下一個按鍵」，黏滯 Ctrl 不解除。
var MODIFIER_KEY_NAMES = ['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'AltGraph'];
import { keyEventPredatesModalClose } from './modal_key_gate';
import icon128 from '../icon/icon_128.png';
import { MOUSE_CURSOR_URLS } from './mouse_cursors';
import { isAndroidApp, androidNotify } from './android_bridge';
import { justPushedMinutes, JUST_PUSHED_MS } from './just_pushed';
import { canEditCommentHere } from './comment_edit';
import { staticReaderKey } from './saved_articles';

// Alt remap 送鍵之後，多久之內把組字事件當成 dead key 的副產物吞掉。
// macOS 的 ⌥E/⌥I/⌥N/⌥U 是組合重音的 dead key：即使 keydown 被 preventDefault，
// 仍可能開一次組字並 commit 出 é/î/ñ/ü。詳見 onCompositionStart / onInput 的防線。
export const ALT_COMPOSITION_SUPPRESS_MS = 150;

// 純函式而非 prototype method：onInput／onCompositionStart 在單元測試裡是用
// `TermView.prototype.onInput.call(假物件, e)` 呼叫的，那個假物件身上沒有別的方法。
// 順帶 at 為 undefined 時 NaN < n 是 false，未初始化的路徑自動走「沒有剛 remap」。
export function altRemapRecently(at, now) {
  return (now === undefined ? Date.now() : now) - at < ALT_COMPOSITION_SUPPRESS_MS;
}

// 終端機鍵盤路徑的入口守門：這個 keydown/keypress 該不該進到分派鏈？
// 抽成模組層純函式才測得到（原本是 constructor 裡的 closure）。
// 守護：tests/unit/term_view_alt_composition.test.js。
export function acceptsKeyEvent(e, isComposition) {
  // IME 組字中的 keydown（Chrome 回報 keyCode 229、iOS 的起始鍵是 0）由 input
  // 事件那條路處理，這裡一律丟掉。
  //
  // **例外：Alt 當 Ctrl 的送鍵**（2026-09，Alt 全面 remap 成 PTT 的 Ctrl）。
  // 舊註解寫「On both Mac and Windows, control/alt+key will be sent as original
  // key code even under IME」——這個前提對 macOS 的 Option 不成立：Option 是組字
  // 修飾鍵，⌥E/⌥I/⌥N/⌥U 是組合重音的 **dead key**，Chrome 對它們的 keydown 就是
  // 回報 keyCode 229（Firefox 有時是 0）。少了這個例外會同時壞兩件事：
  //   1. Alt+E/I/N/U 在 mac 上變啞巴鍵（送不出 ^E/^I/^N/^U）；
  //   2. 沒有人跑到 preventDefault ⇒ **組字照開**，é/î/ñ/ü 會從 compositionend
  //      那條路（onInput → onTextInput → _convSend）漏進 PTT。
  // e.code 不受 Option 影響（仍是 'KeyE'），altRemapCharCode 認得出來。
  // 真 IME 的 229 不受影響：那時 altKey 是 false。
  //
  // keyCode 0 那半是 iOS 來的，但**刻意保留**：專案目標是主流桌機瀏覽器
  //（CLAUDE.md），不為手機做相容，而它在桌機 IME 也在作用，移除有風險、零收益。
  // 不要再把它當待辦。
  if ((e.keyCode == 229 || e.keyCode == 0) && !isAltRemapEvent(e))
    return false;

  // iOS sends backspace when composing. Disallow any non-control keys during it.
  if (isComposition && !e.ctrlKey && !e.altKey)
    return false;

  // Don't process meta keys, like Mac's command key.
  if (e.metaKey)
    return false;

  return true;
}

// enhance 旗標，只給「好讀累積長頁」（buf.pageLines）那兩個 render 分支用。
// 意思是：這批列是 cloneRow 出來的**快照**，append 之後永遠不會再被寫入，所以
// 「列物件參考相同 ⇒ 內容相同」成立 → Screen 可以拿它做增量標註／元素快取
// （見 src/js/screen_annotate_cache.js）。
// 原生 24 列畫面與列表視窗**不可以**帶這個旗標：那裡的列是 term_buf 就地改寫的
// 活 buffer，參考一路不變但內容每幀都在變，套快取會一直畫出上一幀的內容。
// 凍結成模組常數（而不是每次 new 一個 literal）純粹是省一次配置。
const STABLE_ROWS = Object.freeze({ stableRows: true });
// 唯讀閱讀頁（showStaticArticle）：存檔＝好讀累積頁的快照 ⇒ 列參考穩定、當文章（pageState 3）
// 標註（樓層、推文合併、推文卡片），好讀開著。凍結常數：annotationsKey 的 refs 比對靠引用相同。
const STATIC_ARTICLE_OVERRIDES = Object.freeze({ stableRows: true, pageState: 3, easyReading: true });

// 「這一幀沒有任何列要上游標底色」。共用同一個凍結物件 → Screen 的 useState 以
// Object.is 比較，連續的「不上色」不會白白觸發 render。
// col＝底色從第幾欄畫起（0 = 整列），與可點區同源，見 cursor_highlight.highlightColStart。
const NO_CURSOR_HIGHLIGHT = Object.freeze({ row: -1, cls: null, col: 0 });

// flattenListBuffer 的置底 map 參數：看板列表沒有置底列（那是 read.c 的概念），
// 但那支純函式的簽章是兩個 map ⇒ 共用一個永不寫入的空 Map（它只 forEach 讀取）。
const EMPTY_PINNED_MAP = new Map();

// 現在是誰在畫列表畫面（文章列表好讀 ListSession／看板列表 BoardListSession），
// null ＝原生（沒有人接管，鍵盤／滑鼠／捲動一律走原路）。**唯一真相源是
// App.activeListSession**（它讀 buf.listRenderOwner）——term_view 這邊的分派點有
// 六處，各自推導一次就是遲早漏一處的靜默錯畫。
// 寫成吃 core 的模組層純函式而不是 prototype 方法：好幾支 unit 測試是用
// `TermView.prototype.onKeyDown.call(plainCtx, …)` 呼叫的，`this` 上沒有方法。
function listOwnerOf(core) {
  return core && core.activeListSession ? core.activeListSession() : null;
}

// 依樣造一列全空白（預設 attr）的 TermChar 列，給短頁補列用。兩種列表各自快取
// 一份（來源 header 不同），造法共用這一支。
function blankRowLike(src) {
  const row = cloneRow(src);
  for (let i = 0; i < row.length; ++i) {
    row[i].ch = ' ';
    row[i].isLeadByte = false;
    row[i].resetAttr();
  }
  return row;
}

// 累積頁裡我們自己加的一列灰字（不是 PTT 送的）。
function noteRowLike(src, text) {
  const row = blankRowLike(src);
  for (const cell of row) Object.assign(cell, { hyperlink: '', startOfURL: false, endOfURL: false, partOfURL: false, partOfKeyWord: false });
  let lead = false;
  [...u2b(text)].slice(0, row.length).forEach((ch, i) => {
    lead = !lead && ch > '\x80';
    Object.assign(row[i], { ch: ch, fg: 0, bright: true, isLeadByte: lead });
  });
  return row;
}

// Snapshot-clone a screen row (TermChar[]) for retention in buf.pageLines. The live
// 24-row buffer is overwritten as PTT repaints, so accumulated rows must be copied.
// A JSON clone would strip the TermChar PROTOTYPE methods (isStartOfURL / getColor /
// getFg…) that <Row>/LinkSegmentBuilder call at render time — the easy-reading page
// is now drawn through <Screen>, so those methods must survive. Copy each char's own
// (primitive) data props onto a fresh object that keeps the same prototype: a real
// content snapshot that is still a method-bearing TermChar.
function cloneRow(row) {
  return row.map(function(ch) {
    return Object.assign(Object.create(Object.getPrototypeOf(ch)), ch);
  });
}

// How many cells the SERVER's cursor mark covers on this row. Two generations
// (comment_parse.js LIST_CURSOR_* block): the old full-width ● is a DBCS pair
// (isLeadByte on cell 0) covering [0,1]; the new half-width ">" (pttbbs b9a5029f,
// STR_CURSOR) covers [0] only. Read it off the cell itself rather than the glyph so
// a '>'-covered 7-digit number (col 0 would then hold a digit) still measures 1.
function serverCursorWidth(row) {
  return row.length && row[0].isLeadByte ? 2 : 1;
}

// Board-list sequence-number column: pttbbs `bbs.c#readdoent` opens every article
// row with prints("%7d", num) → cells [0,7), right-aligned, space-padded.
var LIST_NUM_COL_END = 7;

// Repaint a cloned row's sequence-number column from the number the accumulator
// resolved for it, so the stored row always shows the FULL number in native "%7d"
// form. Three things can corrupt those cells on the wire, and this one write fixes
// all of them (nums[i] != null already proves the row IS a numbered article row):
//   1. cursor mark — old full-width ● swallowed cells [0,1] incl. the top digit;
//      new half-width '>' covers cell 0 (the padding space).
//   2. partial redraw — the server can leave the leading digit cell blank after the
//      cursor moves off a row ("  51281" for 351281); pageArticleNums' monotonicity
//      repair recovers the NUMBER but nothing used to repair the cells, so the row
//      rendered a digit short. Invisible while our cursor was the 2-cell ●, plainly
//      visible ("> 51281") once it became 1-cell '>'.
//   3. short numbers (`/` search results, e.g. 531) — right-aligning into the same
//      7-wide field reproduces the native "    531" exactly, which is what the old
//      prefix-splicing logic kept getting wrong (the "/搜尋後行首出現數字" bug).
// Attributes are untouched (native prints the number with the row's own attrs).
function relabelListCursorRow(row, fullNum) {
  if (fullNum == null || row.length < LIST_NUM_COL_END) return;
  var s = String(fullNum);
  if (s.length > LIST_NUM_COL_END) return; // wider than the field: leave as painted
  var padded = ('       ' + s).slice(-LIST_NUM_COL_END);
  for (var c = 0; c < LIST_NUM_COL_END; ++c) {
    row[c].ch = padded[c];
    row[c].isLeadByte = false;
  }
}

// Restore a cloned cursor-on-★pinned row's cursor cells to the spaces they
// covered (a pinned row has no number to relabel — the mark sat over plain
// padding), so the accumulated row renders identically to its cursor-free form.
function blankListCursorMark(row) {
  for (var c = 0, w = serverCursorWidth(row); c < w && c < row.length; ++c) {
    row[c].ch = ' ';
    row[c].isLeadByte = false;
  }
}

// 底部浮動提示離底的距離：讓開終端機的底部 inset（手機的底部工具列＋safe-area＋軟鍵盤，
// App._onVisualViewport 寫 --term-bottom-inset）。工具列的 z-index 比提示高，不讓開就整個
// 被蓋住；軟鍵盤只縮 visual viewport，position:fixed 的輸入框會落在鍵盤後面。
function aboveBottomInset(px) {
  return 'bottom:' + hintBottomCss(px, false) + ';';
}

const BBSLINE_SEL = '[data-type="bbsline"]';
const bbslineRow = (el) => ({ row: parseInt(el.getAttribute('data-row')), col: 0 });
function firstBbsline(n) {
  if (!n || n.nodeType !== 1) return null;
  return n.matches(BBSLINE_SEL) ? n : n.querySelector(BBSLINE_SEL);
}
function lastBbsline(n) {
  if (!n || n.nodeType !== 1) return null;
  const all = n.querySelectorAll(BBSLINE_SEL);
  return all.length ? all[all.length - 1] : n.matches(BBSLINE_SEL) ? n : null;
}

// 選取端點落在任何一列（bbsline）之外：取端點後面第一列的開頭；後面沒有列就取前面最後
// 一列的行尾。端點的子節點裡找不到（或端點是列外的文字節點，例如好讀「展開引言」鈕的字）
// ⇒ 往外一層，把端點當成「在這個節點之前（offset 0）／之後」再找；最多到 `.main`
// （再外面是 #easyReadingLastRow，它的列號恆為 0）。都找不到回 null。
export function selectionPointOutsideRow(node, pos) {
  let n = node;
  let p = pos;
  while (n && n.nodeType !== 9) {
    const hit = n.nodeType === 1 ? pointAmongChildren(n, p) : null;
    if (hit) return hit;
    if (n.classList && n.classList.contains('main')) break;
    const parent = n.parentNode;
    if (!parent) break;
    const idx = Array.prototype.indexOf.call(parent.childNodes, n);
    p = p > 0 ? idx + 1 : idx;
    n = parent;
  }
  return null;
}

function pointAmongChildren(node, pos) {
  const kids = node.childNodes;
  for (let i = pos; i < kids.length; ++i) {
    const el = firstBbsline(kids[i]);
    if (el) return bbslineRow(el);
  }
  for (let i = Math.min(pos, kids.length) - 1; i >= 0; --i) {
    const el = lastBbsline(kids[i]);
    if (el) return { row: parseInt(el.getAttribute('data-row')), col: textCellWidth(el.textContent) };
  }
  return null;
}

export function TermView() {
  //new pref - start
  this.bbsWidth = 0;
  this.bbsHeight = 0;
  this.dbcsDetect = true;
  // 游標底色（pref mouseBrowsingHighlightColor）→ color.css 的 bN。滑鼠 hover 與
  // 鍵盤游標共用同一個顏色，對映在 cursor_highlight.highlightClass。
  // 歷史坑：這個欄位曾經**只被寫入從未被讀**（React 化時斷鏈），使用者選什麼色
  // 畫面都是硬寫的綠色 b2。動這條路徑時務必確認 applyCursorHighlight 仍讀得到它。
  this.highlightBG = DEFAULT_HIGHLIGHT_BG;
  // 鍵盤操作時也標示游標所在列（pref keyboardCursorHighlight，預設開）。
  this.keyboardCursorHighlight = true;
  // 游標所在列的樣式層（pref cursorRowBrighten / cursorRowBackground）。上面兩個
  // 是「哪一列」的來源層，這兩個是「畫什麼」，兩層正交、兩種樣式可同時開。
  // 值須與 pref_storage.js DEFAULT_PREFS 一致。
  this.cursorRowBrighten = true;
  this.cursorRowBackground = false;
  this.charset = 'big5';
  // 滑鼠子開關（pref mouseLeftClick / mouseMiddleClick / mouseWheel）。總開關是
  // buf.useMouseBrowsing，gating 一律走 mouse_regions.resolveMouseGates。
  // 值域：mouseMiddleClick 0=關閉 1=貼上 2=左方向鍵；mouseWheel 0=關閉 1=上下頁。
  // mouseWheelSmoothScroll：滾輪平滑捲動，只作用於文章列表好讀模式（見 pref_storage）。
  // 值須與 pref_storage.js DEFAULT_PREFS 一致。
  this.mouseLeftClick = true;
  this.mouseMiddleClick = 2;
  this.mouseWheel = 1;
  this.mouseWheelSmoothScroll = true;
  // mouseBackNav：攔截瀏覽器的「返回」→ 左方向鍵（0 關 1 開）。來源含觸控板
  // 左滑手勢、滑鼠側鍵、Alt+←／⌘[、工具列上一頁，全走同一條 history sentinel。
  this.mouseBackNav = 1;
  // mouseServerReport：把滑鼠事件回報給 PTT server（XTerm SGR）。預設關，理由見
  // pref_storage.js。真的要送還得主機自己開了 tracking（buf.mouseReport.isActive()）。
  this.mouseServerReport = false;
  // 點擊範圍（pref mouseListClickStart / mousePushClickStart / mousePushClickEnd）：
  // 文章列表的可點起始欄（＝底色起始欄）與推文列可點區的起訖。決策在
  // mouse_regions.clickableColStart / pusherClickRange；生效與否跟著總開關
  // （listClickRangeOn）。
  this.mouseListClickStart = DEFAULT_LIST_CLICK_START;
  this.mousePushClickStart = DEFAULT_PUSH_CLICK_START;
  this.mousePushClickEnd = DEFAULT_PUSH_CLICK_END;
  // 邊緣翻頁區（pref mouseEdgePaging，預設開）：頂列 Home／底列 End／右緣上下半
  // 翻頁（文章內是整片上下半）。與總開關 and 過之後餵進 resolveMouseRegion。
  this.mouseEdgePaging = true;
  // 功能鍵可點（pref mouseFunctionKeys）。與總開關 and 過之後才決定要不要算
  // functionKeyRows（見 _renderScreenLines）。
  this.mouseFunctionKeys = true;
  //this.highlightFG = 7;
  this.fontFitWindowWidth = false;
  // 手機軟鍵盤蓋住的底部高度（px），App._onVisualViewport 寫、setTermFontSize 讀。
  // 見 mobile_layout.keyboardInset、term_size.termLayoutOffsets。
  this.keyboardInset = 0;
  // 手機頂部 App Bar 蓋住的高度（px），App._onVisualViewport 寫（setTopInset）。0 ＝桌機。
  this.topInset = 0;
  // 手機列表卡片放不下時視口少掉的高度（term_size.listViewportCut；0 ＝不縮）。
  this.listViewportCutPx = 0;
  // 好讀文章換行版面放不下時 .main 少掉的高度（同上，easy_reading._scrollBy 要扣）。
  this.reflowViewportCutPx = 0;
  this._notifiedListViewportCut = 0;
  // 手機版面的畫面類型（docs/mobile.md「Phase 3」「Phase 4」）：
  //   mobileSurface  'grid'（塞滿縮放）｜'article'（好讀長頁換行）｜'list'（列表卡片）。
  //                  唯一寫入點 setMobileSurface，由 App._applyMobileGeometry 呼叫；
  //                  推導在 _syncMobileSurface（每次 render 前對帳）。
  //   reflow         ＝ 'article'（`.main.mobileReflow`）。以 col 判斷的滑鼠區域全關
  //                  （mouse_regions.resolveMouseGates/Region 的 reflow）。
  //   listCards      ＝ 'list'（`.main.mobileListCards`）。body 列畫成固定高卡片
  //                  （render/list_card.js），列表 session 的列高＝LIST_CARD_ROWS*chh。
  //   reflowWidth    非 grid 時 `.main` 的寬（px，＝視窗寬），null ＝照 chw*cols 算。
  this.mobileSurface = 'grid';
  this.reflow = false;
  this.listCards = false;
  this.reflowWidth = null;
  //new pref - end

  this.bbsViewMargin = 0;

  this.buf = null;
  this.bbscore = null;
  this.page = null;

  // Cursor
  this.cursorX = 0;
  this.cursorY = 0;

  // **刻意留在 view**：這是 EasyReading._enabled 的 bindProperty 來源（easy_reading.js
  // constructor），同時被 redraw 的分支判斷／list_session／debug_recorder／e2e 探針當
  // 公開旗標讀（docs/easy-reading.md）。搬進 easy_reading.js 等於拆掉那個契約。
  // 手動開關一律走 App.switchToEasyReadingMode / exitEasyReading，勿直接翻這個旗標。
  this.useEasyReadingMode = false;

  // List easy reading hides the PTT cursor while the buffer render owns the
  // screen (the real cursor points into the 24-row buffer, not the long list).
  this._cursorHidden = false;

  // 列表好讀模式的游標底色座標（都是「渲染後的 24 列」列號，與 server 幾何無關）：
  //   _listCursorRow 虛擬游標列，由 buildListWindowLines 每次組視窗時寫入
  //   _listHoverRow  滑鼠停留列，由 onListMouseMove 寫入（-1 ＝ 沒停在可點的列上）
  this._listCursorRow = -1;
  this._listHoverRow = -1;

  // 游標底色的「誰最後動誰贏」仲裁狀態（決策在 js/cursor_highlight.js）：
  //   _highlightMover  'mouse' | 'keyboard'，最後移動的是誰
  //   _highlightMode   上一次套用時的模式，用來排除模式切換造成的假移動
  //   _lastCursorRow   上一次套用時的鍵盤游標列（native=buf.cur_y、listBuffer=_listCursorRow）
  this._highlightMover = 'mouse';
  this._highlightMode = null;
  this._lastCursorRow = -1;

  // 這一幀的 `.main` 裝的是不是「固定格線的一整螢幕」（原生／functionMode 原生鏡像／
  // 列表好讀視窗）。好讀的累積長頁不是 —— 它是一份可自由捲動的長文，第 N 列與格線
  // 第 N 列毫無關係，`buf.cur_y` 在那裡指不到任何一列，所以**閃爍游標整個隱藏**
  // （_applyCursorVisibility）。文章內的輸入情境不受影響：按任何單字元鍵都會先進
  // functionMode 鏡像原生 24 列（easy_reading._onKeyDownProcessUI），那是格線幀。
  // 只有真的重畫畫面的分支才改它。
  this._gridRender = true;

  // _gridRender 的**姊妹旗標，語意不同**：這一幀畫出去的 srow 是不是 buf 的列號。
  // 列表好讀視窗是格線幀（_gridRender=true）但 srow 是「整段序列」的 index ⇒ 拿
  // buf.cur_y 反查會錨到毫無關係的一列。由 _renderScreenLines 依實際餵出去的 lines
  // 推導（cursor_anchor.paintedRowsAreBufRows），首次 render 之前是惰性值。
  this._srowIsBufRow = true;

  // 閃爍游標抑制（autoHideBlinkCursor）：PTT 自己畫了 '>' 游標的畫面（列表／選單）
  // 不需要再疊一個閃爍游標。與 _cursorHidden 是**兩個獨立來源**，用 OR 合併於
  // _applyCursorVisibility —— 不可共用一個旗標：_cursorHidden 會讓 updateCursorPos
  // 提早 return（位置不再更新），而 list_session 的 showCursor() 會把它清掉，
  // 連帶把這裡的抑制狀態一起清掉。
  this._cursorSuppressed = false;

  // 這一幀的 (cur_x, cur_y) 落在格線外（PTT 偶爾會把 cur_x 送成 cols）。第四個獨立
  // 來源，同樣 OR 進 _applyCursorVisibility。**必須是「藏起來」而不是「不更新」**：
  // 舊版在這裡直接 early-return，游標仍然可見卻停在上一次的座標 ⇒ 畫面已經換了、
  // 游標還留在原地，看起來就是「戳出反白輸入匡」。
  this._cursorOutOfRange = false;

  // 上一次送進 debug 錄製器的游標座標，用來做「真的動了才取樣」的節流。
  this._lastGeomKey = null;
  this.autoHideBlinkCursor = true; // 須與 pref_storage.js DEFAULT_PREFS 一致

  // Work mode (enableWorkMode) repaints the screen in grays via CSS only, so the
  // cursor's inline color has to be told about it — see cursor_color.js. Kept in
  // sync by App.onPrefChange → setWorkMode.
  this.workModeActive = false;

  // Sticky "we are in a board-list context" flag for blacklist hiding. Pressing v
  // (設定已讀未讀記錄) overlays a prompt on the list whose status row no longer
  // parses as LIST(2), so the per-frame pageState gate alone would un-hide every
  // blacklisted row for the whole duration of that prompt. Updated in
  // _renderScreenLines: true on LIST(2), false on MENU(1)/READING(3), unchanged on
  // transient/overlay states (0/5/6) so list hiding survives across them.
  this._inBoardListContext = false;

  // Enhanced Add-on: comment blacklist (lower-cased Set) + floor numbering.
  // Set from prefs via App.onPrefChange. Floor numbers are computed at render time
  // by Screen#computeAnnotations (a fresh FloorCounter walks the whole `lines`); in
  // easy reading `lines` is the full accumulated pageLines, so cross-page numbering
  // falls out naturally — no persistent counter on the view is needed.
  this.blacklist = new Set();
  // Title keyword blacklist (lower-cased keyword array). Board-list only: hides any
  // post whose title contains one of the keywords. Set via App.onPrefChange.
  this.titleBlacklist = [];
  // 關注名單（P33，pref followList／followTitleList／enableFollowList）：只改顯示。
  this.followAuthors = new Set();
  this.followTitleKeywords = [];
  this.enableFollowList = true;
  // 只看關注（P36，js/follow_only.js）：followOnly＝切換鈕（使用者按的，存 localStorage），
  // enableFollowOnly＝功能開關（pref）。生效條件見 listFollowOnly。
  this.followOnly = false;
  this.enableFollowOnly = true;
  this._followOnlyCache = null;
  // 推文篩選（P29，docs/comment-filter.md）：{ userid, op, articleId } | null。只活在設定當下
  // 那一篇（articleId ＝ _articleInstanceId），換文就清掉。只改顯示、不送鍵。
  this._commentFilter = null;
  this._commentFilterListeners = new Set();
  this._emittedCommentFilter = null;
  // 引用穩定（render 層的細線直接掛它）。
  this._onCommentFilterToggle = this.toggleCommentFilterSkip.bind(this);
  // 好讀文章把長引言收起來（P106，js/quote_collapse.js、render/quote_fold.js）。pref enableQuoteCollapse；
  // _quoteExpanded＝這一篇展開過的段落 key（換文就清）。只改顯示、不送鍵。
  this.enableQuoteCollapse = true;
  this._quoteExpanded = [];
  this._onQuoteExpand = this.expandQuote.bind(this);
  this.showFloorNumbers = true;
  // 好讀「連續同作者推文合併」：render 層合併（Screen#computeAnnotations +
  // comment_merge.js），僅好讀文章頁生效。Set via App.onPrefChange.
  this.mergeSameAuthorComments = true;
  this.mergedCommentEachTime = true;
  // 推文區塊行距（內緊外鬆）：純 CSS，容器 class 由 render/screen.js 掛。
  // Set via App.onPrefChange.
  this.commentBlockSpacing = true;
  // 已讀文章低亮（列表）：純 CSS，容器 class 由 render/screen.js#_setDimRead 掛。
  // Set via App.onPrefChange.
  this.dimReadArticles = true;
  // 裝置端 AI（Chrome Prompt API）總開關。每個 AI 子功能的生效條件都是
  // `enableAi && <子開關>`，AND 在下面 _renderScreenLines 匯總（單一 choke point）。
  // Set via App.onPrefChange.
  this.enableAi = false;
  // 好讀「左圖右文」的裝置端 AI 校正開關。只是「讓 AI 浮動按鈕出得來」，實際推論
  // 仍要使用者按下該按鈕。Set via App.onPrefChange.
  this.enableCaptionAi = false;
  // 文章頁「⋯」浮動工具裡的圖文並排／開燈鈕能不能出現（關掉時效果一併還原，見
  // render/screen.js#update）。Set via App.onPrefChange.
  this.showMergeCaptionButton = true;
  this.showLightsOnButton = true;
  // Debug 錄製鈕（也收在「⋯」裡，任何畫面都出現）：App.setDebugMode 設定；
  // onDebugRecord 由 App 在啟動時指派一次（引用穩定）。
  this.debugRecordButton = false;
  this.onDebugRecord = null;
  // 「存下最近 3 分鐘」鈕（背景錄製開著時出現）：App.setBackgroundRecording 設定；
  // onDebugSave 由 App 在啟動時指派一次。
  this.debugSaveButton = false;
  this.onDebugSave = null;
  // 電腦版工具列的控制器（js/desktop_toolbar.js），由 App 建好之後指派一次。
  this.desktopToolbar = null;
  // 手動錄製中與否交給 render 端**現問**（不是每幀的布林快照）：screen.js 有不換 props
  // 的重畫（游標底色慢路徑），快照會在那裡把錄製中蓋回去。引用穩定。背景錄製不算。
  this.isDebugRecording = () =>
    !!(
      this.bbscore &&
      this.bbscore.debugRecorder &&
      this.bbscore.debugRecorder.isRecording &&
      !this.bbscore.debugRecorder.background
    );
  // Same-author comment highlighting: tint comments written by the 原PO.
  // _articleAuthor is parsed from the article header (first page only) and kept
  // across page-downs; see redraw().
  this.highlightAuthorComments = true;
  // Auto-fix broken URLs: detect URLs broken by injected spaces / missing scheme /
  // split file extension and show a repaired clickable link below (src/js/url_fix.js).
  this.enableAutoFixUrl = true;
  // Bare-domain auto-link: linkify a domain written without scheme AND without a
  // path ("indiegametw.com") in place (src/js/bare_domain.js). Both modes.
  this.enableBareDomainLink = true;
  this.enableSteamgiftsLink = true;
  // 裸網域的裝置端 AI 複核（Chrome Prompt API）：只能**撤掉**規則已允許的連結
  // （單向收縮），關閉／不支援時結果恆等於純規則結果。Set via App.onPrefChange.
  this.enableUrlAi = false;
  // Auto-link X(Twitter) @handles (format-valid ones) in article body/comments.
  // Existence verification is currently off — see Screen.js / docs/enhanced-addon.md.
  this.enableXMention = true;
  this._articleAuthor = null;
  // 自己的推文標示：登入者帳號（小寫）取自選單底部狀態列（string_util.parseStatusUserid，
  // 只在 pageState＝選單時讀 ⇒ 手動登入也拿得到）；換連線由 App 呼叫 resetSelfId 清掉。
  this.highlightSelfComments = true;
  this._selfId = null;
  // 推完文短暫標出剛推的那幾則（js/just_pushed.js，P42）：pref markJustPushed＋生效中的狀態。
  this.markJustPushedEnabled = true;
  this._justPushed = null;
  this._justPushedTimer = null;
  // 剛送出、下面要放「修改」鈕的那幾則（docs/comment-edit.md）。onEditJustSent 由 App 指派一次，引用穩定。
  this._justSent = null;
  this.onEditJustSent = null;
  // Board of the article being read (same header line); fallback board for a
  // boardless #AID link. Assigned by the App like flashListHint etc.
  this._articleBoard = null;
  // 文章檔頭「標題」列（同一個 header 事件），手機 App Bar 的標題。
  this._articleTitle = null;
  // 同一個檔頭事件的作者 id（原大小寫）＋發文時間，手機 App Bar 捲過檔頭後的副標（P58）。
  this._articleByline = null;
  this.onAidClick = null;
  // 點留言裡的 >>12（js/floor_jump.js）：App 啟動時指派；開關關著 ⇒ 傳 null，照舊是普通文字。
  this.onFloorJump = null;
  this.enableFloorJump = true;
  // 「開燈」需要切 pmore 色彩顯示模式時的入口（App 指派，見 pttchrome.jsx）。
  this.onLightsRawMode = null;
  // Pusher highlight: lower-cased id of the pusher whose comments are currently
  // highlighted (whole row), or null. Set by togglePusherHighlight on click.
  this._selectedPusher = null;
  // Monotonic id bumped only when a NEW article's first page starts accumulating
  // (accumulatePageLines new-article branch). Stable across same-article page-downs
  // and forced redraws, so Screen can reset the "enlarge all images" toggle on
  // article change / re-entry WITHOUT resetting on every concat'd page-down (which
  // would happen if it keyed off the `lines` reference). See Screen.js.
  this._articleInstanceId = 0;
  // Article-line number ("目前顯示: 第 S~E 行") of the LAST row currently in buf.pageLines
  // (= previous accumulated screen's rowIndexEnd), or null when not tracking. Used by
  // accumulatePageLines to size cross-page overlap from PTT's absolute row numbers
  // instead of purely from content — see comment_parse.resolvePageOverlap.
  this._accEndRow = null;
  // Page signature ("S~E") of the last screen actually accumulated into buf.pageLines.
  // EasyReading._onScreenSettled compares it with the settled screen's signature to
  // detect "this server response never reached accumulatePageLines" (its cursor park
  // landed in a cursor-only notify window, so redraw was never called for it) and
  // forces one redraw. Reset with the rest of the tracking in hideEasyReadingOverlays.
  this._lastAccumulatedSig = null;
  // 反向讀取（End）的累積事實；null＝沒有在反向讀取。見 beginReverse 與
  // docs/easy-reading.md「反向讀取」。
  //   junction      J＝開始反向時 pageLines 的長度（head 的列數）；新頁一律插在這裡
  //   headEndLine   H_E＝開始反向時的 _accEndRow（head 凍結，不再往後長）
  //   tailStartLine / tailEndLine  tail 覆蓋的行號範圍（null＝End 的落地頁還沒到）
  //   tailComplete  tail 的末頁已是 100%（否則要先往下補）
  this._reverse = null;
  // 上一段反向讀取怎麼結束的（EasyReading 讀它決定收尾）：null | 'stitched' |
  // 'joined' | 'dropped'。由 beginReverse 清掉。
  this._reverseResult = null;
  // 官方推文實況的累積狀態（見 _accumulateLive）。null＝沒在接實況。
  this._live = null;

  // 素色畫法／正在退一級重畫（render_fallback.js）。
  this._plainRender = false;
  this._plainScreen = null; // 素色是在哪個畫面開始的（換到別的才再試一般畫法）
  this._plainPaused = null; // 素色期間暫停的接管功能
  this._plainHinted = false;
  this._renderRecovering = false;

  this.lineWrap = 78;

  //this.DBDetection = false;
  this.blinkOn = false;
  this._blinkPhase = false; // toggleBlinkPhase：true＝游標可見、閃爍字變透明的那半秒

  // React
  this.componentScreen = {
    setCursorHighlight() {},
    setSelectedPusher() {},
    notifyLayoutChanged() {},
    syncRowIndex() {},
    syncToolbarTools() {},
  };

  this.selection = null;
  this.input = document.getElementById('t');
  this.BBSWin = document.getElementById('BBSWindow');
  this.enablePicPreview = true;
  this.scaleX = 1;
  this.scaleY = 1;

  var dynamicStyle = document.createElement('style');
  document.head.appendChild(dynamicStyle);
  this.dynamicCss = dynamicStyle.sheet;

  // for cpu efficiency
  this.innerBounds = { width: 0, height: 0 };
  this.firstGridOffset = { top: 0, left: 0 };

  // for notifications
  this.enableNotifications = true;
  // Deep link 交接通知（標題閃爍 + 系統通知）。刻意與 enableNotifications 分開：
  // 後者的文案就是「啟用水球通知」，而且在 App.onData 實際是當「要不要解析水球
  // 封包」的閘門在用；兩者的騷擾曲線也不同（水球高頻、交接低頻且可操作 —— 不通知
  // 等於功能靜默失效）。見 pref_storage.deepLinkHandoffNotify。
  this.deepLinkHandoffNotify = true;
  // 一般狀態提示（flashListHint 的一般級＋setListLoading）的總開關。錯誤級不受影響，
  // 見 status_hint.js / pref_storage.showStatusHints。
  this.showStatusHints = true;
  this.titleTimer = null;
  this.notif = null;
  // 閃爍前的原始 document.title，停止時還原用。null = 現在沒在閃。
  this._flashBaseTitle = null;

  Object.defineProperty(this, 'mainContainer', {
    get: function() { return document.getElementById('mainContainer') },
  });

  var mainDisplay = document.createElement('div');
  mainDisplay.setAttribute('class', 'main');
  this.BBSWin.appendChild(mainDisplay);
  this.mainDisplay = mainDisplay;

  // React 的專用容器。**不可以讓 React 直接 render 進 `.main`**：React 19 在 root
  // container 首次 mount 的 commit 會執行 `container.textContent = ''`
  // （react-dom-client 的 HostRoot mutation phase）⇒ 任何預先放進 `.main` 的節點
  // （下面那顆 #cursor）第一次 render 就被清光。切一層自己的容器，React 只擁有它。
  var screenRoot = document.createElement('div');
  screenRoot.setAttribute('id', 'screenRoot');
  mainDisplay.appendChild(screenRoot);
  this.screenRoot = screenRoot;

  // 閃爍游標。**住在 `.main` 裡面，和列共用同一棵 DOM 樹、同一個座標系**——捲動由
  // `.main` 一起帶著走、縮放由 `.main` 的 transform 一起套。歷史上它掛在 #BBSWindow
  // （fixed）底下、用格線公式算絕對座標，於是每次捲動／縮放都要補一個補償項，漏一條
  // 就「推文時游標戳出反白輸入匡」（cbee3f5 → 865b828 修了兩輪仍復發）。
  //
  // 位置**錨在該列真正被畫出來的節點**（updateCursorPos → _rowAnchor → offsetTop），
  // 不是 `cur_y*chh`：後者只是「這一列應該在哪」的算術模型，與 layout 的實際結果之間
  // 沒有任何守門，任一列的 line box 被撐大就整批脫鉤（見 js/cursor_anchor.js 開頭）。
  //
  // **不要再把它搬回 .main 外面，也不要再引入任何 scrollTop／scale／列高補償。**
  // 守護：tests/e2e/offline/cursor_shape.offline.spec.js
  var bbsCursor = document.createElement('div');
  bbsCursor.setAttribute('id', 'cursor');
  bbsCursor.setAttribute('class', 'terminal_display');
  mainDisplay.appendChild(bbsCursor);
  this.bbsCursor = bbsCursor;

  var lastRowDiv = document.createElement('div');
  lastRowDiv.setAttribute('id', 'easyReadingLastRow');
  // 只建**空的** wrapper span，內容一律由 _mirrorStatusRowToFooter 填（真狀態列
  // 的即時鏡像，含真實顏色與功能鍵）。這個 wrapper 不可省：setSingleChild 寫的是
  // lastRowDiv.childNodes[0]，而 `#easyReadingLastRow > span` 的 CSS 也掛在它身上。
  //
  // 這裡曾經放一串寫死的假 footer（`(y)回應 (X%)推文 (←)離開`）＋一句上游待辦「找個
  // 方法更新它」。mirror 上線後那是假需求：#easyReadingLastRow 預設 display:none，唯一把它
  // 設成 block 的地方在 mirror 已經填好內容之後 ⇒ 那串字從來不會被看到。
  lastRowDiv.appendChild(document.createElement('span'));
  this.lastRowDiv = lastRowDiv;
  this.BBSWin.appendChild(lastRowDiv);

  // 文章左側「點這裡離開」的提示帶。
  //
  // 刻意**不放進 Screen/#mainContainer**，而是與 easyReadingLastRow 一樣當
  // BBSWindow 底下的獨立 div：
  //   1. .main 是好讀長頁的捲動容器，放裡面的 absolute 子元素會跟著內容捲走；
  //   2. 三種 render 分支（原生 24 列／好讀長頁／列表虛擬視窗）要行為一致，掛在
  //      scroller 之上就與分支無關；
  //   3. 原生模式 Screen 每幀都在 re-render，hover 布林不該進 React state。
  // 幾何由 setTermFontSize 寫（與 clientToPos 同源，見 mouse_geometry.js），
  // 樣式（含硬需求 pointer-events:none）在 css/main.css。
  var exitHintBand = document.createElement('div');
  exitHintBand.setAttribute('id', 'exitHintBand');
  this.exitHintBand = exitHintBand;
  this.BBSWin.appendChild(exitHintBand);

  // 邊緣翻頁區（pref mouseEdgePaging）的提示帶。與上面那條同樣的三個理由掛在
  // BBSWindow 底下，差別只在它的四邊都由 JS 寫（矩形由 resolveMouseRegion 決定，
  // 經 mouse_geometry.edgeBandRect 換算），而退出帶是固定的左 7 欄整片高。
  var edgeHintBand = document.createElement('div');
  edgeHintBand.setAttribute('id', 'edgeHintBand');
  this.edgeHintBand = edgeHintBand;
  this.BBSWin.appendChild(edgeHintBand);

  this.mainDisplay.style.border = '0px';
  this.setFontFace('MingLiu,monospace');

  this._keyboard = new TermKeyboard(
    this.checkLeftDB.bind(this),
    this.checkCurDB.bind(this),
    this._send.bind(this));

  // 最後一次 Alt remap 送鍵的時戳（見 keydown listener 與 altRemapRecently）。
  this._altRemapAt = 0;

  this.input.addEventListener('compositionstart', (e) => {
    this.onCompositionStart(e);
    this.bbscore.setInputAreaFocus();
  }, false);

  this.input.addEventListener('compositionend', (e) => {
    this.onCompositionEnd(e);
    this.bbscore.setInputAreaFocus();
    // Some browsers fire another input event after composition; some not.
    // The strategy here is to ignore the inputs during composition.
    // Instead, we pull all input text at composition end, and clear input text.
    // So if input event do fire after composition end, we'll get a empty string.
    this.onInput(e);
  }, false);

  // _listInputWrap: while the list T2 input overlay (search keyword / jump
  // number) is open it OWNS the keyboard — the global handlers must not touch
  // events (keypress would leak chars to the server) and, critically, the
  // keyup handler below must not steal focus back to #t (that wedge ate every
  // keystroke: first keyup refocused #t, all further keys hit the frozen
  // swallow — the「/ 搜尋打不了字」bug).
  let shouldAcceptInput = () =>
    !this.bbscore.modalShown &&
    !this.bbscore.contextMenuShown &&
    !this._listInputWrap;
  let keyEventFilter = (e) => acceptsKeyEvent(e, this.isComposition);
  // 關框的那一下（例：Esc 關長推文輸入框）是按給 modal 的：modalShown 此刻已被
  // Mantine 的 capture handler 翻成 false，只能比事件時間（modal_key_gate.js）。
  let belongsToClosedModal = (e) =>
    keyEventPredatesModalClose(e.timeStamp, this.bbscore.modalClosedAt);

  addEventListener('keypress', (e) => {
    if (!shouldAcceptInput() || belongsToClosedModal(e) || !keyEventFilter(e))
      return;
    this._keyboard.onKeyPress(e);
  });

  addEventListener('keydown', (e) => {
    if (!shouldAcceptInput() || belongsToClosedModal(e) || !keyEventFilter(e))
      return;

    // macOS 的 dead key（⌥E/⌥I/⌥N/⌥U）即使被 preventDefault 仍可能開一次組字，
    // 而且 compositionstart 不保證會來（Windows 上根本不來）。記一個時間窗，讓
    // onCompositionStart / onInput 兩道防線自己判斷要不要吞掉，過期即失效 —— 用
    // 一次性旗標的話「何時清掉」沒有正確答案，會洩漏成永久狀態。
    // 代價：按下 Alt+字母後 150ms 內剛好 IME 上字會被丟掉一次，可接受。
    if (isAltRemapEvent(e)) this._altRemapAt = Date.now();

    if(e.keyCode > 15 && e.keyCode < 19)
      return; // Shift Ctrl Alt (19)
    this.onKeyDown(e);
  }, false);

  addEventListener('keyup', (e) => {
    // We don't need to handle code 229 here, as it should be already composing.

    if (!shouldAcceptInput())
      return;
    if(e.keyCode > 15 && e.keyCode < 19)
      return; // Shift Ctrl Alt (19)
    // set input area focus whenever key down even if there is selection
    this.bbscore.setInputAreaFocus();
  }, false);

  this.input.addEventListener('input', (e) => {
    this.onInput(e);
  }, false);
}


TermView.prototype = {

  onBlink: function() {
    // 頁面隱藏時不閃（看不到）。App 的 timerEverySec 仍照跑 antiIdle。
    if (document.hidden) return;
    this.blinkOn=true;
    this.buf.queueUpdate(true);
  },

  // 每秒閃爍相位（TermBuf.notify 尾端呼叫）。省電不變量（守護 tests/unit/blink_phase.test.js，
  // 數據見 docs/handoff/android-battery-drain.md）：
  //   - 游標只切換自己的 class：CSS 只動 visibility ⇒ 只需要 paint，不觸發 layout。
  //   - body.blink--active（SGR 5 閃爍字 .qq* 的 CSS 開關）只在 DOM 真的有閃爍字時才掛。
  //     切換 body class 會讓整棵樹做一次樣式失效，成本跟著節點數變大。
  //     toggle(force) 狀態不變時是 no-op；querySelector 每兩拍只跑一次，而且找到第一個就停。
  //     用整份 document 查，所以 InputHelperModal 的預覽也會閃。
  toggleBlinkPhase: function() {
    this._blinkPhase = !this._blinkPhase;
    this.bbsCursor.classList.toggle('cursor--blink-on', this._blinkPhase);
    var want = this._blinkPhase && !!document.querySelector('[class*="qq"]');
    document.body.classList.toggle('blink--active', want);
  },

  setBuf: function(buf) {
    this.buf=buf;
  },

  setConn: function(conn) {
    this.conn=conn;
  },

  // **真鍵盤／IME 的唯一出口**，所以這兩個（而且只有這兩個）走 conn 的 userKey
  // 變體：保留使用者的 ESC 組合鍵（ESC-L 跳行／ESC-數字 讀暫存檔）。其餘所有送出
  // 路徑（CommandQueue／App.setBBSCmd／App.sendData）用預設的
  // conn.send/convSend，那一邊會把懸空的 ESC 態一律化解。界線是**送出入口**，不是
  // 位元組內容 —— 推導見 vtkbd_send_state.js 檔頭，守護
  // tests/unit/user_key_send_wiring.test.js。
  // **兩支都先問 `adoptUserBytes`**（2026-09-19，fail-closed；勿拿掉、勿只加在其中
  // 一支）：列表好讀的 buffer/frozen 畫面上「選取 ≠ server 真游標」是常態，任何直接
  // 上線的使用者 byte 都可能對錯的那一列動作（本次是 Ctrl+X 轉錄到別篇）。守門放在
  // **送出入口**而不是按鍵分派點，是為了讓未來新增的送字路徑預設安全——同一條先例
  // 與完整推導見 `list_user_bytes.js` 與 `vtkbd_send_state.js` 兩份檔頭。
  // 守護 tests/unit/user_key_send_wiring.test.js。
  //
  // **這兩支是「真鍵盤／IME」的出口，不是「所有 byte」的出口**（2026-09-20 更正）：
  // 那道守門是給使用者按鍵的 cursor-sync 用的，機器狀態機的 byte 走
  // `App.sendMachineBytes`。把機器 byte 灌進這裡的後果是靜默的——好讀的自動翻頁被
  // 判 SWALLOW（每篇文章卡 620ms）、關設定頁的 `^L` 被判 ADOPT（列表好讀被踢到原生
  // 鏡像）。兩者實錄與推導見 `list_user_bytes.js` 檔頭「這一層只管使用者來源的 byte」。
  _send: function(data) {
    if (this.bbscore && this.bbscore.adoptUserBytes && this.bbscore.adoptUserBytes(data))
      return;
    if (this.conn)
      wire.sendUserKey(this.conn, data);
  },

  // `conv: true` ＝ payload 是 Unicode 文字而不是 byte，接手方必須自己轉 Big5
  // （否則送出去是亂碼，見 list_session.adoptUserBytes）。
  _convSend: function(data) {
    if (
      this.bbscore &&
      this.bbscore.adoptUserBytes &&
      this.bbscore.adoptUserBytes(data, { conv: true })
    )
      return;
    if (this.conn)
      wire.sendUserText(this.conn, data);
  },

  setCore: function(core) {
    this.bbscore=core;
  },

  _isConnected: function() {
    return this.bbscore.isConnected() && !!this.conn;
  },

  setFontFace: function(fontFace) {
    this.fontFace = fontFace;
    this.input.style.setProperty('font-family', this.fontFace, 'important');
    this.mainDisplay.style.setProperty('font-family', this.fontFace, 'important');
    this.lastRowDiv.style.setProperty('font-family', this.fontFace, 'important');
    document.getElementById('cursor').style.setProperty('font-family', this.fontFace, 'important');
  },

  // TermBuf.notify 每一幀的入口。
  update: function() {
    this.redraw(false);
  },

  // 所有重畫的共同入口（notify 的每一幀，以及改設定、改視窗大小這些直接呼叫）。
  // 正式版畫不出來就退一級重畫（render_fallback.js）；真正的畫法在 _paint。
  redraw: function(force) {
    redrawWithFallback(this, force);
  },

  // 新連線：恢復一般畫法。
  resetRenderFallback: function() {
    this._plainHinted = false;
    if (this._plainRender) leavePlain(this);
  },

  // 素色中畫面靜止下來（TermBuf 的 settle）：換到別的畫面了就再試一次一般畫法。
  retryNormalRender: function() {
    retryOnNewScreen(this);
  },

  // 這一幀認不出是什麼畫面：停掉正在接管畫面的功能，回原生。
  releaseTakeover: function(err) {
    releaseTakeover(this, err);
  },

  // 素色：server 的 24 列（唯讀頁是存檔的每一列）照顏色畫，不跑任何加工（render_fallback.js 的最後一級）。
  _redrawPlain: function() {
    var buf = this.buf;
    var saved = this._staticRows;
    if (!saved) {
      runIsolated('render:overlays', () => this.hideEasyReadingOverlays());
      runIsolated('render:context', () => this._noteArticleHeader());
    }
    this._gridRender = !saved;
    runIsolated('render:surface', () => this._syncMobileSurface('grid'));
    var lines = (saved || buf.lines).slice();
    this._renderedLines = lines;
    this._srowIsBufRow = !saved;
    this.componentScreen = renderPlainScreen(lines, this.chh, this.screenRoot);
    buf.lineChangeds.fill(false);
    buf.prevPageState = buf.pageState;
  },

  // 「目前這篇」的作者／看板／標題只准成組寫入（作者與看板同一列檔頭，見 redraw）。
  _setArticleContext: function(ctx) {
    if (ctx.author === this._articleAuthor && ctx.board === this._articleBoard &&
        ctx.title === this._articleTitle) return;
    var rec = this.bbscore && this.bbscore.debugRecorder;
    if (rec) rec.log('article.context', { author: ctx.author, board: ctx.board, title: ctx.title });
    this._articleAuthor = ctx.author;
    this._articleBoard = ctx.board;
    this._articleTitle = ctx.title;
  },

  // 離開文章時整組清空（App 的 screenSettled，comment_parse.shouldClearArticleContextOnSettle）。
  clearArticleContext: function() {
    this._setArticleContext({ author: null, board: null, title: null });
    this._articleByline = null;
  },

  // 存到本機的唯讀閱讀頁（docs/saved-articles.md「唯讀頁」）：這一頁不連線，畫面只有存檔的
  // 那一篇。rows＝saved_article_codec.decodeRows 的結果（與 buf.pageLines 同形），走跟好讀
  // 累積頁同一個 _renderScreenLines（同一個 #mainContainer、同一份 enhance），只是資料來源
  // 換成存檔、pageState／easyReading 由 override 給（活 buffer 是空的）。之後任何 redraw
  // （視窗大小改變、設定改變）都畫同一份，不會掉回空白的活畫面。
  showStaticArticle: function(rows) {
    this._staticRows = rows;
    var texts = rows.map(function(r) { return rowToText(r); });
    var ctx = articleContextFromScreen(texts[0] || '', texts[1] || '', null);
    if (ctx) {
      this._setArticleContext(ctx);
      this._articleByline = articleBylineFromScreen(texts[0] || '', texts[2] || '');
    }
    this.redraw(true);
  },

  _redrawStatic: function() {
    this._gridRender = false;
    this._renderScreenLines(this._staticRows, /* dropHidden */ true, /* inlinePreview */ true,
      /* hoverPreview */ false, STATIC_ARTICLE_OVERRIDES);
  },

  // Track the 原PO id for same-author comment highlighting. The "作者" header
  // only appears on the first page of an article, so keep the last parsed value
  // across page-downs; a new article's first page overwrites it.
  _noteArticleHeader: function() {
    if (this.buf.pageState !== PAGE_STATE.READING) return;
    var lines = this.buf.lines, rows = this.buf.rows;
    // Author AND board come from the SAME header line ("作者 x (y) 看板 Z"), so
    // they are adopted as one event: a 站內信 header has no 看板 field and must
    // therefore CLEAR the board, not inherit the previous post's (a boardless
    // #AID in a mail would otherwise jump to an unrelated board). null = not a
    // header row (a later page) → keep both across page-downs.
    // 標題（第二列）是手機 App Bar 用的（mobile_app_bar.js）。沒有檔頭的文章首頁
    // （系統公告）⇒ 清空，見 comment_parse.articleContextFromScreen。
    // 檔頭不一定在第 0 列：編輯過的文章前面可能多了空行（comment_parse.articleHeaderRow）。
    var status = parseStatusRow(rowToText(lines[rows - 1]));
    var textAt = (r) => (lines[r] ? rowToText(lines[r]) : '');
    var head = articleHeaderRow(textAt, rows - 1, status);
    var ctx = articleContextFromScreen(textAt(head), textAt(head + 1), status);
    if (ctx) {
      this._setArticleContext(ctx);
      // 檔頭列 ⇒ 作者＋時間；沒有檔頭的首頁（ctx 是清空）⇒ null。
      this._articleByline = articleBylineFromScreen(textAt(head), textAt(head + 2));
    }
  },

  // 真正的畫法。**只有 render_fallback.js 可以直接呼叫**，其他人一律走 redraw。
  _paint: function(force) {
    if (this._plainRender) {
      this._redrawPlain();
      return;
    }
    if (this._staticRows) {
      this._redrawStatic();
      return;
    }

    //var start = new Date().getTime();
    var rows = this.buf.rows;
    var lineChangeds = this.buf.lineChangeds;
    // 這一幀要重畫哪幾列。2026-08 之前這個陣列算出來就丟掉（只取 length > 0 當
    // 布林），而且 ch.needUpdate 是 sticky 的 ⇒ 幾乎恆等於全部列。去 sticky 之後
    // 它是真的 dirty 集合，往下傳給 render 層做逐列 patch（見
    // render/screen.js#_buildNodes）。force ⇒ 自然收錄全部列。
    var changedRows = [];

    var lines = this.buf.lines;
    this._noteArticleHeader();
    if (this.buf.pageState !== PAGE_STATE.READING) {
      // Leaving the article clears any pusher highlight selection. 只設欄位就好：
      // 這裡跑在 _renderScreenLines **之前**，下面那次 render 會把新值同步進
      // ScreenController（update ⇒ _selectedPusher ⇒ 收尾 _appliedPusher 對帳）。
      // 在這裡呼叫 setSelectedPusher 只會對即將被丟掉的上一幀節點白做一次 O(n)。
      this._selectedPusher = null;
    }
    for (var row = 0; row < rows; ++row) {
      if (lineChangeds[row] === false && !force)
        continue;
      changedRows.push(row);
      lineChangeds[row] = false;
    }
    if (changedRows.length > 0) {
      // Single render path: BOTH modes draw through <Screen> (React owns
      // #mainContainer). The only difference is which `lines` we hand it — a single
      // fixed screen (native, or a list/menu while easy reading is on) or the
      // growing accumulated article page (easy reading, pageState 3). The two
      // easy-reading overlay rows (footer / reply preview) are separate divs and
      // are still drawn imperatively below.
      if (this.useEasyReadingMode && this.buf.easyReadingFunctionMode) {
        // functionMode: mirror the native 24-row screen LIVE so any PTT prompt / menu /
        // editor triggered from inside the article (回應至選單、推文、收暫存檔、編輯器…)
        // shows EXACTLY as native — no hardcoded overlay, no per-prompt parsing. Hide
        // the easy-reading overlays but KEEP buf.pageLines intact (do NOT clear) so
        // _evalFunctionModeExit('resume') can resume the accumulated long page without
        // re-paging. Reset scroll so the 24-row screen is visible at the top (the long
        // page may have been scrolled down). See easy_reading.js functionMode + docs.
        this.hideEasyReadingOverlaysKeepPage();
        this.mainDisplay.scrollTop = 0;
        this._gridRender = true;
        // changedRows：lines 直接來自 buf.lines ⇒ 列號一一對應，可以照實回報。
        // 這一支實際上不會生效（pageState 仍是 3，render 層的守門
        // screen_annotations.annotationsAreRowIndependent 一律拒絕 READING），
        // 刻意照傳是為了「呼叫端只回報事實，能不能用由守門一處決定」。
        // 樓層不編：只有這一個畫面，從 1 數起的一定不對（同原生模式）。
        this._renderScreenLines(lines.slice(), /* dropHidden */ false, /* inlinePreview */ false, /* hoverPreview */ false, { changedRows: changedRows, showFloorNumbers: false });
      } else if (
        (this.buf.listRenderMode === 'buffer' || this.buf.listRenderMode === 'frozen') &&
        this.buf.pageState !== PAGE_STATE.READING
      ) {
        // List easy reading (v4, ListSession owns the mode; see list_session.js).
        // pageState 3 (article) frames MUST fall through to the article branches
        // below even while frozen: during opening→suspended there is a settle-lag
        // window in which a latched article easy reading is ALREADY fast-path
        // paging — if frozen shadowed those frames, accumulatePageLines would
        // miss the article's first pages forever (v4-stabilize bug 1: 進文章只剩
        // 底部 1~2 頁). Non-article transients (jump prompt echoes) still render
        // the frozen buffer, which is the whole point of frozen.
        //
        // NATIVE-PARITY WINDOW render (core principle, docs/easy-reading-list.md):
        //   buffer: accumulate the currently painted board page into the maps,
        //           then render a fixed 24-row page — cached header/footer +
        //           the session's 20-row window slice over the blacklist-
        //           filtered buffer, cursor row decorated with the native ●.
        //           No DOM scrolling, no highlight bar, no scroll anchoring:
        //           buffer growth cannot move the window (number anchors).
        //   frozen: an article open is in flight — render the LAST window
        //           untouched so the jump-prompt/clear transients never pollute
        //           it (v3's "進出文章瞬間版面亂").
        // enhance pageState is pinned to 2 so list annotations apply even on
        // transient frames. dropHidden=false: the window slice is already
        // blacklist-filtered (visibleListIndices), nothing left to hide.
        this.hideEasyReadingOverlaysKeepPage();
        if (this.mainDisplay) this.mainDisplay.scrollTop = 0;
        this._gridRender = true;
        var windowLines = null;
        // 兩種列表好讀共用這條分支與同一個旗標，差別只有「累積／組視窗」用哪一份
        // 緩衝，以及 enhance 的 pageState。誰在畫由 buf.listRenderOwner 決定
        //（js/list_render_owner.js —— 那是唯一真相源，別在這裡自行推導）。
        var isBrdList = this.buf.listRenderOwner === OWNER_BOARD_LIST;
        var lsSession = listOwnerOf(this.bbscore);
        if (this.buf.listRenderMode === 'buffer') {
          // 重繪前先把「使用者現在看著哪一列」從 DOM 的 scrollTop 擷取成內容錨：
          // 下一行的 accumulate 會 merge/evict/prune，整段序列可能上下位移。
          if (lsSession) lsSession.captureScrollAnchor();
          if (isBrdList) {
            this.accumulateBoardListLines();
            windowLines = this.buildBoardListWindowLines();
          } else {
            this.accumulateListLines();
            windowLines = this.buildListWindowLines();
          }
        } else {
          windowLines = this._listWindowLines || null;
        }
        if (windowLines) {
          // listEasyReading: THIS render IS the easy-reading window → deleted/blacklist
          // rows are hidden (好讀模式全部隱藏; the window is already blacklist-filtered
          // by visibleListIndices, so mostly belt-and-braces). The functionMode / native
          // mirror paths below do NOT pass it → they use the native rules (deleted shown,
          // blacklist → 通知列), so a temporary switch back to native inside easy reading
          // stays consistent with pure native mode.
          // rowIdentityStable：視窗的每一列都是 cloneRow 快照（存進 _listNumMap /
          // _listPinnedMap / header・footer cache 之後就不再就地改寫，見
          // buildListWindowLines 的註解）⇒ 列參考相同即內容相同，render 層可以
          // 直接沿用上一幀的節點。frozen 幀原封沿用整份 _listWindowLines，24 列
          // 全部命中。
          // 捲動：body（＝整段序列）住在一個固定高度的視口節點裡，捲動交給
          // 瀏覽器。`scrollable` 決定它吃不吃使用者輸入——frozen（交易中）與
          // pref 關掉時走 overflow:hidden（畫面凍住／退回一次一頁），而
          // scrollTop 與 scrollTo() 在 hidden 下照樣有效。
          //
          // 看板列表（isBrdList）**把 pageState pin 成 1（MENU）並關掉 inListContext**，
          // 而且不帶 listEasyReading。理由：computeAnnotations 的 PAGE_LIST 分支會對
          // 每一列跑 parseListAuthor + 黑名單比對，看板列的「作者欄」落在看板名／類別
          // 上 ⇒ 誤命中就整個看板從清單消失（原生模式只是換成通知列，至少還看得到）。
          // pin 成 1 只跑 applyFunctionKeys，而 functionKeyRows(1, n) 與 (2, n) 回傳
          // 相同（footer_keys.js）⇒ row1／footer 的功能鍵按鈕行為零損失。
          // 滑鼠的欄位規則讀的是 buf.pageState（在看板列表仍是 2），不受此 override 影響。
          // 視口列數在 _renderScreenLines 對帳之後才定（手機卡片吃下整個高，
          // listViewportGeometry）；這裡先給格線的值。
          var lsBodyRows = this.buf.rows - 4;
          this._renderScreenLines(windowLines.slice(), /* dropHidden */ false, /* inlinePreview */ false, /* hoverPreview */ false, Object.assign({
            rowIdentityStable: true,
            listScroll: {
              bodyStart: isBrdList ? BRD_HEADER_ROWS : LIST_HEADER_ROWS,
              // px 由 _renderScreenLines 在手機畫面對帳之後換算（字級可能剛換過）。
              viewportRows: lsBodyRows,
              // 手機卡片的版型（render/list_card.js）：兩種列表的欄位完全不同。
              kind: isBrdList ? 'board' : 'article',
              scrollable: listViewportScrollable({
                buffer: this.buf.listRenderMode === 'buffer',
                mobile: !!(this.bbscore && this.bbscore.mobile),
                gates: this._listWheelGates()
              })
            }
          }, isBrdList
            ? { pageState: 1, inListContext: false }
            : { pageState: 2, listEasyReading: true }));
          // 捲動事件的接線（ScreenController 只在建立視口節點時掛一次 listener，
          // 這裡給它 callback）。hook 是常駐閉包，不必每幀重建。
          if (this.componentScreen) {
            if (!this._listScrollHook) {
              var self = this;
              this._listScrollHook = function() {
                var s = listOwnerOf(self.bbscore);
                if (s && s.onDomScroll) s.onDomScroll();
              };
            }
            this.componentScreen.onListScroll = this._listScrollHook;
          }
          // 重繪後把錨還原成新的 scrollTop（＋消費排隊中的 reveal）。frozen 幀
          // 刻意不做：畫面要逐像素凍在交易開始的那一刻。
          if (lsSession && this.buf.listRenderMode === 'buffer')
            lsSession.applyScrollAfterRender();
        } else {
          // No window yet (header cache / buffer still empty — engage races):
          // mirror the native screen; the next clean-list settle re-renders.
          // **不可以**帶 rowIdentityStable：這裡畫的是 buf.lines（term_buf 就地
          // 改寫的活 buffer），列參考相同不代表內容相同。上面那一行長得很像，別
          // 順手複製過來。它走的是 changedRows 那條路（下方 enhanceOverrides）。
          this._renderScreenLines(lines.slice(), /* dropHidden */ false, /* inlinePreview */ false, /* hoverPreview */ false, Object.assign(
            { changedRows: changedRows },
            isBrdList
              ? { pageState: 1, inListContext: false }
              : { pageState: 2, listEasyReading: true }));
        }
      } else if (this.useEasyReadingMode && this.buf.pageState == PAGE_STATE.READING) {
        // Easy-reading article: accumulate the long page into buf.pageLines (pure
        // JS de-dup, no DOM) then render the whole thing. Blacklisted comment rows
        // are dropped entirely (dropHidden) instead of left as a blank gap.
        // Auto-open images INLINE (the long scroll page) — matches the old
        // appendRows(showsLinkPreview=true) behaviour. Hover preview off (inline
        // already shows them; avoids a duplicate floating popup).
        var wasReverse = !!this._reverse;
        // 官方推文實況（文章裡按 v）：畫面是「文章最後一頁＋推文」而且會上捲，不是 pmore 的頁，
        // 另走 _accumulateLive 把新推文接在累積頁後面。認不出（對不上累積頁）⇒ 'native'＝照原生鏡像。
        var liveResult = this.buf.isLiveScreenNow() ? this._accumulateLive() : null;
        // 實況中暫時看不到狀態列（剛改過列數，PTT 還沒重畫）：照樣畫累積頁，不可以當成 pmore 的頁去接。
        if (liveResult === null && this.isLiveReading() &&
            !parseStatusRow(this.buf.getRowText(this.buf.rows - 1, 0, this.buf.cols)))
          liveResult = 'idle';
        var liveFollow = false;
        if (liveResult === null) {
          this.accumulatePageLines();
        } else if (liveResult !== 'native') {
          // 同 accumulatePageLines 開頭：底部 footer 疊在格線最後一列上，留一列 padding，
          // 最後一則推文才捲得出來（functionMode 鏡像時被 hideEasyReadingOverlaysKeepPage 清掉過）。
          if (this.mainContainer) this.mainContainer.style.paddingBottom = 'calc(1em + 10px)';
          // 讀者停在文末（或剛進實況）⇒ 新推文接上之後跟著到底。捲上去看別處的人不拖走他。
          liveFollow = liveResult === 'engaged' ||
            (liveResult === 'appended' && this._scrolledToBottom());
          this._mirrorStatusRowToFooter();
        }
        if (liveResult === 'native' || !this.buf.pageLines.length) {
          // 防黑守門：累積頁是空的（accumulatePageLines 判這幀 incomplete → 'skip'，
          // 而先前的累積又被誰清掉了）。把空陣列丟給 <Screen> 就是渲染 0 列 ＝ **整頁
          // 全黑**，而且 prompt 幀的游標永遠不在 (rows-1, cols-1)，complete 再也不會
          // 成立 ⇒ 黑到離開文章為止（實例：在 X 推文的輸入框上關設定頁，見
          // switchModePlan 的註解與 tests/e2e/offline/pref_close_in_prompt.offline.spec.js）。
          // 沒有東西可顯示時一律退回原生 24 列——與 functionMode 分支同構。
          this.hideEasyReadingOverlaysKeepPage();
          if (this.mainDisplay) this.mainDisplay.scrollTop = 0;
          this._gridRender = true;
          // 同 functionMode 分支：pageState 3 ⇒ 守門會拒絕，照實回報而已。
          this._renderScreenLines(lines.slice(), /* dropHidden */ false, /* inlinePreview */ false, /* hoverPreview */ false, { changedRows: changedRows });
        } else {
          this._gridRender = false;
          // 反向讀取接合的這一幀：接合點拿掉 ⇒ 全量重算（樓層補上）⇒ 每一列節點都換新，
          // 瀏覽器的捲動錨點跟著舊節點一起消失、這一幀不補償。插在讀者上方的最後一段
          // 就會把讀者推走（offline e2e 實測 300px）。只有這一幀自己錨一次；其餘每一頁
          // 的插入交給瀏覽器（節點沿用，錨點還在）。
          var stitchAnchor = wasReverse && !this._reverse && this._reverseResult === 'stitched'
            ? this._captureRowAnchor() : null;
          this._renderScreenLines(this.buf.pageLines, /* dropHidden */ true, /* inlinePreview */ true, /* hoverPreview */ false, this._pageRenderOverrides());
          if (stitchAnchor) this._restoreRowAnchor(stitchAnchor);
          // 底列在 accumulatePageLines 裡量的是渲染前的 DOM ⇒ 新列進 DOM 之後再量一次（見 _watchFooterScroll）。
          this._scheduleFooterRefresh();
          if (liveFollow && this.bbscore && this.bbscore.easyReading)
            this.bbscore.easyReading._stickBottom();
        }
      } else if (
        this.useEasyReadingMode &&
        // 或好讀送的 `:N` 還沒落地（改列數後狀態列暫時不見，見 EasyReading.planTermResize）。
        (this.buf.settledPageState === PAGE_STATE.READING || this.buf.easyReadingHealInFlight) &&
        this.buf.pageLines.length
      ) {
        // TRANSIENT dip out of pageState 3 while still inside the article. pageState is
        // a per-frame classification and setPageState needs parseStatusRow to match the
        // bottom row, so a footer caught mid-repaint (pfterm patches it per cell) or a
        // momentarily blank last row drops it to 0/2 for one frame. The old code fell
        // into the native branch below, which calls hideEasyReadingOverlays() and thus
        // THREW AWAY buf.pageLines — the whole accumulated long page — and the next
        // complete frame then rebuilt from the CURRENT page, silently losing everything
        // before it. settledPageState is the debounced value (still 3 until the screen
        // has been quiet on a non-article page for SETTLE_MS), so while it says 3 we
        // just keep showing the accumulated page and accumulate nothing. Teardown for a
        // real exit moved to EasyReading._teardownAccumulationOffArticle (settle-driven).
        this._gridRender = false;
        this._renderScreenLines(this.buf.pageLines, /* dropHidden */ true, /* inlinePreview */ true, /* hoverPreview */ false, this._pageRenderOverrides());
      } else {
        // Native screen, OR easy reading sitting on a list/menu (pageState != 3):
        // one fixed screen. Hide the easy-reading overlay rows first when on.
        // Native shows images on HOVER (per enablePicPreview pref), no inline; the
        // easy-reading list/menu shows neither (matches the old hideEasyReading path).
        // (Mid-article transients never reach here — the branch above holds them.)
        if (this.useEasyReadingMode) this.hideEasyReadingOverlays();
        this._gridRender = true;
        this._renderScreenLines(
          /* a fresh copy for componentWillReceiveProps */ lines.slice(),
          /* dropHidden */ false,
          /* inlinePreview */ false,
          /* hoverPreview */ this.useEasyReadingMode ? false : this.enablePicPreview,
          // 逐列 patch 真正生效的地方：原生列表／選單按住 ↑↓ 時 pttbbs 只重畫
          // 游標的前後兩列，其餘 ~22 列直接沿用上一幀的節點。
          { changedRows: changedRows }
        );
      }
    }
    // 游標底色：**所有** render 分支共用一個套用點（原本只有原生分支呼叫，所以
    // 列表好讀與 functionMode 的游標永遠沒有底色）。必須在 _renderScreenLines
    // 之後——ScreenController 的節點要先進 DOM。
    //
    // 這兩行**刻意放在 if 之外**：needUpdate 去 sticky 之後「changed 為真、卻沒有
    // 任何一列變髒」的幀真的會出現（insertLine 的 cur_y >= scrollEnd 分支、
    // clear(param) 的 param 不在 {0,1,2} 時），而 setPageState 讀的是 cur_x/cur_y
    // ⇒「內容零 dirty、pageState 卻變了」可達。那種幀漏寫 prevPageState 會讓下一幀
    // 的 decideAccumulateBranch 讀到過期值 ⇒ 好讀從文章中段重建 pageLines（上面
    // 的內容整段消失，見 docs/easy-reading.md）。
    // componentScreen 守門：首幀就零 dirty 時它還沒被建出來。
    if (this.componentScreen) this.applyCursorHighlight();
    this.buf.prevPageState = this.buf.pageState;
    //var time = new Date().getTime() - start;
    //console.log(time);

  },

  // Render `lines` into #mainContainer via <Screen>. dropHidden=true removes
  // blacklisted rows from the layout (easy-reading long page); false keeps them as
  // visibility:hidden to preserve the fixed native grid. inlinePreview auto-opens
  // image links inline (easy-reading article); hoverPreview shows them on hover
  // (native, per enablePicPreview). The per-row enhance logic (blacklist / floor /
  // author / pusher highlight) lives entirely in Screen#computeAnnotations now,
  // shared by both modes.
  // 選單畫面的底列 → 登入者帳號（見建構子的 _selfId）。只讀一列、只在選單。
  _noteSelfId: function() {
    if (this.buf.pageState !== PAGE_STATE.MENU) return;
    var id = parseStatusUserid(this.buf.getRowText(this.buf.rows - 1, 0, this.buf.cols));
    if (id) this._selfId = id;
  },

  // ---- 推完文短暫標出剛推的那幾則（P42，js/just_pushed.js）----
  // 長推文整段送完、落回文末時呼叫（LongPushSession._finish）。info＝{ userid, count, since }；
  // userid 沒有就用選單底列記下的登入者，再沒有就不標。JUST_PUSHED_MS 後自己清掉並重畫。
  markJustPushed: function(info) {
    var o = info || {};
    var id = String(o.userid || this._selfId || '').toLowerCase();
    if (!id || !(o.count > 0)) return false;
    var now = Date.now();
    var sent = {
      key: id + '|' + o.count + '|' + now,
      userid: id,
      count: o.count,
      minutes: justPushedMinutes(o.since || now, now),
      articleId: this._articleInstanceId
    };
    this._justSent = canEditCommentHere(pushGateFacts(this)) ? sent : null;
    if (!this.markJustPushedEnabled) {
      if (this._justSent) this.redraw(true);
      return false;
    }
    this.clearJustPushed(true);
    this._justPushed = sent;
    var self = this;
    this._justPushedTimer = setTimeout(function() {
      self._justPushedTimer = null;
      self.clearJustPushed();
    }, JUST_PUSHED_MS);
    this.redraw(true);
    return true;
  },

  // quiet＝只清狀態不重畫（馬上又要設新的）。
  clearJustPushed: function(quiet) {
    if (this._justPushedTimer) clearTimeout(this._justPushedTimer);
    this._justPushedTimer = null;
    if (!this._justPushed) return;
    this._justPushed = null;
    if (!quiet) this.redraw(true);
  },

  // 給 enhance 的那一份：只在同一篇的好讀文章生效（離開、換文章就不標）。
  justPushedEnhance: function() {
    return this._sentHere(this._justPushed);
  },

  // 「修改」鈕用的那一份：留到離開這篇。跟右鍵選單的「修改這則留言」同一個開關。
  justSentEnhance: function() {
    return readEffectivePrefs().enableCommentEdit ? this._sentHere(this._justSent) : null;
  },

  _sentHere: function(j) {
    if (!j || j.articleId !== this._articleInstanceId) return null;
    if (!this.useEasyReadingMode || this.buf.pageState !== PAGE_STATE.READING) return null;
    return j;
  },

  resetSelfId: function() {
    this._selfId = null;
  },

  // ---- 推文篩選（P29，docs/comment-filter.md）----
  // 目前生效的篩選（好讀文章、同一篇），否則 null。
  activeCommentFilter: function() {
    var f = this._commentFilter;
    if (!f || f.articleId !== this._articleInstanceId) return null;
    if (!this.useEasyReadingMode || this.buf.pageState !== PAGE_STATE.READING) return null;
    return f;
  },

  onCommentFilterChange: function(fn) {
    var set = this._commentFilterListeners;
    set.add(fn);
    fn(this.activeCommentFilter());
    return function() {
      set.delete(fn);
    };
  },

  // 這篇的原PO（「只看原 PO」用；好讀標頭解析出來的小寫帳號，沒有就 null）。
  // ---- 只看關注（P36，docs/list-row-filter.md「只看關注」）----
  // 生效中 ⇒ { authors, keywords }（列表好讀藏起沒命中關注名單的列），否則 null。
  // 切換鈕開著＋功能開關＋關注名單開關都開＋名單不是空的才算；同一份名單回傳同一個物件。
  listFollowOnly: function() {
    if (!this.followOnly || !this.enableFollowOnly || !this.enableFollowList) return null;
    // 只看關注出錯被停用（這次連線）⇒ 列表回到全部，存的切換狀態不動（follow_only.js#suspended）。
    var fo = this.bbscore && this.bbscore.followOnly;
    if (fo && typeof fo.suspended === 'function' && fo.suspended()) return null;
    var a = this.followAuthors, k = this.followTitleKeywords;
    if (!(a && a.size > 0) && !(k && k.length > 0)) return null;
    var c = this._followOnlyCache;
    if (!c || c.authors !== a || c.keywords !== k) c = this._followOnlyCache = { authors: a, keywords: k };
    return c;
  },

  articleAuthorId: function() {
    return this._articleAuthor || null;
  },

  // 橫幅切換鈕的則數（P44）：{ counts: { all, push, boo, op, user }, complete }；篩選沒生效、
  // 推文區還沒出現（沒過文末 meta 列）⇒ null。數的是好讀已載入的累積頁（一個 byte 都不送），
  // complete＝已讀到文末（反向讀取中、functionMode 都不算）。累積頁只往後長 ⇒ 只餵新的列；
  // 換文章、首列變了、變短、黑名單換了、原 PO 換了（晚一點才讀到檔頭）、反向讀取（往中間插頁）⇒ 從頭數。
  commentFilterCounts: function() {
    var f = this.activeCommentFilter();
    var buf = this.buf;
    var lines = buf && buf.pageLines;
    if (!f || !lines || !lines.length) return null;
    var er = this.bbscore && this.bbscore.easyReading;
    var reversing = !!(er && er._reverse);
    var head = buf.getRowText(0, 0, buf.cols, lines);
    var c = this._filterChipCounter;
    // 換文章看 _articleInstanceId：同作者同看板的兩篇首列一字不差，下一篇較長時首列與長度都認不出來。
    if (!c || reversing || c.inst !== this._articleInstanceId || c.head !== head || c.blacklist !== this.blacklist ||
        c.opAuthor !== this.articleAuthorId() || lines.length < c.scanned) {
      c = this._filterChipCounter = new FilterChipCounter(this.blacklist, this.articleAuthorId());
      c.head = head;
      c.inst = this._articleInstanceId;
    }
    for (var r = c.scanned; r < lines.length; ++r) c.feed(buf.getRowText(r, 0, buf.cols, lines));
    if (!c.seen) return null;
    return {
      counts: c.counts(this.articleAuthorId(), f.userid),
      complete: !!(er && er.easyReadingReachedPageEnd && !reversing && !er._functionMode)
    };
  },

  _emitCommentFilter: function() {
    var f = this.activeCommentFilter();
    this._emittedCommentFilter = f;
    this._commentFilterListeners.forEach(function(fn) {
      fn(f);
    });
  },

  // 只留 userid（小寫）的推文。op＝「只看原 PO」（只影響橫幅文字）。anchorRow＝使用者點的那一列
  // （pageLines 絕對索引），重畫後把它（或它之後最近一列看得到的）放回原本的螢幕位置。
  setCommentFilter: function(userid, op, anchorRow) {
    if (!userid) return false;
    var id = String(userid).toLowerCase();
    return this._applyCommentFilter(
      { key: id, userid: id, name: this._filterUserName(userid, id, anchorRow), op: !!op, type: null }, anchorRow);
  },

  // 橫幅上顯示的帳號（保留大小寫；比對一律用小寫的 userid）。選單給的是小寫 ⇒ 從檔頭（原 PO）
  // 或點的那一列讀回來。
  _filterUserName: function(given, id, row) {
    var author = this._articleByline && this._articleByline.author;
    if (author && author.toLowerCase() === id) return author;
    var lines = this.buf.pageLines;
    var text = row != null && lines && lines[row] ? this.buf.getRowText(row, 0, this.buf.cols, lines) : '';
    return userIdAsWritten(text, id) || String(given);
  },

  // 只看推文／只看噓文（P39）：type＝'推'｜'噓'（→ 兩種都收）。其餘同 setCommentFilter。
  setCommentTypeFilter: function(type, anchorRow) {
    if (type !== '推' && type !== '噓') return false;
    return this._applyCommentFilter({ key: COMMENT_TYPE_FILTER_PREFIX + type, userid: null, op: false, type: type }, anchorRow);
  },

  // f.key＝給標註層的 enhance.commentFilter（comment_parse#isFilteredOut）。
  // anchorRow 省略（橫幅切換鈕，P41）⇒ 錨在視窗頂端那一列，同 clearCommentFilter。
  _applyCommentFilter: function(f, anchorRow) {
    if (!this.useEasyReadingMode || this.buf.pageState !== PAGE_STATE.READING) return false;
    if (anchorRow == null) {
      var top = this._topRowNode();
      anchorRow = top ? Number(top.el.getAttribute('srow')) : null;
    }
    var anchor = this._filterAnchor(anchorRow);
    f.articleId = this._articleInstanceId;
    f.expanded = [];
    this._commentFilter = f;
    this.redraw(true);
    this._restoreFilterAnchor(anchor);
    this._emitCommentFilter();
    return true;
  },

  // 黑名單變了：上面的推文會整則消失（或回來）⇒ 重畫後讓視窗頂端那一列留在原位，不然正在看的地方被推走。
  setBlacklist: function(set) {
    var reading = this.useEasyReadingMode && this.buf.pageState === PAGE_STATE.READING;
    var top = reading ? this._topRowNode() : null;
    var anchor = top ? this._filterAnchor(Number(top.el.getAttribute('srow'))) : null;
    this.blacklist = set;
    this.redraw(true);
    this._restoreFilterAnchor(anchor);
  },

  clearCommentFilter: function() {
    if (!this._commentFilter) return;
    var top = this._topRowNode();
    var anchor = top ? this._filterAnchor(Number(top.el.getAttribute('srow'))) : null;
    this._commentFilter = null;
    this.redraw(true);
    this._restoreFilterAnchor(anchor);
    this._emitCommentFilter();
  },

  // 「略過 N 則」細線點一下就地展開／收起（P38）。key＝那串第一列的文字（標註層的
  // filterSkipKey）；el＝被點的細線，重畫後同一串的細線放回原本的螢幕位置（手指下不跳）。
  // 一個 byte 都不送；展開狀態跟著篩選走（換篩選、清掉、換文章都歸零）。
  toggleCommentFilterSkip: function(key, el) {
    var f = this.activeCommentFilter();
    if (!f || typeof key !== 'string') return false;
    var disp = this.mainDisplay, mc = this.mainContainer;
    var offset = el && disp ? offsetTopWithin(el, disp) - disp.scrollTop : null;
    var list = f.expanded || [];
    f.expanded = list.indexOf(key) >= 0
      ? list.filter(function(k) { return k !== key; })
      : list.concat([key]);
    this.redraw(true);
    if (offset == null || !mc || typeof mc.querySelectorAll !== 'function') return true;
    var bars = mc.querySelectorAll('.commentFilterSkip');
    for (var i = 0; i < bars.length; ++i) {
      if (bars[i].__filterKey !== key) continue;
      renderChunksAround(bars[i]);
      disp.scrollTop = Math.max(0, offsetTopWithin(bars[i], disp) - offset);
      break;
    }
    return true;
  },

  // 「展開引言」（P106）：key＝那一段的 quoteKey；el＝被點的鈕，或被瀏覽器找字／手機找字／複製打開的
  // 那一列（.quoteFold）。一個 byte 都不送。重畫前後讓 el 那一列留在同一個螢幕位置：點鈕＝露出來的第 2 行，
  // 找字＝命中的那一列（不然上面插回的引言會把命中處推出畫面）。el 已經不在畫面上（延後展開期間換了文章）⇒ 不理。
  expandQuote: function(key, el) {
    if (typeof key !== 'string' || this._quoteExpanded.indexOf(key) >= 0) return false;
    if (el && el.isConnected === false) return false;
    var head = el && el.parentNode && el.parentNode.__quoteRow;
    if (head == null && el && typeof el.querySelector === 'function') {
      var rowEl = el.querySelector('[type="bbsrow"]');
      if (rowEl) head = Number(rowEl.getAttribute('srow'));
    }
    var anchor = head != null && !isNaN(head) ? this._filterAnchor(head) : null;
    this._quoteExpanded = this._quoteExpanded.concat([key]);
    this.redraw(true);
    this._restoreFilterAnchor(anchor);
    return true;
  },

  // { row, offset }：該列節點距捲動容器可視頂端的距離（量不到 null）。
  _filterAnchor: function(row) {
    var disp = this.mainDisplay, mc = this.mainContainer;
    if (row == null || isNaN(row) || !disp || !mc || typeof mc.querySelector !== 'function') return null;
    var el = mc.querySelector('[type="bbsrow"][srow="' + row + '"]');
    if (!el) return null;
    return { row: row, offset: offsetTopWithin(el, disp) - disp.scrollTop };
  },

  // 活 buffer 這一幀是看板列表嗎（P54 電腦版的守門）。只讀三列：標題列、欄位列、footer。
  _isBoardListFrameNow: function() {
    var buf = this.buf;
    if (!buf || !buf.rows) return false;
    var rows = buf.rows;
    var rowTexts = [];
    rowTexts[0] = buf.getRowText(0, 0, buf.cols);
    rowTexts[1] = buf.getRowText(1, 0, buf.cols);
    rowTexts[2] = buf.getRowText(2, 0, buf.cols);
    rowTexts[rows - 1] = buf.getRowText(rows - 1, 0, buf.cols);
    return classifyBoardListScreen({ rowTexts: rowTexts, rows: rows }) !== null;
  },

  _restoreFilterAnchor: function(anchor) {
    var disp = this.mainDisplay, mc = this.mainContainer;
    if (!anchor || !disp || !mc) return;
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    var n = (this.buf.pageLines || []).length;
    // 那一列被篩掉了（「只看原 PO」時點的是別人的推文）⇒ 往後找最近一列看得到的。
    for (var r = anchor.row; r < n; ++r) {
      var el = mc.querySelector('[type="bbsrow"][srow="' + r + '"]');
      if (!el) continue;
      renderChunksAround(el);
      disp.scrollTop = Math.max(0, offsetTopWithin(el, disp) - anchor.offset);
      return;
    }
  },

  _renderScreenLines: function(lines, dropHidden, inlinePreview, hoverPreview, enhanceOverrides) {
    this._noteSelfId();
    // 推文篩選的橫幅跟著「現在生效與否」走（離開文章、切回原生 ⇒ 收起；回來同一篇 ⇒ 再出現）。
    if (this._commentFilter && this.activeCommentFilter() !== this._emittedCommentFilter) this._emitCommentFilter();
    // 手機畫面類型的對帳（每條分支都先設好 _gridRender 才走到這裡）。
    this._syncMobileSurface(this._frameSurface(enhanceOverrides));
    // 列表視口高度＝body 列數 × **對帳後**的 chh（呼叫端只給列數），卡片模式也一樣：
    // 視口佔的畫面面積不變，只是一筆佔 LIST_CARD_ROWS 列。
    // 卡片旗標與種類一併帶給 render 層（進 annotationsKey ⇒ 切換時整批重建）。
    var lsOv = enhanceOverrides && enhanceOverrides.listScroll;
    if (lsOv) {
      // 卡片模式下 header／footer 收起，視口改吃整個終端機高（listViewportGeometry）。
      // 必須在對帳之後算：listCards 是這一幀才定的。
      lsOv.viewportRows = listViewportGeometry({
        rows: this.buf.rows, headerRows: lsOv.bodyStart, cards: this.listCards
      }).viewportRows;
      // 按鍵面板／軟鍵盤展開放不下時視口變矮（setTermFontSize 算好的 listViewportCutPx），
      // 至少留一張卡片高。
      var vpFull = (lsOv.viewportRows || 0) * this.chh;
      lsOv.viewportPx = this.listCards && this.listViewportCutPx > 0
        ? Math.max(Math.min(vpFull, LIST_CARD_ROWS * this.chh), vpFull - this.listViewportCutPx)
        : vpFull;
      enhanceOverrides.listCards = this.listCards ? lsOv.kind : undefined;
      enhanceOverrides.listCardHideTitleBox =
        this.listCards && lsOv.kind === 'article' && !!readEffectivePrefs().mobileCardHideTitleBox;
      enhanceOverrides.listCardBoardUnread =
        this.listCards && lsOv.kind === 'board' && !!readEffectivePrefs().mobileBoardCardUnread;
      // P85：這頁不滿時空白卡片不畫線、第一張寫「沒有更多了」。
      enhanceOverrides.listCardEndHint = this.listCards && !!readEffectivePrefs().mobileListEndHint;
    }
    // 這一幀實際畫出去的那一份 lines。`data-row` 的定義就是「傳給 <Screen> 的
    // lines index」（dropHidden 移除的列不位移其餘列的 data-row），所以凡是拿
    // 選取座標反查內容的消費端（App.doCopyAnsi）都只能用這一份 —— 七條 render
    // 分支餵的來源各不相同（buf.lines／buf.pageLines／列表好讀的虛擬視窗），
    // 用錯就是複製到別的畫面，超出 buf.rows 的列還會直接 TypeError。
    // 守護：tests/unit/list_copy_ansi.test.js。
    this._renderedLines = lines;
    // 同一份事實的另一面，給 #cursor／#t 的錨點用：**這一幀的 srow 是不是 buf 的
    // 列號**（見 cursor_anchor.paintedRowsAreBufRows 與 docs/easy-reading.md
    // 「游標／#t 的錨點契約」）。呼叫端只餵 lines，判準在這裡一次算完 —— 七條分支
    // 各自宣告一個旗標的話，漏掉任何一條都是靜默畫錯。
    this._srowIsBufRow = paintedRowsAreBufRows(lines, this.buf.lines, this.buf.rows);
    // 文章列表的「+N」：只在文章列表（pageState 2，看板列表 override 成 1）問。看板名取
    // 活 buffer 的標題列；認不出（描述太長擠掉《板名》）⇒ 不標。
    var listBadge = null;
    var effPageState = enhanceOverrides && enhanceOverrides.pageState != null ? enhanceOverrides.pageState : this.buf.pageState;
    if (effPageState === PAGE_STATE.LIST && this.bbscore && this.bbscore.newComments &&
        typeof this.bbscore.newComments.listBadge === 'function')
      listBadge = this.bbscore.newComments.listBadge(parseBoardName(this.buf.getRowText(0, 0, this.buf.cols)));
    // Maintain the sticky board-list context (see constructor). LIST enters it,
    // MENU/READING leave it, everything else (overlay prompts, transient frames)
    // keeps the previous value so blacklist hiding persists across e.g. the v prompt.
    //
    // 「everything else keeps the previous value」有一個**必要的例外**：整頁換掉的
    // 畫面（Ctrl-P 發文、板規、精華區…）。setPageState 沒有 reset 分支，那些畫面會
    // 沿用列表的 pageState 2，黏性旗標又跟著留著 ⇒ 標註層兩個輸入同時說謊
    // （2026-09-05 錄製檔：發文分類列被標題黑名單 vtub 命中）。判準用 row2 的表頭
    // 「編號」——`bbs.c` 的 vbarf(ANSI_REVERSE "   編號 …")，與
    // list_session#classifyListScreen 用的是同一個指紋。**刻意不用 footer**：
    // 「v 設定已讀未讀」這類 overlay 只重畫最後一列，表頭仍在，黏性語意才守得住
    // （tests/unit/screen_dropHidden.test.js 的 sticky 那組）。
    // 真正的守門仍是 comment_parse#isListShapedRow 的逐列指紋；這裡只是把旗標本身
    // 修回誠實，別讓下一個消費端又踩同一個洞。
    //
    // 順序刻意：表頭解碼（rowToText 走 80 格 Big5）**只在真的會沿用舊 true 的幀**
    // 才跑 —— 這個函式是每一幀 render 的必經之路，無條件解碼是白付的成本。
    const ps = this.buf.pageState;
    if (ps === 2) this._inBoardListContext = true;
    else if (ps === 1 || ps === 3) this._inBoardListContext = false;
    else if (
      this._inBoardListContext &&
      rowToText(this.buf.lines[2] || []).indexOf('編號') < 0
    )
      this._inBoardListContext = false;
    // 功能鍵可點：**全專案唯一**算 functionKeyRows 的地方（這個函式是七條 render
    // 分支共用的 enhance choke point）。
    //
    // `!ov.stableRows` 是關鍵守門：帶 STABLE_ROWS 的兩條分支畫的是好讀累積長頁
    // （buf.pageLines，數千列），那裡沒有「最後一列＝狀態列」這回事，而且它們吃
    // 增量快取 —— 永不給這個欄位，快取零風險。
    // pageState 用 override 優先（列表好讀的視窗幀把它 pin 成 2），沒有才用 buf 的。
    //
    // `promptKind()`（＝isPromptPending 的細分）是**硬需求**（2026-09 複合鍵放開之後）：
    // `[Y/n]`（bbs.c:3060 小天使）與 ` 確定[y/N]:`（bbs.c:3098）都畫在最後一列
    // ＝ functionKeyRows 會掃的那一列，一旦拆成兩顆按鈕，點 `Y` 只會把字打進
    // vgetstring 的欄位、**不會送出**（vgets 要 Enter），使用者會以為壞掉；
    // 更糟的是「要使用小天使匿名推文嗎？ [Y/n]」的語意是空 Enter ＝匿名 YES。
    // 這與 resolveMouseRegion 的 inputPrompt 早退、cursor_highlight 的
    // inputPrompt、nav_key_gate 的同一條判斷**是同一個事實**，四處一致才守得住。
    // （fnRows 進了 annotationsKey，所以它一變節點會正確重建。）
    // 聊天視窗、推文型別選單同理（型別選單上方的 row 1 是列表殘影，點了會被 vkey 當成「推」）；
    // 哪一種留哪一列由 functionKeyRows 決定，這裡不要再各自列條件。
    const ov = enhanceOverrides || {};
    let fnRows = null;
    if (
      !ov.stableRows &&
      this.mouseFunctionKeys &&
      this.buf.useMouseBrowsing
    ) {
      // 選單的 row 1 是動態看板不是提示列（見 functionKeyRows）。override 把看板列表 pin 成 1
      // 時 buf.pageState 仍是 2 ⇒ isMenuScreen 不成立，照舊掃 row 1。
      fnRows = functionKeyRows(
        ov.pageState != null ? ov.pageState : this.buf.pageState,
        lines.length,
        this.buf.isMenuScreen(),
        this.buf.promptKind()
      );
    }
    // 桌機看板列表的新文章標記（P54 電腦版，pref boardListUnreadMark）：這一幀是不是看板列表。
    // 看板列表好讀的視窗幀由 listScroll.kind 說；原生幀看活 buffer 的標題列＋欄位列＋footer
    // （classifyBoardListScreen，認不出 ⇒ 不標、照原樣畫）。手機卡片另有自己的畫法
    // （listCardBoardUnread），累積長頁（stableRows）不會是看板列表。逐列判準在
    // screen_annotations#applyBoardUnreadMarks。
    let boardUnreadMark = false;
    if (!this.listCards && !ov.stableRows && readEffectivePrefs().boardListUnreadMark) {
      boardUnreadMark = lsOv ? lsOv.kind === 'board' : this._isBoardListFrameNow();
    }
    this.componentScreen = renderScreen(
      lines,
      this.chh,
      inlinePreview,
      hoverPreview,
      this.screenRoot,
      Object.assign(
        {
          boardUnreadMark: boardUnreadMark,
          blacklist: this.blacklist,
          titleBlacklist: this.titleBlacklist,
          // 關注名單（進 annotationsKey）：開關關掉就當名單是空的。
          followAuthors: this.enableFollowList ? this.followAuthors : null,
          followTitleKeywords: this.enableFollowList ? this.followTitleKeywords : null,
          // 只看關注（P36，進 annotationsKey；標註層只在列表好讀視窗用它）。
          listFollowOnly: !!this.listFollowOnly(),
          // 推文篩選（進 annotationsKey；標註層只在好讀文章用它）。
          commentFilter: this.activeCommentFilter() ? this._commentFilter.key : null,
          // 「略過 N 則」展開了哪幾串（P38，進 annotationsKey）；點細線的入口給 render 層。
          commentFilterExpanded: this.activeCommentFilter() ? this._commentFilter.expanded : null,
          onCommentFilterToggle: this._onCommentFilterToggle,
          // 長引言收起（P106，進 annotationsKey）；展開入口給 render 層。
          quoteCollapse: !!this.enableQuoteCollapse,
          quoteExpanded: this._quoteExpanded,
          onQuoteExpand: this._onQuoteExpand,
          showFloorNumbers: this.showFloorNumbers,
          mergeSameAuthorComments: this.mergeSameAuthorComments,
          mergedCommentEachTime: this.mergedCommentEachTime,
          // 推文區塊行距。**刻意不進 annotationsKey**（js/screen_annotate_cache.js
          // 的白名單）：它只影響容器 class，不改變任何一列的標註。
          commentBlockSpacing: this.commentBlockSpacing,
          // 已讀文章低亮：同上，只影響容器 class、不進 annotationsKey。
          dimReadArticles: this.dimReadArticles,
          captionAiEnabled: this.enableAi && this.enableCaptionAi,
          // 浮動鈕開關：只影響尾端浮層，不進 annotationsKey。
          mergeCaptionButton: this.showMergeCaptionButton,
          lightsButton: this.showLightsOnButton,
          debugRecordButton: this.debugRecordButton,
          // P76：手機把上面這些浮動工具收進「更多」（不畫「⋯」）。同上不進 annotationsKey。
          floatToolsInSheet:
            !!(this.bbscore && this.bbscore.mobile) && !!readEffectivePrefs().mobileFloatToolsInMore,
          isDebugRecording: this.isDebugRecording,
          onDebugRecord: this.onDebugRecord,
          debugSaveButton: this.debugSaveButton,
          onDebugSave: this.onDebugSave,
          // 電腦版工具列：右邊放不下時項目收進「⋯」。同上不進 annotationsKey。
          desktopToolbar: this.desktopToolbar,
          highlightAuthor: this.highlightAuthorComments,
          articleAuthor: this._articleAuthor,
          // 同一個人、保留大小寫（檔頭同一列解析）：畫面上沒有 id 的原PO 留言，卡片要自己寫上去。
          articleAuthorName: this._articleByline ? this._articleByline.author : null,
          selfId: this.highlightSelfComments ? this._selfId : null,
          // 高亮本身**不由這條路生效**（它不進 annotationsKey，見
          // js/screen_annotate_cache.js）。這裡帶進去是給 ScreenController 當
          // 新建時的種子＋每幀對帳的來源；即時切換走 setSelectedPusher。
          selectedPusher: this._selectedPusher,
          autoFixUrl: this.enableAutoFixUrl,
          bareDomainLink: this.enableBareDomainLink,
          steamgiftsLink: this.enableSteamgiftsLink,
          urlAiEnabled:
            this.enableAi && this.enableBareDomainLink && this.enableUrlAi,
          // 同一個 enableUrlAi 子開關也管 URL 修復的 gray 候選複核（方向相反：
          // 那邊是 AI 答 true 才放行，見 url_ai_logic.js）。
          fixAiEnabled:
            this.enableAi && this.enableAutoFixUrl && this.enableUrlAi,
          enableXMention: this.enableXMention,
          pageState: this.buf.pageState,
          // Floor numbers only count correctly across page-downs in easy reading
          // (its FloorCounter persists). The native per-page counter resets every
          // page → inaccurate, so floors are hidden in native mode (see Screen.js).
          easyReading: this.useEasyReadingMode,
          // AID auto-link click → in-app navigation (aid_navigation.js); the App
          // assigns this.onAidClick at startup (view-optional callback pattern).
          onAidClick: this.onAidClick,
          onFloorJump: this.enableFloorJump ? this.onFloorJump : null,
          dropHidden: dropHidden,
          inListContext: this._inBoardListContext,
          // Stable per-article id; Screen resets the enlarge-images toggle when it
          // changes (new article / re-entry), not on every page-down.
          articleId: this._articleInstanceId,
          // 功能鍵按鈕：哪幾列要掃 ＋ 點下去交給誰（App 在啟動時指派
          // this.onFunctionKey，與 onAidClick 同一種 view-optional callback 慣例；
          // **引用必須穩定**，annotationsKey.refs 與 outerHTML 節點重用都靠它）。
          functionKeyRows: fnRows,
          // 多行文字區只有送出／放棄兩顆可點（footer_keys.functionKeyOnly）。沒有功能鍵列就不必問。
          functionKeyOnly: fnRows ? functionKeyOnly(this.buf.promptKind()) : null,
          onFunctionKey: this.onFunctionKey,
          // 手機主功能表大按鈕（render/menu_card.js）。旗標已由本函式開頭的
          // _syncMobileSurface 對帳成這一幀的值。進 annotationsKey。
          // 信件列表時是 'mail'（render/mail_card.js，P31），主功能表／子選單是 true。
          menuCards: this.menuCards ?
            (this.buf && this.buf.isMailListScreen && this.buf.isMailListScreen() ? 'mail' :
              this._essenceCardsNow() ? 'essence' :
              this._classRootCardsNow() ? 'classroot' : true) :
            undefined,
          // P59（pref mobileMailListTools）：手機信件列表卡片收起「[→]讀信 [z]信件夾…」按鍵說明列
          // （render/screen.js 的 mail 分支，mail_list.isMailKeyHintRow 只看該列自己）。進 annotationsKey。
          mailHideKeyHint: !!(
            this.menuCards && this.buf && this.buf.isMailListScreen && this.buf.isMailListScreen() &&
            readEffectivePrefs().mobileMailListTools
          ),
          // P87（pref mobileMenuBannerCollapse，js/menu_banner.js）：選單上方的動態看板收成一列。
          // 'collapsed'／'expanded'（本機記住的選擇）／undefined（不是一般選單或開關關）。進 annotationsKey。
          // 切換入口 onMenuBannerToggle 由 App 指派一次，引用穩定、不進 key。
          menuBanner: menuBannerMode({
            menuCards: this.menuCards && !(this.buf && this.buf.isMailListScreen && this.buf.isMailListScreen()) &&
              !this._essenceCardsNow() && !this._classRootCardsNow(),
            prefOn: !!readEffectivePrefs().mobileMenuBannerCollapse,
            expanded: readMenuBannerExpanded(),
            promptPending: !!(this.buf && this.buf.isPromptPending && this.buf.isPromptPending()),
          }),
          onMenuBannerToggle: this.onMenuBannerToggle,
          // 「開燈」的軌 B：目前的 pmore 色彩顯示模式（0/1/2，null＝還沒看過設定
          // 頁）＋切換入口。App 在啟動時指派 onLightsRawMode，**引用必須穩定**
          // （同 onFunctionKey/onAidClick 的 view-optional callback 慣例）。
          // 兩者刻意**不進** annotationsKey：它們只影響浮動按鈕，不影響任何一列
          // 的標註（見 js/screen_annotate_cache.js 的白名單）。
          rawMode:
            this.bbscore && this.bbscore.easyReading
              ? this.bbscore.easyReading.rawMode
              : null,
          onLightsRawMode: this.onLightsRawMode,
          // 手機推文卡片（render/comment_card.js，docs/mobile.md「推文卡片」）：換行版面
          // （reflow）且畫的是好讀長頁（stableRows）才開。寫在這個 base 物件而**不是**
          // enhanceOverrides：好讀分支傳進來的是凍結的 STABLE_ROWS。進 annotationsKey。
          commentCards: !!(this.reflow && enhanceOverrides && enhanceOverrides.stableRows),
          // 新格式推文也排成卡片（P60，pref mobileModernCommentCards）。只在 commentCards 開著時有作用。
          // 進 annotationsKey（切開關要整批重畫）。
          modernCommentCards: !!readEffectivePrefs().mobileModernCommentCards,
          // 折行時保留縮排（P86，pref mobileHangIndent，js/hang_indent.js）。只在 commentCards
          // 開著時有作用。進 annotationsKey（切開關要整批重畫）。
          hangIndent: !!readEffectivePrefs().mobileHangIndent,
          // 被切成好幾列的段落接回一段（pref mobileJoinParagraphs，js/article_paragraphs.js）。同上。
          joinParagraphs: !!readEffectivePrefs().mobileJoinParagraphs,
          // 新推文標記（js/new_comments.js）：第一則新推文在累積頁的哪一列。只在畫好讀
          // 累積頁（stableRows＋pageLines）時問 —— functionMode 的原生鏡像餵的是 24 列活
          // buffer，拿去問會把掃描狀態洗掉。進 annotationsKey（一篇文章最多翻一次）。
          // 推完文剛推的那幾則（js/just_pushed.js）：只在畫好讀累積頁時給（同 newCommentsRow）。
          // key 進 annotationsKey（設定、到期各翻一次）。
          justPushed:
            enhanceOverrides && enhanceOverrides.stableRows && lines === this.buf.pageLines
              ? this.justPushedEnhance()
              : null,
          // 剛送出的那幾則下面的「修改」鈕（同上，留到離開這篇）。key 進 annotationsKey，callback 引用穩定、不進。
          justSent:
            enhanceOverrides && enhanceOverrides.stableRows && lines === this.buf.pageLines
              ? this.justSentEnhance()
              : null,
          onEditJustSent: this.onEditJustSent,
          newCommentsRow:
            enhanceOverrides && enhanceOverrides.stableRows && lines === this.buf.pageLines &&
            this.bbscore && this.bbscore.newComments
              ? this.bbscore.newComments.rowFor(lines)
              : null,
          // 浮動工具面板的「跳到新推文」：引用必須穩定（App 指派一次）。不進 annotationsKey。
          onJumpToNewComments: this.onJumpToNewComments,
          // 文章列表的「+N」（new_comments.listBadge）：key 進 annotationsKey（紀錄或
          // 看板一變就整批重算），fn 不進（逐列查表，列表分支才用）。
          listNewPushKey: listBadge ? listBadge.key : null,
          listNewPushFor: listBadge ? listBadge.fn : null
        },
        // List easy reading pins pageState:2 so computeAnnotations applies list
        // blacklist rules to the accumulated buffer even on transient frames.
        enhanceOverrides || {}
      )
    );
  },

  // 游標底色的**唯一**套用入口（滑鼠 hover 與鍵盤游標共用）。
  //
  // 三個模式的游標來源完全不同，故先判模式再交給純函式決策（cursor_highlight.js）：
  //   listBuffer 我們自己組的 24 列虛擬視窗 → 虛擬游標列 _listCursorRow
  //              （由 buildListWindowLines 記下；frozen 沿用上一份快照的值）
  //   article    好讀累積長頁 → 不上色（沒有「游標列」的概念）
  //   native     原生畫面 → server 真游標列 buf.cur_y（只在選單／列表）
  // 呼叫點：redraw 的每個 render 分支、term_buf.setHighlight（hover 變動）、
  // updateCursorPos（只有游標動、內容沒動的幀）、pref 變更。
  //
  // source === 'mouse' ＝ 這次是**真的滑鼠移動**（onListMouseMove / term_buf 的 hover
  // 列變動），滑鼠因此重新取得優先權。鍵盤沒有對應事件可掛（游標是 server 畫的），
  // 改以「鍵盤游標列變了」推導；模式切換時 native 的 cur_y 與 listBuffer 的虛擬游標
  // 列是兩套列號，列號變動不算使用者移動游標，故先比對 mode。
  applyCursorHighlight: function(source) {
    if (!this.buf) return;
    var listMode =
      this.buf.listRenderMode === 'buffer' || this.buf.listRenderMode === 'frozen';
    var mode = listMode
      ? 'listBuffer'
      : (this.useEasyReadingMode && this.buf.pageState === PAGE_STATE.READING ? 'article' : 'native');
    var kbRow = listMode ? this._listCursorRow : this.buf.cur_y;
    if (source === 'mouse')
      this._highlightMover = 'mouse';
    else if (mode === this._highlightMode && kbRow !== this._lastCursorRow)
      this._highlightMover = 'keyboard';
    this._highlightMode = mode;
    this._lastCursorRow = kbRow;
    var row = resolveHighlightRow({
      mode: mode,
      pageState: this.buf.pageState,
      // 滑鼠來源：列表好讀走我們自己算的視窗座標（server 幾何在那裡沒有意義），
      // 原生沿用 term_buf.onMouse_move 設的 nowHighlight。
      mouseEnabled: !!(this.buf.useMouseBrowsing && this.buf.highlightCursor),
      mouseRow: listMode ? this._listHoverRow : this.buf.nowHighlight,
      keyboardEnabled: !!this.keyboardCursorHighlight,
      cursorRow: this.buf.cur_y,
      listCursorRow: this._listCursorRow,
      lastMover: this._highlightMover,
      // PTT 開著輸入框就整個畫面不上色（見 cursor_highlight 的 inputPrompt）。
      // **只在 native 取用**：列表好讀畫的是 ListSession 自組的虛擬視窗，server 的
      // 真游標座標在那組畫面上沒有意義，拿它判會誤關掉正常的光棒。
      inputPrompt: mode === 'native' && this.buf.isPromptPending()
    });
    // 底色寬度＝可點區寬度（使用者 2026-08 定案）。**不分 lastMover** —— 鍵盤游標
    // 與滑鼠 hover 共用同一個寬度，否則同一個畫面上兩種光棒不一樣長。
    var col = highlightColStart({
      mode: mode,
      pageState: this.buf.pageState,
      clickRange: !!this.buf.useMouseBrowsing,
      listClickStart: this.mouseListClickStart
    });
    // 樣式層：兩種都關掉時 cls 是空字串 ⇒ 直接當成「不標示」，省掉整條
    // render/patch（也讓 Screen._toggleRowClass 不必處理空 token）。
    var cls = cursorHighlightClasses({
      brighten: !!this.cursorRowBrighten,
      background: !!this.cursorRowBackground,
      colorIndex: this.highlightBG
    });
    // 手機卡片「開啟中」（P45，setListOpening）：游標那張卡片多一個 class。
    var opened = withListOpening(row, cls, {
      opening: listMode && !!this._listOpening,
      listCursorRow: this._listCursorRow,
      openingRow: this._listOpeningRow
    });
    row = opened.row;
    cls = opened.cls;
    if (TRACE)
      console.log(`applyCursorHighlight: mode=${mode} row=${row} col=${col} cls=${cls}`);
    // 慢路徑會重畫整頁。TermBuf.notify 在 view.update 前後都會走到這裡 ⇒ 底色畫不出來
    // 不能讓那一幀中斷（update 才接得住，render_fallback.js）；strict 照樣丟。
    var next = row < 0 || !cls ? NO_CURSOR_HIGHLIGHT : { row: row, cls: cls, col: col };
    runIsolated('render:highlight', () => this.componentScreen.setCursorHighlight(next));
  },

  onInput: function(e) {
    if (this.bbscore.modalShown || this.bbscore.contextMenuShown)
      return;
    // 第三道防線：組字若被某些瀏覽器搶在 keydown 之前開起來，它 commit 出來的重音
    // 字元（é/î/ñ/ü）絕不可以當成使用者打的字送進 PTT —— 那是 ⌥E/⌥I/⌥N/⌥U 這幾顆
    // dead key 的副產物，使用者的本意是送 ^E/^I/^N/^U。
    if (altRemapRecently(this._altRemapAt)) {
      e.target.value = '';
      return;
    }
    if (this.isComposition) {
      // beginning chrome 55, we no longer can update input buffer width on compositionupdate
      // so we update it on input event
      this.updateInputBufferWidth();
      return;
    }

    // 這裡**不看 keyCode**：IME 組出的任何字元都往 onTextInput 這條共用漏斗走，
    // 由 noteTextInput 決定要不要先切成原生鏡像。舊碼有一段
    // `easyReadingKeyDownKeyCode == 229 && value != 'X'` 就丟棄字元的特判，語意是
    // 「IME 開著時除了 X 以外一律靜默吞掉」，與「keydown／IME／貼上三個入口一致」
    // 的設計直接衝突；而且它永不可達（唯一寫入點在 onKeyDown 內，keyEventFilter
    // 第一條就把 229 擋在外面）。2026-08 已刪，勿再加回。
    // 守護：tests/unit/term_view_text_input.test.js。
    if (e.target.value) {
      this.onTextInput(e.target.value);
    }
    e.target.value='';
  },

  onTextInput: function(text, isPasting) {
    // 序列化操作（AID 跳文／長推文）在途時一律吞掉，理由與 onKeyDown 那道相同。
    // **排在列表好讀分派之前**：noteTextInput 自己會 _enterFunctionMode() 並排
    // native-input，在途時那本身就是競態。isPasting 也擋（App.onPasteDone 已擋過
    // 一層，這裡是自保：image_upload_controller 等呼叫端繞得過去）。
    // 守護 tests/unit/serialized_op_gate.test.js。
    var busyHint = serializedOpHint(this.bbscore);
    if (busyHint) {
      this.flashListHint(busyHint);
      return;
    }
    // 手機黏滯 Ctrl 的軟鍵盤入口：Android 軟鍵盤的字幾乎都走 input 事件（keydown 是
    // 229/Unidentified），所以 onKeyDown 那道接不到。只吃第一個字元，其餘照常送。
    if (!isPasting && this.bbscore.mobileCtrlArmed && text) {
      var ctrlMods = mobileCtrlKey(text.charAt(0));
      this.bbscore.setMobileCtrlArmed(false);
      if (ctrlMods) {
        this.sendKeyAsUser(ctrlMods.key, ctrlMods);
        if (text.length > 1) this.onTextInput(text.slice(1), false);
        return;
      }
    }
    // 推文鍵的第三條入口：IME。中文輸入法開著時 keydown 的 keyCode 是 229，被
    // keyEventFilter 擋在 onKeyDown 之外，字改從 input 事件進到這裡 ⇒ 少了這道，
    // 「IME 開著按 X」會得到原生推文、關掉才是長推文，行為不一致（easy_reading.js
    // noteTextInput 的註解已把這個情境列為 case (a) 並宣示三條入口一致）。
    // **isPasting 排除**：貼上一個 'X' 不是按鍵。只匹配單一字元，IME 一次上字
    // "XD" 自然落回原路。同樣排在 noteTextInput 之前（那兩個會 _enterFunctionMode）。
    if (!isPasting && isPushKey(text) && !screenBehindKeys(this.bbscore)) {
      var pushFacts = pushGateFacts(this.bbscore);
      if (pushFacts && shouldInterceptPushKey({
            key: text, prefs: readEffectivePrefs(),
            pageState: pushFacts.pageState, lastRowText: pushFacts.lastRowText,
            cursorOnInputField: pushFacts.cursorOnInputField,
            pagerFromEssence: pushFacts.pagerFromEssence
          }) && this.bbscore.openLongPushModal && this.bbscore.openLongPushModal())
        return;
    }
    // 搜尋鍵的 IME／Android 軟鍵盤入口（軟鍵盤的字多半走 input 事件，不經 keydown）。
    if (!isPasting && tryOpenSearchModal(this.bbscore, text, null))
      return;
    // 送字給 PTT ≠ 按鍵。兩種好讀模式都是在 keydown 決定要不要切成原生鏡像
    // （functionMode），而 IME（keydown 的 e.key 是 'Process'、keyCode 229，被
    // keyEventFilter 擋在 onKeyDown 之外）與貼上都繞得過那道判斷 → PTT 開了推文／
    // 搜尋 prompt，畫面卻還停在好讀長頁／累積列表視窗上，使用者看不到輸入框卻打得
    // 進去（列表那邊的症狀是「切中文輸入法打字，整個畫面卡住」）。
    //
    // 列表好讀：形狀比照 App.onPasteDone —— 先問 ListSession 要不要接手，接手了就
    // **不可以**再 _convSend。isPasting 時跳過：貼上已經在 onPasteDone 問過
    // listSession.onPaste，這裡再問一次就是同一段文字送兩次。
    // 見 list_session.noteTextInput／easy_reading.noteTextInput（兩者都自帶 gate，
    // 沒接管畫面時為 no-op／回 false）。
    // 同 onKeyDown：IME 送字也是「使用者送了 byte」，原生鏡像下同樣收不到。
    if (this.bbscore && this.bbscore.noteListNativeInput)
      this.bbscore.noteListNativeInput();
    var textOwner = listOwnerOf(this.bbscore);
    if (!isPasting && textOwner && textOwner.noteTextInput(text))
      return;
    if (this.bbscore.easyReading)
      this.bbscore.easyReading.noteTextInput();
    // Normalization lives in string_util.normalizePasteText so the list easy
    // reading paste route (ListSession.onPaste → CommandQueue) sends byte-for-
    // byte the same thing this native route does.
    if (isPasting)
      text = normalizePasteText(text, this.lineWrap);
    this._convSend(text);
  },

  // 觸控板水平手勢／瀏覽器返回鍵的**唯一出口**：合成一個「使用者按了這個鍵」再走
  // 既有的 onKeyDown 分派鏈。絕對不可以自己 view._send('[D') —— 左方向鍵在三
  // 種 render 分支下語意不同（原生直送／文章好讀要先收狀態機／列表好讀必須走
  // ListSession 的 {class:'leave'} 序列化交易），那套分派已經存在於鍵盤路徑，
  // 裸送 byte 在列表好讀底下就是「在序列化交易中途插隊」（v5 封閉互動禁止）。
  //
  // 三條硬規則（守護 tests/unit/term_view_send_key_as_user.test.js）：
  //  1. **cancelable: true 絕不可省**。整條鏈靠 e.defaultPrevented 判斷「上游有沒
  //     有接手」；cancelable 為 false 時 preventDefault() 是 no-op ⇒ easyReading／
  //     listSession 明明接手了，_keyboard 還會再送一次 [D。（已實測：對一個
  //     從未 dispatch 的合成事件呼叫 preventDefault，Chromium／Firefox 的
  //     defaultPrevented 都會變 true，這是 DOM 標準行為。）
  //  2. 合成事件的 e.code 是空字串、isTrusted 為 false、target 為 null。目前鏈上
  //     只有 term_keyboard 的 altRemapCharCode 與 isAltRemapEvent 讀 e.code，兩者
  //     都經過 `e.code || ''`（isAltRemapEvent 也用不到：合成事件 altKey 為 false，
  //     進不了 alt 分支）。
  //     **日後在鏈上新增讀 e.code／e.target／e.isTrusted 的邏輯就會靜默壞掉。**
  //  3. 用 this.onKeyDown(ev) **直接呼叫**，不要 dispatchEvent：#t 上已掛了 keydown
  //     listener，dispatch 會讓同一個事件跑兩次分派。
  // mods（選用）：{ ctrlKey, altKey }——手機黏滯 Ctrl 合成組合鍵用（mobile_layout.mobileCtrlKey）。
  sendKeyAsUser: function(keyName, mods) {
    var ctrl = !!(mods && mods.ctrlKey);
    var alt = !!(mods && mods.altKey);
    var down = new KeyboardEvent('keydown', {
      key: keyName, ctrlKey: ctrl, altKey: alt, cancelable: true
    });
    this.onKeyDown(down);
    // 單一字元（手機工具列的推文 X）：真鍵盤的字元是 keypress 送的
    // （term_keyboard._onKeyDown 對單字元 return false），合成的 keydown 沒有後續
    // keypress ⇒ 沒人接手（例如 pushKeyOpensLongPush 關掉時）就補走同一條 keypress。
    // 組合鍵沒有 keypress（瀏覽器本來就不發），控制碼由 keydown 那條送。
    if (!down.defaultPrevented && keyName.length === 1 && !ctrl && !alt)
      this._keyboard.onKeyPress(new KeyboardEvent('keypress', { key: keyName, cancelable: true }));
  },

  onKeyDown: function(e) {
    // 存到本機的唯讀頁（showStaticArticle）：沒有連線 ⇒ 鍵盤只拿來捲動（saved_articles.staticReaderKey）。
    if (this._staticRows) {
      var disp = this.mainDisplay;
      var act = disp ? staticReaderKey(e, {
        scrollTop: disp.scrollTop,
        scrollHeight: disp.scrollHeight,
        clientHeight: disp.clientHeight,
        lineHeight: this.chh
      }) : null;
      if (act) {
        e.preventDefault();
        if (act.top != null) disp.scrollTop = act.top;
      }
      return;
    }
    // 序列化操作（AID 跳文／長推文）在途：程式化的鍵序列擁有這條線路，使用者的鍵
    // 會與它競態（typeahead，協定 §2）。吞掉並給提示——條件與提示文字四條入口共用，
    // 見 serialized_op_gate.js。
    // 例外：跳到第一篇未讀找的過程中 Esc ＝取消（P83，unread_jump.cancel 只留旗標、不送鍵；
    // 已經在跳號就回 false，照舊吞掉＋提示）。
    if (e.key === 'Escape' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey &&
        this.bbscore.unreadJump && this.bbscore.unreadJump.cancel()) {
      e.preventDefault();
      return;
    }
    // 列表的凍結交易留給下面列表自己的 onKeyDown（同一句提示，另放行複製、作廢忙時點的那一下）。
    var busyHint = serializedOpHint(this.bbscore, { exceptLists: true });
    if (busyHint) {
      e.preventDefault();
      this.flashListHint(busyHint);
      return;
    }
    // 點「+N」徽章後還沒跳到新推文：使用者自己按鍵了 ⇒ 作廢（new_comments.armJumpOnOpen）。
    // 列表忙時點的那一下還沒開（list_session._pendingClick）：同理作廢。
    if (MODIFIER_KEY_NAMES.indexOf(e.key) < 0) {
      var nc = this.bbscore.newComments;
      if (nc && typeof nc.cancelJumpOnOpen === 'function') nc.cancelJumpOnOpen();
      var lsc = this.bbscore.listSession;
      if (lsc && typeof lsc.cancelPendingClick === 'function') lsc.cancelPendingClick();
    }
    // 手機黏滯 Ctrl：下一個按鍵改送組合鍵（用一次就解除）。重新走 sendKeyAsUser ⇒
    // 整條分派（好讀／列表好讀／原生）照組合鍵的語意處理。
    if (this.bbscore.mobileCtrlArmed && !e.ctrlKey && !e.altKey && !e.metaKey &&
        MODIFIER_KEY_NAMES.indexOf(e.key) < 0) {
      var ctrlMods = mobileCtrlKey(e.key);
      this.bbscore.setMobileCtrlArmed(false);
      if (ctrlMods) {
        e.preventDefault();
        this.sendKeyAsUser(ctrlMods.key, ctrlMods);
        return;
      }
    }
    // "返回原文" hotkey (pref aidNavBackKey, default F9). Claimed BEFORE every
    // other handler because it must work in easy reading AND native, in a post
    // or on a list. Safe to claim: F-keys have no KeyMap entry, so they never
    // reach PTT anyway (term_keyboard.keyEventToBytes returns null for them).
    // With no back stack this is a no-op hint, not a swallowed key.
    if (this.bbscore.aidNavigation && !e.ctrlKey && !e.altKey && !e.metaKey &&
        e.key === readEffectivePrefs().aidNavBackKey) {
      e.preventDefault();
      this.bbscore.aidNavigation.back();
      return;
    }
    // 「複製本篇連結」hotkey (pref deepLinkCopyKey, default F2). Claimed here for
    // the same reason as the one above: an F-key never reaches PTT anyway, and
    // it must work in easy reading as well as native.
    if (this.bbscore.deepLinkController && !e.ctrlKey && !e.altKey && !e.metaKey &&
        e.key === readEffectivePrefs().deepLinkCopyKey) {
      e.preventDefault();
      this.bbscore.deepLinkController.copyCurrentPostLink();
      return;
    }
    // 「跳到第一篇未讀」hotkey (pref unreadJumpKey, default F7)：同上，F 鍵送不到 PTT。
    // start() 一律接手（不能用的畫面給提示），不交還瀏覽器。
    if (this.bbscore.unreadJump && !e.ctrlKey && !e.altKey && !e.metaKey &&
        e.key === readEffectivePrefs().unreadJumpKey) {
      e.preventDefault();
      this.bbscore.unreadJump.start();
      return;
    }
    // 指令面板 hotkey (pref commandPaletteKey, default F4)：同上，F 鍵送不到 PTT。
    // openCommandPalette 回 false（ContextMenu 還沒 mount）⇒ 不吞鍵。
    if (this.bbscore.openCommandPalette && !e.ctrlKey && !e.altKey && !e.metaKey) {
      var palettePrefs = readEffectivePrefs();
      if (palettePrefs.enableCommandPalette &&
          e.key === palettePrefs.commandPaletteKey &&
          this.bbscore.openCommandPalette()) {
        e.preventDefault();
        return;
      }
    }
    // 重新整理（F5／⌘R，pref refreshKeyIntercept）：看板列表／文章列表／文章改成重整
    // PTT 畫面。refresh() 回 false ＝這個畫面不支援 ⇒ 不 preventDefault，瀏覽器照常
    // 重新載入（beforeunload 會先問）。F 鍵與 ⌘ 組合本來就送不到 PTT。
    if (this.bbscore.screenRefresh && isRefreshKeyEvent(e) &&
        readEffectivePrefs().refreshKeyIntercept &&
        this.bbscore.screenRefresh.refresh('key')) {
      e.preventDefault();
      return;
    }
    // Switch-to-native is a TOGGLE: the gate below owns the key while easy reading is
    // on, and this owns it while we are back in native inside a post. Without it there
    // is no way back into easy reading for the current post at all — the user has to
    // walk out to a list and open another one ("半永久原生模式"). functionMode is
    // excluded (we are already mirroring native there, and _evalFunctionModeExit will
    // resume on its own), and pageState 3 keeps it out of lists/menus/editors.
    if (!this.useEasyReadingMode && !this.buf.easyReadingFunctionMode &&
        this.buf.pageState === PAGE_STATE.READING && !e.ctrlKey && !e.altKey &&
        this.bbscore.easyReading &&
        this.bbscore.easyReading.tryReenterFromNative(e)) {
      e.preventDefault();
      return;
    }
    // 推文鍵（X / %）改開「長推文一鍵發送」。pref pushKeyOpensLongPush，預設開。
    //
    // **排在所有 dispatch 之前**：下面 easyReading._onKeyDown 的 default 分支會
    // _enterFunctionMode()，那個函式結尾的同步 redraw 把 mainDisplay.scrollTop 歸
    // 零，而 LongPushSession.start() 的 ORDER INVARIANT 要在那之前用 scrollTop 算
    // 閱讀位置、並讀文章標頭錨點 ⇒ 提前進 functionMode 會讓送完回不到原位置。
    // 同理排在 _keyboard.onKeyDown 之前（原生模式下 X 就是走那條送出去的）。
    // 但**排在三道自訂 hotkey 之後**：使用者明確綁的鍵應該贏過這個預設接管。
    //
    // 順序只能是「先開成功、再吞」：openLongPushModal 在 ContextMenu 尚未 mount 時
    // 是 noop（回 undefined）⇒ 不 preventDefault，X 照原生路徑送出去。吞掉按鍵又
    // 不開輸入框＝使用者按 X 沒反應，是這個功能最嚴重的失敗模式。
    //
    // 上一個鍵 PTT 還沒回應 ⇒ 不攔（文章裡按 s 馬上打 XBOX，typed_ahead.js）。
    if (isPushKey(e.key) && !screenBehindKeys(this.bbscore)) {
      var pushFacts = pushGateFacts(this.bbscore);
      if (pushFacts && shouldInterceptPushKey({
            key: e.key, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey,
            prefs: readEffectivePrefs(),
            pageState: pushFacts.pageState, lastRowText: pushFacts.lastRowText,
            cursorOnInputField: pushFacts.cursorOnInputField,
            pagerFromEssence: pushFacts.pagerFromEssence
          }) && this.bbscore.openLongPushModal && this.bbscore.openLongPushModal()) {
        e.preventDefault();
        return;
      }
    }
    // 搜尋鍵（文章列表的 / ? a Z）改開搜尋彈窗（pref searchKeyOpensModal，預設開；
    // docs/article-search.md）。排在列表好讀 keyOwner 之前：那邊會把它當 passthrough
    // 直接送出去。同樣「先開成功、再吞」。
    if (tryOpenSearchModal(this.bbscore, e.key, e)) {
      e.preventDefault();
      return;
    }
    // Live 文小幫手開著時，文章裡按 End ＝開始推文實況（pref endTurnsOnLiveUpdate）。
    // onLiveHelperEndKey 預設 noop（回 undefined ⇒ End 照原本的路：好讀捲到底／原生 End），
    // 只有面板開著才由 ContextMenu 注入；回 true＝這一幀是 pmore 文章頁、v 已送出。
    // 排在好讀之前：好讀把 End 當「捲到文末」吃掉，排在後面就永遠輪不到（舊版靠開小幫手時
    // 先關掉好讀才繞過去）。
    if (e.key === 'End' && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey &&
        this.bbscore.endTurnsOnLiveUpdate &&
        this.bbscore.onLiveHelperEndKey && this.bbscore.onLiveHelperEndKey()) {
      e.preventDefault();
      return;
    }
    if (this.useEasyReadingMode && this.buf.startedEasyReading &&
        !this.buf.easyReadingFunctionMode) {
      // 'browser'＝這個鍵交給瀏覽器（好讀文章的 Ctrl+F 開尋找列）：就此 return，
      // 不 preventDefault、也不落到下面的 _keyboard 送 ^F 給 PTT。
      // 見 easy_reading.js#easyReadingFindKeyAction。
      if (this.bbscore.easyReading._onKeyDown(e) === 'browser')
        return;
      if (e.defaultPrevented)
        return;
    }

    // List easy reading (v4): only the buffer/frozen render owns keys — in
    // native (idle / list functionMode) this hook never fires, so every key
    // (Enter included) reaches PTT unchanged, which is what makes the native
    // mirror correct by construction.
    // 文章列表／看板列表共用這條分派；哪一個 session 接手由 buf.listRenderOwner
    // 決定（App.activeListSession 是唯一真相源）。
    // **無條件**先記一筆「使用者送了 byte」：原生鏡像期間 listOwnerOf 回 null，
    // 而那正是「非導覽操作完成後自動切回好讀」最需要知道使用者手停了沒的時候
    // （少了它會在使用者於原生 prompt 打字時把畫面搶回好讀）。只記時間戳。
    if (this.bbscore && this.bbscore.noteListNativeInput)
      this.bbscore.noteListNativeInput();
    var keyOwner = listOwnerOf(this.bbscore);
    if (keyOwner) {
      keyOwner.onKeyDown(e);
      if (e.defaultPrevented)
        return;
    }

    // 這裡只剩「本 app 自己要吃掉的鍵」。真正的分流在上面：列表好讀交給
    // listSession.onKeyDown、文章好讀交給 easyReading._onKeyDown，沒被攔下的一律
    // 原封落到 _keyboard.onKeyDown 送給 PTT。
    var stop = false;
    if (e.ctrlKey && !e.altKey && !e.shiftKey) {
      switch (e.key.toLowerCase()) {
        case 'c':
          if (!window.getSelection().isCollapsed) { //^C , do copy
            // readSelectionText\uff1a\u9577\u9801\u5206\u584a\u7684\u9589\u584a\u8981\u5148\u5c55\u958b\uff0cFirefox \u624d\u4e0d\u6703\u6f0f\u5b57\uff08screen_chunk.js\uff09\u3002
            var selectedText = readSelectionText().replace(/\u00a0/g, " ");
            this.bbscore.doCopy(selectedText);
            stop = true
          }
          break;
        case 'a':
          this.bbscore.doSelectAll();
          stop = true;
          break;
      }
    } else if (e.ctrlKey && !e.altKey && e.shiftKey) {
      switch (e.key.toLowerCase()) {
        // 'v', not 'V': the switch subject is toLowerCase()'d, so the old 'V'
        // case never matched — Ctrl-Shift-V fell through to term_keyboard's
        // CtrlShiftMap['v'] = 22 and sent a bare ^V to PTT instead of pasting.
        case 'v':
          this.bbscore.doPaste();
          stop = true;
          break;
      }
    }
    if (stop) {
      e.preventDefault();
      return;
    }

    this._keyboard.onKeyDown(e);
    if (e.defaultPrevented)
      return;
  },

  setTermFontSize: function(cw, ch) {
    var innerBounds = this.innerBounds;
    // 字級 pref 與視窗 resize 都經過這裡，而 mainDisplay 的寬度是 chw*cols ⇒ chw 一變
    // 圖片的顯示寬度就變，好讀佔位盒記的高度（pinned）全部過期。見
    // render/screen.js#notifyLayoutChanged。
    var widthChanged = this.chw !== cw;
    this.chw = cw;
    this.chh = ch;
    var fontSize = this.chh + 'px';
    var mainWidth = (this.reflowWidth > 0
      ? this.reflowWidth
      : this.chw * this.buf.cols + 10) + 'px';
    this.mainDisplay.style.fontSize = fontSize;
    this.mainDisplay.style.lineHeight = fontSize;
    this.bbsCursor.style.fontSize = fontSize;
    this.bbsCursor.style.lineHeight = fontSize;
    this.mainDisplay.style.overflowX = 'hidden';
    this.mainDisplay.style.overflowY = 'auto';
    this.mainDisplay.style.textAlign = 'left';
    this.mainDisplay.style.width = mainWidth;
    this.mainDisplay.style.height = (this.chh * this.buf.rows + 10) + 'px';

    this.lastRowDiv.style.fontSize = fontSize;
    this.lastRowDiv.style.width = mainWidth;

    if (this.fontFitWindowWidth) {
      this.scaleX = Math.floor(innerBounds.width / (this.chw*this.buf.cols+10) * 100)/100;
      this.scaleY = Math.floor(innerBounds.height / (this.chh*this.buf.rows) * 100)/100;
    } else {
      this.scaleX = 1;
      this.scaleY = 1;
    }

    var scaleCss = 'none';
    if (this.scaleX != 1 || this.scaleY != 1) {
      //this.mainDisplay.style.transform = 'scaleX('+this.scaleX+')'; // chrome not stable support yet!
      scaleCss = 'scale('+this.scaleX+','+this.scaleY+')';
      var transOrigin = 'left';
      {
        transOrigin = 'center';
      }
      this.mainDisplay.style.webkitTransformOriginX = transOrigin;
      this.lastRowDiv.style.webkitTransformOriginX = transOrigin;
      this.lastRowDiv.style.webkitTransformOriginY = '-1100%'; // somehow these are the right value
    } else {
      this.lastRowDiv.style.webkitTransformOriginY = '';
    }
    this.mainDisplay.style.webkitTransform = scaleCss;
    this.lastRowDiv.style.webkitTransform = scaleCss;

    // 垂直位移（數學在 term_size.js）。**水平不在這裡做** —— 見該檔
    // termLayoutOffsets 的 LOCKED 註記（置中由 #BBSWindow 的 align="center"
    // 提供，這裡再加一次就是雙重置中）。
    // 順序上必須在 getFirstGridOffsets() 之前：那一行量的就是這裡寫的位移。
    var layoutInput = {
      innerHeight: innerBounds.height,
      chh: this.chh,
      rows: this.buf.rows,
      margin: this.bbsViewMargin,
      bottomInset: this.keyboardInset,
      topInset: this.topInset
    };
    if (this.menuCards) {
      // 手機主功能表大按鈕：`.main` 撐到整個可視高（見 mobile_layout.mobileMenuLayout）。
      var menuLayout = mobileMenuLayout(layoutInput);
      this.mainDisplay.style.height = menuLayout.height + 'px';
      this.mainDisplay.style.marginTop = menuLayout.marginTop + 'px';
    } else {
      // 列表卡片／好讀文章換行版面（都是捲動視口）：放不下時視口變矮、上緣貼 App Bar
      // （不是推出畫面），見 listViewportCut。列表卡片縮的是 body 視口（_renderScreenLines），
      // 換行版面的捲動容器就是 .main 本身 ⇒ 直接縮它。
      var cut = this.listCards || this.reflow ? listViewportCut(layoutInput) : 0;
      this.listViewportCutPx = this.listCards ? cut : 0;
      // 換行版面縮了多少（easy_reading._scrollBy 的捲動下界要跟著扣，見那裡的註解）。
      // 保留平常的 +10（_scrollBy 的下界刻意比真正的 maxScroll 高 10px，靠的就是它）。
      this.reflowViewportCutPx = 0;
      if (this.reflow && cut > 0) {
        var h = Math.max(this.chh * 3, this.chh * this.buf.rows - cut);
        this.reflowViewportCutPx = this.chh * this.buf.rows - h;
        this.mainDisplay.style.height = (h + 10) + 'px';
      }
      this.mainDisplay.style.marginTop =
        (cut > 0 ? this.topInset : termLayoutOffsets(layoutInput).marginTop) + 'px';
    }

    this.firstGridOffset = this.bbscore.getFirstGridOffsets();

    this.updateExitHintBandGeometry();
    this.updateReverseScaleCss();
    this.updateCursorPos();

    if (widthChanged) this.componentScreen.notifyLayoutChanged();
  },

  // 字級不變、只重排位置（手機軟鍵盤開關）。走 setTermFontSize 而不是只改
  // marginTop：firstGridOffset（滑鼠座標原點）、提示帶、游標都依賴它之後的重量測。
  setKeyboardInset: function(px) {
    var inset = px > 0 ? px : 0;
    if (inset === this.keyboardInset) return;
    this.keyboardInset = inset;
    if (this.chh) this.setTermFontSize(this.chw, this.chh);
    this._notifyListViewportCut();
  },

  // 列表卡片視口高變了（listViewportCutPx）⇒ 叫列表 session 重畫並把游標捲回看得到的地方。
  // 只在 inset 入口呼叫（不在 setTermFontSize 裡：它也會在 render 途中被叫，重入會出事）。
  _notifyListViewportCut: function() {
    var cut = this.listCards ? this.listViewportCutPx : 0;
    if (cut === this._notifiedListViewportCut) return;
    this._notifiedListViewportCut = cut;
    var app = this.bbscore;
    if (!app) return;
    if (app.listSession && app.listSession.onViewportResized) app.listSession.onViewportResized();
    if (app.boardListSession && app.boardListSession.onViewportResized) app.boardListSession.onViewportResized();
  },

  // 同上，頂部（手機 App Bar）。
  setTopInset: function(px) {
    var inset = px > 0 ? px : 0;
    if (inset === this.topInset) return;
    this.topInset = inset;
    if (this.chh) this.setTermFontSize(this.chw, this.chh);
    this._notifyListViewportCut();
  },

  // 手機畫面類型的開關（見建構子 mobileSurface）。只切旗標與 class；字級／寬度由
  // 呼叫端（App._applyMobileGeometry）接著走 fixedResize 套。
  setMobileSurface: function(surface) {
    var s = surface === 'article' || surface === 'list' || surface === 'menu' ?
      surface : 'grid';
    var wasReflow = this.reflow;
    var wasListCards = this.listCards;
    this.mobileSurface = s;
    this.reflow = s === 'article';
    this.listCards = s === 'list';
    this.menuCards = s === 'menu';
    // 好讀 footer（#easyReadingLastRow）：換行版面收起，離開時還原成顯示中
    // （_mirrorStatusRowToFooter 是它唯一的「顯示」寫入點，這裡只跟著版面切換）。
    if (this.lastRowDiv && wasReflow !== this.reflow) {
      if (this.reflow && this.lastRowDiv.style.display === 'block')
        this.lastRowDiv.style.display = 'none';
      else if (!this.reflow && this.lastRowDiv.style.display === 'none' && !this._gridRender)
        this.lastRowDiv.style.display = 'block';
    }
    if (this.mainDisplay) {
      this.mainDisplay.classList.toggle('mobileReflow', this.reflow);
      this.mainDisplay.classList.toggle('mobileListCards', this.listCards);
      this.mainDisplay.classList.toggle('mobileMenu', this.menuCards);
    }
    // 文摘標示（P97，search_status.statusKind）只在手機列表卡片上出現：列表好讀在原生操作做完後
    // 才重新接手（不一定伴隨新的一幀 screenSettled）⇒ 卡片版面一換就重判一次。
    if (wasListCards !== this.listCards && this.bbscore && this.bbscore.searchStatus)
      this.bbscore.searchStatus.refresh(true);
  },

  // 這一幀要畫的畫面類型（不看是不是手機）：好讀長頁（!_gridRender）＝ article、
  // 列表好讀視窗（帶 listScroll）＝ list、選單（主功能表與子選單；原生格線、列是 buf
  // 本身）＝ menu，
  // 其餘格線畫面＝ grid。
  _frameSurface: function(enhanceOverrides) {
    if (!this._gridRender) return 'article';
    if (enhanceOverrides && enhanceOverrides.listScroll) return 'list';
    if (this.buf && this.buf.isMenuScreen && this.buf.isMenuScreen())
      return 'menu';
    // 信件列表（P31）：同一個 'menu' 版面（幾何、點擊取列、游標都共用），列改畫成信件卡片
    // （enhance.menuCards === 'mail'，render/mail_card.js）。
    if (this.buf && this.buf.isMailListScreen && this.buf.isMailListScreen())
      return 'menu';
    // 精華區列表（P88）：同上，列改畫成精華區卡片（enhance.menuCards === 'essence'）。
    if (this._essenceCardsNow())
      return 'menu';
    // 分類看板根目錄（P99）：同上，群組列畫成大按鈕（enhance.menuCards === 'classroot'）。
    if (this._classRootCardsNow())
      return 'menu';
    return 'grid';
  },

  // 這一幀分類看板根目錄要不要排成大按鈕（P99，pref mobileClassRootCards）：指紋三件都認得
  // （buf.isClassRootScreen）、而且 PTT 沒在問東西（同精華區：輸入欄不能藏在按鈕後面）。
  _classRootCardsNow: function() {
    var buf = this.buf;
    if (!buf || typeof buf.isClassRootScreen !== 'function') return false;
    if (!readEffectivePrefs().mobileClassRootCards) return false;
    if (buf.isPromptPending && buf.isPromptPending()) return false;
    return buf.isClassRootScreen();
  },

  // 這一幀精華區要不要排成卡片（P88，pref mobileEssenceCards）：三件指紋都認得
  // （buf.isEssenceListScreen）、而且 PTT 沒在問東西。精華區的搜尋／跳號是 getdata 開在
  // 舊畫面上（底列 caption 可能還在）⇒ 不看 prompt 會把輸入欄藏在卡片後面（P87 #440 同一類）。
  _essenceCardsNow: function() {
    var buf = this.buf;
    if (!buf || typeof buf.isEssenceListScreen !== 'function') return false;
    if (!readEffectivePrefs().mobileEssenceCards) return false;
    if (buf.isPromptPending && buf.isPromptPending()) return false;
    return buf.isEssenceListScreen();
  },

  // 每次 render 前（_renderScreenLines 開頭）對帳：手機模式下依這一幀的畫面類型
  // 套幾何（article／list 正常字級＋視窗寬，grid 塞滿縮放）。rows 相同 ⇒ 只換字級與
  // 寬度，不重送 NAWS。必須在 render **之前**：forceWidth（全形字寬）與列表視口高度
  // 取的是這一刻的 chh，換字級後同一幀就畫對，不必再 redraw 一次。
  _syncMobileSurface: function(surface) {
    var app = this.bbscore;
    this._wantSurface = surface;
    var mobile = !!(app && app.mobile);
    var want = mobile ? surface : 'grid';
    if (want === this.mobileSurface) return;
    if (mobile && app._applyMobileGeometry) app._applyMobileGeometry(want);
    else this.setMobileSurface('grid');
  },

  // 好讀長頁第 row 列（pageLines 索引＝srow）的頂端（.main 內容座標，px）。row 可帶
  // 小數＝列內比例（見 currentLineIndex），換算成該列**當下**高度的那個比例。黑名單列被
  // 整列拿掉時往後找最近的一列（同 easy_reading._scrollToPageRow），那時比例作廢、取
  // 該列頂端。沒畫出來回 null；根本沒有 DOM 可量（假 view）回 undefined ＝呼叫端退回
  // lineIndex*chh。
  pageRowTop: function(row) {
    var disp = this.mainDisplay, mc = this.mainContainer;
    if (!disp || !mc || typeof mc.querySelector !== 'function') return undefined;
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    var base = Math.floor(row), frac = row - base;
    var n = (this._staticRows || (this.buf && this.buf.pageLines) || []).length;
    var limit = Math.min(n, base + (this.buf ? this.buf.rows : 24));
    for (var r = base; r < limit; ++r) {
      var el = mc.querySelector('[type="bbsrow"][srow="' + r + '"]');
      // 手機收起來的列（render/collapsed_row.js，display:none）沒有版面位置：
      // offsetTop 讀到 0 會把捲動還原拉回頂端 ⇒ 跳過，取下一個看得到的列。
      if (el && el.offsetParent !== null) {
        // 目標列多半在離視窗很遠的閉塊裡（長頁分塊，screen_chunk.js 不變量 6）：閉塊以
        // 估計高度排版，量完捲過去下一幀才真的渲染 ⇒ 內容位移。先讓它照常渲染再量。
        renderChunksAround(el);
        var top = offsetTopWithin(el, disp);
        return r === base && frac > 0 ? top + Math.round(frac * el.offsetHeight) : top;
      }
    }
    return null;
  },

  // 閱讀位置（行索引＝srow，給 AID 回跳／deep link／長推文記錄用；文章回來時會重讀，
  // 像素值對不上）。**兩種版面都量節點**，取視窗頂端那一列的 srow：好讀長頁的列高並不
  // 一致 —— 行內預覽佔位盒（連結卡／圖片）、推文間距、合併塊，手機換行版面一列還會折成
  // 好幾行。舊版格線用 scrollTop/chh，把視窗上方所有預覽的高度都算成列數 ⇒ 返回落點
  // 往下偏（上方一張圖＋數張連結卡，偏了 30 多列）。
  // **帶小數＝視窗頂端落在該列內的比例**：掛圖的那一列連圖一起是一個節點（文字 1 列＋
  // 圖 550px），只記 srow 會在還原時貼齊列頂 ⇒ 停在圖中間離開的人被拉回圖的上緣
  // （偏 220px）。用比例而非 px：還原時那張圖若是以不同
  // 高度佔位，比例仍落在圖的同一處。整條傳遞鏈（nav_history／aid_navigation／
  // long_push_session）只把它當數字傳，0 仍是「在頂端」。
  // 量不到節點（假 view／還沒畫）時格線版面才退回算術。
  // **反向讀取（End）還沒接合時換算成文章的絕對列索引**：pageLines＝head ++ tail，中間
  // 缺一段，tail 的 srow 不是行號；消費端都是重讀（從頭累積、沒有缺口）後才還原，照記
  // 就會落在缺口那麼多行之前。pageLines[J+k] ＝第 tailStartLine+k 行 ⇒ 索引 tailStartLine-1+k。
  currentLineIndex: function() {
    var disp = this.mainDisplay;
    if (!disp || !this.chh) return null;
    var st = disp.scrollTop;
    var hit = this._topRowNode();
    if (hit) {
      var srow = Number(hit.el.getAttribute('srow')) || 0;
      var frac = hit.h > 0 && st > hit.top ? (st - hit.top) / hit.h : 0;
      var rv = this._reverse;
      if (rv && rv.tailStartLine != null && srow >= rv.junction)
        srow = rv.tailStartLine - 1 + (srow - rv.junction);
      return srow + Math.round(frac * 1000) / 1000;
    }
    if (this.reflow) return null;
    return Math.round(st / this.chh);
  },

  // 視窗頂端那一列的節點：{ el, top, h }（offsetTop 系），量不到 null。
  _topRowNode: function() {
    var disp = this.mainDisplay, mc = this.mainContainer;
    if (!disp || !mc || typeof mc.querySelectorAll !== 'function') return null;
    var st = disp.scrollTop;
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    // 長頁分塊：先以塊跳過視窗上方（逐列量會強迫每一個閉塊排版，見 screen_chunk.js）。
    var rows = rowsFromScrollTop(mc, disp, st);
    for (var i = 0; i < rows.length; ++i) {
      var top = offsetTopWithin(rows[i], disp), h = rows[i].offsetHeight;
      if (top + h > st) return { el: rows[i], top: top, h: h };
    }
    return null;
  },

  // **只給 debug 錄製檔用**（閱讀紀錄的採樣與還原結果）：視窗頂端那一列的前幾個字，
  // 拿來和使用者當時眼睛看到的頂端對照。還原邏輯不讀它（還原只靠 currentLineIndex）。
  topRowSnippet: function(maxLen) {
    var hit = this._topRowNode();
    if (!hit) return null;
    return String(hit.el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, maxLen || 20);
  },

  // 提示帶的水平幾何。**必須與 App.clientToPos 同源**（兩者都走
  // mouse_geometry），否則帶子亮著卻點不到、或點得到卻沒亮。高度由 CSS 給
  // （top:0; height:100%，BBSWindow 是 position:fixed 的定位容器）。
  // 帶子不參與 .main 的 transform，所以寬度自己乘 scaleX —— 這也是 cellWidth 做的事。
  updateExitHintBandGeometry: function() {
    if (!this.exitHintBand) return;
    var rect = exitBandRect(this.bandGeometry());
    this.exitHintBand.style.left = rect.left + 'px';
    this.exitHintBand.style.width = rect.width + 'px';
    // 幾何變了（字級／視窗大小）⇒ 已經亮著的邊緣帶要跟著重算，否則會停在舊位置。
    if (this._edgeHintBand) this.setEdgeHintBand(this._edgeHintBand);
  },

  // 兩條提示帶共用的一組幾何。**必須與 App.clientToPos 同源** —— 它也是餵同一組
  // 欄位給 mouse_geometry（App.gridGeometry），兩邊算出來的格線才會逐格對齊。
  bandGeometry: function() {
    return {
      innerWidth: this.innerBounds.width,
      innerHeight: this.innerBounds.height,
      chw: this.chw,
      chh: this.chh,
      cols: this.buf.cols,
      rows: this.buf.rows,
      scaleX: this.scaleX,
      scaleY: this.scaleY,
      firstGridLeft: this.firstGridOffset && this.firstGridOffset.left,
      firstGridTop: this.firstGridOffset && this.firstGridOffset.top
    };
  },

  // 邊緣翻頁區的視覺提示。吃 resolveMouseRegion 的 `hintBand`（格子空間的半開
  // 矩形）或 null。開關時機與 setExitAffordance 完全一致（term_buf.onMouse_move /
  // clearHighlight、onListMouseMove、App.onPrefChange、App.setModalOpen、
  // window blur）—— 漏一個就留殘影。
  setEdgeHintBand: function(band) {
    if (!this.edgeHintBand) return;
    this._edgeHintBand = band || null;
    var rect = band ? edgeBandRect(band, this.bandGeometry()) : null;
    if (!rect) {
      this.edgeHintBand.classList.remove('active');
      return;
    }
    var style = this.edgeHintBand.style;
    style.left = rect.left + 'px';
    style.top = rect.top + 'px';
    style.width = rect.width + 'px';
    style.height = rect.height + 'px';
    this.edgeHintBand.classList.add('active');
  },

  // 文章左側可退出的視覺提示。開關時機見 term_buf.onMouse_move / clearHighlight、
  // onListMouseMove、App.onPrefChange、App.setModalOpen、window blur。
  setExitAffordance: function(on) {
    if (!this.exitHintBand) return;
    this.exitHintBand.classList.toggle('active', !!on);
  },

  updateReverseScaleCss: function() {
    var rule = 'img.hyperLinkPreview { ' +
      '-webkit-transform: scale(' + Math.floor(1/this.scaleX*100)/100 + ',' +
      Math.floor(1/this.scaleY*100)/100+');' +
      ' }';
    while (this.dynamicCss.cssRules.length > 0) {
      this.dynamicCss.deleteRule(0);
    }
    this.dynamicCss.insertRule(rule, this.dynamicCss.cssRules.length);
  },

  checkLeftDB: function() {
    if (this.dbcsDetect && this.buf.cur_x>1) {
      var lines = this.buf.lines;
      var line = lines[this.buf.cur_y];
      var ch = line[this.buf.cur_x-2];
      if (ch.isLeadByte)
        return true;
    }
    return false;
  },

  checkCurDB: function() {
    if (this.dbcsDetect) {// && this.buf.cur_x<this.buf.cols-2){
      var lines = this.buf.lines;
      var line = lines[this.buf.cur_y];
      var ch = line[this.buf.cur_x];
      if (ch.isLeadByte)
        return true;
    }
    return false;
  },

  // Hide the blinking PTT cursor while the list buffer render owns the screen:
  // the real cursor tracks the 24-row buffer (wherever the last prefetch left
  // it), which is meaningless — and misleading — on the accumulated long list.
  // showCursor restores it and repaints the position.
  hideCursor: function() {
    this._cursorHidden = true;
    this._applyCursorVisibility();
  },

  showCursor: function() {
    this._cursorHidden = false;
    this._applyCursorVisibility();
    this.updateCursorPos();
  },

  // 唯一寫 #cursor display 的地方。inline 'none' 蓋過 CSS 的 display:block（main.css），
  // 設回 '' 就把顯示權交還給閃爍機制（toggleBlinkPhase 切換 visibility）。
  // 四個獨立來源做 OR：手動隱藏（list_session）、PTT 自己畫了游標（autoHideBlinkCursor）、
  // 這一幀不是格線畫面（好讀累積長頁 —— 格線座標在那裡沒有意義，見 _gridRender）、
  // 以及游標座標落在格線外（_cursorOutOfRange，見宣告處）。
  _applyCursorVisibility: function() {
    this.bbsCursor.style.display =
      (this._cursorHidden || this._cursorSuppressed || !this._gridRender ||
       this._cursorOutOfRange) ? 'none' : '';
  },

  // 每幀重算（TermBuf.notify）：PTT 游標可能在「終端機游標沒移動、但該列被重畫」的
  // frame 出現或消失，所以不能只掛在 updateCursorPos（posChanged）上。
  // 成本＝一格查表。
  refreshCursorVisibility: function() {
    var suppressed = false;
    if (this.autoHideBlinkCursor && this.buf) {
      var line = this.buf.lines[this.buf.cur_y];
      suppressed = !!line && hasServerCursorMark(line, this.buf.cur_x);
    }
    this._cursorSuppressed = suppressed;
    this._applyCursorVisibility();
  },

  // autoHideBlinkCursor 被切換（App.onPrefChange）：立刻重算，不必等下一個 frame。
  setAutoHideBlinkCursor: function(on) {
    this.autoHideBlinkCursor = !!on;
    this.refreshCursorVisibility();
  },

  // Work mode toggled (App.onPrefChange): repaint the cursor right away so the
  // color follows the new palette even if no screen update is coming.
  setWorkMode: function(on) {
    this.workModeActive = !!on;
    if (this.buf) this.updateCursorPos();
  },

  // 列表好讀模式的滑鼠移動。**不走 term_buf.onMouse_move**：那條依 server 的真實
  // 24 列幾何判斷（可點列範圍、該列是否為空），而畫面上是我們自己組的虛擬視窗，
  // 兩者的列意義並不對應。這裡只回答一個問題：滑鼠停在哪一個「可點的文章列」上。
  // frozen（開文交易進行中）比照鍵盤：不接受互動，清掉 hover。
  //
  // 底色與 pointer 的**範圍**一致（從 pref mouseListClickStart 那一欄起、總開關關＝整列，見
  // mouse_regions.clickableColStart），但**條件**不同：底色只要停在可點的列上就給，
  // pointer 還要 mouseLeftClick 也開著。底色的 gate 在 applyCursorHighlight
  // （唯一真相源），這裡只 gate 總開關與 pointer。
  // 捲動視口吃不吃使用者輸入，由滑鼠 gating 的單一真相源決定（同 App.mouseGates，
  // 只是 term_view 這邊在 render 途中拿不到 App）。
  _listWheelGates: function() {
    return resolveMouseGates({
      useMouseBrowsing: this.buf.useMouseBrowsing,
      mouseWheel: this.mouseWheel,
      mouseWheelSmoothScroll: this.mouseWheelSmoothScroll
    });
  },

  // 列表好讀視窗裡的邊緣翻頁區。回 null ＝這一格不是邊緣區（交回 hover／開文那條
  // 路）。**hover 與 click 兩條路共用這一支**：左側退出帶當年兩邊各寫一份判斷，
  // docs/mouse.md 至今還掛著「改一邊要看另一邊」的警告，新區域不要再多一組。
  //
  // 借用原生文章列表（pageState 2）那張表是刻意的，不是取巧：列表好讀的視窗版面
  // 與原生 24 列逐列對齊（header 3 列／body／footer），連 lineEmpty 都不必問
  // （視窗裡的空白列不影響邊緣區）。
  listEdgeRegion: function(screenRow, col) {
    if (screenRow == null || screenRow < 0 || !this.buf) return null;
    // 手機卡片：畫面不是 80 欄格線，格子座標的邊緣區不成立（docs/mobile.md「Phase 4」）。
    if (this.listCards) return null;
    var region = resolveMouseRegion({
      pageState: 2,
      row: screenRow,
      col: col,
      rows: this.buf.rows,
      cols: this.buf.cols,
      lineEmpty: false,
      edgePaging: !!(this.buf.useMouseBrowsing && this.mouseEdgePaging)
    });
    // hintBand 非 null ⟺ 這一格是邊緣區（其餘動作一律 null），用它當判別式就不必
    // 在這裡逐一列舉 action。
    return region.hintBand ? region : null;
  },

  // screenRow ＝ 指標的**螢幕**列號（App.onMouse_move 用 mouse_geometry
  // .rowFromClientY 算），與 row（序列 index）是兩套座標，邊緣翻頁區只能用前者。
  onListMouseMove: function(row, col, screenRow, overAnchor) {
    var hover = -1;
    var ls = null;
    var idx = -1;
    if (this.buf.useMouseBrowsing && this.buf.listRenderMode === 'buffer') {
      ls = listOwnerOf(this.bbscore);
      // body ＝ header 之後的整段序列，所以 body index 直接是序列位置。
      // header 列數**問 session**：這條路兩種列表共用，而它們的 header 是兩個
      // 不同的常數（理由見 ListSession.headerRows）。
      idx = ls ? row - ls.headerRows() : -1;
      if (ls && idx >= 0) {
        var view = ls.getListView();
        // idx >= seq.length ＝ 短板補到 bodyRows 的空白列（或 footer），
        // 沒有文章可 hover。
        if (view && idx < view.seq.length) hover = row;
      }
    }
    // 左側退出帶（cols 0..EXIT_COL_END）：與原生列表同一個手勢，同樣**不看
    // 點擊範圍設定**（見 mouse_regions.resolveMouseRegion 的 case 2/4）。
    // 只在 body 區成立（文章列，以及不滿一頁時補的空白列）—— header／footer 那幾列有
    // 功能鍵按鈕，不該同時是退出區，這樣「提示帶亮＝點得下去」的合約才成立。
    // 空白列用螢幕列號判：序列 index 分不出空白列與 footer。
    var iconsEnabled = !!(this.buf.useMouseBrowsing && this.mouseLeftClick);
    // 手機卡片：col 對不上卡片裡的字 ⇒ 沒有退出帶，整張卡片都可點（見 App.mouse_click）。
    var cards = !!this.listCards;
    var onBlankRow = hover < 0 && idx >= 0 &&
      screenRow >= ls.headerRows() && screenRow < this.buf.rows - 1;
    // 手機的原樣列表同理沒有退出帶（mouse_regions 的 touch）。
    var onExitBand = !cards && !(this.bbscore && this.bbscore.mobile) && (hover >= 0 || onBlankRow) && col >= 0 && col < EXIT_COL_END;
    // 邊緣翻頁區。**吃螢幕列號而不是序列列號**（見 listEdgeRegion 的說明）：
    // 列表好讀的視窗與原生 24 列同版面（header 3 列／body／footer），所以逐格套用
    // 原生列表那張表就對了，不必另寫一份判斷。
    // overAnchor：指標壓在 <a> 上（連結／功能鍵按鈕）⇒ 元素層贏，邊緣區讓位
    // （同 term_buf.onMouse_move 的處理，理由見 App.onMouse_move）。
    var edge = overAnchor ? null : this.listEdgeRegion(screenRow, col);
    if (edge) {
      // 邊緣區上沒有「hover 到哪一列」的概念（同退出帶），底色收掉。
      hover = -1;
      if (this.buf.BBSWin)
        this.buf.BBSWin.style.cursor = cursorCss(edge.cursor, {
          urls: MOUSE_CURSOR_URLS,
          iconsEnabled: true
        });
      // PgUp／PgDn 區只給指標不畫帶子（見 mouse_regions.visibleHintBand）。
      this.setEdgeHintBand(visibleHintBand(edge));
      this.setExitAffordance(false);
    } else if (onExitBand) {
      // 退出帶上沒有「hover 到哪一列」的概念（與文章一致），底色收掉。
      hover = -1;
      if (this.buf.BBSWin)
        this.buf.BBSWin.style.cursor = cursorCss(CUR_BACK, {
          urls: MOUSE_CURSOR_URLS,
          iconsEnabled: iconsEnabled
        });
      this.setExitAffordance(iconsEnabled);
      this.setEdgeHintBand(null);
    } else {
      var clickable =
        hover >= 0 &&
        !!this.mouseLeftClick &&
        (cards || col >= clickableColStart(2, !!this.buf.useMouseBrowsing, this.mouseListClickStart));
      // 兩個字面值改走 cursorCss（唯一真相源），總開關關掉時連 pointer 都不給。
      if (this.buf.BBSWin)
        this.buf.BBSWin.style.cursor = cursorCss(
          clickable ? CUR_POINTER : CUR_AUTO,
          { urls: MOUSE_CURSOR_URLS, iconsEnabled: iconsEnabled }
        );
      // 離開退出帶就要關掉；不關的話從文章切回列表也會留下殘影。
      this.setExitAffordance(false);
      this.setEdgeHintBand(null);
    }
    // 滑鼠動了 ⇒ 由滑鼠持有底色。早退（同一列內移動）只在**滑鼠本來就持有**時成立：
    // 鍵盤剛把底色搶走的話，即使 hover 列沒變也要重新套用，否則在同一列內晃動滑鼠
    // 永遠拿不回來。
    var wasMouse = this._highlightMover !== 'keyboard';
    this._highlightMover = 'mouse';
    if (hover === this._listHoverRow && wasMouse) return;
    this._listHoverRow = hover;
    this.applyCursorHighlight('mouse');
  },

  // Lightweight fading toast for the list easy-reading closed interaction
  // (v5: a non-whitelisted key is a no-op with a hint — list_session.js
  // onKeyDown). One reusable fixed div, inline-styled so it needs no CSS file
  // and cannot leak into the terminal layout.
  // `ms` optional: banners (T4 waterball / transaction degrade) linger longer
  // than the default key-hint fade.
  // `level` optional: HINT_ERROR（status_hint.js）＝失敗／被迫切原生，紅底且不受
  // showStatusHints 控制；省略＝一般提示，關掉 showStatusHints 就不顯示。
  flashListHint: function(msg, ms, level) {
    if (!shouldShowHint(level, this.showStatusHints, this._hintDialogCover)) return;
    var el = this._listHintEl;
    if (!el) {
      el = document.createElement('div');
      // 樣式全走 inline（見上面註解），class 只是給測試一個穩定的抓手 —— 沒有它，
      // 這個提示在 e2e 裡只能靠「body 底下最後一個沒有 id 的 div」定位。
      el.className = 'ListHint';
      el.style.cssText =
        'position:fixed;left:50%;' + aboveBottomInset(48) + 'transform:translateX(-50%);' +
        'padding:6px 14px;' +
        'border-radius:6px;font-size:14px;z-index:2000;pointer-events:none;' +
        'transition:opacity .4s;opacity:0;max-width:80%;';
      document.body.appendChild(el);
      this._listHintEl = el;
    }
    // 同一個元素輪流顯示兩級提示 ⇒ 每次都重設顏色與 data-level（測試抓手）。
    var colors = hintColors(level);
    // 直接呼叫原型：測試替身（只有幾個欄位的物件）也會借用 flashListHint。
    TermView.prototype.placeListHint.call(this);
    el.style.background = colors.background;
    el.style.color = colors.color;
    el.dataset.level = level || 'info';
    el.textContent = msg;
    el.style.opacity = '1';
    if (this._listHintTimer) clearTimeout(this._listHintTimer);
    this._listHintTimer = setTimeout(function() {
      el.style.opacity = '0';
    }, ms || 1800);
  },

  // 提示放上面還是下面（status_hint.hintPlacement）：PTT 正在問問題或等按任意鍵（bottomPromptShown）時
  // 提問就在畫面最底下幾列（手機還浮著回答面板），
  // 底部提示會蓋住它 ⇒ 改到上方。顯示時算一次，之後每次畫面 settle（App 的 screenSettled）
  // 再算一次 —— 提示常常比提問早出現（送出按鍵當下就提示，PTT 的提問下一幀才到）。
  placeListHint: function() {
    var el = this._listHintEl;
    if (!el) return;
    var pending = bottomPromptShown(this.buf);
    if (hintPlacement(pending, this._hintDialogCover) === 'top') {
      el.style.bottom = 'auto';
      el.style.top = HINT_TOP_CSS;
    } else {
      el.style.top = 'auto';
      el.style.bottom = hintBottomCss(48, this._hintDialogCover);
    }
  },

  // 收掉目前的 flashListHint（淡出，同計時到期）。給「落地本身就是回應」的入口收進度提示用
  // （aid_navigation._landHint）。給了 onlyMsg ⇒ 畫面上還是那一句才收，已經換成別句就不動。
  hideListHint: function(onlyMsg) {
    if (onlyMsg != null && !(this._listHintEl && this._listHintEl.textContent === onlyMsg)) return;
    if (this._listHintTimer) clearTimeout(this._listHintTimer);
    this._listHintTimer = null;
    if (this._listHintEl) this._listHintEl.style.opacity = '0';
  },

  // Reusable list "loading" indicator (v5/M4, contract #4): shown while a
  // serialized transaction freezes the render and while a demand prefetch is
  // filling past a window edge (list_session._setLoading). Small fixed pill in
  // the bottom-right corner — the frozen 24-row screen itself stays untouched.
  setListLoading: function(on) {
    // 記下呼叫端要的狀態：設定頁蓋著時先藏，關掉時 setHintDialogCover 照它復原。
    this._listLoadingWanted = !!on;
    // 「讀取中…」屬一般提示：關掉 showStatusHints 就不出現（關閉仍要照常隱藏）。
    if (on && !shouldShowHint(null, this.showStatusHints, this._hintDialogCover)) on = false;
    // 有更具體的進度顯示在畫面上（跳到第一篇未讀的進度卡，P83）：不再疊一個「讀取中…」。
    if (on && this._listLoadingSuppressed) on = false;
    var el = this._listLoadingEl;
    if (on && !el) {
      el = document.createElement('div');
      el.style.cssText =
        'position:fixed;right:16px;' + aboveBottomInset(16) + 'background:rgba(20,20,20,.85);' +
        'color:#ffd;padding:4px 12px;border-radius:12px;font-size:13px;' +
        'z-index:2000;pointer-events:none;';
      el.textContent = '讀取中…';
      el.className = 'ListLoadingHint';
      document.body.appendChild(el);
      this._listLoadingEl = el;
    }
    if (el) el.style.display = on ? 'block' : 'none';
  },

  // 別的功能自己顯示了進度（unread_jump 的進度卡）：期間藏起「讀取中…」，結束時照呼叫端
  // 當下要的狀態復原（同 setHintDialogCover 的復原方式）。
  setListLoadingSuppressed: function(on) {
    on = !!on;
    if (on === !!this._listLoadingSuppressed) return;
    this._listLoadingSuppressed = on;
    if (this._listLoadingEl) this.setListLoading(!!this._listLoadingWanted);
  },

  // 設定頁這類蓋滿畫面的對話框開關（ContextMenu 依 showsSettings 推導呼叫）。只動提示的
  // 顯示與位置，不送鍵：蓋著時一般提示（含讀取中）先不顯示、已在顯示的收掉；錯誤提示
  // 照常但貼到畫面最底（見 status_hint.hintBottomCss）。關掉時錯誤提示回到讓位的位置。
  setHintDialogCover: function(on) {
    on = !!on;
    if (on === !!this._hintDialogCover) return;
    this._hintDialogCover = on;
    var el = this._listHintEl;
    if (el) {
      // 直接呼叫原型：測試替身（只有幾個欄位的物件）也會借用 flashListHint。
    TermView.prototype.placeListHint.call(this);
      if (on && el.dataset.level !== 'error') this.hideListHint();
    }
    if (this._listLoadingEl) this.setListLoading(!!this._listLoadingWanted);
  },

  // 手機列表卡片「開啟中」（P45，docs/mobile.md）：ListSession 開文交易開始時 on、
  // 交易結束（文章到了、被拒退回、切原生）時 off。只改顯示、不送鍵；只在卡片模式，
  // 跟「讀取中…」同一個開關（showStatusHints，熟手關掉就整組不出現）。
  // row：P47 排隊中被點的那張卡片的渲染列號（沒給＝游標那張）。
  setListOpening: function(on, row) {
    on = !!on && !!this.listCards && shouldShowHint(null, this.showStatusHints);
    var r = on && row != null && row >= 0 ? row : -1;
    if (on === !!this._listOpening && r === (this._listOpeningRow == null ? -1 : this._listOpeningRow)) return;
    this._listOpening = on;
    this._listOpeningRow = r;
    if (this.componentScreen) this.applyCursorHighlight();
  },

  // Persistent (non-fading) overlay line for T2 parameter collection (`v`
  // choice menu). Same styling family as flashListHint; hidden explicitly.
  showListOverlay: function(msg) {
    var el = this._listOverlayEl;
    if (!el) {
      el = document.createElement('div');
      el.style.cssText =
        'position:fixed;left:50%;' + aboveBottomInset(88) + 'transform:translateX(-50%);' +
        'background:rgba(20,40,70,.92);color:#fff;padding:8px 16px;' +
        'border-radius:6px;font-size:14px;z-index:2000;pointer-events:none;' +
        'max-width:80%;';
      document.body.appendChild(el);
      this._listOverlayEl = el;
    }
    el.textContent = msg;
    el.style.display = 'block';
  },

  hideListOverlay: function() {
    if (this._listOverlayEl) this._listOverlayEl.style.display = 'none';
    if (this._listInputWrap) {
      this._listInputWrap.remove();
      this._listInputWrap = null;
    }
  },

  // "返回原文" for the AID back stack (aid_navigation.js). Shown exactly while a
  // back run is available; hidden while one is in flight. This is only the
  // state (`aidBack` = { label, onClick } | null); the button itself is React
  // peripheral UI (components/AidBackButton) subscribed via onAidBackChange.
  showBackButton: function(label, onClick) {
    this._setAidBack({ label: label || '', onClick: onClick });
  },

  hideBackButton: function() {
    if (this.aidBack) this._setAidBack(null);
  },

  _setAidBack: function(next) {
    this.aidBack = next;
    if (this._aidBackListeners)
      this._aidBackListeners.forEach(function(fn) { fn(next); });
  },

  onAidBackChange: function(fn) {
    if (!this._aidBackListeners) this._aidBackListeners = new Set();
    var set = this._aidBackListeners;
    set.add(fn);
    return function() { set.delete(fn); };
  },

  // Modal-ish input overlay for T2 keyword/number collection (`/` search,
  // number jump). Owns its own keyboard: Enter → cb(trimmed value or null),
  // Esc → cb(null). Focus returns to the hidden terminal input afterwards.
  promptListInput: function(label, initial, cb) {
    var self = this;
    if (this._listInputWrap) this._listInputWrap.remove();
    var wrap = document.createElement('div');
    wrap.style.cssText =
      'position:fixed;left:50%;' + aboveBottomInset(88) + 'transform:translateX(-50%);' +
      'background:rgba(20,40,70,.95);color:#fff;padding:10px 16px;' +
      'border-radius:6px;font-size:14px;z-index:2001;display:flex;' +
      'align-items:center;gap:8px;';
    var lab = document.createElement('span');
    lab.textContent = label;
    var input = document.createElement('input');
    input.type = 'text';
    input.setAttribute('data-list-input', '1');
    input.value = initial || '';
    input.style.cssText =
      'background:#111;color:#fff;border:1px solid #557;border-radius:4px;' +
      'padding:2px 8px;font-size:14px;width:180px;outline:none;';
    wrap.appendChild(lab);
    wrap.appendChild(input);
    document.body.appendChild(wrap);
    this._listInputWrap = wrap;
    var finish = function(val) {
      if (self._listInputWrap !== wrap) return; // already closed
      window.removeEventListener('keydown', onWindowKey, true);
      wrap.remove();
      self._listInputWrap = null;
      if (self.bbscore && self.bbscore.setInputAreaFocus)
        self.bbscore.setInputAreaFocus();
      cb(val);
    };
    var handleKey = function(ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        var v = input.value.trim();
        finish(v.length ? v : null);
        return true;
      }
      if (ev.key === 'Escape') {
        ev.preventDefault();
        finish(null);
        return true;
      }
      return false;
    };
    input.addEventListener('keydown', function(ev) {
      ev.stopPropagation();
      handleKey(ev);
    });
    // Focus-independent net (window CAPTURE): the input grabs focus in a
    // setTimeout — a key arriving before that (fast typist / Playwright) lands
    // on #t where the global handlers deliberately ignore everything while the
    // overlay is open, so an early Escape/Enter would vanish and the overlay
    // wedge open. Catch them here regardless of focus; any other key just
    // pulls focus onto the input so the typed char lands in it (finish is
    // guarded, double-handling with the input's own listener is harmless).
    var onWindowKey = function(ev) {
      if (ev.target === input) return; // input's own listener handles it
      if (handleKey(ev)) {
        ev.stopPropagation();
        return;
      }
      if (
        document.activeElement !== input &&
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.metaKey
      )
        input.focus();
    };
    window.addEventListener('keydown', onWindowKey, true);
    setTimeout(function() {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }, 0);
  },

  // Cursor
  updateCursorPos: function() {
    // 鍵盤游標底色跟著真游標走，而游標可能在「內容沒變」的幀單獨移動
    // （term_buf.notify 的 posChanged 分支），那種幀不會進 redraw → 底色會落後一步。
    // 放在所有 early-return 之前：上色與游標 DOM 無關，就算閃爍游標被隱藏也照樣要更新。
    this.applyCursorHighlight();
    if (this._cursorHidden) return;

    // PTT 偶爾把 cur_x 送成 cols（原註解：sometimes the value of cur_x is 80）。
    // **藏起來**，不是「不更新」——後者會讓可見的游標停在過期座標上。
    var outOfRange =
      this.buf.cur_y >= this.buf.rows || this.buf.cur_x >= this.buf.cols;
    if (outOfRange !== this._cursorOutOfRange) {
      this._cursorOutOfRange = outOfRange;
      this._applyCursorVisibility();
    }
    if (outOfRange) return;

    var lines = this.buf.lines;
    var line = lines[this.buf.cur_y];
    var ch = line[this.buf.cur_x];
    var bg = ch.getBg();

    // 縮放時 lastRowDiv 的 transform 由 setTermFontSize 寫，但那個 origin hack 只有在
    // 真的縮放的幀才成立，故這裡跟著游標一起維持（沿用原行為，與游標座標無關）。
    if (this.scaleX == 1 && this.scaleY == 1) {
      this.lastRowDiv.style.webkitTransformOriginY = '';
    } else {
      var scaleCss = 'scale('+this.scaleX+','+this.scaleY+')';
      this.mainDisplay.style.webkitTransform = scaleCss;
      this.lastRowDiv.style.webkitTransform = scaleCss;
      this.lastRowDiv.style.webkitTransformOriginY = '-1100%';
    }

    // **座標系合一**：#cursor 是 `.main` 的子元素（見建構子），所以這裡用的就是
    // `.main` 的內容座標 —— 原點在內容左上角。
    //   捲動：#cursor 跟列一起被 `.main` 帶著走 ⇒ 不必扣 scrollTop，連「捲動時要重算」
    //         都不需要（純滾輪不產生 term_buf 更新，舊實作就是這樣漏掉的）。
    //   縮放：`.main` 的 transform: scale() 一併套到游標 ⇒ 不必自己乘 scaleX/scaleY，
    //         也不必複製那套置中原點公式（它與實際 layout 差 5*(1-scaleY) px）。
    //   置中／邊界：marginTop、align=center、+10 的捲軸讓位全部由 `.main` 自己吸收。
    // **垂直位置錨在該列真正被畫出來的節點**（_rowAnchor → offsetTop），不是
    // `cur_y * chh`：後者是「這一列應該在哪」，前者是「實際在哪」，只要有任何一列的
    // line box 被撐大兩者就脫鉤（見 js/cursor_anchor.js 開頭）。
    // 這裡**不可以**再引入任何補償項；要補償就表示又把它搬出 `.main` 了。
    // 守護：tests/e2e/offline/cursor_shape.offline.spec.js
    var anchor = this._rowAnchor(this.buf.cur_y);
    var geo = cursorOffsets({
      row: anchor,
      cur_x: this.buf.cur_x, cur_y: this.buf.cur_y,
      cols: this.buf.cols, rows: this.buf.rows,
      chw: this.chw, chh: this.chh
    });
    this.bbsCursor.style.left = geo.left + 'px';
    this.bbsCursor.style.top = geo.top + 'px';
    // if you want to set cursor color by now background, use this.
    this.bbsCursor.style.color = cursorColorForBg(bg, this.workModeActive);
    this.updateInputBufferPos(anchor);
    this._sampleCursorGeom();
  },

  // 這一幀 buf 第 row 列**真正被畫出來**的節點的 offset（相對 `.main` —— 它是
  // position:relative，也就是 #cursor 的 containing block ⇒ 兩者同一個座標系）。
  //
  // 兩道守門，**不等價**，缺一不可：
  //   _gridRender   ── `.main` 裝的是不是固定格線的一整螢幕。
  //   _srowIsBufRow ── 這一幀畫出去的 srow 是不是 buf 的列號。
  // 好讀累積長頁兩者皆否；**列表好讀視窗是格線幀（_gridRender=true）但 srow 是
  // 「整段序列」的 index**，只看 _gridRender 就會錨到 .listBodyView 深處、通常已
  // 捲出視野的一列 ⇒ rect.top 大負數 ⇒ #t 被寫到視窗外（2026-08「切中文輸入法
  // 打字，整個畫面卡住」）。那種幀游標本來就整個隱藏，但 #t 還是會讀，所以要擋在
  // 源頭。量不到就回 null，由 cursorOffsets 退回舊算術、由 _cellClientRect 退回
  // `.main` 左下角。守護：tests/unit/row_anchor.test.js。
  //
  // **每次呼叫都現量，不做跨呼叫快取**：layout 會變的時機不只重繪與改字級（延遲載入
  // 的圖片落地、pref 切換 CSS class、字型落地都會），任何以「幀序號」為鍵的快取都會
  // 有吃到過期 offsetTop 的路徑，而那正是本函式要消滅的東西。一次 querySelector +
  // 一次 offset 讀取，成本落在游標移動這個頻率上，可以接受。
  // 同一次 updateCursorPos 之內由呼叫端把結果傳給 updateInputBufferPos，不重複量。
  _rowAnchor: function(row) {
    if (!this._gridRender || !this._srowIsBufRow) return null;
    var cont = this.mainContainer;
    var el = cont
      ? cont.querySelector('[type="bbsrow"][srow="' + row + '"]')
      : null;
    return el ? { offsetTop: el.offsetTop, offsetLeft: el.offsetLeft, el: el } : null;
  },

  // debug 錄製器的幾何取樣。**只在手動錄製、而且游標真的移動了**才做——
  // cursorGeomSample 會 getBoundingClientRect ⇒ 強制 reflow；背景錄製常駐，不付這個。
  _sampleCursorGeom: function() {
    var rec = this.bbscore && this.bbscore.debugRecorder;
    if (!rec || !rec.wantsGeometry) return;
    var key = this.bbsCursor.style.left + ',' + this.bbsCursor.style.top;
    if (key === this._lastGeomKey) return;
    this._lastGeomKey = key;
    rec.log('cursor.geom', cursorGeomSample(this));
  },

  // 這一幀游標那一格的**螢幕座標**（viewport），給 `#t` 用。
  //
  // `#t` 刻意留在 `.main` **外面**（#BBSWindow 底下，見 index.html 的註解：它平時
  // 在視口外，一旦成為捲動容器的子孫，focus() 就會把長頁捲飛）。既然出不了 `.main`，
  // 就不要另外算一套格線公式 —— 舊的 convertMN2XYEx **完全不扣 .main.scrollTop**，
  // 縮放分支的垂直原點又漏算 10px（誤差 5*(1-scaleY) px），已刪除。
  //
  // 改成錨在該列真正被畫出來的節點的 getBoundingClientRect()：它天然含 scrollTop 與
  // transform: scale()。而 #BBSWindow 是 position:fixed、top/left:0、100%×100%、無
  // border/padding ⇒ **它的 padding box 原點就是 viewport 原點**，所以 viewport
  // 座標可以直接當 `#t`（position:absolute）的 left/top，不需要任何換算。
  //
  // **不要改用 #cursor 的 rect 當錨**：它會被 _applyCursorVisibility 設成 inline
  // display:none（列表好讀、PTT 自己畫了游標…）⇒ 這時量到全 0。
  //
  // 沒有可錨的列（好讀累積長頁：格線座標在那裡沒有意義；列表好讀視窗：srow 是序列
  // index，不是 buf 列號 —— 兩者 _rowAnchor 都回 null）時
  // **不要把框留在 -100000px**：那會讓 OS 的候選字清單跑到瀏覽器自選的角落。改停在
  // `.main` 可視區的左下角 —— 也就是原生輸入列將要出現的位置（任何送得出去的字都會
  // 先讓 easy_reading 進 functionMode 鏡像原生，屆時就改吃精確錨點）。這裡用的是
  // `.main` 自己的矩形，不是「原點公式 + 補償項」。
  _cellClientRect: function(anchor) {
    anchor = anchor || this._rowAnchor(this.buf.cur_y);
    if (!anchor || !anchor.el) {
      if (!this.mainDisplay) return null;
      var m = this.mainDisplay.getBoundingClientRect();
      var h = this.chh * this.scaleY;
      return { left: m.left, top: Math.max(m.top, m.bottom - h), height: h };
    }
    var r = anchor.el.getBoundingClientRect();
    return {
      left: r.left + this.buf.cur_x * this.chw * this.scaleX,
      top: r.top,
      height: r.height || this.chh * this.scaleY
    };
  },

  // anchor 由 updateCursorPos 傳進來（同一次更新只量一次）；獨立呼叫（composition
  // 開始、輸入中改寬度）時自己量。
  updateInputBufferPos: function(anchor) {
    if (this.input.getAttribute('bshow') != '1') return;
    var cell = this._cellClientRect(anchor);
    if (!cell) return;

    this.input.style.opacity = '1';
    this.input.style.border = 'double';
    this.input.style.fontSize = this.chh-4 + 'px';
    this.input.style.height = this.chh + 'px';

    // 邊界 clamp 沿用原行為：塞不下就翻到該格上方／往左靠。基準換成 viewport
    // （#BBSWindow 就是整個 viewport，見上）。
    //
    // 尺寸用 **offsetWidth/Height（外框）而不是 style.height**：#t 是
    // box-sizing:content-box + border:double ⇒ 外框比 style.height 多了邊框那幾 px。
    // 用內容高去翻到上方，框就會壓進該列裡（實測差 8px）。舊實作那個 +4 的補正
    // 就是在補這件事，補不準，已拿掉。
    var bbswinheight = this.innerBounds.height;
    var bbswinwidth = this.innerBounds.width;
    var ih = this.input.offsetHeight || parseFloat(this.input.style.height);
    var iw = this.input.offsetWidth || parseFloat(this.input.style.width) || 0;
    if (bbswinheight < cell.top + cell.height + ih)
      this.input.style.top = (cell.top - ih) + 'px';
    else
      this.input.style.top = (cell.top + cell.height) + 'px';

    if (bbswinwidth < cell.left + iw)
      this.input.style.left = (bbswinwidth - iw - 10) + 'px';
    else
      this.input.style.left = cell.left + 'px';
  },

  updateInputBufferWidth: function() {
    // change width according to input
    var wordCounts = textCellWidth(this.input.value);
    // chh / 2 - 2 because border of 1
    var oneWordWidth = (this.chh/2-2);
    var width = oneWordWidth*wordCounts;
    this.input.style.width  = width + 'px';
    var bounds = this.innerBounds;
    if (parseInt(this.input.style.left) + width + oneWordWidth*2 >= bounds.width) {
      this.input.style.left = bounds.width - width - oneWordWidth*2 + 'px';
    }
  },

  onCompositionStart: function(e) {
    // 第二道防線（第一道是 keydown 的 preventDefault）：macOS 的 dead key
    //（⌥E/⌥I/⌥N/⌥U）仍可能開一次組字。這裡**不設 isComposition、不亮 #t 浮層** ——
    // 否則 isComposition 會卡在 true，keyEventFilter 那條
    // `isComposition && !ctrlKey && !altKey` 之後會把一般打字全吞掉，只能重整頁面。
    if (altRemapRecently(this._altRemapAt)) {
      this.input.value = '';
      return;
    }
    //this.input.disabled="";
    this.input.setAttribute('bshow', '1');
    this.updateInputBufferPos();
    this.isComposition = true;
  },

  onCompositionEnd: function(e) {
    //this.input.disabled="";
    this.input.setAttribute('bshow', '0');
    this.input.style.border = 'none';
    this.input.style.width =  '1px';
    this.input.style.height = '1px';
    this.input.style.left =  '-100000px';
    this.input.style.top = '-100000px';
    this.input.style.opacity = '0';
    //this.input.style.top = '0px';
    //this.input.style.left = '-100000px';
    this.isComposition = false;
  },

  fontResize: function() {
    var cols = this.buf ? this.buf.cols : 80;
    var rows = this.buf ? this.buf.rows : 24;

    {
      var width = this.bbsWidth ? this.bbsWidth : this.innerBounds.width;
      var height = this.bbsHeight ? this.bbsHeight : this.innerBounds.height;
      if (width === 0 || height === 0) return; // errors for openning in a new window
      width -= 10; // for scroll bar

      var o_h, o_w, i = 4;
      var nowchh = this.chh;
      var nowchw = this.chw;
      do {
        ++i;
        nowchh = i*2;
        nowchw = i;
        o_h = (nowchh) * rows;
        o_w = nowchw * cols;
      } while (o_h <= height && o_w <= width);
      --i;
      nowchh = i*2;
      nowchw = i;
      this.fixedResize(nowchh);
    }
  },

  fixedResize: function(fontSizePx) {
    // 把列高對齊整數裝置像素，避免小數 devicePixelRatio（如 Windows 顯示縮放 125%
    // → DPR 1.25）下各列邊界被獨立四捨五入而漏出列間黑縫（ASCII 進版圖裂痕）。
    // floor 確保不超出原本 fontResize 算出的可容納高度而裁切末列；DPR=1 時不變。
    var dpr = window.devicePixelRatio || 1;
    let chh = Math.floor(fontSizePx * dpr) / dpr;
    let chw = chh / 2;

    this.setTermFontSize(chw, chh);

    var forceWidthElems = document.querySelectorAll('.wpadding');
    for (var i = 0; i < forceWidthElems.length; ++i) {
      var forceWidthElem = forceWidthElems[i];
      forceWidthElem.style.width = chh + 'px';
    }
    // UTF-8 線路的半形 Unicode 格（render/word_segment.js#appendHalfWidthWord）。
    var halfWidthElems = document.querySelectorAll('.hpadding');
    for (var i = 0; i < halfWidthElems.length; ++i) {
      halfWidthElems[i].style.width = (chh / 2) + 'px';
    }
  },

  // 「固定字體大小」模式的尺寸來源。數學在 term_size.js（欄數恆 80 的理由、
  // 列數上下界的出處都在那裡）。
  calcTermSizeFromFont: function(fontSizePx) {
    return calcTermSize({
      height: this.bbsHeight ? this.bbsHeight : this.innerBounds.height,
      fontSizePx: fontSizePx
    });
  },

  getRowLineElement: function(node) {
    for (let r = node; r && r != r.parentNode; r = r.parentNode) {
      if (r instanceof Element &&
        r.getAttribute('data-type') == 'bbsline') {
        return r;
      }
    }
    return null;
  },

  // Range 的端點 (node, pos) → { row, col }（col＝端點之前有幾格）。node 是元素時 pos 是
  // 子節點索引，不是字元位移。端點落在列外（三連擊選整列時 Chromium 把結尾放在下一列
  // 外層的元素上）⇒ 以端點後面第一列的開頭（col 0）、或前面最後一列的行尾代表。
  countCol: function(node, pos) {
    let rowNode = this.getRowLineElement(node);
    if (!rowNode) {
      return selectionPointOutsideRow(node, pos) || { row: 0, col: 0 };
    }

    // 元素端點：停在第 pos 個子節點之前；pos 在最後一個子節點之後 ⇒ 整個 node 都算。
    let stop = node;
    let stopAt = pos;
    if (node.nodeType !== 3) {
      if (pos < node.childNodes.length) {
        stop = node.childNodes[pos];
        stopAt = 0;
      } else {
        stopAt = Infinity;
      }
    }
    let col = 0;
    let doCount = function(cur) {
      if (cur == stop) {
        col += textCellWidth(stopAt === Infinity ? cur.textContent : cur.textContent.substring(0, stopAt));
        return false;
      }
      if (cur.nodeName == '#text') {
        col += textCellWidth(cur.textContent);
        return true;
      }
      for (let e of cur.childNodes) {
        if (!doCount(e)) {
          return false;
        }
      }
      return true;
    };
    doCount(rowNode);

    return {
      row: parseInt(rowNode.getAttribute('data-row')),
      col: col
    };
  },

  getSelectionColRow: function() {
    // 反向讀取期間 tail 的 data-row 是延遲結算的（render/screen.js#syncRowIndex）。
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    let r = window.getSelection().getRangeAt(0);
    return {
      start: this.countCol(r.startContainer, r.startOffset),
      end: this.countCol(r.endContainer, r.endOffset)
    };
  },

  // --- 背景通知（水球 / deep link 交接共用）---------------------------------
  //
  // 三件事必須一起做，所以只能有一份實作：
  //   1. document.title 交替閃爍 —— **沒有通知權限時唯一還有效的手段**。權限只在
  //      PrefModal（勾選通知 pref 時、關閉設定頁時）問，沒進過設定頁的使用者一律
  //      是 'default'，所以這一直是真正在運作的那個通道，不是備援。
  //   2. system Notification —— best effort，任何失敗都只是「沒有系統通知」。
  //      它的 onclick 是**唯一**能把瀏覽器切到本分頁的路：那裡有 user activation，
  //      window.focus() 才叫得動（背景分頁自己呼叫是無效的，見 docs/deep-link.md）。
  //   3. 使用者切回本分頁時全部復原（stopTitleFlash）。
  showBackgroundNotification: function(opts) {
    // 只留最後一則：兩個 interval 會互搶 document.title。先停也讓下面那行讀到的
    // 一定是**使用者原本看到的**標題。
    this.stopTitleFlash();
    // 閃爍的基準是當下的標題，不是 connectedUrl.site：全 app 從來沒有把
    // document.title 設成連線位址過（index.html 的 <title> 一路留著），舊的水球
    // 版本拿 site 當基準，於是第一次 tick 就把標題換成 `wsstelnet://…`，停下來
    // 之後也還原成那串而不是原本的標題。
    var base = document.title;
    this._flashBaseTitle = base;
    var flashText = opts.titleText;
    this.titleTimer = setTimer(true, function() {
      document.title = (document.title === base) ? flashText : base;
    }, 1500);
    this.notif = this._createNotification(opts);  // 可能是 null（沒權限／不支援）
    return !!this.notif;
  },

  // 絕不可 throw：Notification 在非 secure context 根本不存在（`new Notification`
  // 會 ReferenceError，而呼叫鏈的頂端是 App.onData —— 一路炸出去會把整條收包路徑
  // 打斷）。權限是 default/denied 時各家瀏覽器行為也不一致。全部收斂成「回 null」。
  _createNotification: function(opts) {
    try {
      if (typeof Notification === 'undefined') return null;
      if (Notification.permission !== 'granted') return null;
      var notif = new Notification(opts.title, {
        icon: icon128,
        body: opts.body,
        tag: opts.tag
      });
      notif.onclick = function() {
        window.focus();
        if (opts.onClick) opts.onClick();
        notif.close();
      };
      return notif;
    } catch (e) {
      return null;
    }
  },

  // 停閃爍 + 還原標題 + 關掉通知。**全部 null-safe**：舊版 App 的 focus handler
  // 無條件呼叫 `view.notif.close()`，一旦出現「有 titleTimer 但沒有 notif」
  // （＝沒有通知權限，而那正是常態）就 TypeError。
  stopTitleFlash: function() {
    if (this.titleTimer) {
      this.titleTimer.cancel();
      this.titleTimer = null;
    }
    // 只有真的閃過才動標題（沒閃過就沒有東西要還原，別把別人設的標題蓋掉）。
    if (this._flashBaseTitle != null) {
      document.title = this._flashBaseTitle;
      this._flashBaseTitle = null;
    }
    if (this.notif) {
      try {
        this.notif.close();
      } catch (e) {}
      this.notif = null;
    }
  },

  showWaterballNotification: function() {
    if (!this.enableNotifications) {
      return;
    }
    var app = this.bbscore;
    var title = app.waterball.userId + ' ' + i18n('notification_said');
    // APK：交給原生系統通知（WebView 沒有 Web Notification）；標題閃爍在 App 裡看不到，不做。
    if (isAndroidApp()) {
      androidNotify({ title: title, body: app.waterball.message, tag: app.waterball.userId });
      return;
    }
    this.showBackgroundNotification({
      title: title,
      titleText: title + ' ' + app.waterball.message,
      body: app.waterball.message,
      tag: app.waterball.userId
    });
  },

  // Deep link 交接：這個分頁替另一個分頁收下了一個外部連結，而使用者的眼睛在**別
  // 的**分頁上（外部連結一定開新分頁，這裡是背景）。三層都做：
  //   - 頁內橫幅：**不受 pref 控制**。成本為零，而且是使用者切回來之後唯一還看得到
  //     「剛剛發生了什麼」的痕跡。
  //   - 標題閃爍 + 系統通知：受 deepLinkHandoffNotify 控制，且**這個分頁必須不在
  //     前景**。眼睛就在這裡的話通知是純噪音；更要命的是標題閃爍會停不下來——
  //     stopTitleFlash 掛在 window 'focus' 與 'visibilitychange'（見 pttchrome.jsx），
  //     分頁本來就在前景的話那兩個事件都不會再來，得切走再切回來才會停。所以前景
  //     時是連閃爍一起略過，不是只擋系統通知。
  //
  // 時機刻意是「收到交接的當下」而不是「跳完」：這則通知要回答的是「你該去哪個
  // 分頁」，而且接手的分頁若還沒登入，跳轉會被 controller 收著等登入 —— 落地可能
  // 永遠不會發生，使用者卻得先知道有東西在等他。
  notifyDeepLinkHandoff: function(target) {
    var label = '#' + target.aid + ' (' + target.board + ')';
    if (this.flashListHint)
      this.flashListHint(i18n('hint_deepLinkHandoffReceived') + ' ' + label, 8000);
    if (!this.deepLinkHandoffNotify) return false;
    if (isDocumentForeground(document)) return false;
    var title = i18n('notification_deepLinkHandoffTitle');
    return this.showBackgroundNotification({
      title: title,
      titleText: title + ' ' + label,
      body: label,
      tag: 'pttchrome-deeplink-handoff'
    });
  },

  // Accumulate the easy-reading scroll page into buf.pageLines (pure JS, no DOM).
  // ---- 官方推文實況（文章裡按 v，more.c#live_run）----
  // 純決策在 live_mode.js（mergeLiveArticle／mergeLiveWindow），這裡只負責把畫面列快照接進
  // buf.pageLines。狀態 this._live：
  //   base      累積頁裡實況段從哪一列開始（前面是文章）
  //   texts     實況段每一列的文字（第 0 列是「實 況 開 始」橫幅），對齊下一幀用
  //   screen    上一幀畫面每一列的文字（不含狀態列）
  //   received  上一幀狀態列的 [+N]
  // 累積頁被別人換掉（離開文章、關好讀、重建）時長度對不上 ⇒ 視為沒接管，下一幀從橫幅重新接。
  // 回：'engaged'（這一幀剛接管）／'appended'（接了新列）／'idle'（沒有新東西）／
  //     'native'（認不出、不接管 ⇒ 呼叫端照原生鏡像）。
  _accumulateLive: function() {
    var buf = this.buf;
    // 反向讀取還沒接合就進實況：head/tail 之間還有洞，接上去會靜默缺字 ⇒ 不接管。
    if (this._reverse) return 'native';
    var rows = buf.rows - 1;
    var lines = buf.lines;
    var screenTexts = [];
    for (var r = 0; r < rows; ++r) screenTexts.push(rowToText(lines[r]));
    var status = parseLiveStatusRow(buf.getRowText(rows, 0, buf.cols));
    var received = status ? status.received : 0;
    var snap = function(from, to) {
      var out = [];
      for (var i = from; i < to; ++i) out.push(internRow(lines[i]));
      return out;
    };
    var live = this._live;
    if (live && buf.pageLines.length !== live.base + live.texts.length)
      live = this._live = null;
    if (!live) {
      var m = mergeLiveArticle({ accTexts: buf.pageLines.map(rowToText), screenTexts: screenTexts });
      if (!m) return 'native';
      var article = snap(m.articleFrom, m.articleTo);
      buf.pageLines = buf.pageLines.slice(0, m.keep).concat(article, snap(m.liveFrom, m.liveTo));
      this._live = {
        base: m.keep + article.length,
        texts: screenTexts.slice(m.liveFrom, m.liveTo),
        screen: screenTexts,
        received: received
      };
      // pmore 的行號追蹤到此為止（實況畫面沒有行號）；離開實況就回列表、整份重來。
      this._accEndRow = null;
      buf.easyReadingSeekBack = null;
      return 'engaged';
    }
    var self = this;
    var d = mergeLiveWindow({
      liveTexts: live.texts,
      prevTexts: live.screen,
      screenTexts: screenTexts,
      receivedDelta: received - live.received,
      isComment: function(t) { return !!(parseComment(t) || parseModernCommentHeader(t, self._articleAuthor)); }
    });
    live.received = received;
    live.screen = screenTexts;
    if (d.action === 'none') return 'idle';
    var added = snap(d.from, d.to);
    var addedTexts = screenTexts.slice(d.from, d.to);
    // PTT 沒送來的那幾則要講，不然看起來像沒有漏。
    if (d.lost > 0) {
      var note = internRow(noteRowLike(lines[0], i18n('live_lostComments').replace('%d', String(d.lost))));
      added.unshift(note);
      addedTexts.unshift(rowToText(note));
    }
    if (d.action === 'replace') {
      buf.pageLines = buf.pageLines.slice(0, live.base).concat(added);
      live.texts = addedTexts;
    } else {
      buf.pageLines = buf.pageLines.concat(added);
      live.texts = live.texts.concat(addedTexts);
    }
    return 'appended';
  },

  // 好讀累積頁是不是正在接實況推文（EasyReading 用它決定按鍵怎麼處理）。
  isLiveReading: function() {
    return !!this._live && this.buf.pageState === PAGE_STATE.READING &&
      this.buf.pageLines.length === this._live.base + this._live.texts.length;
  },

  // 好讀長頁是不是捲到底了（差不到一列）。
  _scrolledToBottom: function() {
    var el = this.mainDisplay;
    if (!el) return false;
    return el.scrollTop + el.clientHeight >= el.scrollHeight - Math.max(2, this.chh || 0);
  },

  // Called only for article pages (pageState 3) from redraw; the actual draw is done
  // by the caller via _renderScreenLines(buf.pageLines). Cross-page de-dup sizes the
  // overlap from PTT's status-line row numbers ("目前顯示: 第 S~E 行") when available,
  // with row-CONTENT comparison (findPageOverlap) as cross-check / fallback — see
  // comment_parse.resolvePageOverlap and docs/enhanced-addon.md.
  accumulatePageLines: function() {
    // 回到 pmore 的頁＝實況已經結束（實況只能離開回列表，這裡是保險）。
    this._live = null;
    // The bottom status-row overlay (#easyReadingLastRow) sits over the last grid row
    // (main.css: margin-top -(1em+10px), since `.main` is chh*rows+10 tall). Reserve one line of bottom padding so the article's last line can
    // scroll clear of it. Critical for a SHORT (single PTT-page) article whose RENDERED
    // height still exceeds the viewport — e.g. an inline image makes it scrollable — which
    // only ever takes the first-page branch below: without padding its last line stays
    // hidden behind the overlay (user sees the final line/最後一行 "disappear", though it
    // IS in pageLines). Both branches are article pages that show the overlay;
    // hideEasyReadingOverlays clears the padding again when we return to a list/menu.
    // 1em＋10px：footer 疊在格線最後一列，下面還有 `.main` 多出的 10px（main.css #easyReadingLastRow）。
    if (this.mainContainer) this.mainContainer.style.paddingBottom = 'calc(1em + 10px)';
    // parseStatusRow gates this to an article reading page AND supplies the absolute
    // row numbers (rowIndexStart/End) that drive de-duplication — see resolvePageOverlap.
    var lastRowText = this.buf.getRowText(this.buf.rows-1, 0, this.buf.cols);
    var result = parseStatusRow(lastRowText);
    var fits = statusRowFits(result, this.buf.rows);
    // COMPLETE-RESPONSE GATE (pmore invariant P6, docs/pttbbs-screen-protocol.md §13).
    // pfterm ends every server response with a cursor park at (rows-1, cols-1)
    // (fterm_rawcursor → fterm_rawmove_opt), and it patches the footer per CELL — so a
    // half-painted frame still shows the PREVIOUS page's "第 S~E 行". Accumulating off
    // such a frame writes a stale rowIndexEnd into _accEndRow, and every later overlap
    // is then measured from a wrong baseline (that drift is exactly what forced
    // resolvePageOverlap to grow its 0.5 match-ratio guard). Gate instead: only a frame
    // whose cursor is parked is a complete response. Incomplete frames fall through to
    // render-only below (pageLines untouched → the view simply keeps showing the last
    // accumulated state, no flicker). Same predicate the paging state machine uses
    // (easy_reading.nextEasyReadingRowState), so both agree on what "settled" means.
    var complete = fits && this.buf.cur_y === this.buf.rows - 1 &&
                   this.buf.cur_x === this.buf.cols - 1;
    var newRows = this.buf.lines.slice(0, -1); // drop the status row
    // Only the last `newRows.length` accumulated rows can overlap, so map just
    // the tail to text (keeps it O(screen), not O(article)).
    var accTail = null, newTexts = null, maxK = 0, kContent = 0, headerChanged = false;
    var shortPageGrowth = false;
    // A gap seek (':N\r') is in flight — see EasyReading._healAtLine. prevPageState may
    // have been poisoned by the goto prompt's frame, so it must not gate the overlap
    // precompute either: without accTail/kContent, resolvePageOverlap loses its content
    // cross-check exactly on the frame that needs it most.
    var healing = !!this.buf.easyReadingHealInFlight;
    if (complete && (this.buf.prevPageState == PAGE_STATE.READING || healing) && result && this.buf.pageLines.length) {
      accTail = this.buf.pageLines.slice(-newRows.length).map(rowToText);
      newTexts = newRows.map(rowToText);
      maxK = Math.min(accTail.length, newTexts.length);
      kContent = findPageOverlap(accTail, newTexts);
      // Article identity for the self-heal: accumulated first row (作者 header)
      // vs this screen's first row — both non-blank and DIFFERENT ⇒ another
      // article's first page (a half-painted repaint of the same first page has
      // an equal or blank head and must not restart accumulation).
      var accHead = rowToText(this.buf.pageLines[0]).replace(/\s+$/, '');
      var newHead = (newTexts[0] || '').replace(/\s+$/, '');
      headerChanged = accHead !== '' && newHead !== '' && accHead !== newHead;
      // 單頁短文在原地長高（實況推文，見 comment_parse.isShortPageGrowth）。accTail 只取了
      // 末尾 newRows.length 列 ⇒ 累積頁正好一個畫面時它就是整個累積頁。
      shortPageGrowth = this.buf.pageLines.length === newRows.length && isShortPageGrowth({
        accEndRow: this._accEndRow,
        statusStart: result.rowIndexStart,
        statusEnd: result.rowIndexEnd,
        accTexts: accTail,
        newTexts: newTexts
      });
    }
    // rebuild vs append vs skip lives in a pure function (unit-guarded): the sticky
    // buf.easyReadingPendingReset ([ ]/leaveCurrentPost) is only consumed on a
    // confirmed first article page, and a first page with zero content overlap
    // plus a changed header self-heals to rebuild — both defend the
    // same-title-jump pile-up race (prevPageState=0 eaten by a stale frame →
    // new article concatenated under the old one). See decideAccumulateBranch.
    // P1 check (classifyPageTransition): 'gap' == statusStart ran PAST accEndRow, which
    // a single PageDown can never produce ⇒ a whole screen was swallowed (typeahead
    // skip, P4) and its text is gone for good. Don't append a hole — flag it and let
    // EasyReading._healFromTop re-read the article from the top.
    var transition = classifyPageTransition({
      accEndRow: this._accEndRow,
      statusStart: result ? result.rowIndexStart : null,
      statusEnd: result ? result.rowIndexEnd : null
    });
    var branch = decideAccumulateBranch({
      complete: complete,
      prevPageState: this.buf.prevPageState,
      pendingReset: !!this.buf.easyReadingPendingReset,
      statusStart: result ? result.rowIndexStart : null,
      kContent: kContent,
      hasAcc: this.buf.pageLines.length > 0,
      headerChanged: headerChanged,
      transition: transition,
      healInFlight: healing,
      rowsUnknown: !!(result && result.rowsUnknown),
      shortPageGrowth: shortPageGrowth
    });
    // 反向讀取（End）期間，forward 的 gap／seekBack／append 判定都不適用（往上讀的
    // 每一頁在 forward 眼裡都是 'backward'）。只有 rebuild（換文章）與 P6 的 skip
    // 維持原本的優先序：換文章防線必須贏過一切。
    if (this._reverse) {
      if (branch === 'rebuild') {
        this.clearReverse('dropped');
      } else {
        if (branch !== 'skip' && result)
          this._accumulateReverse(result, newRows);
        this._mirrorStatusRowToFooter();
        return;
      }
    }
    if (branch === 'gap') {
      // Lost page. Leave pageLines untouched (a hole is worse than a stale tail) and
      // raise the flag EasyReading consumes on the next viewUpdate/settle.
      console.log('easy reading: lost page, acc ends at ' + this._accEndRow +
                  ' but screen starts at ' + result.rowIndexStart);
      this.buf.easyReadingGapDetected = true;
      this._mirrorStatusRowToFooter();
      return;
    }
    if (branch === 'seekBack') {
      // PTT's page pointer moved BACK into what we already have (goto / search from
      // functionMode). Accumulation stays untouched — pageLines, _accEndRow and
      // _lastAccumulatedSig all keep describing the accumulated tail, so the paging
      // machine's baseline cannot regress (the old 'append' route set _accEndRow to
      // this screen's end and PageDown then re-appended old text to the tail).
      // Locate the screen in the long page; found ⇒ hand it to EasyReading, which
      // scrolls there and re-aligns PTT's pointer to _accEndRow in one round trip
      // (_realignAfterSeek). Not found ⇒ do nothing: later PageDown frames stay
      // 'backward' (no-op) until they catch up with _accEndRow — slow but idempotent.
      var pageTexts = this.buf.pageLines.map(rowToText);
      var landingRow = locateScreenInPage({
        pageTexts: pageTexts,
        screenTexts: newTexts || newRows.map(rowToText),
        hintIndex: result.rowIndexStart - 1
      });
      // 已有一筆還沒 realign 的就不覆蓋（同一個落地畫面被強制重繪再進來一次）；
      // 上一筆已送出 realign 則視為新的一次跳轉。
      var pendingSeek = this.buf.easyReadingSeekBack;
      if (landingRow >= 0 && (!pendingSeek || pendingSeek.realigned))
        this.buf.easyReadingSeekBack = { row: landingRow, landingStart: result.rowIndexStart };
      this._mirrorStatusRowToFooter();
      return;
    }
    if (branch === 'append') {
      // Same article, paged down: append only the genuinely new tail. PTT re-shows
      // the previous screen's bottom at the top of the new one; resolvePageOverlap
      // measures that overlap so we skip re-adding it.
      // Primary overlap = status-line row numbers (exact regardless of paint state, so
      // a half-painted frame can't shrink k → no duplicate block). findPageOverlap's
      // content result is the cross-check / fallback + drift guard. this._accEndRow is
      // the article-line number of pageLines' last row (prev screen's rowIndexEnd).
      var beginIndex = resolvePageOverlap({
        accEndRow: this._accEndRow,
        statusStart: result.rowIndexStart,
        kContent: kContent,
        maxK: maxK,
        accTail: accTail || [],
        newTexts: newTexts || newRows.map(rowToText)
      });
      // Snapshot the new tail (internRow ＝ cloneRow 的共用化版本：同字同屬性的格子
      // 共用一個凍結物件，見 term_char_intern.js). pageLines is BOTH the render
      // source (<Screen lines={pageLines}>) and the selection source (getText reads
      // it, incl. ANSI colours). It keeps the FULL rows even for blacklisted ones,
      // so copy still has the original text — the blacklist drop happens only at
      // render time (Screen dropHidden). A forced redraw (pref/pusher toggle)
      // re-enters here with the same screen; kStatus then equals maxK so beginIndex ==
      // newRows.length and nothing is double-appended.
      this.buf.pageLines = this.buf.pageLines.concat(newRows.slice(beginIndex).map(internRow));
      // Advance the tracked article-line position to this screen's end.
      this._accEndRow = result.rowIndexEnd;
      this._lastAccumulatedSig = statusSignature(result);
      // The gap seek landed and its rows are spliced in — drop the gate.
      if (healing) this.buf.easyReadingHealInFlight = false;
      // PTT's pointer is back on the accumulated tail: any seekBack is settled.
      this.buf.easyReadingSeekBack = null;
    } else if (branch === 'regrow') {
      // 單頁短文長高（實況推文）：新畫面就是整篇，直接換掉；同一篇，每篇狀態都不清。
      this.buf.pageLines = newRows.map(internRow);
      this._accEndRow = result.rowIndexEnd;
      this._lastAccumulatedSig = statusSignature(result);
      this.buf.easyReadingSeekBack = null;
    } else if (branch === 'appendByContent') {
      // 狀態列沒有行號（pmore override_msg／oldstatusbar，見 parseStatusRow）：只能靠
      // 內容重疊去重。行號追蹤在這一頁斷開（_accEndRow = null），下一張有行號的頁由
      // classifyPageTransition 判 'restart' → append，resolvePageOverlap 走內容，
      // 再把 _accEndRow 接回它的 E。簽章仍要記，否則 settle 的補畫會一直重放這一幀。
      this.buf.pageLines = this.buf.pageLines.concat(newRows.slice(kContent).map(internRow));
      this._accEndRow = null;
      this._lastAccumulatedSig = statusSignature(result);
      this.buf.easyReadingSeekBack = null;
    } else if (branch === 'rebuild') {
      // First page of a (new) article: restart the accumulated page as this whole
      // screen and clear the per-article pusher selection.
      // Consume the sticky flag only on a CONFIRMED first article page; a stale
      // mid-article frame that lands here (prevPageState!=3) must not eat it, or
      // the race the flag defends against re-opens.
      // 沒有行號的頁只在 decideAccumulateBranch 的 pendingReset 規則下才會以
      // prevPageState 3 走到這裡（零重疊＝新文章），那就是確認過的換文章。
      if (result && (result.rowIndexStart === 1 ||
                     (result.rowsUnknown && this.buf.prevPageState == PAGE_STATE.READING)))
        this.buf.easyReadingPendingReset = false;
      // 同 redraw 的清空點：只設欄位，由隨後的 render 同步給 ScreenController。
      this._selectedPusher = null;
      // 長引言展開狀態也只活在那一篇。
      if (this._quoteExpanded && this._quoteExpanded.length) this._quoteExpanded = [];
      // 推文篩選只活在那一篇（換文、重進同一篇都清掉；這一幀的 render 已經不帶它）。
      if (this._commentFilter) {
        this._commentFilter = null;
        this._emitCommentFilter();
      }
      // New article (or re-entry into the same article): bump the instance id so
      // Screen resets the enlarge-images toggle back to default small images.
      ++this._articleInstanceId;
      this.buf.pageLines = newRows.map(internRow);
      // Seed overlap tracking from this first screen's status row (null if it's a
      // transient non-article frame — resolvePageOverlap then falls back to content).
      this._accEndRow = result ? result.rowIndexEnd : null;
      this._lastAccumulatedSig =
        statusSignature(result);
    }
    // branch === 'skip': transient half-painted frame while continuing — leave the
    // accumulated page untouched (footer mirror below still guards itself).
    // Footer overlay = a LIVE mirror of the REAL bottom status row (page X/Y, %,
    // (h)說明…, with the genuine colours) instead of a hardcoded string, so it always
    // matches what native shows. See _mirrorStatusRowToFooter.
    this._mirrorStatusRowToFooter();
  },

  // ---- 反向讀取（End）----
  // EasyReading 在送出 End 的同一刻呼叫：凍結 head（目前的 pageLines 與 _accEndRow），
  // 之後 accumulatePageLines 走 _accumulateReverse。見 docs/easy-reading.md「反向讀取」。
  beginReverse: function() {
    this._reverse = {
      junction: this.buf.pageLines.length,
      headEndLine: this._accEndRow,
      tailStartLine: null,
      tailEndLine: null,
      tailComplete: false
    };
    this._reverseResult = null;
  },

  // outcome：'stitched'（接合完成）｜'joined'（落地頁直接接上 head）｜'dropped'
  // （換文章／離開文章／放棄）。只有真的在反向中才記，避免 hideEasyReadingOverlays
  // 這類一般清除點蓋掉上一段的結果。
  clearReverse: function(outcome) {
    if (!this._reverse) return;
    this._reverse = null;
    this._reverseResult = outcome || 'dropped';
  },

  // 放棄反向讀取：丟掉 tail（pageLines 回到 head），行號基準回到 H_E。PTT 的頁指標
  // 由呼叫端（EasyReading）負責拉回 head 尾。
  abortReverse: function() {
    var rv = this._reverse;
    if (!rv) return;
    this.buf.pageLines = this.buf.pageLines.slice(0, rv.junction);
    this._accEndRow = rv.headEndLine;
    this._lastAccumulatedSig = null;
    this.clearReverse('dropped');
  },

  // 讀者視窗頂端那一列（以**列物件**記，不是 index：接合會讓 index 位移）＋它與
  // 視窗頂端的距離。量的是上一幀畫出來的節點（_renderedLines 是那一幀的 lines）。
  // 座標一律 offsetTop 系（.main 有 transform:scale，見 scroll_anchor.js）。
  _captureRowAnchor: function() {
    var disp = this.mainDisplay, mc = this.mainContainer, prev = this._renderedLines;
    if (!disp || !mc || !prev || typeof mc.querySelectorAll !== 'function') return null;
    var st = disp.scrollTop;
    // 反向期間 tail 的 srow 是延遲結算的（render/screen.js#syncRowIndex）。
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    // 長頁分塊：先以塊跳過視窗上方（逐列量會強迫每一個閉塊排版，見 screen_chunk.js）。
    var rows = rowsFromScrollTop(mc, disp, st);
    for (var i = 0; i < rows.length; ++i) {
      var top = offsetTopWithin(rows[i], disp);
      if (top + rows[i].offsetHeight > st) {
        var ref = prev[Number(rows[i].getAttribute('srow'))];
        return ref ? { ref: ref, offset: top - st } : null;
      }
    }
    return null;
  },

  _restoreRowAnchor: function(anchor) {
    var idx = this.buf.pageLines.indexOf(anchor.ref);
    if (idx < 0) return;
    var el = this.mainContainer.querySelector('[type="bbsrow"][srow="' + idx + '"]');
    if (!el) return;
    // 接合幀是全量重建：錨點列所在的塊可能還是閉塊（估計高度），先讓它照常渲染再量。
    renderChunksAround(el);
    this.mainDisplay.scrollTop = offsetTopWithin(el, this.mainDisplay) - anchor.offset;
  },

  // 給 renderer 的 enhance 覆寫：反向期間多帶接合點（tail 不編樓層、跨列掃描在 J
  // 斷開、接合點畫標記，見 screen_annotations.computeAnnotations）。其餘時候就是
  // 凍結常數 STABLE_ROWS，forward 路徑一字不變。
  _pageRenderOverrides: function() {
    var rv = this._reverse;
    if (!rv) return STABLE_ROWS;
    return { stableRows: true, reverseJunction: rv.junction };
  },

  // 反向分支本體（純決策在 comment_parse.decideReverseBranch）。result＝這一幀的
  // parseStatusRow，newRows＝畫面上 23 列內文。只在 complete 幀被呼叫。
  //
  // **tail 原有列的物件參考一律不動**：prepend 只從新頁的底部裁掉重疊，再 splice
  // 進 J。renderer 靠「前綴＋後綴參考不變」判定這一幀是純插入、沿用 tail 的標註與
  // 節點（screen_annotate_cache.spliceShape）；在這裡 clone 或裁 tail 的頭，每一頁
  // 都會退回全量重算（O(n²)）並把 tail 所有圖片佔位盒收掉重掛。
  _accumulateReverse: function(result, newRows) {
    var rv = this._reverse;
    var S = result.rowIndexStart, E = result.rowIndexEnd;
    // 完整的狀態列幀（游標停回右下角）：goto 的「跳至此行:」提示已經收掉 ⇒ 放下 heal 閘門
    // （反向的重新對準也走 _seekLine，見 EasyReading._maybeSendReverse）。
    this.buf.easyReadingHealInFlight = false;
    this.buf.easyReadingSeekBack = null;
    this._lastAccumulatedSig = S + '~' + E;
    var rb = decideReverseBranch({
      complete: true,
      statusStart: S,
      statusEnd: E,
      headEndLine: rv.headEndLine,
      tailStartLine: rv.tailStartLine,
      tailEndLine: rv.tailEndLine
    });
    if (rb === 'ignore' || rb === 'skip') return;
    var pl = this.buf.pageLines;
    var J = rv.junction;
    var W = this.buf.rows * 2;
    var newTexts = newRows.map(rowToText);
    var full = result.pagePercent != null && result.pagePercent >= 100;
    if (rb === 'joinForward') {
      // tail 還沒建立 ⇒ pageLines 就是 head，這就是一次普通的往後接。
      var kj = resolveJoinOverlap({
        upperEndLine: rv.headEndLine, lowerStartLine: S,
        upperTexts: pl.slice(-W).map(rowToText), lowerTexts: newTexts, window: W
      });
      this.buf.pageLines = pl.concat(newRows.slice(kj).map(internRow));
      this._accEndRow = E;
      this.clearReverse('joined');
      return;
    }
    if (rb === 'seed') {
      this.buf.pageLines = pl.concat(newRows.map(internRow));
      rv.tailStartLine = S;
      rv.tailEndLine = E;
      rv.tailComplete = full;
      this._accEndRow = E;
      return;
    }
    if (rb === 'extend') {
      var ke = resolveJoinOverlap({
        upperEndLine: rv.tailEndLine, lowerStartLine: S,
        upperTexts: pl.slice(Math.max(J, pl.length - W)).map(rowToText),
        lowerTexts: newTexts, window: W
      });
      this.buf.pageLines = pl.concat(newRows.slice(ke).map(internRow));
      rv.tailEndLine = E;
      rv.tailComplete = full;
      this._accEndRow = E;
      return;
    }
    // prepend / stitch：這一頁的尾巴與 tail 的頭重疊 ⇒ 從這一頁的底部裁掉。
    var kp = resolveJoinOverlap({
      upperEndLine: E, lowerStartLine: rv.tailStartLine,
      upperTexts: newTexts,
      lowerTexts: pl.slice(J, J + W).map(rowToText), window: W
    });
    var mid = newRows.slice(0, newRows.length - kp).map(internRow);
    if (rb === 'prepend') {
      this.buf.pageLines = pl.slice(0, J).concat(mid, pl.slice(J));
      rv.tailStartLine = S;
      return;
    }
    // stitch：mid ++ tail 的頭與 head 的尾巴重疊 ⇒ 從 mid ++ tail 的頭丟掉。
    var lower = mid.concat(pl.slice(J));
    var ks = resolveJoinOverlap({
      upperEndLine: rv.headEndLine, lowerStartLine: S,
      upperTexts: pl.slice(Math.max(0, J - W), J).map(rowToText),
      lowerTexts: lower.slice(0, W).map(rowToText), window: W
    });
    this.buf.pageLines = pl.slice(0, J).concat(lower.slice(ks));
    this._accEndRow = rv.tailEndLine;
    this.clearReverse('stitched');
  },

  // Render the real bottom status row (buf.lines[rows-1]) into the footer overlay
  // (#easyReadingLastRow). Guarded by parseStatusRow so a transient half-painted frame
  // (empty last row) never blanks the footer — we keep the previous content then.
  _mirrorStatusRowToFooter: function() {
    var statusText = this.buf.getRowText(this.buf.rows-1, 0, this.buf.cols);
    // 實況的狀態列一樣鏡像（(X)留言／(B)鈴聲／(q)離開 也解析成可點的功能鍵）。
    if (parseStatusRow(statusText) || isLiveStatusRow(statusText)) {
      var el = document.createElement('span');
      el.style = "background-color:black;";
      var statusChars = this.buf.lines[this.buf.rows-1];
      // P65：左半換成讀者自己的位置（右半功能鍵照舊）。換不了 ⇒ 原樣鏡像。
      var progressChars = this._readingFooterChars(statusText, statusChars);
      this._footerProgressOn = !!progressChars;
      if (progressChars) statusChars = progressChars;
      this._watchFooterScroll();
      // 功能鍵按鈕：這條路不經 computeAnnotations（見 term_ui.renderOverlayRow），
      // 故在這裡自己解析。gate 與 _renderScreenLines 那邊一致。
      var fnKeys = null;
      // isPromptPending 這一條與 _renderScreenLines 同一個事實，見那裡的說明
      // （輸入欄開著時 `[Y/n]` 會變成兩顆送不出去的按鈕）。
      if (
        this.mouseFunctionKeys &&
        this.buf.useMouseBrowsing &&
        this.onFunctionKey &&
        !this.buf.isPromptPending()
      ) {
        var parsed = parseFunctionKeys(statusChars);
        if (parsed) {
          var onFunctionKey = this.onFunctionKey;
          fnKeys = parsed.map(function(item) {
            return {
              startCol: item.startCol,
              endCol: item.endCol,
              label: item.label,
              onClick: function() { onFunctionKey(item.keyBytes, item.label); }
            };
          });
        }
      }
      renderOverlayRow(statusChars, this.chh, el, fnKeys);
      this.setSingleChild(this.lastRowDiv.childNodes[0], el);
    }
    // 手機換行版面不顯示這條 80 欄狀態列（被裁掉一半、按鍵已在底部導覽）。
    this.lastRowDiv.style.display = this.reflow ? 'none' : 'block';
  },

  // P65 好讀底列顯示「你讀到哪」：只在好讀（不是 functionMode）、pref 開著、狀態列是有行號的那一種時。
  _readingFooterChars: function(statusText, statusChars) {
    if (!readEffectivePrefs().easyReadingFooterProgress) return null;
    var er = this.bbscore && this.bbscore.easyReading;
    if (!er || !er._enabled || er._functionMode) return null;
    var span = footerLeftSpan(statusText, textCellWidth);
    if (!span) return null;
    var progress = this._readingProgress(er);
    return footerProgressCells(statusChars, span, footerProgressTexts(progress), footerPhase(progress));
  },

  // 視窗頂端／底端是累積頁的第幾列（1 起算）＋總列數＋百分比；量不到 null。
  _readingProgress: function(er) {
    var disp = this.mainDisplay;
    var total = this.buf.pageLines ? this.buf.pageLines.length : 0;
    if (!disp || !total || this.reflow) return null;
    var top = this._lineIndexAt(disp.scrollTop);
    var bottom = this._lineIndexAt(disp.scrollTop + disp.clientHeight - trailingPx(this) - 1);
    if (top == null) return null;
    if (bottom == null || bottom < top) bottom = total - 1;
    var complete = !!er.easyReadingReachedPageEnd && !this._reverse;
    return {
      first: Math.min(total, top + 1),
      last: Math.min(total, bottom + 1),
      total: total,
      complete: complete,
      percent: complete ? scrollPercent({
        scrollTop: disp.scrollTop, clientHeight: disp.clientHeight,
        scrollHeight: disp.scrollHeight, trailing: trailingPx(this)
      }) : null
    };
  },

  // 捲動容器裡 y（scrollTop 座標）落在累積頁哪一列（0 起算；反向讀取時換算成文章列號，同
  // currentLineIndex）。y 在最後一列之下 ⇒ 最後一列。量不到 null。
  _lineIndexAt: function(y) {
    var disp = this.mainDisplay, mc = this.mainContainer;
    if (!disp || !mc || typeof mc.querySelectorAll !== 'function') return null;
    if (this.componentScreen && this.componentScreen.syncRowIndex) this.componentScreen.syncRowIndex();
    var rows = rowsFromScrollTop(mc, disp, Math.max(0, y));
    var hit = null;
    for (var i = 0; i < rows.length; ++i) {
      var t = offsetTopWithin(rows[i], disp);
      if (t > y) break;
      hit = rows[i];
      if (t + rows[i].offsetHeight > y) break;
    }
    if (!hit) return null;
    var srow = Number(hit.getAttribute('srow')) || 0;
    var rv = this._reverse;
    if (rv && rv.tailStartLine != null && srow >= rv.junction)
      srow = rv.tailStartLine - 1 + (srow - rv.junction);
    return srow;
  },

  // 捲動或版面變動時重畫底列（rAF 合併）；只在上一次真的換成「讀到哪」時才做事。控制器跟 view 同壽。
  //
  // 版面變動也要算：底列是在 accumulatePageLines 結尾鏡像的，那時新列還沒渲染進 DOM、
  // 行內預覽的佔位盒還沒撐高（IntersectionObserver → mount → onLoad 是非同步的）。之後
  // 內容長高卻沒有捲動、PTT 也不再送畫面 ⇒ 底列停在量的那一刻（實例：DOM 還比視窗矮時量到
  // 「整篇放得下＝讀到 100%／白字藍底」，人其實在文章開頭）。兩個補算點：
  //   - 好讀長頁渲染完（redraw 呼叫 _scheduleFooterRefresh）；
  //   - 行內預覽尺寸變了（inline_preview_slot 的 onResize 發 bubbling 的 previewresize）。
  // **不要改成對 screenRoot／#mainContainer 掛 ResizeObserver**：它們是預覽 slot 的淺層祖先，
  // slot 的 observer 回呼一改高度，祖先這一幀就送不到 ⇒ 「ResizeObserver loop」錯誤，
  // 被 tests/e2e/helpers/resize_observer_guard.js 判成本專案的迴圈。
  _watchFooterScroll: function() {
    var disp = this.mainDisplay;
    if (this._footerScrollWatching || !disp || typeof disp.addEventListener !== 'function') return;
    this._footerScrollWatching = true;
    var self = this;
    var schedule = function() { self._scheduleFooterRefresh(); };
    disp.addEventListener('scroll', schedule, { passive: true });
    disp.addEventListener('previewresize', schedule);
  },

  _scheduleFooterRefresh: function() {
    if (!this._footerProgressOn || this._footerRaf || typeof requestAnimationFrame !== 'function') return;
    var self = this;
    this._footerRaf = requestAnimationFrame(function() {
      self._footerRaf = 0;
      if (self._footerProgressOn && self.lastRowDiv && self.lastRowDiv.style.display === 'block')
        self._mirrorStatusRowToFooter();
    });
  },

  // Toggle whole-row highlight for all comments by `userid` (click handler).
  // Clicking the selected pusher again clears it; clicking another switches.
  //
  // **絕對不要 redraw(true)**（2026-08 修）：高亮曾經是 annotation 的一個欄位，
  // 而 selectedPusher 進了 annotationsKey ⇒ 點一下推文列就讓整份好讀累積長頁全量
  // 重算（含每個 run 的 buildMergedCommentChars）＋每一列節點重建。兩個症狀：
  //   1. 每個 inlinePreviewSlot 被 disposeNode 收掉重建，新 slot 的 pinned=null
  //      ⇒ 佔位高度歸零 ⇒ 圖片／影片佔位盒塌陷成 0 高，等 IntersectionObserver
  //      → mount → onLoad → ResizeObserver 這串非同步流程才撐回來（使用者回報：
  //      合併推文的空白區閃爍、隱約看到別行推文）。
  //   2. 節點抽換發生在雙擊的第二個 mousedown **之前** ⇒ 瀏覽器的雙擊選詞落在已被
  //      換掉的節點／位移後的版面上（使用者回報：雙擊選字時好時壞）。
  // 高亮只是一個 class ⇒ 交給 renderer 逐列切換（同 setCursorHighlight 快路徑）。
  togglePusherHighlight: function(userid) {
    if (!userid) return;
    this._selectedPusher = this._selectedPusher === userid ? null : userid;
    this.componentScreen.setSelectedPusher(this._selectedPusher);
  },

  // Accumulate the currently painted board page into buf.listLines for list easy
  // reading. ASCENDING (matches native top→bottom: oldest at top, newest at the bottom,
  // ★pinned rows last). Accumulation is keyed in two maps on the view (reset via
  // resetListAccumulation on fresh board entry; kept across an article open/return so
  // restore is instant):
  //   _listNumMap    number → row — numbered articles, OVERWRITTEN per re-paint so a
  //                                 re-shown page's live changes (推文數 / `v` 已讀標記)
  //                                 replace the stale clone.
  //   _listPinnedMap title  → row — ★pinned/置底 rows. Keyed by the TITLE slice, not the
  //                                 whole row text: the push-count column changes live
  //                                 and a text key would duplicate the row (v3 bug).
  // flattenListBuffer rebuilds buf.listLines/buf.listLineNums (ascending + pinned tail).
  // pageArticleNums recovers the digit an old ● cursor covered; cloneRow (not JSON) keeps
  // TermChar methods. The caller (redraw) handles scroll-anchoring when older rows prepend.
  accumulateListLines: function() {
    var buf = this.buf;
    if (!this._listNumMap) this._listNumMap = new Map();
    if (!this._listPinnedMap) this._listPinnedMap = new Map();
    var rowTexts = [];
    for (var r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    var nums = pageArticleNums(rowTexts, buf.cur_y);
    var ls = this.bbscore && this.bbscore.listSession;
    var entries = [];
    // 只掃 entry 區 [LIST_HEADER_ROWS, rows-2]（與 accumulateBoardListLines、
    // list_session 各掃描點同範圍）。標題列會通過 isPinnedListRow：PttCurrent 的
    // 「【板主:wens】 … Current Ptt …」前 17 字有 4 個全形，realign 後作者欄 [17,29)
    // 切到「Current」的 C ＝合法 userid ⇒ 整列被收成置底文，排在序列最尾
    // （守護 list_accumulate.test.js）。
    for (var i = LIST_HEADER_ROWS; i <= buf.rows - 2; ++i) {
      if (nums[i] != null) {
        var row = cloneRow(buf.lines[i]);
        // Normalize the "%7d" number column from the resolved number on EVERY numbered
        // row, not just the cursor row: besides the cursor mark, a partial redraw can
        // blank the leading digit cell of any row (see relabelListCursorRow). The map
        // must always hold a row that renders like a clean native one.
        relabelListCursorRow(row, nums[i]);
        // Server-painted last-read styling = title-match highlight (pttbbs
        // readdoent: every row whose subject equals currtitle, in the row's own
        // mark color — see list_session's styling block). Store the CLEAN row
        // and teach the session the SUBJECT; render re-paints every matching
        // row (buildListWindowLines). Otherwise an off-frame styled row stays
        // colored in the map forever (殘紅).
        if (isLastReadStyledListRow(row)) {
          normalizeLastReadListRow(row);
          if (ls) ls.noteLastRead(subjectOfListRow(row));
        }
        entries.push({ num: nums[i], key: null, row: row });
      } else if (
        isPinnedListRow(rowTexts[i]) &&
        (i !== buf.cur_y || rowTexts[i].indexOf('★') >= 0) &&
        // A mid-response frame can paint the server's cursor mark on a row that is
        // NOT buf.cur_y (jump response: mark drawn, cursor not parked yet) — no
        // neighbour recovery runs, so nums[i] is null and the author column is
        // valid, which matches the pinned signature. Loose-parse tells them
        // apart: digits behind the cursor mark = a covered NUMBERED row. It does NOT
        // strip ★ (see parseListArticleNumLoose), so a genuine pinned row — whose
        // ★ is followed by a bare-integer push-count like "★    4 …" — still reads
        // null and is collected. Without this guard the cursor row is stored (mark
        // included) in the pinned map forever (the「●52880 殘留在置底尾巴」bug).
        parseListArticleNumLoose(rowTexts[i]) == null
      ) {
        // ★pinned/置底 row. A cursor row with an UNRECOVERABLE number (no numbered
        // neighbour — only possible under the old full-width ●, which swallowed the
        // top digit) also matches the pinned signature (no number + valid author) but
        // carries no ★ — keep excluding those (v3 trap #4: stray cursor row misfiled
        // as pinned). A genuine pinned row under the cursor still shows its ★ (the
        // mark only covers leading padding cells), so it IS collected — otherwise a
        // cursor parked on a pinned row keeps that announcement out of the buffer
        // forever (v4-stabilize bug 2b: 置底文少一篇). Restore the cursor cells to spaces.
        var prow = cloneRow(buf.lines[i]);
        if (i === buf.cur_y) blankListCursorMark(prow);
        entries.push({
          num: null,
          key: pinnedRowKey(rowTexts[i]),
          row: prow
        });
      }
    }
    // 合併前量「緩衝往哪端長」：evict 不砍剛長出來的那一端（evictListBuffer 註解）。
    var grewDir = listGrowthDir(this._listNumMap, entries);
    var prevRange = grewDir ? listNumRange(this._listNumMap) : null;
    mergeListPage(this._listNumMap, this._listPinnedMap, entries);
    // Contiguity guard: the window must never span pages we skipped over (far
    // jumps: End / Home / open-pinned). Keep only the pivot's segment; the
    // dropped side's edge flag is cleared so demand can re-fetch it.
    //
    // **順序是契約：prune 先、evict 後**（勿再換回來）。遠跳落地時緩衝裡有兩段：
    // 舊的那段已經不相干、落點那段才是使用者要的。舊順序（evict 在前）下，evict 的
    // 樞紐是**跳之前**的視口頂，而它砍的是「離樞紐最遠的那一端」⇒ 緩衝吃滿
    // MAX_LIST_ROWS 時正好把剛落地的那一頁砍掉，而且是在遠跳專用的 prunePivot
    // 覆寫輪到之前（使用者回報的「Home/End 有時失效」，守護 tests/unit/list_accumulate.test.js）。
    // prune 先把舊段整段丟掉，evict 才量到對的列數（遠跳時通常直接變 no-op）。
    // 換序安全：無洞時 prune 是 early-return，evict 只剔兩端（不可能製造洞）
    // ⇒ 非遠跳路徑逆位元不變。
    var pr = pruneListToSegment(this._listNumMap, ls ? ls.prunePivot() : null);
    if (ls && pr.prunedUp) ls.noteEvicted(-1);
    if (ls && pr.prunedDown) ls.noteEvicted(1);
    // Row cap: evict the end farthest from the **viewport** so redraw cost stays
    // bounded (a few hundred rows ≈ the native feel). 樞紐是視口不是選取——
    // 游標可以被捲出視野很遠，用它當樞紐會把使用者眼前那一段丟掉（見
    // evictListBuffer 的註解）。
    // The session must clear the matching edge flag — demand re-fetches later.
    // 上限只算可見列（隱藏的刪除文／黑名單列不渲染），另有總列數硬上限
    //（evictListBuffer 註解）。
    var self = this;
    var followOnly = this.listFollowOnly();
    var ev = evictListBuffer(
      this._listNumMap,
      ls ? ls.evictPivot() : null,
      MAX_LIST_ROWS,
      grewDir,
      {
        isHidden: function(row) {
          return isHiddenListRow(row, self.blacklist, self.titleBlacklist, followOnly);
        },
        hardCap: MAX_LIST_TOTAL_ROWS
      }
    );
    if (ls && ev.evictedUp) ls.noteEvicted(-1);
    if (ls && ev.evictedDown) ls.noteEvicted(1);
    // 剛長出來的那一端被硬上限整段砍回去 ⇒ 這次補頁沒有任何進展；再補也一樣
    //（隱藏列連續超過硬上限），由 session 停止往這個方向補，否則就是無限 PgUp。
    if (ls && grewDir && (grewDir < 0 ? ev.evictedUp : ev.evictedDown)) {
      var after = listNumRange(this._listNumMap);
      var stalled = grewDir < 0 ? !(after.lo < prevRange.lo) : !(after.hi > prevRange.hi);
      if (stalled && ls.noteGrowthStalled) ls.noteGrowthStalled(grewDir);
    }
    var flat = flattenListBuffer(this._listNumMap, this._listPinnedMap);
    buf.listLines = flat.lines;
    buf.listLineNums = flat.nums;
    // Cache the surrounding chrome for the window render off clean-list-shaped
    // live frames only (a jump response blanks the bottom row — protocol §4 ✚ —
    // and must not poison the footer cache).
    if (
      isArticleListTitleRow(rowTexts[0]) &&
      (rowTexts[2] || '').indexOf('編號') >= 0
    ) {
      this._listHeaderRows = [
        cloneRow(buf.lines[0]),
        cloneRow(buf.lines[1]),
        cloneRow(buf.lines[2])
      ];
    }
    if (isArticleListFooter(rowTexts[buf.rows - 1])) {
      this._listFooterRow = cloneRow(buf.lines[buf.rows - 1]);
    }
  },

  // Assemble the fixed 24-row native-parity list page: cached header (3 rows) +
  // the session's window slice (20 body rows; blank filler past the end, same
  // as a native short page) + cached footer. The cursor row is a clone with the
  // native half-width '>' painted over cell 0 (labelListCursor — the inverse of
  // relabelListCursorRow; matches pttbbs STR_CURSOR since b9a5029f, ASCII so no
  // Big5 conversion is involved). Returns null until the header/footer
  // caches and the buffer exist (caller falls back to the native mirror).
  // Also snapshots the result for the frozen render.
  //
  // **這裡回傳的列物件是 render 層節點重用的身分依據**（enhance.rowIdentityStable
  // → render/screen.js#_buildNodes 的 prevLines[row] === lines[row]）：map／cache
  // 裡的列一旦存進去就**不得就地改寫**。目前所有加工都寫在 cloneRow 出來的新物件
  // 上（relabelListCursorRow / normalizeLastReadListRow / blankListCursorMark），
  // mergeListPage 則是整列覆蓋（map.set）。破壞這條的症狀是「列表視窗畫出上一幀的
  // 內容」（推文數／已讀標記停在舊值）。
  // 另外重用是 **index-keyed**：視窗捲動讓同一個列物件換到別的渲染列號時，
  // prevLines[row] 對不上 ⇒ 自動重畫，data-row 不會錯位。
  buildListWindowLines: function() {
    var ls = this.bbscore && this.bbscore.listSession;
    if (!ls || !this._listHeaderRows || !this._listFooterRow) return null;
    var view = ls.getListView();
    if (!view) return null;
    var listLines = this.buf.listLines || [];
    var out = [
      this._listHeaderRows[0],
      this._listHeaderRows[1],
      this._listHeaderRows[2]
    ];
    // Last-read decoration: the map stores CLEAN rows (normalizeLastReadListRow
    // at accumulate); the highlight is re-painted here on a clone of EVERY row
    // whose subject matches the session's _lastReadTitle (pttbbs readdoent's
    // strcmp(currtitle, subject_ex(title)) — same-thread rows all light up),
    // each in its own mark color. Subjects are memoized per stored row object
    // (rows are replaced wholesale on re-accumulate, so the cache never goes
    // stale).
    var lastReadTitle = ls._lastReadTitle;
    this._listCursorRow = -1;
    // body ＝**整段序列**（上限 MAX_LIST_ROWS≈300 列），捲動交給瀏覽器。
    var seq = view.seq;
    for (var i = 0; i < seq.length; ++i) {
      var abs = seq[i];
      var srcRow = listLines[abs];
      if (!srcRow) {
        out.push(this._blankListRow());
        continue;
      }
      var isLastRead = false;
      if (lastReadTitle != null) {
        if (srcRow._subject === undefined) srcRow._subject = subjectOfListRow(srcRow);
        isLastRead = srcRow._subject === lastReadTitle;
      }
      if (abs === view.cursorAbs) {
        var cur = cloneRow(srcRow);
        labelListCursor(cur);
        if (isLastRead) paintLastReadListRow(cur);
        // 虛擬游標的**渲染列號**（header 固定 3 列）→ 游標底色的上色目標。
        // frozen 不重算，沿用這份快照的值，與 _listWindowLines 同生命週期。
        // 全序列渲染後這個值可以 ≥ 23，也可能指向一列**目前捲在視野外**的節點
        // ——那正是網頁式游標語意要的（底色跟著它捲出去）。
        this._listCursorRow = LIST_HEADER_ROWS + i;
        out.push(cur);
      } else if (isLastRead) {
        // 上色後的 clone 依附在來源列物件上快取：map 是整列替換（mergeListPage
        // 的 numMap.set），所以 row 物件一換 memo 自動失效。沒有它，同主題的每
        // 一列都會在每一幀重建節點（300 列 × 30ms 一幀）。
        if (!srcRow._lastReadPainted) {
          var lr = cloneRow(srcRow);
          paintLastReadListRow(lr);
          srcRow._lastReadPainted = lr;
        }
        out.push(srcRow._lastReadPainted);
      } else {
        out.push(srcRow);
      }
    }
    // 短板／剛 seed：補 blank 列到一屏的筆數，維持 24 列的畫面外觀（補列不產生
    // 額外的可捲距離——內容高恰好等於視口高）。卡片高 ≠ chh，所以筆數走
    // listFillRows（與 session 的 _maxScrollTop 同源），不是 bodyRows。
    var fillRows = listFillRows({ rows: this.buf.rows, headerRows: LIST_HEADER_ROWS, cards: this._listCardsThisFrame() });
    while (out.length - LIST_HEADER_ROWS < fillRows) out.push(this._blankListRow());
    out.push(this._listFooterRow);
    this._listWindowLines = out;
    return out;
  },

  // One shared blank TermChar row (default attrs) for short-page filler.
  _blankListRow: function() {
    if (!this._listBlankRow) this._listBlankRow = blankRowLike(this._listHeaderRows[0]);
    return this._listBlankRow;
  },

  // Clear the list-accumulation maps (fresh board entry / board switch rebuild).
  resetListAccumulation: function() {
    this._listNumMap = null;
    this._listPinnedMap = null;
    this._listHeaderRows = null;
    this._listFooterRow = null;
    this._listWindowLines = null;
    this._listBlankRow = null;
  },

  // ---- 看板列表（BoardListSession）的累積與視窗 -------------------------------
  // 與上面那組（文章列表）平行、**緩衝完全獨立**：兩者的 cleanup 會互相清空對方
  // 的 map，共用一份就會在「進板 → ← 回看板列表」時互踩（handoff §6.4）。
  // 渲染輸出（_listWindowLines / _listCursorRow）則刻意共用 —— 那是「這一幀畫了
  // 什麼」的事實，clientToPos／applyCursorHighlight／複製選取都靠它，一次只有一個
  // 擁有者在畫，共用才不會有兩套座標。

  // 把當前畫面上的看板列表頁累積進 buf.brdListLines（升冪＝原生的上到下）。
  // 看板編號是 1-based 絕對位置且分頁對齊（board.c:1710-1716）⇒ 跨頁零重疊，
  // 不需要文章列表那套 findPageOverlap／置底 map／last-read 還原。
  accumulateBoardListLines: function() {
    var buf = this.buf;
    if (!this._brdNumMap) this._brdNumMap = new Map();
    var rowTexts = [];
    for (var r = 0; r < buf.rows; ++r) rowTexts.push(buf.getRowText(r, 0, buf.cols));
    var nums = boardListRowNums(rowTexts, buf.rows);
    var bs = listOwnerOf(this.bbscore);
    // 合併前量「緩衝往哪端長」（與文章列表同一條規則，見 evictListBuffer 註解）。
    var pageEntries = [];
    for (var j = BRD_HEADER_ROWS; j <= buf.rows - 2; ++j)
      if (nums[j] != null) pageEntries.push({ num: nums[j] });
    var grewDir = listGrowthDir(this._brdNumMap, pageEntries);
    for (var i = BRD_HEADER_ROWS; i <= buf.rows - 2; ++i) {
      if (nums[i] == null) continue;
      var row = cloneRow(buf.lines[i]);
      // 把 `%7d` 序號欄由解析出的編號重寫一次：server 的游標 `>` 蓋著 cell 0，
      // 存進 map 的列必須長得跟乾淨的原生列一模一樣（游標由 render 端自己畫）。
      relabelListCursorRow(row, nums[i]);
      // 整列覆蓋：重繪過的頁帶著最新的未讀 `ˇ` / 標記 `D`，要取代舊快照。
      this._brdNumMap.set(nums[i], row);
    }
    // 列數上限 + 連續段守門，與文章列表同一組純函式（key 換成看板編號）。
    // 樞紐是**視口**不是選取（游標可以被捲出視野很遠，見 evictListBuffer 的註解）。
    // 順序與文章列表一致：**prune 先、evict 後**（理由見 accumulateListLines）。
    var pr = pruneListToSegment(this._brdNumMap, bs ? bs.prunePivot() : null);
    if (bs && pr.prunedUp) bs.noteEvicted(-1);
    if (bs && pr.prunedDown) bs.noteEvicted(1);
    var ev = evictListBuffer(this._brdNumMap, bs ? bs.evictPivot() : null, MAX_LIST_ROWS, grewDir);
    if (bs && ev.evictedUp) bs.noteEvicted(-1);
    if (bs && ev.evictedDown) bs.noteEvicted(1);
    var flat = flattenListBuffer(this._brdNumMap, EMPTY_PINNED_MAP);
    buf.brdListLines = flat.lines;
    buf.brdListLineNums = flat.nums;
    // 只在「長得像乾淨看板列表」的活幀更新 header/footer 快取：跳號回應會先把
    // 底列清成 prompt，污染快取就會讓視窗畫出半條 footer。
    // 精華區（variant 'essence'）：標題、欄位、底列一次認完。
    var essence = classifyEssenceListScreen({ rowTexts: rowTexts, rows: buf.rows }) !== null;
    if (
      essence ||
      (rowHasTitle(rowTexts[0] || '', BOARD_LIST) && (rowTexts[2] || '').indexOf('編號') >= 0)
    ) {
      this._brdHeaderRows = [
        cloneRow(buf.lines[0]),
        cloneRow(buf.lines[1]),
        cloneRow(buf.lines[2])
      ];
    }
    if (essence || isBoardListFooter(rowTexts[buf.rows - 1]))
      this._brdFooterRow = cloneRow(buf.lines[buf.rows - 1]);
  },

  // 組出這一幀的畫面：快取的 header 3 列 ＋ **整段序列**（捲動交給瀏覽器的
  // `.listBodyView` 視口）＋ 快取的 footer。游標那一列是 clone 後畫上半形 `>`
  // （labelListCursor，與 pttbbs STR_CURSOR 同形）。header/footer 快取或緩衝還沒
  // 建立時回 null，呼叫端會退回原生鏡像。
  buildBoardListWindowLines: function() {
    var bs = listOwnerOf(this.bbscore);
    if (!bs || !this._brdHeaderRows || !this._brdFooterRow) return null;
    var view = bs.getListView();
    if (!view) return null;
    var lines = this.buf.brdListLines || [];
    var out = [
      this._brdHeaderRows[0],
      this._brdHeaderRows[1],
      this._brdHeaderRows[2]
    ];
    this._listCursorRow = -1;
    for (var i = 0; i < view.seq.length; ++i) {
      var src = lines[view.seq[i]];
      if (!src) {
        out.push(this._blankBoardListRow());
        continue;
      }
      if (i === view.cursorPos) {
        var cur = cloneRow(src);
        labelListCursor(cur);
        this._listCursorRow = BRD_HEADER_ROWS + i;
        out.push(cur);
      } else out.push(src);
    }
    // 短清單：補 blank 列到一屏的筆數（listFillRows，同上），維持 24 列外觀（補列不產生額外可捲距離）。
    var fillRows = listFillRows({ rows: this.buf.rows, headerRows: BRD_HEADER_ROWS, cards: this._listCardsThisFrame() });
    while (out.length - BRD_HEADER_ROWS < fillRows) out.push(this._blankBoardListRow());
    out.push(this._brdFooterRow);
    this._listWindowLines = out;
    return out;
  },

  // 這一幀列表視窗會不會畫成卡片。兩個 build*ListWindowLines 跑在 _renderScreenLines
  // 的 _syncMobileSurface 對帳**之前**，this.listCards 還是上一幀的值（從選單進列表那一幀
  // 是 false ⇒ 照格線補白）。列表 buffer 分支的 surface 恆為 'list'（_frameSurface），
  // 所以這一幀的卡片旗標就是「是不是手機」——與對帳後的 listCards 同值。
  _listCardsThisFrame: function() {
    return !!(this.bbscore && this.bbscore.mobile);
  },

  _blankBoardListRow: function() {
    if (!this._brdBlankRow) this._brdBlankRow = blankRowLike(this._brdHeaderRows[0]);
    return this._brdBlankRow;
  },

  // 進入／離開看板列表、或整份重建時清掉累積（BoardListSession._resetBuffer）。
  resetBoardListAccumulation: function() {
    this._brdNumMap = null;
    this._brdHeaderRows = null;
    this._brdFooterRow = null;
    this._brdBlankRow = null;
    this._listWindowLines = null;
  },

  // Like hideEasyReadingOverlays but does NOT clear buf.pageLines. Used by the
  // functionMode native-LIVE render: we only want the overlay rows out of the way
  // while mirroring the native screen; the accumulated long page must survive so
  // _evalFunctionModeExit('resume') can restore it without re-paging the article.
  //
  // KeepPage 保的是 **buf.pageLines**，不是 accumulatePageLines 留下的底部 padding
  // —— 那一列 padding 是替 footer overlay 讓位用的，原生鏡像畫面根本沒有 overlay。
  // 留著它，`.main`（height = chh*rows + 10、overflow-y:auto）的內容就變成
  // chh*rows + chh ⇒ **還有 chh-10 px 可捲**，而 App.mouse_scroll 在 pageState 3
  // 時直接放行給瀏覽器（推文提示畫面的 pageState 仍是 3）⇒ 滾輪真的把輸入列捲上去。
  // （2026-08-21 起 #cursor 住在 `.main` 裡、會跟著捲，所以這條不再是游標正確性的
  // 依賴；仍要清 —— 原生鏡像畫面本來就不該有可捲距離。）
  // 回好讀時 accumulatePageLines 每次都會把 padding 設回 '1em'，而且排在
  // _evalFunctionModeExit('resume') 還原 _savedScrollTop 之前，捲動位置照舊還原。
  // 守護：tests/e2e/offline/cursor_shape.offline.spec.js
  hideEasyReadingOverlaysKeepPage: function() {
    this.lastRowDiv.style.display = '';
    if (this.mainContainer) this.mainContainer.style.paddingBottom = '';
  },

  // Restore the easy-reading overlay rows (footer + reply preview) to their hidden
  // CSS default and clear the accumulated page. Called when easy reading is on but
  // the current screen is a list/menu (pageState != 3); the screen itself is drawn
  // by the caller via _renderScreenLines(buf.lines) — the same single-screen path
  // the native mode uses.
  hideEasyReadingOverlays: function() {
    this.lastRowDiv.style.display = '';
    // 清掉好讀累積翻頁時加在 #mainContainer 的 1em 底部 padding（accumulatePageLines），
    // 否則 .main 仍可捲動，殘留 scrollTop 會把列表列捲上約一格。（游標本身已錨在列節點
    // 上、跟著捲，不再受影響；清 padding 是為了畫面本身不該有可捲距離。）
    // 與原生退出路徑 (switchToEasyReadingMode(false), pttchrome.js:355) 保持一致。
    if (this.mainContainer) this.mainContainer.style.paddingBottom = '';
    this.mainDisplay.scrollTop = 0;
    this.buf.pageLines = [];
    this._live = null;
    // Left the article: drop overlap tracking so a stale row number can't bias the next
    // article's first page-down (see accumulatePageLines / resolvePageOverlap).
    this._accEndRow = null;
    this._lastAccumulatedSig = null;
    // 反向讀取的 head/tail 事實跟著累積頁一起丟（同 clearReverse('dropped')；這裡
    // 內聯是因為本函式也被當成獨立函式呼叫，見 easy_reading_overlay_reset.test.js）。
    if (this._reverse) {
      this._reverse = null;
      this._reverseResult = 'dropped';
    }
    this.buf.easyReadingGapDetected = false;
    this.buf.easyReadingHealInFlight = false;
    this.buf.easyReadingSeekBack = null;
    // Back on a list/menu: the pending article reset (leaveCurrentPost) is moot —
    // prevPageState!=3 already forces rebuild on the next article.
    this.buf.easyReadingPendingReset = false;
  },

  setSingleChild: function(par, child) {
    while (par.childNodes.length > 0)
      par.removeChild(par.lastChild);
    par.appendChild(child);
  }

};
