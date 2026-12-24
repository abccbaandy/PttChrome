// 「改成只送剩下的」按下去時人在文章列表（推完一則 PTT 就退出文章）：游標還在原來那篇 ⇒ 替他開回去、
// 開好輸入框；認不出來 ⇒ 一個會動到文章的鍵都不送，說明怎麼自己做（long_push_session.resumeFromList）。
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  harness,
  vmsg,
  PROMPT,
  ARROW_PROMPT,
  CONFIRM,
  TYPE_MENU,
  ARTICLE_FOOTER,
  ARTICLE_HEAD,
  ANCHOR_ROW,
  OTHER_ROW,
} from "./helpers/long_push_harness";

beforeAll(() => loadBig5Tables());

const REPAINT = "\f";
const BLOCKED = "本文已達回應上限";

// 兩段長推文，第 1 段送出、第 2 段按 X 時被 PTT 擋下來，橫幅還在畫面上。
function failedAfterOne() {
  const h = harness();
  const buf = h.session._termBuf;
  h.preflight = [];
  h.session.onPreflight = (r) => h.preflight.push(r);
  h.list = (rows, cursor = 0) => {
    buf.pageState = 2;
    h.settleList(rows || [ANCHOR_ROW(1234, true), OTHER_ROW(1235)], cursor);
  };
  h.article = () => {
    buf.pageState = 3;
    h.settle(ARTICLE_FOOTER, { rows: { ...ARTICLE_HEAD } });
  };
  h.session.startPreflight({});
  h.settle(TYPE_MENU);
  h.settle(PROMPT);
  h.list();
  h.article();
  h.preflight.length = 0;
  h.session.start({ text: "第一段\n第二段", type: "push" });
  h.settle(TYPE_MENU);
  h.settle(PROMPT);
  h.settle(CONFIRM);
  h.list();
  h.settle(vmsg(BLOCKED));
  expect(h.results[0]).toMatchObject({ phase: "sending", sent: 1, rest: "第二段" });
  h.sent.length = 0;
  return h;
}

describe("人在列表、游標還在原來那篇", () => {
  test("按掉橫幅 → 看清楚列表 → X 探路 → ⏎ 進文章 → 開輸入框", () => {
    const h = failedAfterOne();
    expect(h.session.startPreflight({})).toBe(false); // 文章裡的那條路走不了
    expect(h.session.resumeFromList({})).toBe(true);
    expect(h.session.active).toBe(true);
    expect(h.sent).toEqual([" "]);
    h.list();
    expect(h.sent).toEqual([" ", REPAINT]);
    h.list();
    expect(h.sent).toEqual([" ", REPAINT, "X"]);
    h.settle(ARROW_PROMPT);
    h.list();
    expect(h.sent).toEqual([" ", REPAINT, "X", "\x03", "\r"]);
    expect(h.preflight).toHaveLength(0);
    h.article();
    expect(h.preflight[0]).toMatchObject({ blocked: false });
    expect(h.session.active).toBe(false);
    expect(h.session.busy).toBe(true); // 輸入框開著

    // 送得出去，送完落回同一篇的文末。
    h.sent.length = 0;
    expect(h.session.start({ text: "第二段", type: "push" })).toBe(true);
    h.settle(ARROW_PROMPT);
    h.settle(CONFIRM);
    h.list();
    h.article();
    expect(h.results).toHaveLength(1);
    expect(h.session.busy).toBe(false);
    expect(h.toBottom).toBe(1);
  });

  test("橫幅已經按掉了 ⇒ 不多送按鍵", () => {
    const h = failedAfterOne();
    h.list();
    expect(h.session.resumeFromList({})).toBe(true);
    expect(h.sent).toEqual([REPAINT]);
    h.list();
    expect(h.sent).toEqual([REPAINT, "X"]);
  });

  test("再探一次還是被 PTT 擋 ⇒ 照探路被擋處理：原話交給錯誤框、人送回文章", () => {
    const h = failedAfterOne();
    h.list();
    h.session.resumeFromList({});
    h.list();
    h.settle(vmsg(BLOCKED));
    h.list();
    h.article();
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "ptt", message: BLOCKED });
    expect(h.session.busy).toBe(false);
  });
});

describe("認不出原來那篇 ⇒ 不按 X、不開文章", () => {
  test.each([
    ["游標在別篇", [ANCHOR_ROW(1234), OTHER_ROW(1235, true)], 1],
    ["原來那篇不在這一頁", [OTHER_ROW(1235, true), OTHER_ROW(1236)], 0],
    ["同一人同主題有兩篇，分不出是哪一篇", [ANCHOR_ROW(1234, true), ANCHOR_ROW(1235)], 0],
  ])("%s", (_n, rows, cursor) => {
    const h = failedAfterOne();
    h.list();
    expect(h.session.resumeFromList({})).toBe(true);
    h.list(rows, cursor);
    expect(h.sent).toEqual([REPAINT]);
    expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client", sent: 0 });
    expect(h.preflight[0].message).toContain("打開原來那篇");
    expect(h.session.busy).toBe(false);
  });
});

describe("不接手（一個鍵都不送）", () => {
  const refuse = (h) => {
    expect(h.session.resumeFromList({})).toBe(false);
    expect(h.sent).toEqual([]);
    expect(h.session.busy).toBe(false);
  };
  test("沒有上一趟", () => {
    const h = harness({ pageState: 2 });
    refuse(h);
  });
  test("換過連線：游標可能早就不是那一格", () => {
    const h = failedAfterOne();
    h.list();
    h.core.conn = {};
    refuse(h);
  });
  test("不在文章列表（主選單、文章裡）", () => {
    for (const ps of [0, 1, 3, 5]) {
      const h = failedAfterOne();
      h.list();
      h.session._termBuf.pageState = ps;
      refuse(h);
    }
  });
  test("PTT 正在等輸入", () => {
    const h = failedAfterOne();
    h.list();
    h.setPrompt(true);
    refuse(h);
  });
  test("只能用一次：開回去之後不會再拿同一篇的紀錄", () => {
    const h = failedAfterOne();
    h.list();
    h.session.resumeFromList({});
    h.list([OTHER_ROW(1235, true)], 0);
    h.sent.length = 0;
    refuse(h);
  });
});

test("途中按取消 ⇒ 收手，不進文章", () => {
  const h = failedAfterOne();
  h.list();
  h.session.resumeFromList({});
  h.session.cancel();
  h.list();
  expect(h.sent).toEqual([REPAINT]);
  expect(h.preflight[0]).toMatchObject({ blocked: true, source: "client" });
  expect(h.session.busy).toBe(false);
});
