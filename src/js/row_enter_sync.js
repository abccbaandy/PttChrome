// 點列之前，游標還停在底列（水球、廣播的 outmsg 之後）⇒ 先把游標叫回來再送 ↑↓⏎（docs/mouse.md「底列是水球時」）。
//
// 為什麼不能一次送完：蓋住的底列可能正是一個輸入提示（搜尋標題），或輸入提示在上面、游標被 outmsg 帶走
// （選擇看板）——列表還留在畫面上、列首的游標記號也還在，畫面上看不出 PTT 其實在等輸入，↑↓⏎ 會打進輸入欄。
//
// 做法：送兩個 F12（KEY_ABSORB），一個 byte 都不帶別的意思。
//   - 還在等水球的那個鍵：第一個被吃掉；沒在等：兩個都沒作用。
//   - 剩下的 F12 讓正在等鍵的那一層把游標放回自己的位置：列表／選單放回項目上（psb.c#psb_main 迴圈
//     開頭），輸入欄放回欄位裡（vtuikit.c#vgetstring_sz 迴圈開頭重畫；F12 不是可印字元，只響鈴）。
//     只送一個不夠：等水球時它被吃掉，外層沒收到鍵、游標不動。
// 等畫面靜下來，看到游標真的在項目上才送；看到輸入提示、或等不到 ⇒ 停手，不送。
import { beginInFlight, endInFlight } from './article_search';
import { promptPendingNow, serializedOpHint, PROMPT_PENDING_HINT } from './serialized_op_gate';
import { HINT_ERROR } from './status_hint';
import { cursorOnMark, KEY_ABSORB } from './waterball_row';

const OWNER = 'rowEnterSync';
export const ROW_ENTER_SYNC_HINT = '正在關閉底列的訊息，請稍候…';
export const ROW_ENTER_RETRY_HINT = '沒有開啟：游標還沒回到列表上，請再點一次';
const WAIT_MS = 1500;

// enter()：游標已經回到列表上，照平常送。
export function syncCursorThenEnter(core, targetRow, enter) {
  const buf = core && core.buf;
  const queue = core && core.commandQueue;
  if (!buf || !queue) return;
  const hint = function(msg) {
    if (core.view && core.view.flashListHint) core.view.flashListHint(msg, 4000, HINT_ERROR);
  };
  if (promptPendingNow(core)) return hint(PROMPT_PENDING_HINT);
  if (!queue.idle || serializedOpHint(core)) return hint(ROW_ENTER_RETRY_HINT);
  const rowText = () => buf.getRowText(targetRow, 0, buf.cols);
  const target = rowText();
  const release = () => endInFlight(core, OWNER);
  beginInFlight(core, OWNER, ROW_ENTER_SYNC_HINT);
  queue.enqueue({
    keys: KEY_ABSORB + KEY_ABSORB,
    kind: 'row-enter-sync',
    // 不補 \f、也不用探針：回應只有一個游標移動，整頁重畫反而可能停在畫到一半的那一列上。
    fullRepaint: false,
    probe: false,
    timeoutMs: WAIT_MS,
    hardTimeoutMs: WAIT_MS * 2,
    expect: function() {
      if (promptPendingNow(core)) return { stop: PROMPT_PENDING_HINT };
      if (!cursorOnMark(buf)) return false;
      return rowText() === target ? { ok: true } : { stop: ROW_ENTER_RETRY_HINT };
    },
    onDone: function(result) {
      release();
      if (result.ok) enter();
      else hint(result.stop);
    },
    onFlushed: release,
    onFail: function() {
      release();
      hint(ROW_ENTER_RETRY_HINT);
    }
  });
}
