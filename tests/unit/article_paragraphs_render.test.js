// @unit-env browser
// 接回一段的段落畫出來的樣子（render/screen.js 的 .articleParagraph、main.css）。判斷規則在
// article_paragraphs.test.js。鎖：①真樣式下下一列的字接在上一列後面，不另起一行②每一列照舊是自己的
// bbsrow、列號與欄位不變（閱讀位置、選取、跳列都靠它）③往下累積時上面的東西不動④找字跨得過接合處
// ⑤關掉開關、桌機跟原本一樣。
import mainCss from "../../src/css/main.css?raw";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, link, color, SCENARIOS } from "./helpers/screen_fixtures";
import { scanMatches } from "../../src/js/article_find";

let style;
beforeAll(() => {
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => unmountAll());

const easy = SCENARIOS.find((s) => s.name === "article_easy_reading");
const FULL = "一二三四五六七八九十".repeat(4).slice(0, 39); // 39 個全形字＝78 格
const L = (text, c) => row(seg(text, c));
// 列 4～6 一段、7～8 緊接的另一段、9 短句。
const LINES = [
  ...easy.lines.slice(0, 4),
  L(FULL),
  L(FULL),
  L("甲段結尾"),
  row(seg(FULL.slice(0, 20)), seg(FULL.slice(20), color(11, 0))),
  row(seg("乙段"), seg("接續", color(11, 0))),
  L("自己一列"),
];

function props(lines, joinParagraphs = true, reflow = true) {
  return { ...easy, lines, enhance: { ...easy.enhance, commentCards: reflow, joinParagraphs } };
}
function mount(lines, joinParagraphs, reflow = true) {
  const m = mountScreen(props(lines, joinParagraphs, reflow));
  if (reflow) m.root.classList.add("mobileReflow");
  Object.assign(m.root.style, { width: "400px", fontSize: "20px", lineHeight: "20px" });
  return m;
}
const rowNode = (m, r) => m.container.querySelector(`span[type="bbsrow"][srow="${r}"]`);
const line = (m, r) => m.container.querySelector(`[data-type="bbsline"][data-row="${r}"]`);
// 這一列第一個／最後一個看得見的字的方框。
function charRect(node, last) {
  const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const chars = [];
  for (let t = w.nextNode(); t; t = w.nextNode())
    for (let i = 0; i < t.length; ++i) if (t.data[i].trim()) chars.push([t, i]);
  const [t, i] = chars[last ? chars.length - 1 : 0];
  const r = document.createRange();
  r.setStart(t, i);
  r.setEnd(t, i + 1);
  return r.getBoundingClientRect();
}

test("同一段的字接在一起排滿；列號、欄位照舊；緊接的另一段另起一行", () => {
  const m = mount(LINES);
  const blocks = m.container.querySelectorAll(".articleParagraph");
  expect(blocks).toHaveLength(2);
  expect([...blocks[0].querySelectorAll("[srow]")].map((e) => e.getAttribute("srow"))).toEqual(["4", "5", "6"]);
  // 一行 20 個全形字，每列 39 個字 ⇒ 下一列從上一列最後一行的尾巴接下去。
  for (const r of [5, 6, 8]) {
    const end = charRect(rowNode(m, r - 1), true);
    const start = charRect(rowNode(m, r), false);
    const sameLine = Math.abs(start.top - end.top) < 2;
    if (sameLine) expect(Math.abs(start.left - end.right)).toBeLessThan(2);
    // 上一列剛好排到行尾：換到緊接著的下一行行首。
    else expect(start.top - end.top).toBeLessThan(22);
  }
  // 39＋39＋4 ＝ 82 個字、一行 20 個 ⇒ 5 行；不接的話是 2＋2＋1 行但每列尾巴空一截。
  expect(Math.abs(charRect(rowNode(m, 5), false).left - charRect(rowNode(m, 4), true).right)).toBeLessThan(2);
  expect(charRect(rowNode(m, 7), false).top).toBeGreaterThan(charRect(rowNode(m, 6), true).top + 10);
  expect(line(m, 5).textContent).toBe(FULL);
  // 中間有顏色的字，顏色還在。
  expect(line(m, 7).querySelector(".q11").textContent).toBe(FULL.slice(20));
});

test("選取整段：段落中間沒有換行，兩段之間有", () => {
  const m = mount(LINES);
  const sel = window.getSelection();
  sel.removeAllRanges();
  const r = document.createRange();
  r.setStartBefore(rowNode(m, 4));
  r.setEndAfter(rowNode(m, 8));
  sel.addRange(r);
  const text = sel.toString().split("\n").map((s) => s.trimEnd()).filter(Boolean);
  sel.removeAllRanges();
  expect(text).toEqual([FULL + FULL + "甲段結尾", FULL + "乙段接續"]);
});

test("找字：跨過接合處也找得到，位置算在開頭那一列；不同段不會接起來找", () => {
  const m = mount(LINES);
  const hits = scanMatches(m.container, FULL.slice(-3) + FULL.slice(0, 3));
  expect(hits.map((h) => h.rowEl.getAttribute("data-row"))).toEqual(["4"]);
  expect(hits[0].range.toString()).toBe(FULL.slice(-3) + FULL.slice(0, 3));
  expect(scanMatches(m.container, "甲段結尾" + FULL.slice(0, 2))).toEqual([]);
});

test("下一頁進來：最後一列跟新的列接起來，上面的節點與捲動位置不動", () => {
  const m = mount(LINES.slice(0, 5));
  Object.assign(m.root.style, { height: "60px", overflow: "auto" });
  m.root.scrollTop = 40;
  // 量字的位置：行內元素的 offsetTop 是字的方框，跟區塊的差幾 px。
  const top = charRect(rowNode(m, 4), false).top;
  expect(m.container.querySelector(".articleParagraph")).toBeNull();
  m.update(props(LINES.slice(0, 8)));
  expect(m.container.querySelectorAll(".articleParagraph")).toHaveLength(1);
  expect(charRect(rowNode(m, 4), false).top).toBe(top);
  expect(m.root.scrollTop).toBe(40);
  const first = m.container.querySelector(".articleParagraph");
  m.update(props(LINES));
  expect(m.container.querySelectorAll(".articleParagraph")).toHaveLength(2);
  // 沒變的那一段是同一個節點。
  expect(m.container.querySelector(".articleParagraph")).toBe(first);
  expect(m.container.querySelectorAll('[srow="7"]')).toHaveLength(1);
});

test("段落最後一列有圖片連結：預覽在整段下面、滿寬", () => {
  const m = mount([...LINES.slice(0, 5), row(seg("看圖 "), link("https://i.imgur.com/abcdefg.jpg")), L("圖下面的字")]);
  const block = m.container.querySelector(".articleParagraph");
  const slot = block.querySelector(".inlinePreviewSlot");
  expect(slot).not.toBeNull();
  expect(slot.getBoundingClientRect().top).toBeGreaterThan(charRect(line(m, 5), true).top + 10);
  expect(Math.abs(slot.getBoundingClientRect().width - block.getBoundingClientRect().width)).toBeLessThan(1);
  expect(block.contains(rowNode(m, 6))).toBe(false);
});

test("關掉開關、或不是手機換行版面：每一列自己一個節點，整列 80 格照畫", () => {
  for (const [on, reflow] of [[false, true], [true, false]]) {
    const m = mount(LINES, on, reflow);
    expect(m.container.querySelector(".articleParagraph")).toBeNull();
    expect(line(m, 4).textContent).toHaveLength(39 + 2);
    expect(rowNode(m, 5).getBoundingClientRect().top).toBeGreaterThan(charRect(rowNode(m, 4), true).top + 10);
    unmountAll();
  }
});
