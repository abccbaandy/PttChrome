// 新留言系統：一則留言的第一列用滿時（折行的長留言一定是），PTT 放不下時間、右邊只印「 #N」
// （comments.c#comment_render_modern_header 的 room < 11）。這種列一樣是留言，不可以當成內文。
import { annotateComment, ModernCommentThread, parseModernCommentHeader } from "../../src/js/comment_parse";
import { parseArticleLines } from "../../src/js/agent_parse";
import { CommentScanner } from "../../src/js/new_comments";
import { applyJustPushedMark, justPushedMinutes } from "../../src/js/just_pushed";
import { headRow, moreRow, THEME_NAMES } from "./helpers/modern_comment_rows";

const LONG = "一二三四五六七八九十".repeat(3); // 60 欄＝COMMENT_LINE_LEN
const T = "12/23 10:00";
const HEAD = ["作者  nina (n) 看板 Test", "標題  t", "時間  Mon Sep  1 12:00:00 2026", "內文"];
const annotate = (rows, over) => {
  const ctx = { blacklist: new Set(["baduser"]), modernThread: new ModernCommentThread(), ...over };
  return rows.map((t) => annotateComment(t, ctx));
};

describe.each(THEME_NAMES)("主題 %s", (th) => {
  test("認得出樓號、帳號、內容；沒有時間", () => {
    const row = headRow(th, "gooduser", LONG, T, 5);
    expect(row).not.toContain(T);
    expect(parseModernCommentHeader(row)).toMatchObject({ seq: 5, user: "gooduser", content: LONG, time: null });
  });
  test("黑名單的人：整則（含續行）藏起來", () => {
    const rows = [headRow(th, "baduser", LONG, T, 5), moreRow(th, "baduser", "後半段")];
    expect(annotate(rows).map((a) => !!(a && a.hidden))).toEqual([true, true]);
  });
  test("AI 助理讀文：算一則留言，不混進內文", () => {
    const r = parseArticleLines([...HEAD, headRow(th, "gooduser", LONG, T, 5), moreRow(th, "gooduser", "後半段")]);
    expect(r.content).toBe("內文");
    expect(r.comments).toEqual([
      { type: "modern", seq: 5, user: "gooduser", content: LONG + "\n後半段", ip: null, time: null },
    ]);
  });
});

test("單行但 55 欄的留言（樓號三位數）、改過的留言（#~N）也一樣", () => {
  expect(annotate([headRow("simple", "baduser", "a".repeat(55), T, 123)])[0]).toMatchObject({ hidden: true });
  expect(parseModernCommentHeader(headRow("simple", "gooduser", LONG, T, "~7"))).toMatchObject({ seq: 7, time: null });
});

test("軟折行的第一列以空白結尾（英文剛好在空白處折行）⇒ 照認", () => {
  const row = headRow("simple", "abcd", "a".repeat(58) + "  ", T, 5);
  expect(parseModernCommentHeader(row)).toMatchObject({ user: "abcd", content: "a".repeat(58), time: null });
});

test("新推文數：這一樓算得到", () => {
  const s = new CommentScanner();
  for (const t of ["※ 發信站: 批踢踢實業坊(ptt.cc)", headRow("simple", "gooduser", "短", T, 1), headRow("simple", "gooduser", LONG, T, 2)])
    s.feed(t);
  expect(s.count).toBe(2);
  expect(s.rowAfter(1)).toBe(2);
});

describe("剛推的那幾則：標頭列沒有時間", () => {
  const at = (hm) => Date.parse("2026-12-23T" + hm + ":00+08:00");
  const mark = (rows, count = 1) => {
    const res = annotate(rows);
    const minutes = justPushedMinutes(at("10:00"), at("10:01"));
    applyJustPushedMark(res, rows, { justPushed: { key: "k", userid: "me", count, minutes } });
    return res.map((a) => !!(a && a.justPushed));
  };
  test("在文章最後面 ⇒ 標", () => {
    expect(mark([headRow("aligned", "other", "早", "12/23 09:00", 1), headRow("aligned", "me", LONG, T, 2)])).toEqual([false, true]);
  });
  test("後面有別人的：前一則就在這幾分鐘內才標，否則不猜", () => {
    const mine = headRow("aligned", "me", LONG, T, 2);
    const later = headRow("aligned", "other", "搶在後面", "12/23 10:01", 3);
    expect(mark([headRow("aligned", "other", "剛剛", "12/23 10:00", 1), mine, later])).toEqual([false, true, false]);
    expect(mark([headRow("aligned", "other", "很早", "12/23 08:00", 1), mine, later])).toEqual([false, false, false]);
  });
  test("只標送出的則數：更早的長留言不標", () => {
    const old = headRow("aligned", "me", LONG, "12/22 10:00", 1);
    expect(mark([old, headRow("aligned", "me", "剛推", T, 2)])).toEqual([false, true]);
  });
});
