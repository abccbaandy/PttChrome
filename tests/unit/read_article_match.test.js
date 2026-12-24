// 讀過的文章全文搜尋的純邏輯（src/js/read_article_match.js、docs/read-article-search.md）。
import {
  matchReadArticle,
  readQueryTerms,
  readWhen,
  snippetOf,
  SNIPPET_MAX,
} from "../../src/js/read_article_match";

const HEADER = " 作者  someone (某人)                看板  home-sale\n 標題  [問題] 新家第一個夏天\n 時間  Thu Dec 24 2026\n───────────────\n";
const rec = (text, extra) => ({
  key: "home-sale/1abcDEFG",
  board: "home-sale",
  aid: "1abcDEFG",
  title: "[問題] 新家第一個夏天",
  at: 5,
  text: HEADER + text,
  ...extra,
});
const marked = (h) => h.ranges.map(([a, b]) => h.snippet.slice(a, b));

describe("readQueryTerms", () => {
  test.each([
    ["冷氣 滴水", ["冷氣", "滴水"]],
    ["  AbC  冷氣　冷氣 ", ["abc", "冷氣"]],
    ["貓", ["貓"]],
    ["a", []],
    ["7", []],
    ["  ", []],
    [null, []],
  ])("%j ⇒ %j", (q, want) => expect(readQueryTerms(q)).toEqual(want));
});

describe("matchReadArticle", () => {
  test("每個詞都要有；顯示含最多個詞的那一行，關鍵字標亮", () => {
    const r = rec("冷氣很舊了\n主臥的冷氣從入住就一直滴水，師傅說\n推 alice: 我家也滴水");
    const h = matchReadArticle(r, readQueryTerms("冷氣 滴水"));
    expect(h).toMatchObject({ key: r.key, board: r.board, aid: r.aid, title: r.title, at: 5 });
    expect(h.snippet).toBe("主臥的冷氣從入住就一直滴水，師傅說");
    expect(marked(h)).toEqual(["冷氣", "滴水"]);
    expect(matchReadArticle(r, readQueryTerms("冷氣 排水管"))).toBeNull();
  });

  test("詞散在不同行也算；不分大小寫；推文找得到", () => {
    const r = rec("第一行 iPhone\n推 alice: 排水管塞住");
    expect(marked(matchReadArticle(r, readQueryTerms("IPHONE 排水管")))).toEqual(["iPhone"]);
    expect(matchReadArticle(r, readQueryTerms("alice")).snippet).toBe("推 alice: 排水管塞住");
  });

  test("只有標題或檔頭符合 ⇒ 列得出來，但不拿檔頭那幾行當「符合的那一行」", () => {
    const h = matchReadArticle(rec("內文"), readQueryTerms("夏天"));
    expect(h.snippet).toBe("");
    expect(h.ranges).toEqual([]);
  });

  test.each([
    ["壞掉的紀錄", { key: "x" }],
    ["沒有紀錄", null],
  ])("%s ⇒ null", (_n, r) => expect(matchReadArticle(r, ["a"])).toBeNull());
});

describe("snippetOf", () => {
  test("長行：從第一個符合處前面一點開始，兩端加 …，標亮的位置照樣對", () => {
    const line = "前".repeat(100) + "冷氣" + "後".repeat(100) + "滴水";
    const { text, ranges } = snippetOf(line, ["滴水", "冷氣"]);
    expect(text.startsWith("…")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBe(SNIPPET_MAX + 2);
    expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual(["冷氣"]);
  });

  test("重疊、相鄰的詞併成一段；同一個詞每一處都標", () => {
    const { text, ranges } = snippetOf("冷氣機冷氣", ["冷氣", "氣機"]);
    expect(ranges.map(([a, b]) => text.slice(a, b))).toEqual(["冷氣機冷氣"]);
    expect(snippetOf("a冷b冷", ["冷"]).ranges).toEqual([[1, 2], [3, 4]]);
  });
});

test("readWhen：今天／昨天／日期（跨年帶年）", () => {
  const now = new Date(2026, 11, 24, 9).getTime();
  const at = (...d) => readWhen(new Date(...d).getTime(), now);
  expect(at(2026, 11, 24, 0, 1).key).toBe("readSearch_today");
  expect(at(2026, 11, 23, 23, 59).key).toBe("readSearch_yesterday");
  expect(at(2026, 11, 20)).toEqual({ key: "readSearch_onDate", date: "12/20" });
  expect(at(2025, 10, 2)).toEqual({ key: "readSearch_onDate", date: "2025/11/2" });
});
