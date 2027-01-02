// @ts-check
// 「畫面還沒跟上使用者按的鍵」——要看畫面決定攔不攔的單鍵（搜尋鍵 / ? a Z s、推文鍵 X %）先問這裡。
//
// 按鍵送出去到 PTT 回應畫好之前，畫面還是上一個：我的最愛按 `a`、馬上打 Gossiping，看板列表還在、游標還在
// 那一列，`s` 就被當成「找看板」。游標在不在輸入欄（term_buf.isCursorOnInputField）只認得已經畫出來的提問。
// 答案是「還沒跟上」⇒ 不攔，鍵照原樣送：PTT 自己會照順序收。
//
// 只看送上線的 byte、收到的包、畫面靜止了沒，不猜哪個鍵會開提問。例外只有純移動鍵（列表上按住 ↓ 再按 /
// 照樣開視窗）與不會換畫面的回覆（^L、游標位置、單獨的 Esc）。

// oxlint-disable-next-line no-control-regex -- 刻意比對控制字元
const HARMLESS = /^(?:\f|\x1b(?:[[O][ABHF]|\[[1456]~|\[\d+;\d+R|$))+$/;

// PTT 不理的鍵一個 byte 都不回 ⇒ 等這麼久就當作沒有回應，不然那之後的搜尋鍵永遠不開視窗。
export const NO_ANSWER_MS = 2000;

/**
 * @typedef {object} AppLike
 * @property {TypedAhead} [typedAhead]
 * @property {any} [buf]
 * @property {any} [view]
 * @property {any} [commandQueue]
 * @property {() => any} [activeListSession]
 */

export class TypedAhead {
  constructor() {
    this._sentAt = 0; // 0 ＝沒有在等
    this._heard = false;
  }

  /** @param {string} bytes */
  noteSent(bytes) {
    if (HARMLESS.test(bytes)) return;
    this._sentAt = Date.now();
    this._heard = false;
  }

  noteRecv() {
    this._heard = true;
  }

  /**
   * 收到回應、畫面也靜止了才算跟上：連著按兩鍵時，先到的可能是上一鍵的回應。
   * @param {any} buf
   */
  waiting(buf) {
    if (!this._sentAt) return false;
    const drawing = typeof buf?.hasUnsettledOutput === 'function' && buf.hasUnsettledOutput();
    if ((this._heard && !drawing) || Date.now() - this._sentAt >= NO_ANSWER_MS) this._sentAt = 0;
    return this._sentAt !== 0;
  }
}

/**
 * 好讀（文章、兩種列表）接管時，線路上跑的是我們自己的翻頁、補頁，使用者按的鍵都先切到原生才送
 * ⇒ 接管中不算；例外是列表在等游標對好、正把使用者接著按的鍵收起來一起送（list_type_ahead.js）。
 * @param {AppLike | null | undefined} core
 * @returns {boolean}
 */
export function screenBehindKeys(core) {
  const buf = core?.buf;
  if (!core || !buf) return false;
  const list = typeof core.activeListSession === 'function' ? core.activeListSession() : null;
  if (list) return list._renderMode === 'frozen' && !!list._typeAhead?.collecting;
  if (core.view?.useEasyReadingMode && buf.startedEasyReading && !buf.easyReadingFunctionMode) return false;
  // 從列表切到原生時，使用者按的鍵走佇列：還在排隊或等回應。
  if (core.commandQueue?.idle === false) return true;
  return !!core.typedAhead?.waiting(buf);
}
