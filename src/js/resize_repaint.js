// 改列數（手機轉向、桌機固定字級時改視窗高度）之後，請 PTT 把列表、選單重畫一次。
//
// PTT 收到新大小只把舊畫面照抄進去（term.c#term_resize 的 redrawwin＋refresh）；psb.c#psb_main 要等**下一個鍵**
// 回到迴圈開頭，才發現列數變了、整頁照新大小重畫（psb_sync_cache 比對 cached_rows）。使用者看到的是：變高時按鍵列停在
// 畫面中間、下面全空；變矮時按鍵列不見。最後一列認不出來 ⇒ pageState 變 0，列表好讀、手機卡片掉回原生畫面。
//
// 送的是 F12（KEY_ABSORB）：指令表沒有綁它，只讓迴圈再跑一次。只給認得出來的列表與選單；說明選單沒綁的鍵一律離開、
// 提問會被它回答掉、水球會被它關掉 ⇒ 都不送，等使用者自己按下一個鍵。文章由 EasyReading.planTermResize 處理。

import { footerCaption, isCommentListScreen, isEditorFooter } from './screen_captions';
import { promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { isFooterWaterball, KEY_ABSORB } from './waterball_row';

function onKnownList(buf) {
  const last = buf.getRowText(buf.rows - 1, 0, buf.cols);
  if (isEditorFooter(last)) return false;
  return (
    footerCaption(last) != null ||
    isCommentListScreen(buf.getRowText(1, 0, buf.cols), last) ||
    buf.isMenuScreen() ||
    buf.isMailListScreen() ||
    buf.isEssenceListScreen()
  );
}

export class ResizeRepaint {
  constructor(core) {
    this._core = core;
    // 上一次請它重畫時的 { conn, at: conn.lastSendAt }。
    this._asked = null;
  }

  // 要在 buf.resize **之前**問：改完最後一列就認不出來了。回傳要不要請 PTT 重畫。
  // 連續改大小（轉過去馬上轉回來）時上一次的重畫還沒到、畫面認不出來 ⇒ 那之後沒有送過別的鍵，PTT 就還停在同一個
  // 列表，照樣要。
  wanted() {
    const core = this._core;
    const buf = core.buf;
    if (promptPendingNow(core) || serializedOpHint(core) || isFooterWaterball(buf)) return false;
    if (core.commandQueue && !core.commandQueue.idle) return false;
    if (onKnownList(buf)) return true;
    const a = this._asked;
    return !!(a && a.conn === core.conn && a.at === core.conn.lastSendAt && buf.isLineEmpty(buf.rows - 1));
  }

  // 送完新大小之後。
  ask() {
    const core = this._core;
    if (core.sendMachineBytes(KEY_ABSORB)) this._asked = { conn: core.conn, at: core.conn.lastSendAt };
  }
}
