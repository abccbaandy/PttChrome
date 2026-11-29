// @unit-env browser
// 好讀 PgDn 自救（_kickPageDown）不可疊在「剛送出、還在 grace 內」的自動 PageDown 上。
//
// 觸發窗口：累積頁比視窗矮（剛開文只載了第一頁）⇒ _scrollBy 恆回 false ⇒ PgDn 走
// _kickPageDown。此時自動翻頁的第一個 PageDown 通常才剛送出（< PAGE_DOWN_GRACE_MS）。
// 自救若無條件清交易重送，線上就有兩個 PageDown ⇒ pfterm.c#refresh 在 typeahead 時
// 不畫（P4，docs/pttbbs-screen-protocol.md §13）⇒ 中間那頁永遠收不到 ⇒ gap ⇒ heal 多一輪。
// 過了 grace 仍沒回應才是真的卡住，自救照舊清額度重送。
vi.mock("../../src/js/pref_storage", () => {
  const readValuesWithDefault = vi.fn(() => ({
    enableEasyReading: true,
    easyReadingEndSwitchNative: false,
  }));
  return { readValuesWithDefault, readEffectivePrefs: () => readValuesWithDefault() };
});

import { EasyReading, PAGE_DOWN_GRACE_MS } from "../../src/js/easy_reading";

const LOADING =
  "  瀏覽 第 1/5 頁 ( 20%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const PGDN = "\x1b[6~";

// 累積頁（690px）比視窗（730px）矮 ⇒ PgDn 捲不動 ⇒ _kickPageDown。
// 游標停在末列末欄（P6：完整回應），狀態列 20%、第 1~23 行。
function makeStalledCandidate() {
  const termBuf = {
    addEventListener() {},
    rows: 24,
    cols: 80,
    cur_x: 79,
    cur_y: 23,
    getRowText: (r) => (r === 23 ? LOADING : ""),
  };
  const view = {
    mainDisplay: { scrollTop: 0, scrollHeight: 690, clientHeight: 730 },
    mainContainer: { clientHeight: 690 },
    chh: 30,
  };
  const sendMachineBytes = vi.fn(() => true);
  const er = new EasyReading({ sendMachineBytes }, view, termBuf);
  er._enabled = true;
  er.startedEasyReading = true;
  er._turnPageLines = 22;
  return { er, sendMachineBytes };
}

function pressPageDown(er) {
  const e = { key: "PageDown", ctrlKey: false, altKey: false, preventDefault: vi.fn() };
  er._onKeyDownProcessUI(e);
  er._clearWatchdog();
  return e;
}

describe("好讀 PgDn 自救與在途的自動 PageDown", () => {
  it("自動 PageDown 剛送出（未過 grace）⇒ 不再送第二個 PageDown，交易原封不動", () => {
    const { er, sendMachineBytes } = makeStalledCandidate();
    const sentAt = Date.now() - 50;
    er._inFlightSig = "1~23";
    er._inFlightKeys = PGDN;
    er._inFlightSentAt = sentAt;
    er._pageDownRetries = 0;
    const e = pressPageDown(er);
    expect(sendMachineBytes).not.toHaveBeenCalled();
    expect(er._inFlightSig).toBe("1~23");
    expect(er._inFlightSentAt).toBe(sentAt);
    expect(e.preventDefault).toHaveBeenCalled();
  });

  it("在途 PageDown 已超過 grace 仍沒回應 ⇒ 自救重送一個 PageDown", () => {
    const { er, sendMachineBytes } = makeStalledCandidate();
    er._inFlightSig = "1~23";
    er._inFlightKeys = PGDN;
    er._inFlightSentAt = Date.now() - PAGE_DOWN_GRACE_MS - 100;
    er._pageDownRetries = 1; // 額度已用完（giveup 後）：自救要補額度
    pressPageDown(er);
    expect(sendMachineBytes).toHaveBeenCalledTimes(1);
    expect(sendMachineBytes.mock.calls[0][0]).toBe(PGDN);
  });

  it("沒有在途交易 ⇒ 自救送一個 PageDown", () => {
    const { er, sendMachineBytes } = makeStalledCandidate();
    pressPageDown(er);
    expect(sendMachineBytes).toHaveBeenCalledTimes(1);
    expect(sendMachineBytes.mock.calls[0][0]).toBe(PGDN);
  });
});
