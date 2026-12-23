// 剛推的那幾則（src/js/just_pushed.js）認新留言系統的標頭列（issue 578 第 3 批）。
// 新留言的時間在標頭列右邊「MM/DD HH:MM #N」（comment_parse.parseModernCommentHeader 的 time），
// 不是舊推文的列尾 ⇒ 舊的 commentMinute 認不出，以前一律不標。
import { applyJustPushedMark, justPushedMinutes, modernCommentMinute } from "../../src/js/just_pushed";
import { annotateComment, ModernCommentThread } from "../../src/js/comment_parse";
import { headRow, moreRow } from "./helpers/modern_comment_rows";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());

const header = (id, text, time, seq) => (id + ": " + text).padEnd(66) + " " + time + " #" + seq;

describe("modernCommentMinute", () => {
  test("「MM/DD HH:MM」「MM/DD/YYYY HH:MM」都收成 'MM/DD HH:mm'；只剩時間（沒有日期）⇒ null", () => {
    expect(modernCommentMinute(header("me", "hi", "12/21 15:04", 3))).toBe("12/21 15:04");
    expect(modernCommentMinute(header("me", "hi", "12/21/2026 15:04", 3))).toBe("12/21 15:04");
    expect(modernCommentMinute(header("me", "hi", "15:04", 3))).toBeNull();
    expect(modernCommentMinute("一般內文")).toBeNull();
  });
});

describe("applyJustPushedMark：新留言", () => {
  test("自己的、時間落在窗裡的標頭列才標；續行與別人的不標", () => {
    const texts = [
      header("other", "別人", "12/21 15:04", 1),
      header("me", "我剛留的", "12/21 15:04", 2),
      "→       續行",
      header("me", "很久以前的", "12/01 10:00", 3),
    ];
    const result = [
      { type: "modern", modern: true, userid: "other" },
      { type: "modern", modern: true, userid: "me" },
      { hidden: false, modernBody: true },
      { type: "modern", modern: true, userid: "me" },
    ];
    applyJustPushedMark(result, texts, { justPushed: { userid: "me", count: 2, minutes: ["12/21 15:04"] } });
    expect(result.map((a) => !!(a && a.justPushed))).toEqual([false, true, false, false]);
  });

  // 經典醒目主題的原PO 標頭列沒有 id（6b8e3151 起）⇒ 讀時間時也要帶原PO 才認得是標頭列。
  test("原PO 在自己的文章剛留的（經典醒目，標頭列沒有 id）⇒ 標；時間不對的不標", () => {
    const bare = (text, time, seq) => {
      const tail = " " + time + " #" + seq;
      return text + " ".repeat(80 - text.length * 2 - tail.length) + tail; // text 全是全形字
    };
    const texts = [bare("很久以前的", "12/01 10:00", 2), bare("剛剛留的", "12/21 15:04", 3)];
    const ctx = { articleAuthor: "me", modernThread: new ModernCommentThread() };
    const result = texts.map((t) => annotateComment(t, ctx));
    expect(result[1]).toMatchObject({ modern: true, opBare: true, userid: "me" });
    applyJustPushedMark(result, texts, { justPushed: { userid: "me", count: 2, minutes: ["12/21 15:04"] } });
    expect(result.map((a) => !!a.justPushed)).toEqual([false, true]);
  });
});

// 同一人 3 分鐘內的下一則會併進上一則（nest engine.go#AddComment）：樓號、標頭時間都不變，只多幾行。
describe("剛補的一句被併進自己的上一則", () => {
  const at = (day, hm) => Date.parse("2026-" + day + "T" + hm + ":00+08:00");
  const mark = (rows, since) => {
    const ctx = { modernThread: new ModernCommentThread() };
    const res = rows.map((t) => annotateComment(t, ctx));
    const minutes = justPushedMinutes(since, since + 5000);
    applyJustPushedMark(res, rows, { justPushed: { key: "k", userid: "testuser", count: 1, minutes } });
    return res.map((a) => !!(a && a.justPushed));
  };
  const first = headRow("simple", "testuser", "第一句", "12/23 10:00", 5);
  const more = moreRow("simple", "testuser", "補一句");

  test("兩分鐘後補一句 ⇒ 那一樓整樓亮", () => {
    expect(mark([first, more], at("12-23", "10:02"))).toEqual([true, true]);
  });
  test("一直接著補（每次都在 3 分鐘內）⇒ 標頭早了十幾分鐘照樣亮", () => {
    expect(mark([first, more, more, more], at("12-23", "10:14"))).toEqual([true, true, true, true]);
  });
  test("跨年：標頭是去年最後一分鐘", () => {
    expect(mark([headRow("simple", "testuser", "a", "12/31 23:59", 5), more], at("01-01", "00:02"))).toEqual([true, true]);
  });
  test("標頭太早、或比現在還晚（時鐘對不上）⇒ 不標", () => {
    expect(mark([first, more], at("12-23", "11:00"))).toEqual([false, false]);
    expect(mark([first, more], at("12-23", "09:30"))).toEqual([false, false]);
  });
  test("後面已經有別人的留言 ⇒ 不可能是併進去的，不標", () => {
    const other = headRow("simple", "other", "插一句", "12/23 10:01", 6);
    expect(mark([first, more, other], at("12-23", "10:03"))).toEqual([false, false, false]);
  });
  test("新開一樓（標頭時間在窗內）⇒ 照舊只亮標頭；前一樓不亮", () => {
    const next = headRow("simple", "testuser", "新的一樓", "12/23 10:05", 6);
    expect(mark([first, more, next, more], at("12-23", "10:05"))).toEqual([false, false, true, false]);
  });
});
