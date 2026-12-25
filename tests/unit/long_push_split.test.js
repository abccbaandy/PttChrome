// @unit-env browser
// 長推文分段的純邏輯（src/js/long_push.js）。
//
// 這批數字全部來自 3rd_script/pttbbs 的 mbbsd/bbs.c#recommend 與
// mbbsd/vtuikit.c#vgetstring（見 long_push.js 檔頭的推導），一旦算錯的後果不是
// 畫面難看而是**整條送出序列卡死**：超過 vgetstring 的 DBCS 保護門檻時
// vkey_purge() 會把後面那個 \r 一起清掉，推文就停在輸入列。

import { loadBig5Tables } from "./helpers/load_big5_tables";
import {
  stripNonBig5,
  big5ByteLength,
  pushMaxBytes,
  modernWrapRows,
  modernCommentRows,
  modernCommentRoom,
  splitModernCommentSpans,
  fitsModernLine,
  splitCommentSegments,
  splitPushSegments,
  findUrlSpans,
} from "../../src/js/long_push";
import { detectIpLogged, detectAlignedComments } from "../../src/js/push_screen";

beforeAll(() => loadBig5Tables());

describe("stripNonBig5", () => {
  test("貼上夾帶的不換行空白換成一般空白，字不會黏在一起、也不算濾掉；行分隔字元算換行", () => {
    const r = stripNonBig5("hello\u00a0world\u2009好\u2028下一行");
    expect(r.text).toBe("hello world 好\n下一行");
    expect(r.dropped).toEqual([]);
  });

  test("Big5 表內的中英文原樣保留", () => {
    const r = stripNonBig5("測試 abc 123");
    expect(r.text).toBe("測試 abc 123");
    expect(r.dropped).toEqual([]);
  });

  test("emoji（surrogate pair）整個字被移除並回報一次", () => {
    const r = stripNonBig5("好耶🎉收工");
    expect(r.text).toBe("好耶收工");
    expect(r.dropped).toEqual(["🎉"]);
  });

  // u2b 對轉不出 Big5 的字回 '\xFF\xFD'，0xFF 就是 telnet IAC，而 telnet.js 不做
  // IAC 跳脫 ⇒ 沒濾掉就會被 server 當成 telnet 命令而不是文字。
  test("BMP 內但不在 Big5 的字（諺文）也被移除", () => {
    // Big5 收了日文假名（あ 會留下），所以這裡要挑真的不在表內的字。
    const r = stripNonBig5("한測試");
    expect(r.text).toBe("測試");
    expect(r.dropped).toEqual(["한"]);
  });

  test("換行統一成 \\n（留給分段當強制斷點），其餘控制字元丟掉", () => {
    const r = stripNonBig5("a\r\nb\tc\x1bd");
    expect(r.text).toBe("a\n\nb" + "c" + "d");
    expect(r.dropped).toEqual(["\t", "\x1b"]);
  });
});

describe("big5ByteLength", () => {
  test("ASCII 1 byte、全形 2 bytes", () => {
    expect(big5ByteLength("abc")).toBe(3);
    expect(big5ByteLength("中文")).toBe(4);
    expect(big5ByteLength("a中b")).toBe(4);
  });
});

describe("pushMaxBytes", () => {
  // bbs.c#recommend: maxlength = 62 [- 15 if BRD_IPLOGRECMD/guest] - strlen(myid)
  // term.ptt.cc 實測少一格（§11.1/§12）⇒ 61 / 46；vgetstring 可打 maxlength - 1。
  test("一般看板 = 60 - len(id)", () => {
    expect(pushMaxBytes({ userId: "testuser", ipLogged: false })).toBe(52);
    expect(pushMaxBytes({ userId: "ab", ipLogged: false })).toBe(58);
  });

  test("IP 記錄板 = 45 - len(id)", () => {
    expect(pushMaxBytes({ userId: "testuser", ipLogged: true })).toBe(37);
  });

  test("判不出 IP 板時取較短的（安全方向），沒有 id 時用 IDLEN=12 保守估", () => {
    expect(pushMaxBytes({ userId: "testuser" })).toBe(37);
    expect(pushMaxBytes({})).toBe(33);
  });

  // bbs.c#recommend：aligncmt 時先 SNPRINTF(buf, "%-*s", IDLEN, myid) 再
  // maxlength -= strlen(myid) ⇒ 扣的是補滿的 12，不是 id 實際長度。
  test("對齊推文板（BRD_ALIGNEDCMT）一律扣 IDLEN=12", () => {
    expect(pushMaxBytes({ userId: "testuser", ipLogged: false, alignedCmt: true })).toBe(48);
    expect(pushMaxBytes({ userId: "testuser", ipLogged: false, alignedCmt: false })).toBe(52);
  });

  // issue 578：新留言系統的單行輸入列是 vtextarea，寬度 COMMENT_LINE_LEN（60），跟 id／IP 欄無關；
  // 多打一個字就切進多行文字區 ⇒ 量到的欄寬再大也不超過 60。
  test("新留言系統（modern）＝ 60，量到的欄寬只會往下修", () => {
    expect(pushMaxBytes({ modern: true, userId: "testuser", ipLogged: true })).toBe(60);
    expect(pushMaxBytes({ modern: true, fieldWidth: 61 })).toBe(60);
    expect(pushMaxBytes({ modern: true, fieldWidth: 70 })).toBe(60);
    expect(pushMaxBytes({ modern: true, fieldWidth: 41 })).toBe(40);
  });
});

describe("detectAlignedComments", () => {
  const done = (id, pad) => "推 " + id + " ".repeat(pad) + ": hi 08/26 12:00";
  test("id 補空白到 12 格才接冒號 → 對齊推文板", () => {
    expect(detectAlignedComments([done("someone", 5)])).toBe(true);
  });
  test("冒號緊接 id → 一般看板", () => {
    expect(detectAlignedComments([done("someone", 0)])).toBe(false);
  });
  test("id 恰好 12 字分不出來、沒有推文列 → null", () => {
    expect(detectAlignedComments([done("abcdefghijkl", 0)])).toBeNull();
    expect(detectAlignedComments(["內文"])).toBeNull();
    expect(detectAlignedComments(null)).toBeNull();
  });
});

describe("detectIpLogged", () => {
  const done = (body, ip) =>
    "推 someone: " + body + (ip ? " " + ip : "") + " 08/26 12:00";

  test("推文列時間戳前有 IPv4 → IP 記錄板", () => {
    expect(detectIpLogged([done("hi", "1.2.3.4")])).toBe(true);
  });

  test("推文列沒有 IP → 非 IP 記錄板", () => {
    expect(detectIpLogged([done("hi")])).toBe(false);
  });

  test("畫面上一則推文都沒有 → null（呼叫端保守當 IP 板）", () => {
    expect(detectIpLogged(["  瀏覽 第 1/2 頁", "內文"])).toBe(null);
  });
});

describe("splitPushSegments", () => {
  test("短文不分段", () => {
    expect(splitPushSegments("短短一句", 52)).toEqual(["短短一句"]);
  });

  test("每段的 Big5 byte 數都不超過上限", () => {
    const text = "測試".repeat(60);
    const segs = splitPushSegments(text, 20);
    expect(segs.length).toBeGreaterThan(1);
    for (const s of segs) expect(big5ByteLength(s)).toBeLessThanOrEqual(20);
    expect(segs.join("")).toBe(text);
  });

  test("永遠不切在雙 byte 字中間（合回去等於原文）", () => {
    const text = "一二三四五六七八九十";
    const segs = splitPushSegments(text, 7);
    for (const s of segs) expect(big5ByteLength(s) % 2).toBe(0);
    expect(segs.join("")).toBe(text);
  });

  // vtuikit.c:1404-1411 的 DBCS 保護：`len - iend < 3` 就 vkey_purge()。Big5 的第二
  // 個 byte 常常也 > 0x80，段末剛好塞滿時會踩到 → 後面的 \r 被一起清掉 → 卡死。
  test("段末是全形字時多留 1 byte 餘裕（奇數上限才用得滿）", () => {
    const segs = splitPushSegments("一二三四五六", 5);
    // 上限 5 但段末是全形 ⇒ 只收 4 bytes（兩個字），不會剛好貼到 5。
    expect(big5ByteLength(segs[0])).toBe(4);
  });

  // 最後一則（整段、或換行前那一則）也是「內容＋\r」同一包送出：剛好塞滿上限、結尾是全形字時，
  // 後半 byte 落在 len - iend == 2 ⇒ 舊版 vgetstring 一樣 vkey_purge() 掉 \r（upstream
  // caaa9c4e 才修，PTT 線上未必已上）⇒ 推文停在輸入列。
  test("最後一則剛好塞滿且結尾是全形字，也要留 1 byte 餘裕", () => {
    expect(splitPushSegments("一二三四", 8)).toEqual(["一二三", "四"]);
    expect(splitPushSegments("一二三四\nab", 8)).toEqual(["一二三", "四", "ab"]);
    expect(splitPushSegments("a一二三", 7)).toEqual(["a一二", "三"]);
    // 沒塞滿（7 byte、上限 8）就不動。
    expect(splitPushSegments("a一二三", 8)).toEqual(["a一二三"]);
    for (const seg of splitPushSegments("推".repeat(37), 37 - 1)) {
      expect(big5ByteLength(seg)).toBeLessThan(36);
    }
  });

  test("段末是 ASCII 時可以用滿上限", () => {
    const segs = splitPushSegments("abcdefghij", 5);
    expect(segs[0]).toBe("abcde");
  });

  test("優先在空白處斷，不切斷英文單字", () => {
    const segs = splitPushSegments("hello world foobar", 12);
    expect(segs[0]).toBe("hello world");
  });

  test("優先在全形標點後斷", () => {
    const segs = splitPushSegments("今天天氣真好，我們出去走走吧", 20);
    expect(segs[0]).toBe("今天天氣真好，");
  });

  test("回頭找不到標點時硬切（不會為了找斷點把段落切得太碎）", () => {
    const text = "一二三四五六七八九十";
    const segs = splitPushSegments(text, 8);
    // 8 bytes 放得下 4 個字，但段末全形要留 1 byte 餘裕 ⇒ 只收 3 個。
    expect(segs[0]).toBe("一二三");
  });

  test("換行是強制斷點", () => {
    expect(splitPushSegments("第一行\n第二行", 52)).toEqual([
      "第一行",
      "第二行",
    ]);
  });

  test("空行與純空白行不產生空推文", () => {
    expect(splitPushSegments("a\n\n   \nb", 52)).toEqual(["a", "b"]);
    expect(splitPushSegments("", 52)).toEqual([]);
  });

  test("斷點後的空白不帶進下一段", () => {
    const segs = splitPushSegments("aaaa bbbb", 5);
    expect(segs).toEqual(["aaaa", "bbbb"]);
  });
});

// 圖片上傳會把圖床網址插進長推文輸入框（docs/image-upload.md 的 target 模式）。
// 網址被切成兩則＝PTT 上兩則各一半，圖**永遠開不起來**——這是使用者看得到的
// 正確性，不是美觀問題。零件與 url_join.js 共用，不另寫 regex。
describe("findUrlSpans", () => {
  test("抓得到 scheme 開頭的整段網址", () => {
    expect(findUrlSpans("看這個 https://i.urusai.cc/ab.png 收工")).toEqual([
      { start: 4, end: 30 },
    ]);
  });

  test("沒有 scheme 的字串不算網址（避免把一般文字當成不可切）", () => {
    expect(findUrlSpans("i.urusai.cc/ab.png")).toEqual([]);
  });

  test("多條網址各自成段", () => {
    expect(findUrlSpans("a https://x.tw/1.png b http://y.tw/2.png").length).toBe(
      2,
    );
  });
});

describe("splitPushSegments：URL 保護", () => {
  // 沒有保護時：硬切落在 .png 的 '.' 之前，回退又把那個 '.' 當成合法斷點
  // ⇒ 切出 "…/ab." + "png"。
  test("塞得下就整條留在同一則（回退不把 URL 內部的 . 當斷點）", () => {
    expect(splitPushSegments("看這個 https://i.urusai.cc/ab.png", 30)).toEqual([
      "看這個",
      "https://i.urusai.cc/ab.png",
    ]);
  });

  test("網址前有一大段中文時也不切斷它", () => {
    const url = "https://i.urusai.cc/ab.png";
    const segs = splitPushSegments("今天天氣真好我們出去走走吧 " + url, 30);
    expect(segs.some((s) => s.indexOf(url) >= 0)).toBe(true);
    for (const s of segs) expect(big5ByteLength(s)).toBeLessThanOrEqual(30);
  });

  test("網址剛好塞得下整則時不會被前面的標點擠掉", () => {
    const segs = splitPushSegments("好，https://i.urusai.cc/ab.png", 26);
    expect(segs).toContain("https://i.urusai.cc/ab.png");
  });

  // 例外只有一種：URL 本身就比單則上限長 ⇒ 只能硬切（PTT 沒有「不切」這個選項），
  // modal 會事先警告。保護必須是「盡量」，不能因為退不動就原地卡住。
  test("URL 比上限還長 → 硬切、照樣前進（不得無限迴圈／不得回空陣列）", () => {
    const url = "https://i.urusai.cc/abcdefgh.png";
    const segs = splitPushSegments(url, 10);
    expect(segs.length).toBeGreaterThan(1);
    for (const s of segs) expect(big5ByteLength(s)).toBeLessThanOrEqual(10);
    expect(segs.join("")).toBe(url);
  });

  test("前面有文字、URL 又比上限長時仍切得出完整段落", () => {
    const segs = splitPushSegments("看這個 https://i.urusai.cc/abcdefgh.png", 10);
    expect(segs.length).toBeGreaterThan(1);
    expect(segs[0]).toBe("看這個");
    expect(segs.join("").indexOf("https://")).toBeGreaterThanOrEqual(0);
  });
});

describe("pushMaxBytes：輸入欄寬優先", () => {
  // 欄寬＝vgetstring 的 len＝maxlength
  // ⇒ 可輸入 maxlength-1。欄寬已涵蓋 IP、id 長度、對齊推文、小天使暱稱。
  test("有欄寬 ⇒ 欄寬 - 1，無視 userId／ipLogged", () => {
    expect(pushMaxBytes({ fieldWidth: 51, userId: "x", ipLogged: true })).toBe(50);
    expect(pushMaxBytes({ fieldWidth: 36 })).toBe(35);
  });

  test("欄寬缺席或不合理 ⇒ 退回公式", () => {
    expect(pushMaxBytes({ fieldWidth: null, userId: "tester1234", ipLogged: false })).toBe(50);
    expect(pushMaxBytes({ fieldWidth: 1, userId: "tester1234" })).toBe(35);
  });

  test("錄製實測兩個板的欄寬 ↔ 公式逐位吻合", () => {
    expect(pushMaxBytes({ fieldWidth: 36 })).toBe(
      pushMaxBytes({ userId: "tester1234", ipLogged: true }),
    );
    expect(pushMaxBytes({ fieldWidth: 51 })).toBe(
      pushMaxBytes({ userId: "tester1234", ipLogged: false }),
    );
  });
});

// issue 578 第 2 批：新留言系統一則多行（vtuikit.c#vtextarea：寬 60、最多 15 列，mbs_wrap_row 任何地方都折、
// 雙寬字不拆、空段佔一列）。超過 15 列的那個字會被吞掉（bell）⇒ 每則一定要 ≤ 15 列。
describe("新留言系統的分則（splitModernCommentSpans）", () => {
  test("modernWrapRows：照 mbs_wrap_row 折（雙寬字不拆）", () => {
    expect(modernWrapRows("", 60)).toBe(1);
    expect(modernWrapRows("a".repeat(60), 60)).toBe(1);
    expect(modernWrapRows("a".repeat(61), 60)).toBe(2);
    // 59 個半形＋1 個全形：全形放不進第 60 欄 ⇒ 折到下一列。
    expect(modernWrapRows("a".repeat(59) + "中", 60)).toBe(2);
    expect(modernCommentRows("一\n\n二", 60)).toBe(3);
  });

  test("短文、有換行的短文 ⇒ 一則，段落保留", () => {
    expect(splitModernCommentSpans("安安", 60)).toEqual([{ text: "安安", end: 2 }]);
    expect(splitModernCommentSpans("第一行\n第二行\n", 60)).toEqual([{ text: "第一行\n第二行", end: 8 }]);
  });

  test("每則都 ≤ 15 列；段落放不下就另起一則", () => {
    const para = "中".repeat(40); // 80 欄 ⇒ 2 列
    const text = Array.from({ length: 10 }, () => para).join("\n"); // 20 列
    const spans = splitModernCommentSpans(text, 60);
    expect(spans.length).toBe(2);
    for (const s of spans) expect(modernCommentRows(s.text, 60)).toBeLessThanOrEqual(15);
    expect(spans[0].text.split("\n")).toHaveLength(7);
    // 位移模型：從第一則的 end 接著切，結果就是第二則。
    expect(splitModernCommentSpans(text.slice(spans[0].end), 60)[0].text).toBe(spans[1].text);
  });

  test("一段本身超過 15 列 ⇒ 依 (60-1)×15 bytes 切，每則仍 ≤ 15 列", () => {
    const text = "一二三四五六七八九十，".repeat(80); // 1760 bytes 一段
    const spans = splitModernCommentSpans(text, 60);
    expect(spans.length).toBeGreaterThan(1);
    for (const s of spans) expect(modernCommentRows(s.text, 60)).toBeLessThanOrEqual(15);
    expect(spans.map((s) => s.text).join("")).toBe(text);
  });

  test("開頭／結尾的空行不送，中間的空段保留", () => {
    expect(splitModernCommentSpans("\n\n甲\n\n乙\n\n", 60).map((s) => s.text)).toEqual(["甲\n\n乙"]);
  });

  test("fitsModernLine：沒換行且一列放得下才走單行模式（塞滿又以全形結尾的走文字區）", () => {
    expect(fitsModernLine("a".repeat(60), 60)).toBe(true);
    expect(fitsModernLine("a".repeat(61), 60)).toBe(false);
    expect(fitsModernLine("中".repeat(30), 60)).toBe(false);
    expect(fitsModernLine("中".repeat(29) + "a", 60)).toBe(true);
    expect(fitsModernLine("一\n二", 60)).toBe(false);
  });

  test("splitCommentSegments：modern 走多行分則，其餘同 splitPushSegments", () => {
    const text = "中".repeat(100);
    expect(splitCommentSegments(text, 60, true)).toHaveLength(1);
    expect(splitCommentSegments(text, 60, false)).toEqual(splitPushSegments(text, 60));
  });

  test("modernCommentRoom：整則還能打幾欄", () => {
    expect(modernCommentRoom("", 60)).toBe(15 * 60);
    expect(modernCommentRoom("a".repeat(10), 60)).toBe(14 * 60 + 50);
    expect(modernCommentRoom("a".repeat(60 * 15), 60)).toBe(0);
  });
});
