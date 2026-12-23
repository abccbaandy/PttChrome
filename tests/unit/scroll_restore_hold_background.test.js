// 回到上次閱讀位置之後的「守位」（easy_reading._startScrollRestoreHold）：頁面看不見時沒有畫面幀、
// 圖片也不載入，那段時間不可以算進 10 秒，不然切回來圖片才撐高版面，已經沒有人把位置拉回去。
import { EasyReading, SCROLL_RESTORE_HOLD_MS } from "../../src/js/easy_reading";

function stage({ hidden = false } = {}) {
  const on = {};
  const doc = {
    hidden,
    addEventListener: (type, fn) => (on[type] = on[type] || new Set()).add(fn),
    removeEventListener: (type, fn) => on[type] && on[type].delete(fn),
  };
  vi.stubGlobal("document", doc);
  const er = Object.create(EasyReading.prototype);
  er._core = {};
  er._view = { pageRowTop: () => 500, mainDisplay: { scrollTop: 500, scrollHeight: 9000, clientHeight: 300 } };
  er._startScrollRestoreHold(20);
  const fire = (type) => [...(on[type] || [])].forEach((fn) => fn());
  return {
    fire,
    setHidden: (v) => ((doc.hidden = v), fire("visibilitychange")),
    // 圖片載完，目標那一列往下移：有沒有人把位置拉過去。
    follows: () => {
      er._view.pageRowTop = () => 900;
      er._reassertScrollRestore();
      return er._view.mainDisplay.scrollTop === 900;
    },
    listeners: () => Object.values(on).reduce((n, set) => n + set.size, 0),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("REGRESSION：在背景待多久都不到期，回來還守著", () => {
  const s = stage();
  s.setHidden(true);
  vi.advanceTimersByTime(SCROLL_RESTORE_HOLD_MS * 10);
  s.setHidden(false);
  vi.advanceTimersByTime(SCROLL_RESTORE_HOLD_MS - 1);
  expect(s.follows()).toBe(true);
});

test("在背景就落地 ⇒ 看得見才開始計時", () => {
  const s = stage({ hidden: true });
  vi.advanceTimersByTime(SCROLL_RESTORE_HOLD_MS * 2);
  s.setHidden(false);
  expect(s.follows()).toBe(true);
});

test("一直在前景、或回來之後 ⇒ 10 秒到期就放手，監聽全部拆掉", () => {
  for (const away of [false, true]) {
    const s = stage();
    if (away) {
      s.setHidden(true);
      s.setHidden(false);
    }
    vi.advanceTimersByTime(SCROLL_RESTORE_HOLD_MS);
    expect(s.listeners()).toBe(0);
    expect(s.follows()).toBe(false);
  }
});

test("使用者一碰畫面就放手；之後切出切回也不會再守", () => {
  const s = stage();
  s.fire("touchstart");
  s.setHidden(true);
  s.setHidden(false);
  expect(s.follows()).toBe(false);
  expect(s.listeners()).toBe(0);
});
