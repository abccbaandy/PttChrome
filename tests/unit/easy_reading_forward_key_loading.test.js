// @unit-env browser
// 好讀累積頁「捲不動」時的前進鍵（Space／→／t／↓／Enter）：只有文章**已讀完**（狀態列
// 100%）才 leaveCurrentPost＋把鍵放給 PTT（pmore 讀完時這些鍵＝離開／下一篇）。
//
// 還在讀取（< 100%）時捲不動，是因為累積頁比視窗矮（剛開文只載了第一頁，或手機
// reflowViewportCutPx），不是讀到底。pmore.c#pmore_cmd_space／_right／_thread_next／
// _down 在 !mf_viewedAll() 時只是 PMORE_UINAV_FORWARDPAGE／FORWARDLINE ⇒ PTT 還在同一篇，
// 好讀卻已 leaveCurrentPost ⇒ 下一張續頁 rebuild，文章開頭從累積頁消失，且多送一鍵
// 疊在在途的自動 PageDown 上（P4）。⇒ 讀取中捲不動必須吞鍵。
vi.mock("../../src/js/pref_storage", () => {
  const readValuesWithDefault = vi.fn(() => ({
    enableEasyReading: true,
    easyReadingEndSwitchNative: false,
  }));
  return { readValuesWithDefault, readEffectivePrefs: () => readValuesWithDefault() };
});

import { EasyReading } from "../../src/js/easy_reading";

const LOADING =
  "  瀏覽 第 1/5 頁 ( 20%)  目前顯示: 第 01~23 行  (y)回應(X%)推文(h)說明(←)離開 ";
const DONE =
  "  瀏覽 第 5/5 頁 (100%)  目前顯示: 第 89~111 行  (y)回應(X%)推文(h)說明(←)離開 ";

const FORWARD_KEYS = [" ", "ArrowRight", "t", "ArrowDown", "Enter"];

// 累積頁（690px）比視窗（730px）矮 ⇒ _scrollBy 的下界 690 − 30×24 < 0 ⇒ 恆回 false。
function makeShortPage(statusRow) {
  const termBuf = {
    addEventListener() {},
    rows: 24,
    cols: 80,
    getRowText: (r) => (r === 23 ? statusRow : ""),
  };
  const view = {
    mainDisplay: { scrollTop: 0, scrollHeight: 690, clientHeight: 730 },
    mainContainer: { clientHeight: 690 },
    chh: 30,
  };
  const er = new EasyReading({}, view, termBuf);
  er._enabled = true;
  er.startedEasyReading = true;
  er._turnPageLines = 22;
  er.leaveCurrentPost = vi.fn();
  er._enterFunctionMode = vi.fn();
  return er;
}

function keyEvent(key) {
  return { key, ctrlKey: false, altKey: false, preventDefault: vi.fn() };
}

describe("好讀：累積頁捲不動時的前進鍵", () => {
  describe.each(FORWARD_KEYS)("鍵 %j", (key) => {
    it("還在讀取（< 100%）⇒ 不 leaveCurrentPost，吞鍵不放給 PTT", () => {
      const er = makeShortPage(LOADING);
      const e = keyEvent(key);
      er._onKeyDownProcessUI(e);
      expect(er.leaveCurrentPost).not.toHaveBeenCalled();
      expect(e.preventDefault).toHaveBeenCalled();
    });

    it("已讀完（100%）⇒ leaveCurrentPost 並把鍵放給 PTT（下一篇／離開）", () => {
      const er = makeShortPage(DONE);
      const e = keyEvent(key);
      er._onKeyDownProcessUI(e);
      expect(er.leaveCurrentPost).toHaveBeenCalledTimes(1);
      expect(e.preventDefault).not.toHaveBeenCalled();
    });

    it("狀態列認不出 ⇒ 維持原生（leaveCurrentPost＋放鍵）", () => {
      const er = makeShortPage("  some unrelated prompt line ");
      const e = keyEvent(key);
      er._onKeyDownProcessUI(e);
      expect(er.leaveCurrentPost).toHaveBeenCalledTimes(1);
      expect(e.preventDefault).not.toHaveBeenCalled();
    });
  });
});
