// @unit-env browser
// Pure-logic unit tests for src/js/string_util.js (vitest, no DOM / no network).
//
// 這批 parser 全部是「靠讀 PTT server 畫上來的文字反推狀態」的邏輯，被
// easy_reading / list_session / term_buf / term_view / aid_navigation / pttchrome
// 依賴。字串或欄位一旦與官方 pttbbs 不符 → **靜默失效**（好讀模式判定掉出、
// 水球漏抓），不會炸也不會被別的 test 抓到，所以逐條對官方 source 釘死。
//
// 對照基準：3rd_script/pttbbs @ c1ff72df（＝線上 term.ptt.cc 的 upstream 基準，
// 由系統資訊「編譯版本」的 build_origin 欄位得知，見 docs/pttbbs-screen-protocol.md
// §0）。每個 describe 標明官方出處函式名（行號會漂，函式名為準）。
//
// 素材來源：標「實錄」者取自 tests/e2e/cassettes/*.json 的真實 byte stream
// （剝掉 ANSI 後的 getRowText 形式），其餘依官方 printf 格式字串建構。

import {
  wrapText,
  normalizeCopyText,
  parseStatusRow,
  statusSignature,
  isMoviePromptRow,
  parsePagerFooterContext,
  parseListRow,
  parseStatusUserid,
  WATERBALL_SCAN_RE,
  BROADCAST_SCAN_RE,
  isDBCSLead,
  unescapeStr,
  b2u,
  u2b,
  normalizePasteText
} from "../../src/js/string_util";
import { loadBig5Tables } from "./helpers/load_big5_tables";
import { setUnicodeCells } from "../../src/js/unicode_cells";

describe("wrapText group-width measurement", () => {
  // Regression guard for the CodeQL "incomplete string escaping" fix: the group
  // width calculation must replace ALL tabs (and CR/LF), not just the first.
  // "ab\t\t" forms one group (word + trailing tabs). Each tab is 4 columns →
  // width 2 + 8 = 10, exactly filling maxLen, so "cd" must spill to a new line.
  // Pre-fix (no `g`) only the first tab counted (width 7) → no wrap.
  it("counts every tab in a group when wrapping", () => {
    expect(wrapText("ab\t\tcd", 10, "\n")).toBe("ab\t\t\ncd");
  });

  it("does not wrap when the group still fits", () => {
    expect(wrapText("ab\tcd", 10, "\n")).toBe("ab\tcd");
  });

  // Plain ASCII below the limit is returned unchanged.
  it("leaves short ASCII untouched", () => {
    expect(wrapText("hello", 10, "\n")).toBe("hello");
  });
});

describe("wrapText 全形標點不落行首", () => {
  // 上游的 FIXME（"full-width punctuation marks aren't recognized"）：全形字組寫成
  // `[^\x00-\x7f][,.?!:;]?` —— 只吸收半形標點，全形的「，。」自成一組 ⇒ 折行時會被
  // 推到下一行的行首。lineWrap 預設 78，每次貼上都會跑到這條路徑。
  //
  // maxLen 4 = 兩個全形字寬。修好前「測試，」的字組是 測/試/，⇒ 前兩字剛好填滿 ⇒
  // 逗號被擠到行首；修好後「試，」是同一組，換成「試」帶著逗號一起換行。
  it("全形逗號跟著前一個字換行，不會被推到行首", () => {
    expect(wrapText("測試，", 4, "\n")).toBe("測\n試，");
  });

  it("全形句號同理", () => {
    expect(wrapText("測試。", 4, "\n")).toBe("測\n試。");
  });

  it("原本就吸收得到的半形標點不受影響", () => {
    expect(wrapText("測試,", 4, "\n")).toBe("測\n試,");
  });

  // 刻意不做的邊界：全形「起始」標點（（「『【）不落行尾的鏡像規則要 lookahead
  // 重組字組，不在這次範圍。這條測試釘住現況，改動時才看得到它變了。
  it("全形起始標點仍可能落在行尾（已知邊界）", () => {
    expect(wrapText("測「試", 4, "\n")).toBe("測「\n試");
  });
});

describe("normalizePasteText（貼上正規化，兩條貼上路徑共用）", () => {
  // 從 term_view.onTextInput 抽出來的原因：列表好讀的 ListSession.onPaste 走
  // CommandQueue（raw conn.send）而非 convSend，若各自複製一份規則，「好讀裡
  // 貼上」與「原生貼上」會靜默分歧。這裡釘住規則本身。
  it("換行一律收斂成單一 \\r（尾隨換行＝送出 PTT prompt，原生行為）", () => {
    expect(normalizePasteText("#1gTTD8RU\r\n", 0)).toBe("#1gTTD8RU\r");
    expect(normalizePasteText("#1gTTD8RU\n", 0)).toBe("#1gTTD8RU\r");
    expect(normalizePasteText("a\nb\r\nc", 0)).toBe("a\rb\rc");
  });

  it("無換行時原樣通過（AID 貼上不被加工）", () => {
    expect(normalizePasteText("#1gTTD8RU", 0)).toBe("#1gTTD8RU");
  });

  it("ESC 轉 Ctrl-U（\\x15）——\\x1b 會讓 PTT vgetstring 進跳脫序列", () => {
    expect(normalizePasteText("a\x1bb", 0)).toBe("a\x15b");
  });

  it("lineWrap > 0 才折行（以 \\r 為斷行字元），lineWrap 0 原樣通過", () => {
    // wrapText 不切開單字，斷點落在字組邊界（其規則本身由上面的 describe 守護）
    expect(normalizePasteText("ab cd ef", 5)).toBe("ab \rcd ef");
    expect(normalizePasteText("ab cd ef", 0)).toBe("ab cd ef");
  });

  it("含 ESC 時不折行（沿用原 onTextInput 條件），ESC 仍轉 Ctrl-U", () => {
    // 折行會插入 \r，混進跳脫序列中間就毀了它；原碼刻意在有 \x1b 時跳過 wrap。
    expect(normalizePasteText("ab cd\x1bef gh", 5)).toBe("ab cd\x15ef gh");
  });

  // 右鍵「貼上」走 App.doPaste → clipboard.readText()，剪貼簿是空的就拿到 ''，
  // 一路到 onTextInput(…, true) ⇒ 這裡。舊碼 ''.match(...) 是 null，wrapText 丟 TypeError。
  // UTF-8 線路照送 emoji（u2bUnicode）。舊的字組 regex 一次吃一個 UTF-16 code unit，
  // 斷點可以落在 surrogate pair 中間：前半留行尾、後半到下一行，兩半各被
  // unicode_cells.encodeCodePoint 送成 '?'。
  describe("emoji 不被折行拆成兩半", () => {
    beforeAll(() => loadBig5Tables());
    afterEach(() => setUnicodeCells(false));

    it("UTF-8 線路：emoji 整個換到下一行（寬 2）", () => {
      setUnicodeCells(true);
      for (let n = 74; n <= 79; n++) {
        const out = normalizePasteText("a".repeat(n) + "😀b", 78);
        expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
        expect(out.replace(/\r/g, "")).toBe("a".repeat(n) + "😀b");
      }
      expect(wrapText("a".repeat(76) + "😀b", 78, "\r")).toBe("a".repeat(76) + "😀\rb");
      expect(wrapText("a".repeat(77) + "😀b", 78, "\r")).toBe("a".repeat(77) + "\r😀b");
    });

    it("Big5 線路：寬度照舊（u2b 送兩個 \\xFF\\xFD＝四格），也不拆開", () => {
      expect(wrapText("a".repeat(74) + "😀b", 78, "\r")).toBe("a".repeat(74) + "😀\rb");
      expect(wrapText("a".repeat(75) + "😀b", 78, "\r")).toBe("a".repeat(75) + "\r😀b");
    });
  });

  it("空字串（剪貼簿是空的）原樣回傳，不丟例外", () => {
    expect(normalizePasteText("", 78)).toBe("");
    expect(wrapText("", 78, "\r")).toBe("");
  });
});

// Guards the copy pipeline (App.doCopy → navigator.clipboard.writeText):
// extracted from the pre-Clipboard-API doCopy so the exact normalization
// semantics survive the execCommand('copy') removal.
describe("normalizeCopyText", () => {
  it("converts \\r\\n and bare \\n to BBS \\r line endings", () => {
    expect(normalizeCopyText("a\r\nb\nc")).toBe("a\rb\rc");
  });

  it("strips trailing spaces before a line break", () => {
    expect(normalizeCopyText("a   \nb  \r\nc")).toBe("a\rb\rc");
  });

  it("keeps text without line breaks unchanged", () => {
    expect(normalizeCopyText("hello world")).toBe("hello world");
  });

  // ANSI copies (copyAnsi) must keep their exact byte sequence — no line-ending
  // or whitespace rewriting once an escape char is present.
  it("passes ANSI text through untouched", () => {
    const ansi = "\x1b[1;33mhi  \r\nthere\x1b[m";
    expect(normalizeCopyText(ansi)).toBe(ansi);
  });
});

// ---------------------------------------------------------------------------
// parseStatusRow — pmore 底部狀態列（＝「這頁是文章」的決定性指紋）
//
// 官方組裝處 mbbsd/pmore.c#mf_display_footer，三段拼接：
//   part1 (SUMMARY): "  瀏覽 第 %1d/%1d 頁 (%3d%%) "   allpages >= 0
//                    "  瀏覽 第 %1d 頁 (%3d%%) "        allpages <  0（單頁/未知總頁）
//                    bpref.oldstatusbar 時改印 "  瀏覽 P.%d(%d%%)  " 後直接 return
//   part2 (DETAIL):  " 目前顯示: 第 %02d~%02d 行"        mf.xpos == 0
//                    " 顯示範圍: %d~%d 欄位, %02d~%02d 行"  mf.xpos > 0（左右捲動中）
//                    override_msg 時整段被搜尋/警告訊息取代
//   part3 (HELP):    mbbsd/more.c#common_pmore_footer_handler，依剩餘寬度五選一：
//                    FOOTERMSG_MAIL_LONG  "(y)回信 (h)說明 (←/q)離開 "   currstat==RMAIL
//                    FOOTERMSG_READ_LONG  "(y)回應(X%)推文(h)說明(←)離開 "
//                    FOOTERMSG_READ_MID   "(y)回應(X/%)推文 (←)離開 "
//                    FOOTERMSG_SHORT      "(h)說明 (←/q)離開 "
//                    FOOTERMSG_VERYSHORT  "(←q)離開 "
//                    ——以及**一種都不印**（見下）
// part1 尾 1 空格 ＋ part2 首 1 空格 ⇒ 「%)」與「目前顯示」之間恰 2 空格。
//
// part3 可能整段消失，有兩層來源（2026-08 反查 efc21a30）：
//   1. mbbsd/pmore.c#mf_display_footer：part2 印完 `if (avail <= 0) return;`
//      —— 連 footer_handler 都不會被呼叫。
//   2. mbbsd/more.c#common_pmore_footer_handler:461 最後的
//      `else while (width-- > w) outc(' ');` —— 連 VERYSHORT 都塞不下時只填空白。
// ⇒ **parser 不可要求 part3 存在**。要求它的後果不是「少解析一個欄位」而是整列
//    失配 → term_buf.setPageState 判不出 pageState 3 → term_view.redraw 走 native
//    分支 → hideEasyReadingOverlays() 清空 buf.pageLines（好讀累積頁整個不見）。
// ---------------------------------------------------------------------------
describe("parseStatusRow（pmore footer, pmore.c#mf_display_footer）", () => {
  test("實錄 stock-huang：多頁 ＋ FOOTERMSG_READ_LONG", () => {
    const row =
      "  瀏覽 第 1/5 頁 (  9%)  目前顯示: 第 01~20 行  " +
      "(y)回應(X%)推文(h)說明(←)離開 ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 1,
      pageTotal: 5,
      pagePercent: 9,
      rowIndexStart: 1,
      rowIndexEnd: 20
    });
  });

  // allpages < 0 → part1 沒有 "/總頁"。pageTotal 因此是 NaN（regex group 未命中），
  // 呼叫端（easy_reading / term_view）只用 rowIndexStart/End，故維持現狀即可，
  // 但把它釘住以免日後誤以為是 0 或 null。實錄 stock-end 第一頁。
  test("實錄 stock-end：單頁版（allpages < 0）→ pageTotal 為 NaN", () => {
    const row =
      "  瀏覽 第 1 頁 (  0%)  目前顯示: 第 01~22 行    " +
      "(y)回應(X%)推文(h)說明(←)離開 ";
    const r = parseStatusRow(row);
    expect(r).not.toBeNull();
    expect(r.pageIndex).toBe(1);
    expect(Number.isNaN(r.pageTotal)).toBe(true);
    expect(r.rowIndexStart).toBe(1);
    expect(r.rowIndexEnd).toBe(22);
  });

  // 長文的 part1+part2 撐掉可用寬度 → part3 退到 FOOTERMSG_SHORT。
  test("實錄 stock-end 板尾：FOOTERMSG_SHORT ＋ 5 位行號", () => {
    const row =
      "  瀏覽 第 540/540 頁 (100%)  目前顯示: 第 11851~11873 行    " +
      "(h)說明 (←/q)離開 ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 540,
      pageTotal: 540,
      pagePercent: 100,
      rowIndexStart: 11851,
      rowIndexEnd: 11873
    });
  });

  test("FOOTERMSG_READ_MID（(X/%)推文、無 (h)說明）", () => {
    const row =
      "  瀏覽 第 2/6 頁 ( 19%)  目前顯示: 第 22~44 行  " +
      "(y)回應(X/%)推文 (←)離開 ";
    expect(parseStatusRow(row)).not.toBeNull();
  });

  test("FOOTERMSG_VERYSHORT（(←q)離開）", () => {
    const row = "  瀏覽 第 3/6 頁 ( 42%)  目前顯示: 第 45~67 行  (←q)離開 ";
    expect(parseStatusRow(row)).not.toBeNull();
  });

  // part3 整段不印：common_pmore_footer_handler 最後的 else 只填空白（連
  // VERYSHORT 都塞不下），或 mf_display_footer 的 `if (avail <= 0) return;`。
  // 舊 regex 強制要求「…離開 」→ 這兩種畫面被判成「不是文章」→ 好讀累積頁被清空。
  test("part3 整段不印（common_pmore_footer_handler 最後 else，只填空白）", () => {
    const row =
      "  瀏覽 第 12345/12345 頁 (100%)  目前顯示: 第 271589~271611 行        ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 12345,
      pageTotal: 12345,
      pagePercent: 100,
      rowIndexStart: 271589,
      rowIndexEnd: 271611
    });
  });

  test("part3 整段不印 ＋ 行尾無空白（mf_display_footer 的 avail<=0 提前 return）", () => {
    const row = "  瀏覽 第 999 頁 ( 87%)  目前顯示: 第 987654~987676 行";
    const r = parseStatusRow(row);
    expect(r).not.toBeNull();
    expect(r.rowIndexStart).toBe(987654);
    expect(r.rowIndexEnd).toBe(987676);
  });

  // xpos > 0（左右捲動）的 part2 更長，更容易把 part3 擠掉。
  test("顯示範圍（xpos>0）＋ part3 不印", () => {
    const row =
      "  瀏覽 第 8/9 頁 ( 91%)  顯示範圍: 101~178 欄位, 168~190 行   ";
    expect(parseStatusRow(row)).toMatchObject({
      pageIndex: 8,
      pageTotal: 9,
      rowIndexStart: 168,
      rowIndexEnd: 190
    });
  });

  // FOOTERMSG_MAIL_LONG：currstat == RMAIL（讀信箱裡的信也是 pmore）。
  // 「(y)回信」不是「(y)回應」，舊 regex 卡在這裡 → 郵件永遠不被判為 article。
  test("FOOTERMSG_MAIL_LONG（郵件：(y)回信）", () => {
    const row =
      "  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~22 行  " +
      "(y)回信 (h)說明 (←/q)離開 ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 1,
      pageTotal: 2,
      pagePercent: 50,
      rowIndexStart: 1,
      rowIndexEnd: 22
    });
  });

  // mf.xpos > 0：使用者按 `>` / `.` 右捲長行後，part2 換成「顯示範圍」。
  // 行號仍在（第 3、4 個數字），文章身分不變 → 必須照樣解得出來，否則
  // pageState 掉出 3、好讀模式當場失效。
  test("xpos > 0：「顯示範圍: A~B 欄位, S~E 行」仍是文章列", () => {
    const row =
      "  瀏覽 第 2/5 頁 ( 21%)  顯示範圍: 3~81 欄位, 22~44 行  " +
      "(y)回應(X%)推文(h)說明(←)離開 ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 2,
      pageTotal: 5,
      pagePercent: 21,
      rowIndexStart: 22,
      rowIndexEnd: 44
    });
  });

  // part1 的 %1d 沒有位數上限；實錄已見 540 頁，四位數只是更長的文章。
  test("四位數頁碼不得失配（%1d 無上限）", () => {
    const row =
      "  瀏覽 第 1000/1200 頁 ( 83%)  目前顯示: 第 22001~22022 行  " +
      "(h)說明 (←/q)離開 ";
    const r = parseStatusRow(row);
    expect(r).not.toBeNull();
    expect(r.pageIndex).toBe(1000);
    expect(r.pageTotal).toBe(1200);
  });

  test("非文章列 → null", () => {
    expect(parseStatusRow("")).toBeNull();
    expect(parseStatusRow("  瀏覽 第 1/5 頁 (  9%) ")).toBeNull(); // 只有 part1
    expect(
      parseStatusRow(" 文章選讀 (y)回應(X)推文(^X)轉錄 (b)進板畫面  ")
    ).toBeNull(); // 看板列表 feeter，不是文章
  });

  // override_msg 分支：part2 整段換成警告（pmore.c#mf_display_footer `if (override_msg)`）。
  // 字串取自 pmore.c 的 PMORE_MSG_WARN_FAKEUSERINFO（ESC *s 這類依讀者展開的碼，
  // mf_display_handle_esc_star）與 PMORE_MSG_WARN_MOVECMD（移位碼）。修前這兩種頁
  // 直接失配 → pageState 掉出 3 → 好讀累積頁被清空。
  test("override_msg：依讀者展開碼警告 → 仍是文章頁，行號未知", () => {
    const row =
      "  瀏覽 第 2/5 頁 ( 31%)  ▲此頁內容會依閱讀者不同,原文未必有您的資料 " +
      "(h)說明 (←/q)離開 ";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 2,
      pageTotal: 5,
      pagePercent: 31,
      rowIndexStart: null,
      rowIndexEnd: null,
      rowsUnknown: true
    });
  });

  test("override_msg：移位碼警告（總頁未知）", () => {
    const row = "  瀏覽 第 1 頁 (  7%)  ▲此頁內容含移位碼,可能會顯示偽造的系統訊息 ";
    const r = parseStatusRow(row);
    expect(r).not.toBeNull();
    expect(r.pageIndex).toBe(1);
    expect(r.pagePercent).toBe(7);
    expect(r.rowsUnknown).toBe(true);
    expect(r.rowIndexStart).toBeNull();
  });

  // 實況模式（upstream 3c7d9af：文章裡按 v，pmore_live_active）：part1 的「瀏覽」換成「實況」，
  // 其餘格式不變（mf_display_footer 的 mode_str）。認不出 ⇒ pageState 掉出 3、好讀累積頁被清空。
  test("實況模式：「實況 第 x/y 頁」仍是文章列", () => {
    const row =
      "  實況 第 3/3 頁 (100%)  目前顯示: 第 45~66 行  " +
      "(y)回應(X)推文(←)離開(h)說明";
    expect(parseStatusRow(row)).toEqual({
      pageIndex: 3,
      pageTotal: 3,
      pagePercent: 100,
      rowIndexStart: 45,
      rowIndexEnd: 66
    });
  });

  test("實況模式 ＋ oldstatusbar：「實況 P.%d」", () => {
    expect(parseStatusRow("  實況 P.2(100%)    (h)求助 ")).toMatchObject({
      pageIndex: 2,
      pagePercent: 100,
      rowsUnknown: true
    });
  });

  // 按 v 但 IPC service 連不上（cb->live_toggle 失敗）：override_msg＝" [系統連線服務異常] "。
  test("override_msg：實況切換失敗「[系統連線服務異常]」→ 仍是文章頁，行號未知", () => {
    const row = "  瀏覽 第 1/1 頁 (100%)  [系統連線服務異常] (y)回應(X)推文(←)離開(h)說明";
    expect(parseStatusRow(row)).toMatchObject({
      pageIndex: 1,
      pageTotal: 1,
      rowsUnknown: true
    });
  });

  // bpref.oldstatusbar：pmore 設定切到舊式狀態列，只印 "  瀏覽 P.%d(%d%%)  " 就 return。
  test("oldstatusbar：舊式狀態列 → 仍是文章頁，行號未知", () => {
    const row = "  瀏覽 P.3( 45%)    (h)求助  →↓[PgUp][PgDn][Home][End]游標移動  ←[q]結束   ";
    expect(parseStatusRow(row)).toMatchObject({
      pageIndex: 3,
      pagePercent: 45,
      rowIndexStart: null,
      rowIndexEnd: null,
      rowsUnknown: true
    });
  });
});

// pmore.c PMORE_MSG_MOVIE_DETECTED：文章 pager，但不是狀態列——它停在 vkey()，
// 除 n／↑／←／q 之外任何鍵都會開始播放，好讀的自動翻頁不可以把它當狀態列。
describe("isMoviePromptRow（ASCII 動畫詢問列）", () => {
  const row = " ★ 這份文件是可播放的文字動畫，要開始播放嗎？ [Y/n]                         ";
  test("認得出來", () => {
    expect(isMoviePromptRow(row)).toBe(true);
  });
  test("不算狀態列（不得觸發自動翻頁）", () => {
    expect(parseStatusRow(row)).toBeNull();
  });
  test("其他列 → false", () => {
    expect(isMoviePromptRow("  瀏覽 第 1/5 頁 (  9%)  目前顯示: 第 01~20 行  ")).toBe(false);
    expect(isMoviePromptRow(" >>> 動畫播放中... 可按 q, Ctrl-C 或其它任意鍵停止")).toBe(false);
    expect(isMoviePromptRow(null)).toBe(false);
  });
});

describe("statusSignature（翻頁交易的 ack／累積去重的鍵）", () => {
  test("有行號 → S~E", () => {
    expect(
      statusSignature(parseStatusRow("  瀏覽 第 1/5 頁 (  9%)  目前顯示: 第 01~20 行  "))
    ).toBe("1~20");
  });

  test("沒有行號的兩頁簽章不得相同（否則翻頁交易永遠等不到 ack）", () => {
    const a = parseStatusRow("  瀏覽 第 2/5 頁 ( 31%)  ▲此頁內容含移位碼,可能會顯示偽造的系統訊息 ");
    const b = parseStatusRow("  瀏覽 第 3/5 頁 ( 52%)  ▲此頁內容含移位碼,可能會顯示偽造的系統訊息 ");
    expect(statusSignature(a)).not.toBeNull();
    expect(statusSignature(a)).not.toBe(statusSignature(b));
    expect(statusSignature(a)).not.toContain("null");
  });

  test("不是狀態列 → null", () => {
    expect(statusSignature(null)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// parsePagerFooterContext — 同一列的 part3 反推 currstat（「按 s / # 有沒有用」）
//
// mbbsd/more.c#common_pmore_footer_handler 的五個 FOOTERMSG_* 依 currstat ＋剩餘
// 寬度五選一。AID 一鍵跳文用它決定：文章內直接送 `s<板名>`（READING），或先用 ←
// 退回主功能表再跳（其餘全部）。判錯方向的代價是把板名送進站內信 pager 被逐鍵
// 當快捷鍵吃掉（Y=回信給所有人 / X,%=推文 / T=改標題）＝誤觸，所以推論只能單向。
// ---------------------------------------------------------------------------
describe("parsePagerFooterContext（more.c#common_pmore_footer_handler）", () => {
  const withStatus = part3 =>
    "  瀏覽 第 1/2 頁 ( 50%)  目前顯示: 第 01~22 行  " + part3;

  // 新版（psb.c#vs_cmd_bar inline，CONFIRMED @ pttbbs 908bb063）：項目之間沒有空白，
  // pager_common_cmds 的 `(r)回信回文` 在三種 currstat 都可能出現。
  test("新版 inline 指令列：READING → reading（即使後面也有「回信回文」）", () => {
    expect(
      parsePagerFooterContext(withStatus(" (y)回應(X)推文(r)回信回文     (←)離開(h)說明 "))
    ).toBe("reading");
  });
  test("新版 inline 指令列：RMAIL → mail", () => {
    expect(
      parsePagerFooterContext(withStatus(" (y)回信(r)回信回文      (←)離開(h)說明 "))
    ).toBe("mail");
  });
  test("新版指令列下狀態列本身照認（part3 不比對）", () => {
    expect(
      parseStatusRow(withStatus(" (y)回應(X)推文(s)切換看板 (←)離開(h)說明 "))
    ).toMatchObject({ rowIndexStart: 1, rowIndexEnd: 22 });
  });

  test("FOOTERMSG_READ_LONG → reading（實錄 stock-huang）", () => {
    expect(
      parsePagerFooterContext(withStatus("(y)回應(X%)推文(h)說明(←)離開 "))
    ).toBe("reading");
  });

  test("FOOTERMSG_READ_MID → reading", () => {
    expect(
      parsePagerFooterContext(withStatus("(y)回應(X/%)推文 (←)離開 "))
    ).toBe("reading");
  });

  // 新版動態指令列（CONFIRMED，讀碼 @ piaip.newui：more.c#pager_on_footer →
  // psb.c#vs_cmd_bar(VS_FOOTER, NULL)）：part3 是依 prio 排的 " (k)名"，READING 的
  // `y 回應`／`X 推文` 是 CMD_PRIO_HIGH 排最前，結尾 "\t(←)離開 (h)說明"。
  // 被寬度擠掉時退回 unknown ＝既有的安全降級。
  test("新版動態指令列 → reading", () => {
    expect(
      parsePagerFooterContext(withStatus(" (y)回應 (X)推文        (←)離開 (h)說明 "))
    ).toBe("reading");
  });

  test("新版動態指令列（信箱 pager_mail_cmds）→ mail", () => {
    expect(
      parsePagerFooterContext(withStatus(" (y)回信 (])同主題下篇  (←)離開 (h)說明 "))
    ).toBe("mail");
  });

  test("FOOTERMSG_MAIL_LONG → mail（實錄 ptt-debug 站內信）", () => {
    expect(
      parsePagerFooterContext(withStatus("(y)回信 (h)說明 (←/q)離開 "))
    ).toBe("mail");
  });

  // SHORT / VERYSHORT 兩者都沒有「回應」也沒有「回信」：可能是精華區的 more()，
  // 也可能只是 currstat==READING 但寬度不夠。分不出來就是 unknown。
  test("FOOTERMSG_SHORT / VERYSHORT → unknown", () => {
    expect(
      parsePagerFooterContext(withStatus("(h)說明 (←/q)離開 "))
    ).toBe("unknown");
    expect(parsePagerFooterContext(withStatus("(←q)離開 "))).toBe("unknown");
  });

  // 單向推論的關鍵案例：part3 整段消失時**不可**推論成 reading。
  test("part3 整段不印 → unknown（不得誤判成 reading）", () => {
    expect(
      parsePagerFooterContext(
        "  瀏覽 第 12345/12345 頁 (100%)  目前顯示: 第 271589~271611 行        "
      )
    ).toBe("unknown");
  });

  test("空字串 / null → unknown", () => {
    expect(parsePagerFooterContext("")).toBe("unknown");
    expect(parsePagerFooterContext(null)).toBe("unknown");
    expect(parsePagerFooterContext(undefined)).toBe("unknown");
  });
});

// ---------------------------------------------------------------------------
// parseListRow — 選單畫面底部狀態列（term_buf.setPageState / list_session.
// classifyListScreen 的 MENU 指紋）。
//
// 官方 mbbsd/menu.c:302-322#show_status 的 vbarf format string（ANSI 省略）：
//   "%d/%d周%c%c %d:%02d" "%-14s"(SHM->today_is)
//   " 線上" "%d" "人,我是" "%s" ",呼叫器" "%s"
//   "\t"（之後靠右對齊） "(h)" "說明"
//
// ⚠️ 這裡的 fixture **必須來自 source 或線上實測位元組**。2026-09 以前這一段測的是
// `[%d/%d 星期%c%c %d:%02d] … [呼叫器]%s` —— 那個格式 pttbbs 史上不存在
// （`git -C 3rd_script/pttbbs log -S'星期' -- mbbsd/menu.c` 零筆），fixture 又是照
// 同一個錯誤假設手寫的，於是「程式錯 + 測試錯」互相背書：parseListRow 恆為 false
// 卻全綠，直到使用者回報「系統資訊區的好讀時好時壞、滑鼠瀏覽卡死」才挖出來。
//
// 關鍵事實：
//   1. 沒有中括號、沒有「星期」，是「周四」這種一個 Big5 字的寫法。
//   2. today_is 緊接在時間後（%-14s 左對齊，補的是**位元組**寬度），內容是站長
//      可改的任意文字。
//   3. 「人,我是」「,呼叫器」都是**半形逗號、前後無空格**。
//   4. 呼叫器狀態取自 mbbsd/var.c:118-125#str_pager_modes[PAGER_MODES]，共 **5** 種：
//      關閉 / 開啟 / 拔掉 / 防水 / 好友（**不是**「打開」）。
// ---------------------------------------------------------------------------
// 自己的帳號（P12 自己的推文標示）。新格式依 mbbsd/menu.c#show_status：
//   VCLR_FOOTER_CAPTION " %s "(cmdtitle) "%-14s"(today_is) " %d/%d 週%s %d:%02d | " "%s"(cuser.userid)
//   再接 " | 線上%d人"（子選單 80 欄常被截掉）。舊格式見下面 parseListRow 的 fixture。
describe("parseStatusUserid（選單狀態列裡的登入者帳號）", () => {
  test("新格式：主功能表（含「 | 線上N人」）", () => {
    expect(
      parseStatusUserid(" 主功能表 [ 射手時 ]     10/20 週二 6:40 | SomeUser1 | 線上25809人   (h)說明 ")
    ).toBe("someuser1");
  });
  test("新格式：子選單「 | 線上N人」被截掉，帳號後面直接是空白／結尾", () => {
    expect(parseStatusUserid(" 個人設定 今日主題       1/2 週一 9:05 | ab (←)回到上層 (h)說明 ")).toBe("ab");
    expect(parseStatusUserid(" 個人設定 今日主題       1/2 週一 9:05 | abcdefghijkl")).toBe("abcdefghijkl");
  });
  test("舊格式：人,我是<id>,呼叫器", () => {
    expect(
      parseStatusUserid("9/10周四 17:09 [ 射手時 ]    線上25809人,我是bbsuser001,呼叫器開啟          (h)說明")
    ).toBe("bbsuser001");
  });
  test("不合 is_validuserid（數字開頭、超過 12 字、1 字）或不是狀態列 ⇒ null", () => {
    expect(parseStatusUserid(" 主功能表 x 10/20 週二 6:40 | 1abc | 線上1人")).toBe(null);
    expect(parseStatusUserid(" 主功能表 x 10/20 週二 6:40 | abcdefghijklm | 線上1人")).toBe(null);
    expect(parseStatusUserid(" 主功能表 x 10/20 週二 6:40 | a | 線上1人")).toBe(null);
    expect(parseStatusUserid(" 文章選讀 (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面  ")).toBe(null);
    expect(parseStatusUserid("推 user1: 人,我是someone,呼叫器")).toBe(null);
    expect(parseStatusUserid("")).toBe(null);
  });
});

describe("parseListRow（主選單狀態列, menu.c#show_status）", () => {
  // %-14s 補的是位元組寬度：Big5 一個中文字 2 bytes。
  const b5len = (s) => {
    let n = 0;
    for (const ch of s) n += ch.charCodeAt(0) > 0x7f ? 2 : 1;
    return n;
  };
  const padTodayIs = (s) => s + " ".repeat(Math.max(0, 14 - b5len(s)));
  // vbarf 會把 \t 後的內容推到右端，這裡以固定空白模擬。
  const statusRow = (todayIs, pager, user = "someuser") =>
    `9/10周四 17:09${padTodayIs(todayIs)} 線上24683人,我是${user},呼叫器${pager}` +
    `          (h)說明`;

  // 線上實測（debug 錄製檔的底列）。帳號已換成同長度的佔位符
  // （本 repo 公開，不寫真實 PTT 帳號），其餘逐 byte 照抄。
  test("線上實際位元組（系統資訊區子選單底列）", () => {
    expect(
      parseListRow(
        "9/10周四 17:09 [ 射手時 ]    線上25809人,我是bbsuser001,呼叫器開啟          (h)說明"
      )
    ).toBe(true);
  });

  test("關閉 / 開啟", () => {
    expect(parseListRow(statusRow(" 今日主題", "關閉"))).toBe(true);
    expect(parseListRow(statusRow(" 今日主題", "開啟"))).toBe(true);
  });

  // str_pager_modes 的後三種：使用者把呼叫器設成拔掉/防水/好友時，主選單
  // 一樣是主選單 —— 認不出來的話 setPageState 判不出 MENU、
  // list_session.classifyListScreen 認不出 menu（離板交易的 expect 永不完成）。
  test("拔掉 / 防水 / 好友（str_pager_modes 其餘三種）", () => {
    expect(parseListRow(statusRow(" 今日主題", "拔掉"))).toBe(true);
    expect(parseListRow(statusRow(" 今日主題", "防水"))).toBe(true);
    expect(parseListRow(statusRow(" 今日主題", "好友"))).toBe(true);
  });

  test("today_is 緊接時間、首字非空白（%-14s 左對齊）", () => {
    expect(parseListRow(statusRow("今日主題就是這個", "關閉"))).toBe(true);
  });

  test("today_is 為空（%-14s 補滿空白）", () => {
    expect(parseListRow(statusRow("", "關閉"))).toBe(true);
  });

  test("today_is 塞滿 14 bytes 的中文（轉 Unicode 後只有 7 字）", () => {
    expect(parseListRow(statusRow("今日主題七個字", "開啟"))).toBe(true);
  });

  // 時 %d 不補零、分 %02d 補零；月/日皆不補零。星期取 myweek 的七個字。
  test("個位數月/日/時（%d/%d …%d:%02d）", () => {
    expect(
      parseListRow("1/2周一 9:05              線上100人,我是ab,呼叫器關閉  (h)說明")
    ).toBe(true);
  });

  // 這一條是本次 bug 的回歸釘子：舊格式是憑空捏造的，不可以再被接受，
  // 否則下一個人「兩種都收」的好意會讓錯誤格式繼續看起來像有出處。
  test("pttbbs 史上不存在的舊捏造格式 → false", () => {
    expect(
      parseListRow(
        "[7/26 星期日 14:30] 今日主題     線上24683人, 我是someuser  [呼叫器]關閉 "
      )
    ).toBe(false);
  });

  test("看板文章列表 feeter 不得誤判為選單", () => {
    expect(
      parseListRow(
        " 文章選讀 (y)回應(X)推文(^X)轉錄 (=[]<>)相關主題(/?a)找標題/作者 (b)進板畫面  "
      )
    ).toBe(false);
  });

  test("空字串 / 文章狀態列 → false", () => {
    expect(parseListRow("")).toBe(false);
    expect(
      parseListRow("  瀏覽 第 1/5 頁 (  9%)  目前顯示: 第 01~20 行  (←q)離開 ")
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseListRow — **新版**狀態列（PTT2 2026-09-20、PTT1 10/04）
//
// CONFIRMED（讀碼 @ pttbbs origin/piaip.newui 7e35b24e，menu.c#show_status）：
//   lbuf = VCLR_FOOTER_CAPTION " %s "            ← cmdtitle（主功能表／休閒遊樂…）
//          ANSI(1;33;45) "%-14s"                  ← SHM->today_is
//          ANSI(30;47) " %d/%d 週%s %d:%02d | "
//          ANSI(31) "%s" ANSI(30)                 ← cuser.userid
//   n = 上面的長度；再接 " | 線上" ANSI(31) "%d" ANSI(30) "人"
//   子選單（menu_index != M_MMENU）若 stream_width(lbuf)+22 > t_columns-1
//     ⇒ lbuf[n] = '\0'，**整段「 | 線上N人」被截掉**（80 欄幾乎必然）
//   rbuf（vbarlr 靠右）：子選單 "(←)回到上層 (h)說明 "，主選單 "(h)說明 "
//   ⇒ 公告寫的「(?)回到上層」是錯的；「週X H:MM | ID」才是必印段。
//
// 上面那段舊格式 describe 一條都不准刪：PTT1/PTT2 上線時間不同，兩種格式並存。
// ---------------------------------------------------------------------------
describe("parseListRow（新版狀態列，menu.c#show_status）", () => {
  // ANSI 已被 term_buf 吃掉，parseListRow 拿到的是純文字。帳號是佔位符。
  const newRow = (label, { online = " | 線上25809人", tail = "(h)說明 " } = {}) =>
    ` ${label} [ 秋分 ]       9/25 週四 10:06 | someuser${online}` +
    "          " + tail;

  test("主功能表底列", () => {
    expect(parseListRow(newRow("主功能表"))).toBe(true);
  });

  test("子選單底列（寬度夠，含線上人數與 (←)回到上層）", () => {
    expect(parseListRow(newRow("休閒遊樂", { tail: "(←)回到上層 (h)說明 " }))).toBe(true);
  });

  // bug 重現：80 欄子選單的「 | 線上N人」被 lbuf[n]='\0' 截掉。舊實作要求線上人數
  // ⇒ 失配 ⇒ setPageState 進不了 MENU、classifyListScreen 判不出 menu。
  test("子選單截掉「 | 線上N人」仍命中", () => {
    const row = newRow("休閒遊樂", { online: "", tail: "(←)回到上層 (h)說明 " });
    expect(row.includes("線上")).toBe(false);
    expect(parseListRow(row)).toBe(true);
  });

  test("沒有「我是」也沒有「呼叫器」仍命中", () => {
    const row = newRow("主功能表");
    expect(row.includes("我是")).toBe(false);
    expect(row.includes("呼叫器")).toBe(false);
    expect(parseListRow(row)).toBe(true);
  });

  test("個位數月/日/時（%d/%d、%d:%02d）", () => {
    expect(parseListRow(" 主功能表 [ 端午 ]       1/2 週一 9:05 | ab | 線上100人 ")).toBe(true);
  });

  // 別的畫面不可被誤判成選單。setPageState 另有 row 0 反白閘門擋在前面。
  test.each([
    [" 文章列表  (y)回應 (X)推文 (^X)轉錄                   (h)說明 ", "新版文章列表 footer"],
    ["  瀏覽 第 1/5 頁 (  9%)  目前顯示: 第 01~20 行  (y)回應 (X)推文    (←)離開 (h)說明 ", "新版 pmore 狀態列"],
    [" 看板列表  (m)加入最愛 (v)已讀/未讀                    (h)說明 ", "新版看板列表 footer"],
    ["9/25 週四 10:06 今日主題", "新版日期後沒有「 | 」"],
    [" 主功能表 [ 秋分 ]       9/25 週四 10:06 someuser 線上1人", "新版星期卻沒有「 | 」分隔"],
    ["", "空列"],
  ])("%s → false（%s）", (row) => {
    expect(parseListRow(row)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 水球/廣播（message_inbox.js 直接吃 b2u(原始 WS bytes)，不是
// 渲染後的畫面，所以比對的是 server wire 上的真實 byte 序列）
//
// 官方 mbbsd/mbbsd.c#show_call_in → mbbsd/kaede.c#outmsg：
//   一般：ANSI_COLOR(1;33;46) "★%s" ANSI_COLOR(37;45) " %s " ANSI_RESET
//   PLAY_ANGEL(MSGMODE_TOANGEL)：ANSI_COLOR(1;37;46) "★%s" …（同結構）
// include/ansi.h：ANSI_COLOR(x) = ESC "[" x "m"、ANSI_RESET = ESC "[m"。
// 但 wire 上的 ANSI **不是 source 字面**：PTT 用 pfterm，由 pfterm.c#fterm_chattr
// 重新產生最短序列 ESC "[" [0;] [1;] [5;] [3fg;] [4bg] "m"，所以 upstream 的
// "37;45" 在線上呈現為 "0;1;37;45"（fg 回到預設 7 觸發 reset ＋
// FTCONF_WORKAROUND_BOLD 補印 37）。兩種都要能解。
// 尾端的 ESC "[K"（清到行尾）只有新訊息比上一則短時才會送 ⇒ 不可強制要求。
// ---------------------------------------------------------------------------
function parseWaterball(str) {
  const ball = WATERBALL_SCAN_RE.exec(str);
  if (ball) return { userId: ball[1], message: ball[2] };
  const cast = BROADCAST_SCAN_RE.exec(str);
  return cast && { message: cast[1] };
}

describe("水球與廣播的位元組格式（show_call_in / outmsg）", () => {
  test("官方字面序列（ANSI_COLOR(37;45)、無尾隨 [K）", () => {
    const wire = "\x1b[1;33;46m★someuser\x1b[37;45m 你好嗎 \x1b[m";
    expect(parseWaterball(wire)).toEqual({
      userId: "someuser",
      message: "你好嗎"
    });
  });

  test("帶 [K（doupdate o_cleol：新訊息比前一則短）", () => {
    const wire = "\x1b[1;33;46m★someuser\x1b[37;45m 嗨 \x1b[m\x1b[K";
    expect(parseWaterball(wire)).toEqual({ userId: "someuser", message: "嗨" });
  });

  // 線上實際觀察到的變體（PttChrome 原作從 term.ptt.cc 流量歸納；PTT 跑的是
  // 私有 commit 50372909，顏色前綴與 upstream 字面不同）。兩者都要吃。
  test("線上觀察變體（[0;1;37;45m）", () => {
    const wire = "\x1b[1;33;46m★someuser\x1b[0;1;37;45m 你好嗎 \x1b[m\x1b[K";
    expect(parseWaterball(wire)).toEqual({
      userId: "someuser",
      message: "你好嗎"
    });
  });

  test("PLAY_ANGEL 小天使變體（[1;37;46m 開頭）", () => {
    const wire = "\x1b[1;37;46m★angelid\x1b[37;45m 神諭 \x1b[m";
    expect(parseWaterball(wire)).toEqual({ userId: "angelid", message: "神諭" });
  });

  // 自己的小天使回水球：mbbsd/wmsg.c 的 WATERBALL_ANSWER 分支把 from_id 換成
  // angel.c#angel_load_my_fullnick 的「<暱稱>小天使」，發送者欄是中文。
  test("小天使回的水球（發送者是「<暱稱>小天使」）", () => {
    const wire = "\x1b[1;33;46m★喵喵小天使\x1b[37;45m 收到囉 \x1b[m";
    expect(parseWaterball(wire)).toEqual({ userId: "喵喵小天使", message: "收到囉" });
  });

  // 廣播/系統訊息 fallback：doupdate 的 rel_move 先定位到第 24 列再上色。
  test("底列廣播 fallback（ESC[24;NNH ESC[1;37;45m …）", () => {
    const wire = "\x1b[24;12H\x1b[1;37;45m系統廣播訊息\x1b[m";
    expect(parseWaterball(wire)).toEqual({ message: "系統廣播訊息" });
  });

  test("一般畫面更新 → null", () => {
    expect(parseWaterball("\x1b[H\x1b[2J\x1b[1;33m一般內容\x1b[m")).toBeNull();
    expect(parseWaterball("")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// Big5 <-> Unicode（src/conv/*.bin 查表；PTT 全站 Big5，見 CLAUDE.md）
// ---------------------------------------------------------------------------
describe("b2u / u2b（Big5 轉碼）", () => {
  beforeAll(() => {
    loadBig5Tables();
  });

  test("ASCII 原樣通過", () => {
    expect(b2u("hello")).toBe("hello");
    expect(u2b("hello")).toBe("hello");
  });

  test("常見 PTT 符號 round-trip", () => {
    // 推文型別記號（bbs.c#recommend 的 ctype[]）與列表 mark。
    for (const s of ["推", "噓", "→", "★", "□", "◆", "※", "《》"]) {
      expect(b2u(u2b(s))).toBe(s);
    }
  });

  test("混合中英文 round-trip", () => {
    const s = "推 someuser: 好文推推 07/26";
    expect(b2u(u2b(s))).toBe(s);
  });

  // Big5 收了日文假名、希臘/俄文字母，所以要挑真的沒有的（U+0100 拉丁擴充 A）。
  test("非 Big5 字元 → u2b 產出 \\xFF\\xFD", () => {
    expect(u2b("Ā")).toBe("\xFF\xFD");
  });

  // b2u 收到落單的 lead byte（跨封包切斷的最後一 byte）不得吞掉或丟例外。
  test("結尾落單 byte 原樣保留", () => {
    expect(b2u("ab\xA1")).toBe("ab\xA1");
  });
});

// DBCS lead byte 範圍。Big5 lead 是 0x81-0xFE；screen.c#outc 另把 0x00/0xFF
// 視為無效（不進虛擬螢幕）。
describe("isDBCSLead", () => {
  test("0x81 / 0xFE 是 lead", () => {
    expect(isDBCSLead("\x81")).toBe(true);
    expect(isDBCSLead("\xFE")).toBe(true);
    expect(isDBCSLead("\xA1")).toBe(true);
  });

  test("0x80 / 0xFF / ASCII 不是 lead", () => {
    expect(isDBCSLead("\x80")).toBe(false);
    expect(isDBCSLead("\xFF")).toBe(false);
    expect(isDBCSLead("A")).toBe(false);
    expect(isDBCSLead(" ")).toBe(false);
  });
});

// 使用者自訂快捷鍵/巨集的 caret notation（^C、^[ …）→ 實際控制碼。
describe("unescapeStr（caret notation）", () => {
  test("^A..^_ → 對應控制碼", () => {
    expect(unescapeStr("^A")).toBe("\x01");
    expect(unescapeStr("^[")).toBe("\x1b");
    expect(unescapeStr("^@")).toBe("\x00");
    expect(unescapeStr("^_")).toBe("\x1f");
  });

  test("^? → DEL", () => {
    expect(unescapeStr("^?")).toBe("\x7f");
  });

  test("\\\\ 與 \\^ 逸出", () => {
    expect(unescapeStr("\\\\x")).toBe("\\x");
    expect(unescapeStr("\\^x")).toBe("^x");
  });

  test("無法辨識的 ^ 後綴保留為字面 ^", () => {
    expect(unescapeStr("^ x")).toBe("^ x");
  });

  test("一般文字原樣通過", () => {
    expect(unescapeStr("abc")).toBe("abc");
  });
});
