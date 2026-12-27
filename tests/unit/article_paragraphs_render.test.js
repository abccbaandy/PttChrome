// @unit-env browser
// 接回一段的段落畫出來的樣子（render/screen.js 的 .articleParagraph、main.css）。判斷規則在
// article_paragraphs.test.js。鎖：①真樣式下下一列的字接在上一列後面，不另起一行②每一列照舊是自己的
// bbsrow、列號與欄位不變（閱讀位置、選取、跳列都靠它）③往下累積時上面的東西不動④找字跨得過接合處
// ⑤關掉開關、桌機跟原本一樣。
import mainCss from "../../src/css/main.css?raw";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { row, seg, link, color, SCENARIOS } from "./helpers/screen_fixtures";
import { scanMatches } from "../../src/js/article_find";
import { commentCardCopyText } from "../../src/render/comment_card";
import {
  headRow,
  moreRow,
  pad80,
  cellWidth,
  wrapRows,
  THEME_NAMES,
} from "./helpers/modern_comment_rows";
import SEED from "../../tools/ptt-test-site/comments.json";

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
  return {
    ...easy,
    lines,
    enhance: { ...easy.enhance, commentCards: reflow, joinParagraphs },
  };
}
function mount(lines, joinParagraphs, reflow = true) {
  const m = mountScreen(props(lines, joinParagraphs, reflow));
  if (reflow) m.root.classList.add("mobileReflow");
  Object.assign(m.root.style, {
    width: "400px",
    fontSize: "20px",
    lineHeight: "20px",
  });
  return m;
}
const rowNode = (m, r) =>
  m.container.querySelector(`span[type="bbsrow"][srow="${r}"]`);
const line = (m, r) =>
  m.container.querySelector(`[data-type="bbsline"][data-row="${r}"]`);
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
  expect(
    [...blocks[0].querySelectorAll("[srow]")].map((e) =>
      e.getAttribute("srow"),
    ),
  ).toEqual(["4", "5", "6"]);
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
  expect(
    Math.abs(
      charRect(rowNode(m, 5), false).left - charRect(rowNode(m, 4), true).right,
    ),
  ).toBeLessThan(2);
  expect(charRect(rowNode(m, 7), false).top).toBeGreaterThan(
    charRect(rowNode(m, 6), true).top + 10,
  );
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
  const text = sel
    .toString()
    .split("\n")
    .map((s) => s.trimEnd())
    .filter(Boolean);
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
  const m = mount([
    ...LINES.slice(0, 5),
    row(seg("看圖 "), link("https://i.imgur.com/abcdefg.jpg")),
    L("圖下面的字"),
  ]);
  const block = m.container.querySelector(".articleParagraph");
  const slot = block.querySelector(".inlinePreviewSlot");
  expect(slot).not.toBeNull();
  expect(slot.getBoundingClientRect().top).toBeGreaterThan(
    charRect(line(m, 5), true).top + 10,
  );
  expect(
    Math.abs(
      slot.getBoundingClientRect().width - block.getBoundingClientRect().width,
    ),
  ).toBeLessThan(1);
  expect(block.contains(rowNode(m, 6))).toBe(false);
});

test("關掉開關、或不是手機換行版面：每一列自己一個節點，整列 80 格照畫", () => {
  for (const [on, reflow] of [
    [false, true],
    [true, false],
  ]) {
    const m = mount(LINES, on, reflow);
    expect(m.container.querySelector(".articleParagraph")).toBeNull();
    expect(line(m, 4).textContent).toHaveLength(39 + 2);
    expect(rowNode(m, 5).getBoundingClientRect().top).toBeGreaterThan(
      charRect(rowNode(m, 4), true).top + 10,
    );
    unmountAll();
  }
});

// 新格式的長留言（js/comment_paragraphs.js，規則在 comment_paragraphs.test.js）。素材＝測試站的種子。
describe("留言", () => {
  // 畫面上的段落：同一個 .commentParagraph 的列照順序相連，其餘一列一段。
  const paragraphs = (m) => {
    const out = [];
    for (const el of m.container.querySelectorAll(
      "[data-pusher] .commentCardText",
    )) {
      const block = el.closest(".commentParagraph");
      const floor = Number(
        el.closest("[data-pusher]").getAttribute("data-pusher-floor"),
      );
      const text = el
        .querySelector('[data-type="bbsline"]')
        .textContent.replace(/\u00a0/g, " ");
      const last = out[out.length - 1];
      if (block && last && last.block === block) last.text += text;
      else out.push({ block, floor, text });
    }
    return out.map((o) => `${o.floor} ${o.text.trimEnd()}`);
  };
  const T = "12/24 10:00";
  // 經典醒目的原 PO：不寫帳號，第二行起跟內文一樣。
  const right = (text, no) => {
    const tail = `${T} #${no}`;
    return text + " ".repeat(80 - cellWidth(text) - tail.length) + tail;
  };
  const rowsOf = (th, comments) =>
    comments.flatMap(({ user, text }, i) =>
      wrapRows(text).map((t, k) => {
        if (th === "classic" && user === SEED.author)
          return k ? pad80(t) : right(t, i + 1);
        return k ? moreRow(th, user, t) : headRow(th, user, t, T, i + 1);
      }),
    );
  const screen = (th, comments) =>
    [
      pad80(`作者  ${SEED.author} (Bob)`),
      pad80("標題  [測試] 留言區"),
      pad80("時間  Thu Dec 24 10:00:00 2026"),
      pad80(""),
      pad80("內文"),
      ...rowsOf(th, comments),
    ].map((t) => L(t));
  const cprops = (lines, on = true) => {
    const p = props(lines, on);
    return {
      ...p,
      enhance: {
        ...p.enhance,
        modernCommentCards: true,
        blacklist: new Set(),
        articleAuthor: SEED.author,
      },
    };
  };
  const mountC = (lines, on) => {
    const m = mount(lines);
    m.update(cprops(lines, on));
    return m;
  };
  const cell = (m, floor, more = "") =>
    m.container.querySelector(`[data-pusher-floor="${floor}"]${more}`);
  const LONG =
    SEED.comments.findIndex((c) => c.text.startsWith("上禮拜剛帶")) + 1;

  test.each(THEME_NAMES)(
    "樣式 %s：每一則接起來的段落＝原文；認不出的續行不接",
    (th) => {
      const m = mountC(
        screen(
          th,
          SEED.comments.map((c) =>
            c.deleted || c.removed ? { ...c, text: "留言已刪除" } : c,
          ),
        ),
      );
      // 經典醒目的原 PO 只認得出第一列；12 個字的帳號又寫滿第一列時放不下樓號，整則認不出。
      const shown = new Set(
        [...m.container.querySelectorAll("[data-pusher-floor]")].map((n) =>
          Number(n.getAttribute("data-pusher-floor")),
        ),
      );
      expect(shown.size).toBeGreaterThanOrEqual(SEED.comments.length - 1);
      expect(paragraphs(m)).toEqual(
        SEED.comments.flatMap((c, i) => {
          if (!shown.has(i + 1)) return [];
          const text = c.deleted || c.removed ? "留言已刪除" : c.text;
          const lines =
            th === "classic" && c.user === SEED.author
              ? wrapRows(text).slice(0, 1)
              : text.split("\n");
          return lines.map((t) => `${i + 1} ${t.trimEnd()}`);
        }),
      );
      // 認不出是留言的列（經典醒目的原 PO）自己一列，不在任何一段裡。
      const loose = [
        ...m.container.querySelectorAll(
          '.articleParagraph [type="bbsrow"]:not([data-pusher])',
        ),
      ];
      expect(loose).toEqual([]);
      // 帳號、樓號、時間那一行只在第一列，內容從下一行開始。
      const head = cell(m, LONG)
        .querySelector(".commentCardHead")
        .getBoundingClientRect();
      expect(
        charRect(cell(m, LONG).querySelector(".commentCardText"), false).top,
      ).toBeGreaterThanOrEqual(head.bottom - 2);
      // 下一列的字接在上一列後面。
      const text = cell(m, LONG)
        .closest(".commentParagraph")
        .querySelectorAll(".commentCardText");
      const a = charRect(text[0], true);
      const b = charRect(text[1], false);
      expect(
        Math.abs(b.top - a.top) < 2
          ? Math.abs(b.left - a.right) < 2
          : b.top - a.top < 30,
      ).toBe(true);
    },
  );

  test("複製推文：按在哪一列都是整則，自己換行的照樣分行；關掉開關也是整則", () => {
    const lines = screen("simple", SEED.comments);
    const m = mountC(lines);
    const want = SEED.comments[LONG - 1].text;
    const rows = m.container.querySelectorAll(
      `[data-pusher-floor="${LONG}"] .commentCardText`,
    );
    for (const el of [cell(m, LONG).querySelector(".commentCardHead"), ...rows])
      expect(commentCardCopyText(el)).toEqual({
        line: want,
        all: want,
        count: 1,
      });
    m.update(cprops(lines, false));
    expect(m.container.querySelector(".commentParagraph")).toBeNull();
    expect(commentCardCopyText(cell(m, LONG, "[data-pusher-cont]")).line).toBe(
      wrapRows(want)
        .map((t) => t.trimEnd())
        .join("\n"),
    );
  });

  test("找字、直接在畫面上選：跨過接合處也連著", () => {
    const m = mountC(screen("aligned", SEED.comments));
    const want = SEED.comments[LONG - 1].text;
    const cut = wrapRows(want)[0].length;
    const across = want.slice(cut - 4, cut + 4);
    const hits = scanMatches(m.container, across);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].range.toString()).toBe(across);
    expect(
      hits[0].rowEl
        .closest("[data-pusher-floor]")
        .getAttribute("data-pusher-floor"),
    ).toBe(String(LONG));
    const texts = cell(m, LONG)
      .closest(".commentParagraph")
      .querySelectorAll(".commentCardText");
    const range = document.createRange();
    range.setStartBefore(texts[0]);
    range.setEndAfter(texts[texts.length - 1]);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    expect(
      sel
        .toString()
        .replace(/\u00a0/g, " ")
        .trimEnd(),
    ).toBe(want.split("\n")[0]);
    sel.removeAllRanges();
  });

  test("一頁一頁進來：斷在留言中間再接下去，已經看得到的字不動", () => {
    const lines = screen("simple", SEED.comments.slice(0, LONG));
    const from = lines.length - wrapRows(SEED.comments[LONG - 1].text).length;
    for (let cut = from + 1; cut < lines.length; ++cut) {
      const m = mountC(lines.slice(0, cut));
      Object.assign(m.root.style, { height: "200px", overflow: "auto" });
      m.root.scrollTop = m.root.scrollHeight;
      const at = () => [
        m.root.scrollTop,
        charRect(rowNode(m, cut - 1).querySelector(".commentCardText"), false)
          .top,
      ];
      const before = at();
      m.update(cprops(lines));
      const after = at();
      expect(after[0], `斷在第 ${cut} 列`).toBe(before[0]);
      expect(Math.abs(after[1] - before[1]), `斷在第 ${cut} 列`).toBeLessThan(
        1,
      );
      unmountAll();
    }
  });

  // 同一個人連續幾則（comment_merge.applyModernSameAuthor）：第二則起不再畫帳號那一行，右邊寫樓號與時間。
  describe("同一個人連續幾則合成一塊", () => {
    const withMerge = (lines, over = {}) => {
      const p = cprops(lines);
      return {
        ...p,
        enhance: {
          ...p.enhance,
          mergeSameAuthorComments: true,
          mergedCommentEachTime: true,
          ...over,
        },
      };
    };
    const marks = (m) =>
      [...m.container.querySelectorAll(".commentCardFollow")].map((n) =>
        n.querySelector(".commentCardFollowMark").getAttribute("data-time"),
      );
    const RUNS = [4, 5, 17, 23]; // 種子裡 dave 連三則、原 PO 連兩則、carol88 連兩則

    test.each(THEME_NAMES)(
      "樣式 %s：第二則起標樓號與時間，字一個都沒少；關掉合併就照舊",
      (th) => {
        const lines = screen(th, SEED.comments);
        const m = mountC(lines);
        const before = paragraphs(m);
        expect(marks(m)).toEqual([]);
        m.update(withMerge(lines));
        // 經典醒目的原 PO 第二行起認不出是留言 ⇒ 中間隔著內文，不算連續。
        expect(marks(m)).toEqual(
          RUNS.filter((n) => !(th === "classic" && n === 17)).map(
            (n) => `#${n} 10:00`,
          ),
        );
        expect(paragraphs(m)).toEqual(before);
        m.update(withMerge(lines, { mergedCommentEachTime: false }));
        expect(marks(m)[0]).toBe("#4");
        m.update(withMerge(lines, { commentFilter: "dave" }));
        expect(marks(m)).toEqual([]);
        m.update(cprops(lines));
        expect(marks(m)).toEqual([]);
      },
    );

    test("樓號與時間跟第一行字同一行、靠右，兩則之間沒有分隔線；複製只拿到那一則", () => {
      const lines = screen("simple", SEED.comments);
      const m = mountC(lines);
      m.update(withMerge(lines));
      const card = cell(m, 4);
      expect(card.querySelector(".commentCardHead")).toBeNull();
      const mark = card
        .querySelector(".commentCardFollowMark")
        .getBoundingClientRect();
      const first = charRect(card.querySelector(".commentCardText"), false);
      expect(Math.abs(mark.top - first.top)).toBeLessThan(6);
      expect(card.getBoundingClientRect().right - mark.right).toBeLessThan(2);
      expect(getComputedStyle(card).boxShadow).toBe("none");
      expect(getComputedStyle(cell(m, 3)).boxShadow).not.toBe("none");
      const text = SEED.comments[3].text;
      expect(commentCardCopyText(card)).toEqual({
        line: text,
        all: text,
        count: 1,
      });
      // 上一則緊接著，中間不多出空的一行。
      expect(
        card.getBoundingClientRect().top -
          cell(m, 3).getBoundingClientRect().bottom,
      ).toBeLessThan(1);
    });

    test("接成一段的長留言也一樣；黑名單藏掉中間的人就連起來", () => {
      const long = SEED.comments[LONG - 1];
      const talk = [
        { user: "amy", text: "短的" },
        { user: "dave", text: "插話" },
        { user: "amy", text: long.text },
      ];
      const lines = screen("aligned", talk);
      const m = mountC(lines);
      m.update(withMerge(lines, { blacklist: new Set(["dave"]) }));
      expect(marks(m)).toEqual(["#3 10:00"]);
      const block = cell(m, 3).closest(".commentParagraph");
      expect(block.classList.contains("commentParagraphFollow")).toBe(true);
      expect(getComputedStyle(block).boxShadow).toBe("none");
      const mark = block
        .querySelector(".commentCardFollowMark")
        .getBoundingClientRect();
      expect(Math.abs(mark.top - charRect(block, false).top)).toBeLessThan(6);
    });
  });

  test("一段中間那一列有圖片連結：預覽排在那一列下面，後面的字照樣看得到", () => {
    const url = "https://i.imgur.com/abcdefg.jpg";
    const text =
      `看圖 ${url} 這張拍得很好，` + "後面還有很多字要寫，".repeat(6) + "結束";
    const texts = rowsOf("simple", [{ user: "amy", text }]);
    const lines = [
      ...screen("simple", []),
      row(
        seg("amy: 看圖 "),
        link(url),
        seg(texts[0].slice(texts[0].indexOf(url) + url.length)),
      ),
      ...texts.slice(1).map((t) => L(t)),
    ];
    const m = mountC(lines);
    const block = m.container.querySelector(".commentParagraph");
    const slot = block
      .querySelector(".inlinePreviewSlot")
      .getBoundingClientRect();
    const rows = block.querySelectorAll(".commentCardText");
    expect(slot.top).toBeGreaterThan(
      charRect(rows[0].querySelector('[data-type="bbsline"]'), true).top,
    );
    expect(charRect(rows[1], false).top).toBeGreaterThanOrEqual(
      slot.bottom - 2,
    );
    expect(slot.width).toBeGreaterThan(
      block.getBoundingClientRect().width * 0.9,
    );
  });
});
