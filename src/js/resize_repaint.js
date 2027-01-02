// 改列數（手機轉向、桌機固定字級時改視窗高度）之後，請 PTT 把列表、選單重畫一次。
//
// PTT 收到新大小只把舊畫面照抄進去（term.c#term_resize 的 redrawwin＋refresh）；psb.c#psb_main 要等**下一個鍵**
// 回到迴圈開頭，才發現列數變了、整頁照新大小重畫（psb_sync_cache 比對 cached_rows）。使用者看到的是：變高時按鍵列停在
// 畫面中間、下面全空；變矮時按鍵列不見。最後一列認不出來 ⇒ pageState 變 0，列表好讀、手機卡片掉回原生畫面。
//
// 官方實況（文章裡按 v）也一樣：不送的話狀態列不見，而且新留言全部停住（live_mode.liveNudgeKey）。
//
// 送的是 F12（KEY_ABSORB）：指令表沒有綁它，只讓迴圈再跑一次。只給認得出來的列表、選單與實況；說明選單沒綁的鍵一律離開、
// 提問會被它回答掉、水球會被它關掉 ⇒ 都不送，等使用者自己按下一個鍵。文章由 EasyReading.planTermResize 處理。

import { footerCaption, isCommentListScreen, isEditorFooter } from './screen_captions';
import { liveNudgeKey } from './live_mode';
import { promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { isFooterWaterball, KEY_ABSORB } from './waterball_row';

// 也給 server_wake.js 用。
export function onKnownList(buf) {
  const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
  if (isEditorFooter(last)) return false;
  return (
    footerCaption(last) != null ||
    isCommentListScreen(buf.getRowText(1, 0, buf.cols), last) ||
    liveNudgeKey(last) !== '' ||
    buf.isMenuScreen() ||
    buf.isMailListScreen() ||
    buf.isEssenceListScreen()
  );
}

// 列表好讀在背景抓前後頁時指令佇列是忙的：等它跑完再請 PTT 重畫，最多等這麼久。
const BUSY_RETRY_MS = 200;
const BUSY_WAIT_MS = 8000;
// vmsg 的「[按任意鍵繼續]」、pressanykey 的「請按任意鍵繼續」「請按 空白鍵 繼續」。
const ANY_KEY_RE = /按任意鍵|按 空白鍵 繼續/;

export class ResizeRepaint {
  constructor(core) {
    this._core = core;
    // 上一次請它重畫時的 { conn, at: conn.lastSendAt }。
    this._asked = null;
    this._timer = null;
  }

  _blocked() {
    return !!(promptPendingNow(this._core) || serializedOpHint(this._core) || isFooterWaterball(this._core.buf));
  }

  _busy() {
    const q = this._core.commandQueue;
    return !!q && !q.idle;
  }

  // 要在 buf.resize **之前**問：改完最後一列就認不出來了。回傳要不要請 PTT 重畫。
  // 連續改大小（轉過去馬上轉回來）時上一次的重畫還沒到、畫面認不出來 ⇒ 那之後沒有送過別的鍵，PTT 就還停在同一個
  // 列表，照樣要；上一次還在等佇列也一樣。
  wanted() {
    const core = this._core;
    if (this._blocked()) return false;
    if (onKnownList(core.buf) || this._timer) return true;
    const a = this._asked;
    return !!(a && a.conn === core.conn && a.at === core.conn.lastSendAt);
  }

  // 送完新大小之後。
  ask() {
    clearTimeout(this._timer);
    this._timer = null;
    if (this._busy()) {
      this._askLater();
      return;
    }
    const core = this._core;
    if (core.sendMachineBytes(KEY_ABSORB)) this._asked = { conn: core.conn, at: core.conn.lastSendAt };
  }

  // 等的時候使用者可能已經離開、或 PTT 收到別的鍵自己重畫了 ⇒ 標題列還是那一列、底列仍認不出來才請。
  _askLater() {
    const core = this._core;
    const conn = core.conn;
    const title = core.buf.getRowText(0, 0, core.buf.cols);
    const until = Date.now() + BUSY_WAIT_MS;
    const retry = () => {
      this._timer = null;
      if (core.conn !== conn) return;
      if (this._busy()) {
        if (Date.now() < until) this._timer = setTimeout(retry, BUSY_RETRY_MS);
        return;
      }
      const buf = core.buf;
      if (this._blocked() || onKnownList(buf) || buf.getRowText(0, 0, buf.cols) !== title) return;
      if (ANY_KEY_RE.test(buf.getRowText(buf.rows - 1, 0, buf.cols))) return;
      this.ask();
    };
    this._timer = setTimeout(retry, BUSY_RETRY_MS);
  }
}
