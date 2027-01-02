// PTT 官方推文實況（文章裡按 v，more.c#live_run）的純邏輯：狀態列、橫幅、好讀累積的對齊。
// 畫面形狀照 upstream 產的 fixture（tests/unit/fixtures/ptt_src_screens/live_*.json，
// ptt_src_screens.test.js 用真位元組再驗一次）。
import {
  parseLiveStatusRow,
  isLiveStatusRow,
  isLiveBannerRow,
  findLiveBanner,
  mergeLiveArticle,
  mergeLiveWindow,
  liveKeyMirrors,
  liveNudgeKey,
  LIVE_BANNER_TEXT,
} from "../../src/js/live_mode";

const R = 23; // 24 列畫面扣掉狀態列
const BANNER = " ".repeat(34) + LIVE_BANNER_TEXT + " ".repeat(35);
const STATUS =
  " 實況中 01:05 [+2]  (X)留言 (B)鈴聲[關閉] (T/M/S)調時 (q)離開      09/27 09:06 ";
const pad = (rows) => rows.concat(new Array(Math.max(0, R - rows.length)).fill(""));
const c = (i) => `推 bob:comment ${i}                                     09/27 09:06`;
const body = (from, to) =>
  Array.from({ length: to - from + 1 }, (_, i) => `長文第 ${from + i} 行`);

describe("實況狀態列", () => {
  test("490ceaf 版：時間、則數、能不能留言、鈴聲", () => {
    expect(parseLiveStatusRow(STATUS)).toEqual({
      elapsedSec: 65,
      received: 2,
      canComment: true,
      bell: false,
    });
    expect(parseLiveStatusRow(STATUS.replace("[關閉]", "[打開]")).bell).toBe(true);
  });

  test("432e98a 版：倒數（負的計時）、(←/q)離開", () => {
    const row = " 實況中 -09:59 [+3]  (X)留言 (B)鈴聲[打開] (T/M/S)調時 (←/q)離開   09/27 09:06 ";
    expect(parseLiveStatusRow(row)).toEqual({
      elapsedSec: -599,
      received: 3,
      canComment: true,
      bell: true,
    });
    expect(isLiveStatusRow(" 實況中 --09:59 [+3] ")).toBe(false);
  });

  test("844e8d0 版（任意鍵離開）也認得；沒有留言權就沒有 (X)", () => {
    const old = " 實況中 00:00 [+0]  (B)鈴聲[關閉] (T/M/S)調時 (任意鍵)離開   09/27 09:06 ";
    expect(parseLiveStatusRow(old)).toMatchObject({ received: 0, canComment: false });
  });

  test("舊留言系統（COMMENT_STR＝推文）的「(X)推文」也算可以留言", () => {
    const row = " 實況中 01:02 [+3]  (X)推文 (B)鈴聲[關閉] (T/M/S)調時 (←/q)離開   09/27 09:06 ";
    expect(parseLiveStatusRow(row)).toMatchObject({ received: 3, canComment: true });
  });

  test("pmore 狀態列、3c7d9af 舊版「實況 第 x 頁」、空列都不是", () => {
    expect(isLiveStatusRow("  瀏覽 第 1/3 頁 ( 50%)  目前顯示: 第 01~22 行 (y)回應")).toBe(false);
    expect(isLiveStatusRow("  實況 第 1/1 頁 (100%)  目前顯示: 第 01~07 行")).toBe(false);
    expect(isLiveStatusRow("")).toBe(false);
    expect(isLiveStatusRow(null)).toBe(false);
  });
});

describe("橫幅", () => {
  test("整列只有「實 況 開 始」才算", () => {
    expect(isLiveBannerRow(BANNER)).toBe(true);
    expect(isLiveBannerRow("推 bob: 實 況 開 始")).toBe(false);
    expect(findLiveBanner(pad(["a", "b", BANNER, c(1)]))).toBe(2);
    expect(findLiveBanner(pad(["a"]))).toBe(-1);
  });
});

describe("進實況那一幀：文章段接到累積頁", () => {
  test("長文讀完整篇：最後一頁整段都在累積頁裡 ⇒ 一列文章都不補，只接橫幅以下", () => {
    const acc = ["作者", "標題", "時間", "───", ""].concat(body(1, 40));
    const screen = body(19, 40).concat([BANNER]);
    expect(mergeLiveArticle({ accTexts: acc, screenTexts: screen })).toEqual({
      keep: acc.length,
      articleFrom: 22,
      articleTo: 22,
      liveFrom: 22,
      liveTo: 23,
    });
  });

  test("單頁短文：累積頁是整個畫面（含空白填充列）⇒ 去掉填充列再接", () => {
    const head = ["作者", "標題", "時間", "───", "", "body"];
    const acc = pad(head);
    const screen = pad(head.concat([BANNER, c(1)]));
    expect(mergeLiveArticle({ accTexts: acc, screenTexts: screen })).toEqual({
      keep: 6,
      articleFrom: 6,
      articleTo: 6,
      liveFrom: 6,
      liveTo: 8,
    });
  });

  test("累積頁少了文章尾巴（還沒讀到底）但對得上 ⇒ 補上沒讀到的那幾列", () => {
    const acc = body(1, 30);
    const screen = body(19, 40).concat([BANNER]);
    const m = mergeLiveArticle({ accTexts: acc, screenTexts: screen });
    expect(m.keep).toBe(30);
    expect(m.articleFrom).toBe(12); // 19..30 已有，從 31 起補
    expect(screen[m.articleFrom]).toBe("長文第 31 行");
  });

  test("對不上（中間有一段沒讀到）⇒ 不接管", () => {
    const acc = body(1, 10);
    const screen = body(19, 40).concat([BANNER]);
    expect(mergeLiveArticle({ accTexts: acc, screenTexts: screen })).toBeNull();
  });

  test("只對上一兩列的巧合不算", () => {
    const acc = ["x", "y", "--"];
    const screen = ["--", "別篇第 2 行", "別篇第 3 行", BANNER];
    expect(mergeLiveArticle({ accTexts: acc, screenTexts: screen })).toBeNull();
  });

  test("看不到橫幅 ⇒ 不接管", () => {
    expect(mergeLiveArticle({ accTexts: ["a"], screenTexts: pad(["a"]) })).toBeNull();
  });
});

describe("之後每一幀：實況段", () => {
  const comments = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => c(from + i));
  // prev／screen：上一幀、這一幀的畫面；live：累積頁的實況段（只有「整段換掉」用得到）。
  const merge = (prev, screen, receivedDelta, live = [BANNER]) =>
    mergeLiveWindow({
      liveTexts: live,
      prevTexts: prev,
      screenTexts: screen,
      receivedDelta,
      isComment: (t) => t.startsWith("推 "),
    });

  test("橫幅還在畫面上 ⇒ 只接新的", () => {
    const prev = pad(body(1, 5).concat([BANNER, c(1)]));
    const screen = pad(body(1, 5).concat([BANNER, c(1), c(2)]));
    expect(merge(prev, screen, 1)).toEqual({ action: "append", from: 7, to: 8 });
    expect(merge(screen, screen, 0)).toEqual({ action: "none" });
  });

  test("橫幅還在但內容對不上 ⇒ 整段換掉", () => {
    expect(merge(pad(["x", BANNER, c(1)]), pad(["x", BANNER, c(9)]), 0, [BANNER, c(1)])).toEqual({
      action: "replace",
      from: 1,
      to: 3,
    });
  });

  test("畫面已滿、上捲一列（橫幅還在第 0 列）", () => {
    const prev = body(20, 40).concat([BANNER, c(1)]);
    const screen = prev.slice(1).concat([c(2)]);
    expect(screen).toHaveLength(R);
    expect(merge(prev, screen, 1)).toEqual({ action: "append", from: R - 1, to: R });
  });

  test("橫幅捲走之後照上捲列數對齊", () => {
    const prev = comments(8, 30);
    expect(merge(prev, comments(10, 32), 2)).toEqual({ action: "append", from: R - 2, to: R });
    // 沒有新推文（每秒重畫時間）⇒ 什麼都不接
    expect(merge(prev, prev, 0)).toEqual({ action: "none" });
  });

  test("同一句推文連刷：好幾種上捲列數都對得上時，取不小於 [+N] 增量的那個", () => {
    const same = new Array(R).fill("推 a: +1                                                      09/27 09:06");
    // 0 列也對得上（畫面沒變的樣子），但狀態列說多了 1 則 ⇒ 接 1 列。
    expect(merge(same, same, 1)).toEqual({ action: "append", from: R - 1, to: R });
    expect(merge(same, same, 0)).toEqual({ action: "none" });
  });

  test("一次湧進超過一個畫面 ⇒ 整個畫面當新列接上，並且說漏了幾則", () => {
    // 測試站實測：打字時別人留了 30 則，回來時 PTT 只畫最後 23 則。
    expect(merge(comments(1, 23), comments(31, 53), 30)).toEqual({ action: "resync", from: 0, to: R, lost: 7 });
    // 剛好一個畫面：沒有漏。
    expect(merge(comments(1, 23), comments(24, 46), 23)).toMatchObject({ action: "resync", lost: 0 });
    // 多行的一則佔好幾列 ⇒ 照看得到的則數算。
    const multi = comments(100, 120).concat(["          第二行", "          第三行"]);
    expect(merge(comments(1, 23), multi, 25).lost).toBe(4);
  });

  describe("視窗改過列數（手機轉向；term.c#term_resize）", () => {
    test("變矮：PTT 只留畫面的上半部 ⇒ 累積頁一列都不少、不重複，之後的照樣接得上", () => {
      const tall = comments(1, 45);
      const short = comments(1, 23);
      expect(merge(tall, short, 0)).toEqual({ action: "none" });
      expect(merge(short, comments(2, 23).concat([c(46)]), 1)).toEqual({ action: "append", from: 22, to: 23 });
      // 轉完到重畫之間剛好來一則
      expect(merge(tall, comments(2, 23).concat([c(46)]), 1)).toEqual({ action: "append", from: 22, to: 23 });
    });

    test("變矮時橫幅還在畫面上 ⇒ 不可以拿變短的那一段換掉整段", () => {
      const tall = body(1, 10).concat([BANNER], comments(1, 34));
      const live = tall.slice(10);
      expect(merge(tall, tall.slice(0, 23), 0, live)).toEqual({ action: "none" });
    });

    test("變高：舊的狀態列留在中間，下一則蓋掉它", () => {
      const short = comments(1, 23);
      const fill = (rows) => rows.concat(new Array(45 - rows.length).fill(""));
      const tall = fill(short.concat([STATUS]));
      expect(merge(short, tall, 0)).toEqual({ action: "none" });
      expect(merge(tall, fill(comments(1, 24)), 1)).toEqual({ action: "append", from: 23, to: 24 });
    });

    test("變矮又變高：新的一則印在最下面，中間的空白不接進來", () => {
      const gap = new Array(21).fill("");
      const prev = comments(1, 23).concat([""], gap);
      const screen = comments(2, 23).concat(gap, ["", c(50)]);
      expect(merge(prev, screen, 1)).toEqual({ action: "append", from: 44, to: 45 });
    });
  });
});

// PTT 的 igetch.c#dogetch：收到整包都是 telnet 指令之後卡在等下一個按鍵，IPC 推來的新留言全部停住。
describe("liveNudgeKey：替使用者送的 F12", () => {
  test("實況狀態列寫著 q 離開 ⇒ F12", () => {
    expect(liveNudgeKey(STATUS)).toBe("\x1b[24~");
    expect(liveNudgeKey(STATUS.replace("(q)離開", "(←/q)離開"))).toBe("\x1b[24~");
  });
  test("「(任意鍵)離開」那一版會被踢出去、不是實況 ⇒ 不送", () => {
    expect(liveNudgeKey(STATUS.replace("(q)離開", "(任意鍵)離開"))).toBe("");
    expect(liveNudgeKey("  瀏覽 第 1/3 頁 ( 43%)  目前顯示: 第 01~22 行   (y)回應(X%)推文(h)說明(←)離開 ")).toBe("");
    expect(liveNudgeKey("")).toBe("");
  });
});

describe("實況中的按鍵", () => {
  test("留言（X／x／%）與離開（q）先切原生鏡像，其他直接送", () => {
    for (const k of ["X", "x", "%", "q", "Q"]) expect(liveKeyMirrors(k)).toBe(true);
    for (const k of ["B", "b", "T", "t", "M", "m", "S", "s", "v", "a"])
      expect(liveKeyMirrors(k)).toBe(false);
  });
});
