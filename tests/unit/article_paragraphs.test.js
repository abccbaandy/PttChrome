// 被 PTT 切成好幾列的段落接回一段：判斷規則、一段的標註、逐頁累積（src/js/article_paragraphs.js，
// 規則說明 docs/article-paragraphs.md）。畫出來的樣子在 article_paragraphs_render.test.js。
import { row, seg, link, color } from "./helpers/screen_fixtures";
import { paragraphKeeps, rowFacts, rowsJoin, scanRows } from "../../src/js/article_paragraphs";
import { rowToText } from "../../src/js/comment_parse";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { annotationsKey, sameKey, spliceShape } from "../../src/js/screen_annotate_cache";
import { setListenerErrorPolicy } from "../../src/js/event";

const facts = (cells) => rowFacts(cells, rowToText(cells));
const joins = (a, b) => rowsJoin(facts(a), facts(b));
// 補中文字到剛好 width 格（差一格時補一個半形字）。
const fill = (head, width) => {
  let w = 0;
  for (const c of head) w += c.charCodeAt(0) > 0x7f ? 2 : 1;
  return head + "字".repeat(Math.floor((width - w) / 2)) + ((width - w) % 2 ? "x" : "");
};
const L = (text, c) => row(seg(text, c));
const FULL = fill("", 78);

describe("兩列要不要接", () => {
  test.each([
    ["中文寫滿 78 格", FULL, "接下來的字"],
    ["中文寫到 77 格（放不下一個全形字）", fill("a", 77), "接下來"],
    ["76 格＋全形字", fill("", 76), "接下來"],
    ["行首縮排的段落第一列", fill("　　", 78), "第二列沒有縮排"],
    ["英文單字放不下（算整個字）", fill("", 66) + " the", "international news"],
    ["下一列是小數開頭（不是條列）", FULL, "1.5 倍的傷害"],
    ["中間夾一個數字", fill("2026 年有 3 件事", 78), "後面"],
  ])("接：%s", (_, a, b) => {
    expect(joins(L(a), L(b))).toBe(true);
  });

  test.each([
    ["作者自己提早換行", fill("", 74), "下一段"],
    ["英文字放得下", fill("", 70), "the end"],
    ["表格（連續空白）", fill("2330  台積電   1000  ", 78), "2317 鴻海"],
    ["表格（數字欄）", fill("2330 1000 25 3.5 99 ", 78), "2317 鴻海"],
    ["以網址結尾", fill("", 40) + "https://example.com/aaaaaaaaaaaaaaaaaa", "後面"],
    ["下一列是網址", FULL, "https://example.com/a"],
    ["分隔線", "=".repeat(78), "後面"],
    ["下一列有分隔線", FULL, "--------------------"],
    ["條列：數字", FULL, "2. 第二點"],
    ["條列：全形頓號", FULL, "2、 第二點"],
    ["條列：數字後面沒有空白", FULL, "2.第二點"],
    ["條列：頓號後面沒有空白", FULL, "二、第二點"],
    ["條列：括號數字", FULL, "(2) 第二點"],
    ["條列：Markdown 的圓點", FULL, "• 第二點"],
    ["條列：減號", FULL, "- 第二點"],
    ["下一列半形縮排", FULL, "  縮排"],
    ["下一列全形縮排", FULL, "　　新段落"],
    ["上一列是引言", fill(": ", 78), "回文"],
    ["下一列是引言", FULL, ": 引言"],
    ["下一列是 > 引言", FULL, "> 引言"],
    ["推文", fill("推 abc: ", 78), "後面"],
    ["下一列是推文", FULL, "→ abc: 推文"],
    ["系統列", FULL, "※ 編輯: abc"],
    ["空列", FULL, ""],
    ["框線", fill("│ ", 78), "後面"],
  ])("不接：%s", (_, a, b) => {
    expect(joins(L(a), L(b))).toBe(false);
  });

  test("有底色、閃爍不接；字有顏色照接", () => {
    expect(joins(L(FULL, color(7, 4)), L("後面"))).toBe(false);
    expect(joins(L(FULL), L("後面", color(7, 4)))).toBe(false);
    expect(joins(L(FULL, color(7, 0, true)), L("後面"))).toBe(false);
    expect(joins(row(seg(fill("", 40)), seg(fill("", 38), color(11, 0))), L("後面", color(11, 0)))).toBe(true);
  });

  test("列裡有連結 ⇒ 後面不接（預覽圖要放在那一列下面），前面照接", () => {
    const url = "https://example.com/a.jpg";
    const withLink = row(seg("看 "), link(url), seg(" " + fill("", 78 - 4 - url.length)));
    expect(joins(withLink, L("後面"))).toBe(false);
    expect(joins(L(FULL), withLink)).toBe(true);
  });
});

describe("接起來的地方要不要空白（keeps＝每一列留幾格）", () => {
  const keeps = (...rows) => paragraphKeeps(rows.map(facts), 80);
  const words = (n) => "word ".repeat(16).slice(0, n);
  test("中文直接相連；最後一列整列照舊", () => {
    expect(keeps(L(FULL), L("後面"))).toEqual([78, 0]);
    expect(keeps(L(fill("a", 77)), L("後面"))).toEqual([77, 0]);
  });
  test("英文：折在空白的留一格，硬切在單字中間的不留", () => {
    // 77 格就換行：第 78 格是被去掉的空白。
    expect(keeps(L(fill("", 74) + " ab"), L("cdef"))).toEqual([78, 0]);
    // 寫滿 78 格：pmore 逐字元硬折。
    expect(keeps(L(fill("", 74) + " abc"), L("def ghi"))).toEqual([78, 0]);
  });
  test("英文剛好寫滿 78 格，但同一段有更短的列 ⇒ 照字折的，留空白", () => {
    const full = words(74) + "abcd"; // 78 格
    const short = words(69) + "abc"; // 72 格
    expect(rowToText(L(full)).trimEnd()).toHaveLength(78);
    expect(keeps(L(full), L(short), L("something"))).toEqual([79, 73, 0]);
    // 整列就是一個太長的字：硬切。
    expect(keeps(L("a".repeat(78)), L(short), L("something"))).toEqual([78, 73, 0]);
  });
  test("標點、括號旁邊不補空白", () => {
    expect(keeps(L(fill("", 73) + " abc"), L(", then"))).toEqual([77, 0]);
    expect(keeps(L(fill("", 73) + " ab("), L("then"))).toEqual([77, 0]);
  });
  test("pmore 的折行符號不畫，它前面的空白留著；一般白字的反斜線是文章的字", () => {
    const mark = seg("\\", color(15, 0));
    expect(keeps(row(seg(FULL), mark), L("後面"))).toEqual([78, 0]);
    expect(keeps(row(seg(fill("", 74) + "abc "), mark), L("def"))).toEqual([78, 0]);
    expect(keeps(row(seg(FULL + "\\")), L("後面"))).toEqual([79, 0]);
  });
  test("pmore 切成「截斷」（列尾亮白的 >）⇒ 不接；一般白字的 > 照接", () => {
    expect(joins(row(seg(FULL), seg(">", color(15, 0))), L("後面"))).toBe(false);
    expect(joins(row(seg(FULL + ">")), L("後面"))).toBe(true);
  });
});

test("檔頭、簽名檔分隔「--」之後、引言的折行續行都不參加", () => {
  const cyan = color(6, 0);
  const lines = [
    L(FULL), L(FULL), L(FULL), L(FULL),
    L(FULL), L("內文"),
    L(fill(": ", 78), cyan), L(FULL, cyan), L("續行尾巴", cyan),
    L("回文"),
    L("--"), L(FULL), L("簽名檔"),
  ];
  const { facts: f } = scanRows(lines, lines.map(rowToText), null);
  expect(f.map((x) => !!x)).toEqual([
    false, false, false, false, true, true, false, false, false, true, false, false, false,
  ]);
});

// ---- 標註層 ----
const ENHANCE = {
  blacklist: new Set(), titleBlacklist: [], showFloorNumbers: true, mergeSameAuthorComments: true,
  autoFixUrl: true, bareDomainLink: true, commentCards: true, joinParagraphs: true,
  pageState: 3, easyReading: true, dropHidden: true, stableRows: true, quoteCollapse: true, articleId: 1,
};
const HEAD = [L("作者  a (b) 看板  Test"), L("標題  t"), L("時間  Sat Aug  9 22:00:00 2026"), L("")];
const calc = (lines, over, reuse = null, shape = null, caption = null) =>
  computeAnnotations(lines, { ...ENHANCE, ...over }, caption, false, {}, {}, {}, reuse, shape);
// 逐列：P＝段落第一列、.＝併進段落、空白＝自己一列。
const shapeOf = (r, n) =>
  Array.from({ length: n }, (_, i) => {
    const a = r.annotations[i];
    return a && a.paragraph ? "P" : a && a.mergedIntoParagraph ? "." : " ";
  }).join("");

describe("標註", () => {
  const lines = [...HEAD, L(FULL), L(FULL), L("尾巴"), L("短句"), L(FULL), L("另一段")];
  test("一段標在第一列，緊接的另一段分開", () => {
    const r = calc(lines);
    expect(shapeOf(r, lines.length)).toBe("    P.. P.");
    expect(r.annotations[4].paragraph).toEqual([78, 78, 0]);
  });
  test("關掉開關、不是手機換行版面、反向讀取接合中 ⇒ 一列都不標", () => {
    const none = " ".repeat(lines.length);
    expect(shapeOf(calc(lines, { joinParagraphs: false }), lines.length)).toBe(none);
    expect(shapeOf(calc(lines, { commentCards: false }), lines.length)).toBe(none);
    expect(shapeOf(calc(lines, { reverseJunction: 8 }), lines.length)).toBe(none);
  });
  test("切開關會換快取鍵", () => {
    const key = (on) => annotationsKey({ enhance: { ...ENHANCE, joinParagraphs: on }, lineCount: 5 });
    expect(sameKey(key(true), key(false))).toBe(false);
  });
  test("圖文並排用掉的說明列不接", () => {
    const l = [...HEAD, row(link("https://i.imgur.com/a.jpg")), L(FULL), L("說明的後半"), L("")];
    expect(shapeOf(calc(l), l.length)).toBe("     P. ");
    expect(shapeOf(calc(l, {}, null, null, "imageFirst"), l.length)).toBe(" ".repeat(l.length));
  });
  test("算到一半出錯 ⇒ 這一幀照原樣一列一列畫（正式版）", () => {
    const bad = lines.slice();
    bad[5] = bad[5].slice();
    // 只在段落判斷時才讀得到的欄位出錯：讓 blink 的讀取丟例外。
    const c = bad[5][0];
    bad[5][0] = { ...c, getColor: () => Object.defineProperty({ ...c.getColor() }, "blink", { get() { throw new Error("x"); } }) };
    const errors = [];
    const prev = setListenerErrorPolicy({ strict: false, onError: (e) => errors.push(e.type) });
    try {
      expect(shapeOf(calc(bad), bad.length)).toBe(" ".repeat(bad.length));
    } finally {
      setListenerErrorPolicy(prev);
    }
    expect(errors).toEqual(["articleParagraphs"]);
  });
});

describe("逐頁往後接", () => {
  // 段落、跨行網址（別的前沿規則會落在段落中間）、引言、空行、推文混在一起。
  const article = [...HEAD];
  for (let i = 0; i < 40; ++i) {
    for (let k = 0; k < (i * 7) % 6; ++k) article.push(L(FULL));
    if (i % 5 === 0) {
      const left = "https://www.ptt.cc/bbs/Test/M.17880" + (10000 + i) + ".A.";
      article.push(L(fill("看 ", 78 - left.length) + left), L("ABC.html"));
    } else article.push(L("第 " + i + " 段結尾"));
    if (i % 4 === 0) for (let q = 0; q < i % 9; ++q) article.push(L(fill(": 引", 78), color(6, 0)), L("續", color(6, 0)));
    if (i % 3 === 0) article.push(L(""));
  }
  article.push(L("--"));
  for (let i = 0; i < 60; ++i) article.push(L("推 abc" + (i % 7) + ": 推文" + " ".repeat(50) + "08/09 22:10"));

  const step = (prev, lines) =>
    calc(lines, {}, prev && prev.r.cache, prev && spliceShape(prev.lines, lines));

  // 每頁 1 列要重算幾百次整篇，拆成工作量差不多的三段：一條跑完在開著 coverage 的忙碌機器上會超過 5 秒。
  test.each([
    [1, 0, 0.6],
    [1, 0.6, 0.82],
    [1, 0.82, 1],
    [7, 0, 1],
    [22, 0, 1],
  ])("每頁 %i 列（全文的 %f～%f）：跟整篇重算一樣，快路徑的前綴沿用同一批物件", (size, a, b) => {
    let prev = null;
    let fast = 0;
    const last = Math.floor(article.length * b);
    for (let end = Math.max(10, Math.floor(article.length * a)); end <= last; end += size) {
      const lines = article.slice(0, end);
      const r = step(prev, lines);
      const ref = calc(lines);
      expect(shapeOf(r, end)).toBe(shapeOf(ref, end));
      for (let i = 0; i < end; ++i)
        if (r.annotations[i] && r.annotations[i].paragraph)
          expect(r.annotations[i].paragraph).toEqual(ref.annotations[i].paragraph);
      if (r.stablePrefix) {
        ++fast;
        expect(end - r.stablePrefix).toBeLessThan(size + 70); // 推文 run 最多幾則、段落最多幾列
        for (let i = 0; i < r.stablePrefix; ++i)
          if (r.annotations[i] !== prev.r.annotations[i]) expect(i).toBe("沿用同一個物件");
      }
      prev = { lines, r };
    }
    // 快路徑要等圖文分組定型（掃到推文）才走 ⇒ 只有內文的第一段沒有。
    if (b > 0.6) expect(fast).toBeGreaterThan(0);
  });

  test("上一頁最後一列跟新的一列接起來；沒變的段落是同一個物件", () => {
    const all = [...HEAD, L(FULL), L("第一段"), L(FULL), L(FULL), L("第二段"), L("結尾")];
    const a = { lines: all.slice(0, 7) };
    a.r = calc(a.lines);
    expect(shapeOf(a.r, 7)).toBe("    P. ");
    const b = { lines: all.slice(0, 8) };
    b.r = step(a, b.lines);
    expect(shapeOf(b.r, 8)).toBe("    P.P.");
    expect(b.r.annotations[4]).toBe(a.r.annotations[4]);
    const c = { lines: all };
    c.r = step(b, c.lines);
    expect(shapeOf(c.r, 10)).toBe("    P.P.. ");
    // 沒有往下長的那一段不換物件（節點不重建）。
    const d = step(c, all.concat([L("再一列")]));
    expect(d.annotations[6]).toBe(c.r.annotations[6]);
  });
});
