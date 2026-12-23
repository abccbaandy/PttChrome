// 新留言系統：留言中間可以有一個空行（nest commenttext.go#NormalizeComment），折行也不去空白（#WrapComment）
// ⇒ 續行可以是空的、可以以空白開頭。這些列都還是同一則，後半段不可以掉出去。
import { annotateComment, ModernCommentThread } from "../../src/js/comment_parse";
import { parseArticleLines } from "../../src/js/agent_parse";
import { analyzeArticle } from "../../src/js/article_tools";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { row, seg } from "./helpers/screen_fixtures";
import { headRow, moreRow, pad80, THEME_NAMES } from "./helpers/modern_comment_rows";

const HEAD = ["作者  nina (n) 看板 Test", "標題  t", "時間  Mon Sep  1 12:00:00 2026", "內文"];
const T = "12/23 10:00";
const annotate = (rows, over) => {
  const ctx = { blacklist: new Set(["baduser"]), modernThread: new ModernCommentThread(), ...over };
  return rows.map((t) => annotateComment(t, ctx));
};
const enhance = (over) => ({
  blacklist: new Set(["baduser"]),
  titleBlacklist: [],
  pageState: 3,
  easyReading: true,
  dropHidden: true,
  articleId: 1,
  ...over,
});
const compute = (texts, e, reuse) => computeAnnotations(texts.map((t) => row(seg(t))), e, null, false, {}, {}, {}, reuse || null, null);
const hiddenOf = (annotations, n) => Array.from({ length: n }, (_, i) => !!(annotations[i] && annotations[i].hidden));

describe.each(THEME_NAMES)("主題 %s", (th) => {
  const h = (u) => headRow(th, u, "第一段", T, 5);
  const m = (u, t) => moreRow(th, u, t);
  const blankMid = (u) => [h(u), m(u, ""), m(u, "第二段")];

  test("中間空一行 ⇒ 黑名單整則藏起來，空行也不留", () => {
    const rows = [...blankMid("baduser"), headRow(th, "gooduser", "別人", T, 6)];
    expect(hiddenOf(compute(rows, enhance()).annotations, 4)).toEqual([true, true, true, false]);
  });
  test("推文篩選：空行不把「略過 N 則」切成兩段", () => {
    const rows = [...blankMid("other"), headRow(th, "gooduser", "看得到", T, 6)];
    const a = compute(rows, enhance({ commentFilter: "gooduser" })).annotations;
    expect(hiddenOf(a, 4)).toEqual([true, true, true, false]);
    expect(a.map((x) => x && x.filterSkip)).toEqual([1, undefined, undefined, undefined]);
  });
  test("空行剛好在一頁的最後一列、下一頁才接上 ⇒ 結果跟一次算完一樣", () => {
    const rows = ["推 someone: 舊推文" + " ".repeat(49) + T, headRow(th, "gooduser", "早", T, 4), ...blankMid("baduser")];
    for (const cards of [false, true]) {
      const e = enhance({ commentCards: cards });
      const first = compute(rows.slice(0, 4), e);
      const next = compute(rows, e, first.cache);
      expect(next.stablePrefix).toBeGreaterThan(0); // 真的走增量快路徑
      expect(hiddenOf(next.annotations, 5)).toEqual([false, false, true, true, true]);
    }
  });
  test("續行以空白開頭 ⇒ 那一列與後面都算這一則", () => {
    expect(annotate([h("baduser"), m("baduser", " word wrapped"), m("baduser", "第三行")]).map((a) => !!(a && a.hidden))).toEqual([
      true,
      true,
      true,
    ]);
  });
  test("AI 助理讀文、文章工具側欄：空行後的段落還是留言", () => {
    const rows = [...HEAD, ...blankMid("gooduser"), m("gooduser", " 縮排")];
    const r = parseArticleLines(rows);
    expect(r.content).toBe("內文");
    expect(r.comments.map((c) => c.content)).toEqual(["第一段\n\n第二段\n 縮排"]);
    expect(parseArticleLines(rows.map((t) => t.trimEnd()))).toEqual(r);
    expect(analyzeArticle(rows, {}).comments.map((c) => c.content)).toEqual(["第一段 第二段 縮排"]);
  });
  test("下一則留言照樣分開", () => {
    const r = parseArticleLines([...HEAD, ...blankMid("gooduser"), headRow(th, "gooduser", "下一則", T, 6)]);
    expect(r.comments.map((c) => [c.seq, c.content])).toEqual([
      [5, "第一段\n\n第二段"],
      [6, "下一則"],
    ]);
  });
  test("留言後面的空行與內文（轉錄進來的留言、文章結尾）不會被吃進留言", () => {
    const rows = [...HEAD, h("baduser"), pad80(""), pad80("後面的內文"), pad80("")];
    const r = parseArticleLines(rows);
    expect(r.comments.map((c) => c.content)).toEqual(["第一段"]);
    expect(r.content).toBe(["內文", pad80(""), pad80("後面的內文")].join("\n"));
    expect(hiddenOf(compute(rows, enhance()).annotations, rows.length)).toEqual([false, false, false, false, true, false, false, false]);
  });
});

describe("用空白縮排的續行（對齊顯示）：接得上才算", () => {
  const h = headRow("aligned", "baduser", "第一段", T, 5);
  const hid = (rows) => hiddenOf(compute([h, ...rows], enhance()).annotations, rows.length + 1);
  test("空行後的下一列縮得比內容欄深／淺 ⇒ 都不接", () => {
    expect(hid([pad80(""), pad80(" ".repeat(20) + "置中的字")])).toEqual([true, false, false]);
    expect(hid([pad80(""), pad80(" ".repeat(10) + "字")])).toEqual([true, false, false]);
  });
  test("連兩個空行（PTT 會收成一個）⇒ 這一則已經結束", () => {
    expect(hid([pad80(""), pad80(""), moreRow("aligned", "baduser", "不是續行")])).toEqual([true, false, false, false]);
  });
  test("只有空行、後面沒有了 ⇒ 空行照原樣", () => {
    expect(hid([pad80("")])).toEqual([true, false]);
  });
});
