// @ts-check
// 認不出的畫面（pref enableUnknownScreens，預設開）：PTT 改版後留言換了樣子、我們認不出來時，
// 在這台裝置記下那一頁，設定 → 關於 的偵錯區可以存成檔案。設計見 docs/unknown-screens.md —— 改這支之前先讀它。
//
// 三條規則：
//   1. **一個 byte 都不送、不上傳**，畫面也不改：只讀 PTT 剛畫完的那一頁。
//   2. **只看看板文章**（檔頭有看板名稱）：信件、水球、輸入帳密的畫面一律不記。
//   3. 寧可漏掉也不要亂記：同一頁有 UNKNOWN_MIN_ROWS 列以上「結尾像留言」卻沒被認成留言才算。
import { parseComment, parseModernCommentHeader } from './comment_parse';
import { textCellWidth } from './string_util';
import { screenKeyframe } from './debug_recorder';
import { debugRecordFileName } from './debug_record_control';
import { b64decode, b64encode, serializeRecording } from './debug_recorder_logic';
import { readEffectivePrefs } from './pref_storage';
import { readJson, removeData, writeJson } from './user_data';
import { screenOf } from './screen_model';

// @ts-ignore vite 建置時換成字串
const BUILD = process.env.GIT_COMMIT || '';

export const UNKNOWN_MIN_ROWS = 3;
export const UNKNOWN_SCREENS_LIMIT = 10;
// 同一種樣子（signatureOf）只留最新的幾筆：改版那天每一篇都認不出來，不能把別種擠掉。
export const UNKNOWN_PER_SIGNATURE = 3;

// 留言的結尾：日期＋時間、時間、樓號（[12]／#12／改過的 [~12]、#~12／12樓／12F／B12），貼在畫面右邊。
const DATE = '\\d{1,4}[/-]\\d{1,2}(?:[/-]\\d{1,4})?';
const TIME = '\\d{1,2}:\\d{2}(?::\\d{2})?';
const FLOOR = '(?:\\[~?\\d+\\]|#~?\\d+|\\d+ ?(?:樓|F)|B\\d+)';
const TAIL_RE = new RegExp(`\\s((?:${DATE} +)?${TIME}(?: +${FLOOR})?|${FLOOR})$`);
const TAIL_MIN_COL = 70;
// 引言（回文裡引用的留言）、系統行（※ 編輯: … 時間）、信件用的 ◆ 行。
const NOT_COMMENT_RE = /^\s*(?:[:>]|※|◆)/;
const META_RE = /^※ (?:發信站|文章網址): /;

/**
 * 這一列「結尾像留言」嗎？像 ⇒ 結尾那一段文字，不像 ⇒ null。
 * @param {string} text
 */
export function commentTail(text) {
  const t = String(text || '').trimEnd();
  if (NOT_COMMENT_RE.test(t)) return null;
  const m = TAIL_RE.exec(t);
  return m && textCellWidth(t) >= TAIL_MIN_COL ? m[1] : null;
}

// 經典醒目的原PO 留言整列都是內容，只要結尾對就認 ⇒ 別人的留言換了字首（帳號後面不再是冒號）也會被當成原PO 的。
// 開頭像帳號、後面接符號或空兩格的，不算認得。
const ID_LIKE_RE = /^[^0-9A-Za-z]{0,3}[A-Za-z][0-9A-Za-z]{1,11}(?: {2}| ?[^0-9A-Za-z ])/;

/** @param {string} text @param {string | null} [opAuthor] */
function recognized(text, opAuthor) {
  if (parseComment(text) || parseModernCommentHeader(text, null)) return true;
  return !!(opAuthor && parseModernCommentHeader(text, opAuthor)) && !ID_LIKE_RE.test(text);
}

/**
 * 一頁裡長得像留言、但認不出來的列（列號，遞增）。頁裡看得到「※ 發信站／文章網址」⇒ 只看它下面的。
 * @param {ReadonlyArray<string>} texts
 * @param {string | null} [opAuthor] 原PO（經典醒目的原PO 留言沒有帳號，要知道是誰才認得出）
 */
export function unknownCommentRows(texts, opAuthor) {
  let from = 0;
  for (let r = 0; r < texts.length; ++r) if (META_RE.test(texts[r] || '')) from = r + 1;
  const rows = [];
  let known = false;
  for (let r = from; r < texts.length; ++r) {
    const text = texts[r];
    if (recognized(text, opAuthor)) known = true;
    else if (commentTail(text)) rows.push(r);
  }
  // 不知道原PO 是誰（從文章中間接手）而別人的留言都認得 ⇒ 剩下的多半是原PO 自己的留言。
  if (known && !opAuthor) return [];
  return rows.length >= UNKNOWN_MIN_ROWS ? rows : [];
}

/**
 * 「同一種樣子」：結尾的形狀（數字一律當 9、連續的縮成一個）。
 * @param {string} tail
 */
export const signatureOf = (tail) => String(tail).replace(/\d+/g, '9');

/** @typedef {{ at: number, sig: string, board: string, title: string, rows: number, build: string, cols: number, lines: number, screen: string }} UnknownScreen */

/** @param {any} e @returns {e is UnknownScreen} */
const valid = (e) =>
  !!e && typeof e.at === 'number' && typeof e.sig === 'string' && typeof e.rows === 'number' &&
  typeof e.board === 'string' && typeof e.screen === 'string' && e.screen !== '';

/**
 * 放進一筆：新的在前；同一種樣子最多 UNKNOWN_PER_SIGNATURE 筆、全部最多 UNKNOWN_SCREENS_LIMIT 筆。
 * @param {ReadonlyArray<UnknownScreen>} list
 * @param {UnknownScreen} entry
 */
export function addUnknownScreen(list, entry) {
  let same = 0;
  return [entry, ...list].filter((e) => e.sig !== entry.sig || ++same <= UNKNOWN_PER_SIGNATURE).slice(0, UNKNOWN_SCREENS_LIMIT);
}

/** 存檔的檔名（那一頁出現的時間，這台裝置的時區）。 @param {{ at: number }} e */
export function unknownScreenFileName(e) {
  return debugRecordFileName(new Date(e.at)).replace('ptt-debug-', 'ptt-unknown-');
}

export class UnknownScreens {
  /** @param {any} core @param {{ now?: () => number, storage?: Storage | null }} [deps] 測試注入 */
  constructor(core, deps) {
    this._core = core;
    this._now = (deps && deps.now) || Date.now;
    this._storage = deps && deps.storage;
    /** 這一篇記過了（_articleInstanceId）。 @type {unknown} */
    this._doneInst = null;
    if (core && core.buf && core.buf.addEventListener)
      core.buf.addEventListener('screenSettled', () => this._onSettled(), {
        feature: 'enableUnknownScreens',
        disable: () => {}
      });
  }

  _onSettled() {
    const { buf, view } = this._core;
    if (!view || !view._articleBoard || view._articleInstanceId === this._doneInst) return;
    if (!screenOf(buf).inArticle || !readEffectivePrefs().enableUnknownScreens) return;
    const texts = [];
    for (let r = 0; r < buf.rows - 1; ++r) texts.push(buf.getRowText(r, 0, buf.cols, buf.lines));
    const rows = unknownCommentRows(texts, view._articleAuthor);
    if (!rows.length) return;
    this._doneInst = view._articleInstanceId;
    writeJson('unknownScreens', addUnknownScreen(this.list(), {
      at: this._now(),
      sig: signatureOf(commentTail(texts[rows[0]]) || ''),
      board: view._articleBoard,
      title: view._articleTitle || '',
      rows: rows.length,
      build: BUILD,
      cols: buf.cols,
      lines: buf.rows,
      screen: b64encode(screenKeyframe(buf))
    }), this._storage);
  }

  /** 新的在前。 @returns {UnknownScreen[]} */
  list() {
    const v = readJson('unknownScreens', this._storage);
    return Array.isArray(v) ? v.filter(valid) : [];
  }

  clear() {
    removeData('unknownScreens', this._storage);
  }

  /**
   * 一筆 → 錄製檔的 JSON（跟 Debug 錄製同一種格式，重放工具直接開得起來；自己的帳號一樣遮掉）。
   * @param {UnknownScreen} e
   */
  serialize(e) {
    const app = this._core;
    const prefs = readEffectivePrefs();
    return serializeRecording({
      events: [{ t: 0, dir: 'recv', key: true, data: b64decode(e.screen) }],
      cols: e.cols,
      rows: e.lines,
      meta: { unknownScreen: { at: new Date(e.at).toISOString(), board: e.board, rows: e.rows, sig: e.sig }, build: e.build },
      redact: { ids: [prefs.autoLoginUser, app.view && app.view._selfId, ...(app.autoLogin?.redactions?.().ids || [])].filter(Boolean) }
    });
  }
}
