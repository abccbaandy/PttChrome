// 剛推的那幾則（src/js/just_pushed.js）認新留言系統的標頭列（issue 578 第 3 批）。
// 新留言的時間在標頭列右邊「MM/DD HH:MM #N」（comment_parse.parseModernCommentHeader 的 time），
// 不是舊推文的列尾 ⇒ 舊的 commentMinute 認不出，以前一律不標。
import { applyJustPushedMark, modernCommentMinute } from "../../src/js/just_pushed";
import { annotateComment, ModernCommentThread } from "../../src/js/comment_parse";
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
