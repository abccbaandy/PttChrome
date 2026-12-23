// 長推文最後替使用者按的 ⏎ 沒有回到文章（逾時、還停在列表；long_push_session._enqueueReopen）⇒ 不可以留下
// 「還原到第 N 列／捲到文末」的要求：它會掛到下一次進文章，套在使用者接著開的別篇上
// （列表上沒有東西會清掉它，EasyReading 進文章時照套）。決策表見 reading_record.RESTORE_TABLE['long-push']。
import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  harness,
  vmsg,
  PROMPT,
  CONFIRM,
  TYPE_MENU,
  ANCHOR_ROW,
  OTHER_ROW,
  ARTICLE_FOOTER,
} from "./helpers/long_push_harness";

beforeAll(() => loadBig5Tables());
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const LIST = [ANCHOR_ROW(1234, true), OTHER_ROW(1235)];
// 停在第 7 列；ends 收集書籤怎麼交回。
const atLine7 = () => {
  const h = harness();
  h.ends = [];
  h.core.debugRecorder = {
    log: (name, info) => {
      if (name === "readingRecord.end") h.ends.push(info.outcome);
    },
  };
  h.session._view.mainDisplay = { scrollTop: 140 };
  h.session._view.chh = 20;
  return h;
};

// 走到「收尾的 ⏎ 剛送出」為止。
const WAYS = [
  [
    "探路收尾",
    (h) => {
      h.session.startPreflight({});
      h.settle(TYPE_MENU);
      h.settle(PROMPT);
      h.settleList(LIST, 0);
    },
    { restored: [7], toBottom: 0, ends: ["cancel"] },
  ],
  [
    "被 PTT 擋下",
    (h) => {
      h.session.startPreflight({});
      h.settle(vmsg("本板禁止推文"));
      h.settleList(LIST, 0);
    },
    { restored: [7], toBottom: 0, ends: ["cancel"] },
  ],
  [
    "全部送完",
    (h) => {
      h.session.start({ text: "內容", type: "push" });
      h.settle(TYPE_MENU);
      h.settle(PROMPT);
      h.settle(CONFIRM);
      h.settleList(LIST, 0);
    },
    { restored: [], toBottom: 1, ends: ["done"] },
  ],
];

describe.each(WAYS)("%s", (_name, run, landed) => {
  test("⏎ 沒有回到文章 ⇒ 不還原，書籤用 fail 收", () => {
    const h = atLine7();
    run(h);
    expect(h.sent.at(-1)).toBe("\r");
    vi.advanceTimersByTime(60000);
    expect(h.session.active).toBe(false);
    expect(h.restored).toEqual([]);
    expect(h.toBottom).toBe(0);
    expect(h.ends).toEqual(["fail"]);
  });

  test("對照：回到了文章 ⇒ 照常還原", () => {
    const h = atLine7();
    run(h);
    h.settle(ARTICLE_FOOTER);
    expect({ restored: h.restored, toBottom: h.toBottom, ends: h.ends }).toEqual(landed);
  });
});

test("沒回到文章的探路仍然打開輸入框，送出前先看清楚現在在哪", () => {
  const h = atLine7();
  h.preflight = [];
  h.session.onPreflight = (r) => h.preflight.push(r);
  WAYS[0][1](h);
  vi.advanceTimersByTime(60000);
  expect(h.preflight).toEqual([expect.objectContaining({ blocked: false })]);
  h.sent.length = 0;
  expect(h.session.start({ text: "內容", type: "push" })).toBe(true);
  expect(h.sent).toEqual(["\f"]);
});
