// 新留言系統一則多行推文：第二行以後也算同一個人（點推文高亮、右鍵／長按的黑名單、關注、回覆）。
// 續行上多半沒有帳號 ⇒ 由標頭列帶過來；樓號一起帶，「回覆這則」填 >>樓號。
import { annotateComment, isPusherHighlighted, ModernCommentThread } from "../../src/js/comment_parse";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { EXIT_COL_END, pusherClickRange } from "../../src/js/mouse_regions";
import { commentReplyPrefix } from "../../src/js/context_menu_items";
import { row, seg } from "./helpers/screen_fixtures";
import { headRow, moreRow, pad80, THEME_NAMES } from "./helpers/modern_comment_rows";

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
  autoFixUrl: true,
  ...over,
});
const compute = (texts, e, reuse) =>
  computeAnnotations(texts.map((t) => row(seg(t))), e, null, false, {}, {}, {}, reuse || null, null).annotations;

// 滑鼠可點區：只有內容那一段是「標出同一人」，左右留給離開和翻頁（comment_parse.modernHeaderCols、docs/mouse.md）。
// 斷言用畫面上的字：可點的那幾格 ＝ 內容本身。
describe.each(THEME_NAMES)("可點區：主題 %s", (th) => {
  const cells = (text) => [...text].flatMap((ch) => (ch.charCodeAt(0) > 0x7f ? [ch, ""] : [ch]));
  const range = (ann, start = "content", end = "content") => pusherClickRange(ann, true, start, end);
  const shown = (text, r) => cells(text).slice(r.start, r.end).join("");
  const rows = [headRow(th, "GoodUser", "第一段 abc", T, 5), moreRow(th, "GoodUser", ""), moreRow(th, "GoodUser", "第二段比較長一點")];
  const anns = compute(rows, enhance());

  test("標頭列、第二行以後都剛好是內容", () => {
    expect(shown(rows[0], range(anns[0]))).toBe("第一段 abc");
    expect(shown(rows[2], range(anns[2]))).toBe("第二段比較長一點");
    // 帳號、時間、樓號都在外面 ⇒ 左邊離開、右邊翻頁。
    expect(range(anns[0]).start).toBeGreaterThanOrEqual(EXIT_COL_END);
    expect(range(anns[2]).start).toBeGreaterThanOrEqual(EXIT_COL_END);
  });
  test("中間的空行只留一格", () => {
    const r = range(anns[1]);
    expect(r.end - r.start).toBe(1);
  });
  test("設定改成從帳號起、到日期止：標頭列與續行到同一欄", () => {
    const head = range(anns[0], "author", "date");
    expect(shown(rows[0], head)).toMatch(/^GoodUser.*12\/23$/);
    expect(range(anns[2], "author", "date")).toEqual(head);
  });
});

test("可點區：已刪除的整列；帳號很短的從退出帶右緣起；很短的內容不讓位", () => {
  const of = (user, text) => annotate([headRow("simple", user, text, T, 1)])[0];
  expect(pusherClickRange(of("amy", "留言已刪除"), true, "content", "content")).toEqual({ start: 0, end: Infinity });
  expect(pusherClickRange(of("ab", "一段正常長度的留言"), true, "content", "content")).toEqual({ start: EXIT_COL_END, end: 4 + 18 });
  expect(pusherClickRange(of("ab", "推"), true, "content", "content")).toEqual({ start: 4, end: 6 });
});

describe.each(THEME_NAMES)("主題 %s", (th) => {
  const h = (u, no = 5) => headRow(th, u, "第一段", T, no);
  const m = (u, t) => moreRow(th, u, t);

  test("續行帶同一個人、同一個樓號；帳號照畫面上的大小寫；帳號欄位置跟標頭列一樣", () => {
    const [head, more] = annotate([h("GoodUser"), m("GoodUser", "第二段")]);
    expect(more).toMatchObject({ modernBody: true, hidden: false, pusher: "gooduser", pusherCont: "GoodUser", seq: 5 });
    expect(more.idCol).toBe(head.idCol);
    expect(head.seq).toBe(5);
    expect(head.pusherCont).toBeUndefined();
    // userid＝「一則推文的第一列」，續行不可以有：則數、合併、新推文標記都靠它。
    expect(more.userid).toBeUndefined();
  });
  test("點一下某人 ⇒ 他每一則的每一行都亮，別人的不亮", () => {
    const a = annotate([h("amy"), m("amy", "第二段"), h("bob", 6), m("bob", "他的第二段"), h("amy", 7)]);
    expect(a.map((x) => isPusherHighlighted(x, "amy"))).toEqual([true, true, false, false, true]);
  });
  test("留言中間的空行也算同一則", () => {
    const a = compute([h("GoodUser"), m("GoodUser", ""), m("GoodUser", "第二段")], enhance());
    expect(a.slice(0, 3).map((x) => x.pusher)).toEqual(["gooduser", "gooduser", "gooduser"]);
    expect(a[1]).toMatchObject({ pusherCont: "GoodUser", seq: 5 });
  });
  test("後面的內文、下一則不會掛上前一則的人", () => {
    const a = compute([h("amy"), m("amy", "第二段"), pad80(""), pad80("後面的內文"), h("bob", 6)], enhance());
    expect(Array.from({ length: 5 }, (_, i) => a[i] && a[i].pusher)).toEqual(["amy", "amy", undefined, undefined, "bob"]);
  });
  test("黑名單藏起來的不帶；篩選略過的照數一則，展開後每一行都認得出是誰", () => {
    expect(annotate([h("baduser"), m("baduser", "第二段")])[1].pusher).toBeUndefined();
    const rows = [h("other"), m("other", "第二段"), h("amy", 6)];
    const folded = compute(rows, enhance({ commentFilter: "amy" }));
    expect(folded.slice(0, 2).map((x) => [x.hidden, x.filterSkip])).toEqual([[true, 1], [true, undefined]]);
    const open = compute(rows, enhance({ commentFilter: "amy", commentFilterExpanded: [folded[0].filterSkipKey] }));
    expect(open[0]).toMatchObject({ hidden: false, filterExpanded: 1, pusher: "other" });
    expect(open[1]).toMatchObject({ hidden: false, pusher: "other", pusherCont: "other" });
    expect(open[1].modernBodyCol).toEqual(expect.any(Number));
  });
});

test("續行之間被切斷的長網址照樣接起來", () => {
  const url = "https://example.com/" + "a".repeat(100);
  // 對齊顯示的續行從第 14 欄起，一列寫到最後一欄才算被切斷 ⇒ 用沒有縮排的一般列當對照、續行只驗「不因為帶了人就跳過」。
  const lines = [headRow("aligned", "amy", "看這個", T, 5)];
  for (let i = 0; i < url.length; i += 66) lines.push(moreRow("aligned", "amy", url.slice(i, i + 66)));
  const before = compute(lines, enhance());
  const plain = compute([pad80("內文"), ...lines.slice(1)], enhance());
  expect(before.slice(1, 3).map((x) => x && x.wrapUrls)).toEqual(plain.slice(1, 3).map((x) => x && x.wrapUrls));
});

describe("commentReplyPrefix（回覆這則預填的開頭）", () => {
  test("有樓號 ⇒ >>樓號；沒有（舊格式）⇒ 帳號", () => {
    expect(commentReplyPrefix("amy", "12")).toBe(">>12 ");
    expect(commentReplyPrefix("amy", 1)).toBe(">>1 ");
    expect(commentReplyPrefix("amy", null)).toBe("amy ");
    expect(commentReplyPrefix("amy", undefined)).toBe("amy ");
  });
  test("樓號看不懂 ⇒ 帳號", () => {
    for (const bad of ["", "x", "0", "-3", "1.5", NaN]) expect(commentReplyPrefix("amy", bad)).toBe("amy ");
  });
});
