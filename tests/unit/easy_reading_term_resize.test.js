// 讀文章時改列數（手機轉向、改視窗高度）。PTT 只把舊畫面照抄進新大小，狀態列不見了，
// pmore 要等下一個鍵才重畫 ⇒ 修前好讀當成「離開文章」，長頁拆掉、停在沒有狀態列的原生畫面。
import { setup, PGDN, END } from "./helpers/pmore_harness.js";

afterEach(() => {
  vi.useRealTimers();
});

// 畫面靜止後把線上的回應都收完；pageState 不是 3 的靜止會拆掉長頁（_onScreenSettled）。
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
  const whole = (h) => {
    finish(h);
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
    whole(h);
  });

  test("改大小之前按了 End、往上讀到一半：接著讀完，不漏不重複", () => {
    const h = start(300);
    h.key("End");
    h.step();
    expect(h.wire).toEqual([END]);
    h.step();
    h.step();
    h.resize(to);
    whole(h);
  });

  test("改大小之後馬上按 End", () => {
    const h = start(300);
    h.step();
    h.resize(to);
    h.key("End");
    whole(h);
  });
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
