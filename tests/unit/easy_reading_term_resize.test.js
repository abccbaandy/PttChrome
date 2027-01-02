// 讀文章時改列數（手機轉向、改視窗高度）。PTT 只把舊畫面照抄進新大小，狀態列不見了，
// pmore 要等下一個鍵才重畫 ⇒ 修前好讀當成「離開文章」，長頁拆掉、停在沒有狀態列的原生畫面。
import { setup, PGDN, END } from "./helpers/pmore_harness.js";
import { articleLostStatusRow } from "../../src/js/easy_reading";
import { statusText } from "../e2e/helpers/pmore_sim.js";

afterEach(() => {
  vi.useRealTimers();
});

// 畫面靜止後把線上的回應都收完；pageState 不是 3 的靜止會拆掉長頁（_onScreenSettled）。
// 視窗變矮：PTT 的最後一頁還是照開文時的列數算的，最後幾行它自己也到不了 ⇒ 還沒讀完就改大小
// 時只讀得到那裡，並提示使用者重新整理。平常 App 會等讀完才改（holdTermResize）。
const finish = (h) => {
  for (let i = 0; i < 400 && h.wire.length; ++i) {
    h.step();
    h.er._onScreenSettled();
  }
};

describe.each([
  ["變矮", 40, 20],
  ["變高", 20, 40],
])("讀文章時視窗%s", (_, from, to) => {
  const start = (total) => {
    const h = setup({ total, rows: from });
    h.open();
    return h;
  };
  const whole = (h, unfinished) => {
    finish(h);
    if (unfinished && to < from) {
      const hint = vi.spyOn(h.view, "flashListHint");
      vi.advanceTimersByTime(3000);
      const got = h.texts().filter(Boolean);
      expect(got).toEqual(h.expected().slice(0, h.sim.endStart + to - 2));
      expect(got.length).toBeLessThan(h.expected().length);
      expect(hint).toHaveBeenCalledTimes(1);
      return;
    }
    expect(h.texts().filter(Boolean)).toEqual(h.expected());
    expect(h.er.easyReadingReachedPageEnd).toBe(true);
    expect(h.er._termBuf.easyReadingHealInFlight).toBe(false);
    expect(h.er._enabled).toBe(true);
  };

  test("已經讀完：長頁一列不差", () => {
    const h = start(300);
    finish(h);
    h.resize(to);
    whole(h);
  });

  test("一頁就讀完的短文", () => {
    const h = start(12);
    finish(h);
    h.resize(to);
    whole(h);
  });

  test("往下讀到一半（有一個 PageDown 還沒回來）：接著讀完，不漏不重複", () => {
    const h = start(300);
    h.step();
    h.step();
    expect(h.wire).toEqual([PGDN]);
    h.resize(to);
    whole(h, true);
  });

  test("改大小之前按了 End、往上讀到一半：接著讀完，不漏不重複", () => {
    const h = start(300);
    h.key("End");
    h.step();
    expect(h.wire).toEqual([END]);
    h.step();
    h.step();
    h.resize(to);
    whole(h, true);
  });

  // Enter 已送出、第一頁還沒到就改了大小 ⇒ 第一頁是照舊大小畫的，之後才輪到 PTT 處理新大小。
  test.each([
    ["第一頁先顯示出來", true],
    ["第一頁跟改大小的重畫擠在同一次", false],
  ])("文章正在開（%s）：從頭讀完", (_n, seen) => {
    const h = setup({
      total: 300,
      rows: from,
      lineText: (n) =>
        ({ 1: " 作者  a (甲)", 2: " 標題  [測試]" })[n] || `line ${n}`,
    });
    h.buf.pageState = 2;
    h.resize(to);
    expect(h.wire).toHaveLength(1); // 只有改大小的通知，還不是文章
    if (seen) {
      h.open();
      h.er._onScreenSettled();
    }
    h.step();
    h.er._onScreenSettled();
    whole(h, true);
  });

  test("改大小之後馬上按 End", () => {
    const h = start(300);
    h.step();
    h.resize(to);
    h.key("End");
    whole(h, true);
  });
});

// 短文進官方實況後轉向：畫面頂端就是「作者／標題」、狀態列還沒重畫，看起來跟「文章的狀態列不見了」一樣。
// 修前送 `:1`（live_run 不理）、累積頁清空 ⇒ 停在原生小字，轉回來也回不去。
test.each([
  ["狀態列還沒重畫（好讀接著實況）", (h) => (h.view.isLiveReading = () => true)],
  ["狀態列已經回來", (h) => (h.buf.isLiveScreenNow = () => true)],
])("官方實況中改大小（%s）：不送鍵、長頁留著", (_n, live) => {
  const h = setup({
    total: 12,
    rows: 40,
    lineText: (n) => ({ 1: " 作者  a (甲)", 2: " 標題  [測試]" })[n] || `line ${n}`,
  });
  h.open();
  finish(h);
  live(h);
  const page = h.buf.pageLines;
  const sent = h.sent.length;
  h.er.noteTermResize();
  h.buf.rows = 24;
  h.buf.lines = h.buf.lines.slice(0, 24);
  h.er._onScreenSettled();
  expect(h.sent.slice(sent)).toEqual([]);
  expect(h.buf.pageLines).toBe(page);
});

test("holdTermResize：還在讀就先等，讀完、離開、鏡像原生都不等", () => {
  const h = setup({ total: 300, rows: 40 });
  h.open();
  expect(h.er.holdTermResize()).toBe(true);
  h.er._functionMode = true;
  expect(h.er.holdTermResize()).toBe(false);
  h.er._functionMode = false;
  finish(h);
  expect(h.er.holdTermResize()).toBe(false);
  h.er.easyReadingReachedPageEnd = false;
  h.buf.pageState = 2;
  expect(h.er.holdTermResize()).toBe(false);
});

test("prompt 開著、不在文章裡：不送鍵", () => {
  const h = setup({ total: 300, rows: 40 });
  h.open();
  finish(h);
  h.er._functionMode = true;
  expect(h.er.planTermResize()).toBeNull();
  h.er._functionMode = false;
  h.buf.pageState = 2;
  expect(h.er.planTermResize()).toBeNull();
});

describe("articleLostStatusRow：畫面是文章，狀態列卻不在最後一列", () => {
  const ask = (texts, curX = 79) =>
    articleLostStatusRow({
      rows: 6,
      cols: 80,
      curX,
      rowText: (r) => texts[r] || "",
    });
  const head = [" 作者  a (甲)  看板  Test", " 標題  [測試]", " 時間  Thu"];
  test("變高：狀態列停在中間、下面全空", () => {
    expect(ask(["a", "b", statusText(1, 2, 50)])).toBe(true);
  });
  test("變矮：狀態列說的行數比畫面多", () => {
    expect(ask(["a", "b", "c", "d", "e", statusText(1, 40, 50)])).toBe(true);
  });
  test("變矮：整列不見，靠作者與標題認", () => {
    expect(ask([...head, "", "字", "字"])).toBe(true);
  });
  test("正常的文章、列表、輸入中的畫面都不算", () => {
    expect(ask(["a", "b", "c", "d", "e", statusText(1, 5, 50)])).toBe(false);
    expect(
      ask(["【板主】", "1 + 12/27 a □ 標題", "", "", "", "文章選讀"]),
    ).toBe(false);
    expect(ask([...head, "", "字", "字"], 10)).toBe(false);
  });
});
