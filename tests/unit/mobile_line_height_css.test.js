// @unit-env browser
// 手機好讀文章內文行距（pref mobileArticleLineHeight → body.mobileArticleLineHeight，main.css；
// 列分類 js/line_spacing.js）。
// 症狀：換行版面的內文列沿用終端機列高（line-height＝字級＝1.0），上下兩行的字幾乎貼在一起。
// 鎖：①內文列行距加大（整數像素）、關掉＝原本的 1.0②每列折成幾行跟關掉時一樣（不多折行）、
// 推文卡片高度不變③有背景色的列、框線／方塊字列維持 1.0；夾在兩列圖中間的空白列也維持④長頁分塊的
// 估計高度跟著放大⑤桌機（commentCards 關）不加任何 class。
import mainCss from "../../src/css/main.css?raw";
import { articleLineClasses, LINE_BLANK, LINE_SPACED, LINE_TIGHT } from "../../src/js/line_spacing";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, color, SCENARIOS } from "./helpers/screen_fixtures";

const ON_CLASS = "mobileArticleLineHeight";
let style;
beforeAll(() => {
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  unmountAll();
  document.body.classList.remove(ON_CLASS);
});

describe("articleLineClasses（只看該列自己）", () => {
  test("一般文字列加大；空白列加大並標空白", () => {
    expect(articleLineClasses(row(seg("「田中君辛苦啦~」")))).toEqual([LINE_SPACED]);
    expect(articleLineClasses(row(seg("")))).toEqual([LINE_SPACED, LINE_BLANK]);
    // 條列符號不是圖
    expect(articleLineClasses(row(seg("● 第一點  ○ 第二點  ■ 第三點")))).toEqual([LINE_SPACED]);
    // 前景色字（沒有背景色）照樣加大
    expect(articleLineClasses(row(seg("紅字標題", color(1, 0))))).toEqual([LINE_SPACED]);
  });

  test("任一格有背景色（含只有空白的色塊、反白）就維持 1.0", () => {
    expect(articleLineClasses(row(seg("    "), seg("    ", color(7, 4))))).toEqual([LINE_TIGHT]);
    expect(articleLineClasses(row(seg("反白字", color(0, 7))))).toEqual([LINE_TIGHT]);
  });

  test("框線、方塊、斜角三角字維持 1.0", () => {
    expect(articleLineClasses(row(seg("│ 欄位 │ 欄位 │")))).toEqual([LINE_TIGHT]);
    expect(articleLineClasses(row(seg("████▄▄▄▀▀")))).toEqual([LINE_TIGHT]);
    expect(articleLineClasses(row(seg("◢◣◤◥")))).toEqual([LINE_TIGHT]);
  });
});

const easy = SCENARIOS.find((s) => s.name === "article_easy_reading");
const LONG = "日子一天天過去，一成不變的每一天，打工、上課、回家、睡覺，周而復始。";
const ART = () => row(seg("        "), seg("                ", color(7, 4)), seg("        "));

// 檔頭 4 列之後：
const LINES = [
  ...easy.lines.slice(0, 4),
  row(seg("「明天的零錢有了 租還的片子也好了」")), // 4 一般
  row(seg(LONG)), // 5 會折行
  row(seg("")), // 6 段落空行（兩側都是字）
  row(seg("「全都結束了 我也回去吧..」")), // 7
  ART(), // 8 色塊
  row(seg("")), // 9 夾在兩列圖中間的空白列
  ART(), // 10
  row(seg("┌──────┐")), // 11 框線
  row(seg("推 someone: 這是一則推文", color(3, 0)), seg(" 06/14 12:05")), // 12 推文
];
const R = { text: 4, wrap: 5, blank: 6, art: 8, artBlank: 9, box: 11, comment: 12 };
const FONT = 15.6;

function mount({ on, reflow = true, width = 320 }) {
  document.body.classList.toggle(ON_CLASS, on);
  const m = mountScreen({
    ...easy,
    lines: LINES,
    enhance: { ...easy.enhance, commentCards: reflow, mergeSameAuthorComments: false },
  });
  if (reflow) m.root.classList.add("mobileReflow");
  m.root.style.width = width + "px";
  m.root.style.fontSize = FONT + "px";
  m.root.style.lineHeight = FONT + "px";
  return m;
}

const rowNode = (m, r) => m.container.querySelector(`span[type="bbsrow"][srow="${r}"]`);
const lh = (el) => parseFloat(getComputedStyle(el).lineHeight);
const height = (el) => el.getBoundingClientRect().height;
const lines = (el) => Math.round(height(el) / lh(el));

function measure(on) {
  const m = mount({ on });
  const out = {};
  for (const [k, r] of Object.entries(R)) {
    const n = rowNode(m, r);
    out[k] = { lh: lh(n), h: height(n), lines: lines(n) };
  }
  unmountAll();
  return out;
}

describe("換行版面的真樣式", () => {
  test("開著：內文列行距約 1.6 且為整數像素；關掉＝原本的列高", () => {
    const on = measure(true);
    const off = measure(false);
    expect(off.text.lh).toBeCloseTo(FONT, 1);
    expect(on.text.lh).toBe(Math.round(FONT * 1.6));
    expect(Number.isInteger(on.text.lh)).toBe(true);
    // 段落空行跟著加大
    expect(on.blank.h).toBe(Math.round(FONT * 1.6));
  });

  test("每列折成幾行跟關掉時一樣（只動垂直間距），推文卡片高度不變", () => {
    const on = measure(true);
    const off = measure(false);
    expect(off.wrap.lines).toBeGreaterThan(1);
    for (const k of Object.keys(R)) expect([k, on[k].lines]).toEqual([k, off[k].lines]);
    expect(on.comment.h).toBe(off.comment.h);
  });

  test("ANSI 色塊、框線列，以及夾在兩列圖中間的空白列維持原本列高", () => {
    const on = measure(true);
    const off = measure(false);
    for (const k of ["art", "artBlank", "box"]) expect([k, on[k].h]).toEqual([k, off[k].h]);
  });

  test("長頁分塊的估計高度跟著放大", () => {
    const m = mount({ on: true });
    const chunk = m.container.querySelector(".screenChunk");
    expect(chunk).not.toBeNull();
    expect(getComputedStyle(chunk).containIntrinsicHeight).toMatch(/auto\s+\S+/);
    const px = parseFloat(getComputedStyle(chunk).containIntrinsicHeight.replace("auto", ""));
    expect(px).toBeCloseTo(160 * FONT, 0);
  });

  test("不在換行版面（commentCards 關，桌機）：不加 class", () => {
    const m = mount({ on: true, reflow: false });
    expect(m.container.querySelector(`.${LINE_SPACED}, .${LINE_TIGHT}`)).toBeNull();
  });
});
