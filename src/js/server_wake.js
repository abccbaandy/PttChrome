// 防閒置之後把 PTT 叫醒（App._sendLineProbe）。
//
// PTT 收到整包都是 telnet 指令（防閒置的 TIMING-MARK）之後，mbbsd/igetch.c#dogetch 的 read_vin() 卡在等下一個真的
// 按鍵，主動推來的東西（水球、實況的新留言）全部停住 ⇒ 放著沒看的人要回來按一個鍵才收得到，通知也就不會跳。
// 沒有別的 telnet 指令可以換：只要過濾完一個 byte 都不剩就會卡（docs/pttbbs-screen-protocol.md §1.3）。
// 所以緊跟著送一個在那個畫面沒有作用的鍵；認不出來的畫面一律不送，等使用者自己按。

import { PAGE_STATE } from './screen_model';
import { promptPendingNow, serializedOpHint } from './serialized_op_gate';
import { onKnownList } from './resize_repaint';
import { parseStatusRow } from './string_util';
import { isFooterWaterball, KEY_ABSORB } from './waterball_row';

// 底列是水球時 PTT 可能正在等一個鍵來收掉它，F12 會替使用者按掉。^L 不算一個鍵（io.c#system_key_hook
// 重畫完就吃掉），水球照樣留著，下一則也進得來。
export const KEY_REDRAW = '\x0c';

// pmore 在等按鍵：底列是文章狀態列、游標停在最後一格。沒綁的鍵它不理（PMORE_IGNORE_UNKNOWN_NAVKEYS）。
function inArticle(buf) {
  return (
    buf.pageState === PAGE_STATE.READING &&
    buf.cur_y === buf.rows - 1 &&
    buf.cur_x === buf.cols - 1 &&
    !!parseStatusRow(buf.getRowText(buf.rows - 1, 0, buf.cols))
  );
}

// 現在要送哪個鍵；'' ＝ 這個畫面不送；null ＝ 還有沒回應的鍵或正在跑的序列，畫面不可信，晚點再問。
export function wakeKey(core) {
  const { buf, conn, commandQueue } = core;
  if (conn.unansweredSince != null || (commandQueue && !commandQueue.idle) || serializedOpHint(core)) return null;
  if (promptPendingNow(core)) return '';
  if (isFooterWaterball(buf)) return KEY_REDRAW;
  return onKnownList(buf) || inArticle(buf) ? KEY_ABSORB : '';
}
