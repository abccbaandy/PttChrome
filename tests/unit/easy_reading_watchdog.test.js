// 好讀自動翻頁交易的 watchdog（EasyReading._armWatchdog，PAGE_DOWN_GRACE_MS+20 後補送一次）。
//
// 症狀：回應已經到了、只是還沒處理，watchdog 就補送第二個 PageDown。TermBuf 收到 server 的位元組
// 先排 30ms（BSU 期間則壓到 ESU）的 notify 才重畫；好讀要等那次 notify 才知道交易被回應。主執行緒
// 一忙（長累積頁重畫、手機慢機、CI 滿載），到期的計時器依到期順序一口氣跑：回應的後半段 onData
// 排了新的 30ms notify，但更早到期的 watchdog 先跑 ⇒ 交易看起來還沒回應 ⇒ 補送 PageDown。
// server 那邊這是「回應途中又收到一個鍵」（P4，docs/pttbbs-screen-protocol.md §13）；離線重放則是
// 下一頁的位元組插進上一頁中間，那一頁永遠累積不到、自動翻頁停住。
// 判準：watchdog 到期時 TermBuf 還有沒處理的 server 寫入（排著 notify／BSU 中）＝回應正在到，
// 鍵沒有掉 ⇒ 重新上膛，不補送。

import { EasyReading, PAGE_DOWN_GRACE_MS } from "../../src/js/easy_reading";

function harness(buf) {
  const ctx = {
    _termBuf: buf,
    _inFlightSig: "1~22",
    _inFlightKeys: "\x1b[6~",
    _watchdogTimer: null,
    _watchdogSig: null,
    _core: { debugRecorder: { log: vi.fn() } },
    _maybeSendPageDown: vi.fn(),
  };
  ctx._clearWatchdog = EasyReading.prototype._clearWatchdog.bind(ctx);
  ctx._armWatchdog = EasyReading.prototype._armWatchdog.bind(ctx);
  return ctx;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

test("到期時回應已收到、notify 還排著 ⇒ 不補送；notify 處理完交易已回應 ⇒ 之後也不補送", () => {
  const buf = { timerUpdate: null, inSyncUpdate: false };
  const ctx = harness(buf);
  ctx._armWatchdog();

  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 10);
  buf.timerUpdate = 123; // 回應後半段剛進來，30ms notify 排著
  vi.advanceTimersByTime(10); // watchdog 到期
  expect(ctx._maybeSendPageDown).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1); // 重新上膛，不是放掉

  // notify 跑完：好讀看到回應、交易換到下一頁
  buf.timerUpdate = null;
  ctx._inFlightSig = "22~44";
  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 20);
  expect(ctx._maybeSendPageDown).not.toHaveBeenCalled();
});

test("BSU 中（server 這一幀還沒寫完）到期 ⇒ 一樣不補送", () => {
  const buf = { timerUpdate: null, inSyncUpdate: true };
  const ctx = harness(buf);
  ctx._armWatchdog();
  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 20);
  expect(ctx._maybeSendPageDown).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(1);
});

test("到期時什麼都沒收到（鍵真的掉了）⇒ 照舊補送一次 recovery", () => {
  const buf = { timerUpdate: null, inSyncUpdate: false };
  const ctx = harness(buf);
  ctx._armWatchdog();
  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 20);
  expect(ctx._maybeSendPageDown).toHaveBeenCalledTimes(1);
  expect(ctx._maybeSendPageDown).toHaveBeenCalledWith("\x1b[6~", true);
});

test("重新上膛後 server 停了、交易仍沒回應 ⇒ 下一次到期補送（不會無限延後）", () => {
  const buf = { timerUpdate: 1, inSyncUpdate: false };
  const ctx = harness(buf);
  ctx._armWatchdog();
  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 20);
  expect(ctx._maybeSendPageDown).not.toHaveBeenCalled();
  buf.timerUpdate = null; // 半幀：notify 跑完了但畫面還不是完整回應
  vi.advanceTimersByTime(PAGE_DOWN_GRACE_MS + 20);
  expect(ctx._maybeSendPageDown).toHaveBeenCalledTimes(1);
});
