// @unit-env browser
// real-input: tests/e2e/offline/selection.offline.spec.js
// 複製文章時，同一段中間不帶換行（render/copy_paragraphs.js）。哪幾列是同一段的規則在 article_paragraphs.test.js。
// 鎖：①整段、從中間選到中間、只選一列、跨兩段②表格、推文照原樣③英文接合處的空白④兩條複製的路（自己的／
// 系統的 copy 事件）結果一樣⑤開關關著、列表、對不上、出錯 ⇒ 原樣⑥收起的引言與預覽圖夾在中間也對得上
// ⑦原生 24 列文章也有作用。
import mainCss from "../../src/css/main.css?raw";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, link, color, SCENARIOS } from "./helpers/screen_fixtures";
import { readSelectionText } from "../../src/render/screen_chunk";
import { systemCopyText } from "../../src/render/quote_fold";
import { joinSelectedLines } from "../../src/render/copy_paragraphs";
import { setListenerErrorPolicy } from "../../src/js/event";
import { headRow, moreRow, wrapRows } from "./helpers/modern_comment_rows";

const PREF_KEY = "pttchrome.pref.v1";
const easy = SCENARIOS.find((s) => s.name === "article_easy_reading");
const L = (text, c) => row(seg(text, c));
const han = (s, n = 39) => s.repeat(n).slice(0, n); // 39 個全形字＝78 格

const A1 = han("一二三四五");
const A2 = han("六七八九十");
const EN = han("英", 37) + " ab"; // 77 格：第 78 格的空白被丟掉
const TABLE = "2330  台積電   1000  " + han("表", 28);
const B1 = han("甲乙丙丁");
const BODY = [
  L(A1), // 4
  L(A2),
  L("第一段結尾"),
  L(EN), // 7
  L("cdef 第二段結尾"),
  L(TABLE), // 9
  L("2317 鴻海"),
  L(B1), // 11
  L("第三段結尾"),
];
const COMMENT = "推 someone: " + han("推", 26);
const LINES = [
  ...easy.lines.slice(0, 4),
  ...BODY,
  row(seg(COMMENT), seg(" 06/14 12:05")), // 13
  row(seg("→ another: 接話"), seg("            06/14 12:06")),
];
const JOINED = [A1 + A2 + "第一段結尾", EN + " cdef 第二段結尾", TABLE, "2317 鴻海", B1 + "第三段結尾"];

let style;
beforeAll(() => {
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  window.getSelection().removeAllRanges();
  unmountAll();
  localStorage.removeItem(PREF_KEY);
});

const setPref = (values) => localStorage.setItem(PREF_KEY, JSON.stringify({ values }));
const mount = (lines, enhance, props) =>
  mountScreen({ ...easy, ...props, lines, enhance: { ...easy.enhance, ...enhance } });

// 第 r 列第 n 個字前面的位置。
function point(m, r, n) {
  const w = document.createTreeWalker(
    m.container.querySelector(`[data-type="bbsline"][data-row="${r}"]`),
    NodeFilter.SHOW_TEXT,
  );
  for (let t = w.nextNode(); t; t = w.nextNode()) {
    if (n <= t.length) return [t, n];
    n -= t.length;
  }
  throw new Error(`第 ${r} 列沒有第 ${n} 個字`);
}
function select(m, r0, n0, r1, n1) {
  const range = document.createRange();
  range.setStart(...point(m, r0, n0));
  range.setEnd(...point(m, r1, n1));
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  return sel;
}
const tidy = (text) =>
  text
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((s) => s.trimEnd())
    .filter(Boolean);
const native = (sel) => tidy(sel.toString());
const own = () => tidy(readSelectionText());

test("整篇內文：每段一行；表格照原樣；英文接合處有空白", () => {
  const m = mount(LINES);
  const sel = select(m, 4, 0, 12, 5);
  expect(native(sel)).toHaveLength(9);
  expect(own()).toEqual(JOINED);
});

test("系統的複製（copy 事件）跟自己的複製結果一樣，手機、電腦都是", () => {
  const m = mount(LINES);
  const sel = select(m, 4, 3, 12, 2);
  const want = readSelectionText().replace(/\u00a0/g, " ");
  expect(tidy(want)[0]).toBe(A1.slice(3) + A2 + "第一段結尾");
  expect(systemCopyText(sel, m.container, false)).toBe(want);
  expect(tidy(systemCopyText(sel, m.container, true))).toEqual(tidy(want));
});

test("從段落中間選到中間、跨兩段：頭尾照選的，中間的換行只拿掉段內的", () => {
  const m = mount(LINES);
  select(m, 4, 30, 6, 2);
  expect(own()).toEqual([A1.slice(30) + A2 + "第一"]);
  select(m, 5, 10, 8, 4);
  expect(own()).toEqual([A2.slice(10) + "第一段結尾", EN + " cdef"]);
});

test("只選一列、只跨過段落之間的換行 ⇒ 不改；系統複製照原生（null）", () => {
  const m = mount(LINES);
  let sel = select(m, 5, 2, 5, 9);
  expect(readSelectionText()).toBe(sel.toString());
  expect(systemCopyText(sel, m.container, false)).toBeNull();
  sel = select(m, 6, 0, 7, 5);
  expect(readSelectionText()).toBe(sel.toString());
  expect(systemCopyText(sel, m.container, false)).toBeNull();
  // 推文不接。
  sel = select(m, 13, 0, 14, 3);
  expect(readSelectionText()).toBe(sel.toString());
});

test("電腦版的長留言：接成一行，時間與樓號移到最後；兩條複製的路一樣", () => {
  const T = "12/24 10:00";
  const text = "這一則留言寫得比較長，" + "所以伺服器會把它切成好幾列，".repeat(8) + "結束";
  const rows = wrapRows(text).map((t, k) => (k ? moreRow("aligned", "gooduser", t) : headRow("aligned", "gooduser", t, T, 1)));
  const lines = [...LINES.slice(0, 13), ...rows.map((t) => L(t)), L(headRow("aligned", "amy", "短", T, 2))];
  const m = mount(lines);
  const sel = select(m, 13, 0, 13 + rows.length, 20);
  expect(m.container.querySelector(".commentParagraph")).toBeNull();
  const got = own();
  expect(got).toHaveLength(2);
  expect(got[0].startsWith("gooduser    : " + text)).toBe(true);
  expect(got[0].slice(14 + text.length).trim()).toMatch(/#1$/);
  expect(got[1]).toMatch(/^amy +: 短/);
  expect(tidy(systemCopyText(sel, m.container, false))).toEqual(got);
  setPref({ copyJoinParagraphs: false });
  expect(readSelectionText()).toBe(sel.toString());
});

test("選取的尾巴停在下一列最前面（三擊選行）⇒ 那個換行留著", () => {
  const m = mount(LINES);
  const sel = select(m, 4, 0, 5, 0);
  expect(readSelectionText()).toBe(sel.toString());
});

test("整個畫面全選（頭尾不在某一列裡）也接", () => {
  const m = mount(LINES);
  const sel = window.getSelection();
  sel.selectAllChildren(m.container);
  const got = own();
  for (const p of JOINED) expect(got).toContain(p);
  expect(got).toHaveLength(native(sel).length - 4);
});

test("開關關著 ⇒ 原樣", () => {
  setPref({ copyJoinParagraphs: false });
  const m = mount(LINES);
  const sel = select(m, 4, 0, 12, 5);
  expect(readSelectionText()).toBe(sel.toString());
  expect(systemCopyText(sel, m.container, false)).toBeNull();
});

test("畫面不是文章、反向讀取還沒接上、畫面跟那一份對不上 ⇒ 原樣", () => {
  let m = mount(LINES, { stableRows: false, easyReading: false });
  let sel = select(m, 4, 0, 12, 5);
  expect(readSelectionText()).toBe(sel.toString());
  unmountAll();
  m = mount(LINES, { reverseJunction: 13 });
  sel = select(m, 4, 0, 12, 5);
  expect(readSelectionText()).toBe(sel.toString());
  unmountAll();
  m = mount(LINES);
  for (const r of [4, 5, 7, 8, 11])
    m.container.querySelector(`[data-type="bbsline"][data-row="${r}"]`).append("多");
  sel = select(m, 4, 0, 12, 5);
  expect(readSelectionText()).toBe(sel.toString());
});

test("算到一半出錯 ⇒ 原樣，複製不會失敗（正式版）", () => {
  const m = mount(LINES);
  const sel = select(m, 4, 0, 6, 5);
  m.container.__copyRows = () => {
    throw new Error("x");
  };
  const errors = [];
  const prev = setListenerErrorPolicy({ strict: false, onError: (e) => errors.push(e.type) });
  try {
    expect(readSelectionText()).toBe(sel.toString());
  } finally {
    setListenerErrorPolicy(prev);
  }
  expect(errors).toEqual(["copyJoinParagraphs"]);
});

test("收起的長引言、段落後面的預覽圖夾在中間：引言一行都不少，後面的段落照接", () => {
  const cyan = color(6, 0);
  const lines = [
    ...easy.lines.slice(0, 4),
    ...Array.from({ length: 7 }, (_, i) => L(`: 引言${i}`, cyan)), // 4～10
    L(A1), // 11
    row(seg("看圖 "), link("https://i.imgur.com/abcdefg.jpg")),
    L(B1), // 13
    L("尾巴"),
  ];
  const m = mount(lines, { quoteCollapse: true, quoteExpanded: [] }, { enableLinkInlinePreview: true });
  expect(m.container.querySelectorAll(".quoteFold").length).toBeGreaterThan(0);
  const sel = select(m, 4, 0, 14, 2);
  const got = own();
  for (let i = 0; i < 7; ++i) expect(got).toContain(`: 引言${i}`);
  expect(got).toContain(A1 + "看圖 https://i.imgur.com/abcdefg.jpg");
  expect(got[got.length - 1]).toBe(B1 + "尾巴");
  expect(tidy(systemCopyText(sel, m.container, false))).toEqual(got);
});

describe("原生 24 列的文章", () => {
  const screen = (status) => [
    L(A1), L(A2), L("上一頁接下來的段落"), L(""), L(B1), L("尾巴"),
    ...Array.from({ length: 17 }, () => L("")),
    L(status, color(0, 7)),
  ];
  const off = { stableRows: false, easyReading: false };
  test("翻到後面的頁：第一列就是內文，也接", () => {
    const m = mount(screen("  瀏覽 第 2/5 頁 ( 40%)  目前顯示: 第 23~45 行  (y)回應"), off);
    select(m, 0, 0, 5, 2);
    expect(own()).toEqual([A1 + A2 + "上一頁接下來的段落", B1 + "尾巴"]);
  });
  test("第一頁的前四列是檔頭，不接；認不出狀態列 ⇒ 原樣", () => {
    let m = mount(screen("  瀏覽 第 1/5 頁 ( 20%)  目前顯示: 第 01~23 行  (y)回應"), off);
    select(m, 0, 0, 5, 2);
    expect(own()).toEqual([A1, A2, "上一頁接下來的段落", B1 + "尾巴"]);
    unmountAll();
    m = mount(screen("您覺得這篇文章 1.值得推薦 2.給它噓聲"), off);
    const sel = select(m, 0, 0, 5, 2);
    expect(readSelectionText()).toBe(sel.toString());
  });
});

// 瀏覽器給的字可能長得不一樣（多一行、少一行）：純函式的邊界。
describe("joinSelectedLines", () => {
  const lines = [L(A1), L(A2), L("尾巴"), L(A1), L("別段")];
  const texts = [A1, A2, "尾巴", A1, "別段"];
  const marked = [{ paragraph: [78, 78, 0] }, null, null, { paragraph: [78, 0] }, null];
  const run = (text, start = null, end = null) => joinSelectedLines(text, { lines, texts, marked, start, end });

  test("中間多出一行的地方不接，其餘照接", () => {
    expect(run([A1, "多的", A2, "尾巴", A1, "別段"].join("\n"))).toBe([A1, "多的", A2 + "尾巴", A1 + "別段"].join("\n"));
  });
  test("段落最後一列的字變了 ⇒ 接到它前面為止", () => {
    expect(run([A1, A2, "變了", A1, "別段"].join("\n"))).toBe([A1 + A2, "變了", A1 + "別段"].join("\n"));
  });
  test("從列尾的空白開始選：第一個換行留著，後面照接", () => {
    expect(run(["  ", A2, "尾巴"].join("\n"), 0, 2)).toBe(["  ", A2 + "尾巴"].join("\n"));
  });
  test("頭尾不在那一列時，只有一部分相同不算", () => {
    expect(run([A1.slice(5), A2.slice(0, 5)].join("\n"), 1, 1)).toBe([A1.slice(5), A2.slice(0, 5)].join("\n"));
  });
  test("最後一行後面補滿的空白照舊", () => {
    expect(run(A1 + "\u00a0\u00a0\n" + A2 + "\u00a0\n尾巴\u00a0\u00a0")).toBe(A1 + A2 + "尾巴\u00a0\u00a0");
  });
});
