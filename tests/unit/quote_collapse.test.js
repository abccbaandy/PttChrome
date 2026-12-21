// P106 好讀文章把長引言收起來：純邏輯層（src/js/quote_collapse.js）。
// 引言格式照 pttbbs mbbsd/edit.c 回文引用（每行加「: 」、遇「--」停、多層＝「: : 」）。
import {
  QUOTE_COLLAPSE_MIN,
  QUOTE_KEEP,
  applyQuoteCollapse,
  findQuoteRuns,
  isQuoteLine,
  isQuoteWrapContinuation,
  quoteRunKeys,
} from "../../src/js/quote_collapse";
import { color, row, seg } from "./helpers/screen_fixtures";

const quote = (n, prefix = ": ") => Array.from({ length: n }, (_, i) => prefix + "原文第 " + (i + 1) + " 行");

describe("isQuoteLine", () => {
  test.each([
    [": 原文", true],
    [": : 兩層引言", true],
    [":", true], // 原文空行被引成「: 」，畫面去掉行尾空白
    [": ", true],
    [":)", false],
    [":D 好好笑", false],
    ["推 abc: 推文", false],
    [" : 前面有空白", false],
    ["", false],
    [null, false],
  ])("%j ⇒ %s", (text, want) => {
    expect(isQuoteLine(text)).toBe(want);
  });
});

describe("findQuoteRuns", () => {
  test("連續 5 行以上才算；4 行不算", () => {
    expect(QUOTE_COLLAPSE_MIN).toBe(5);
    expect(findQuoteRuns(["※ 引述《a》之銘言：", ...quote(4), "回文"])).toEqual([]);
    expect(findQuoteRuns(["※ 引述《a》之銘言：", ...quote(5), "回文"])).toEqual([{ start: 1, end: 6 }]);
  });

  test("夾一行回文就斷開重算：引言1／回文1／引言2／回文2 每段各自算", () => {
    const texts = [...quote(3), "回文一", ...quote(6), "回文二", ": 單行"];
    expect(findQuoteRuns(texts)).toEqual([{ start: 4, end: 10 }]);
  });

  test("多層引言跟一層的連在一起算；引言裡的空行（「:」）不斷開", () => {
    const texts = [": 一層", ": : 兩層", ":", ": : : 三層", ": 一層"];
    expect(findQuoteRuns(texts)).toEqual([{ start: 0, end: 5 }]);
  });

  test("文末那段（後面沒有回文）也算", () => {
    expect(findQuoteRuns(["回文", ...quote(7)])).toEqual([{ start: 1, end: 8 }]);
  });
});

describe("quoteRunKeys", () => {
  test("同一段首文字出現兩次 ⇒ 兩個不同 key；不同段首互不影響", () => {
    const texts = [...quote(5), "回文", ...quote(5), "回文", ...quote(5, ": : ")];
    const runs = findQuoteRuns(texts);
    expect(runs.length).toBe(3);
    const keys = quoteRunKeys(texts, runs);
    expect(new Set(keys).size).toBe(3);
    expect(keys[0]).not.toBe(keys[1]);
  });
});

describe("applyQuoteCollapse", () => {
  const TEXTS = ["※ 引述《a》之銘言：", ...quote(7), "回文"];
  const KEY = () => quoteRunKeys(TEXTS, findQuoteRuns(TEXTS))[0];

  test("收起：留前 2 行，第 2 行標收起幾行與 key，其餘 quoteHidden（不標 hidden：列還在 DOM）", () => {
    const result = new Array(TEXTS.length);
    applyQuoteCollapse(result, null, TEXTS);
    expect(QUOTE_KEEP).toBe(2);
    expect(result[1]).toBeUndefined();
    expect(result[2]).toEqual({ quoteKey: KEY(), quoteSkip: 5 });
    for (let r = 3; r <= 7; ++r) expect(result[r]).toEqual({ quoteHidden: true, quoteKey: KEY() });
    expect(result[8]).toBeUndefined();
  });

  test("剛好 5 行 ⇒ 收起 3 行", () => {
    const texts = ["回文", ...quote(5), "回文"];
    const result = new Array(texts.length);
    applyQuoteCollapse(result, null, texts);
    expect(result[2].quoteSkip).toBe(3);
    expect(result.filter((a) => a && a.quoteHidden).length).toBe(3);
  });

  test("展開（key 在 expanded 裡）：都不藏，第 2 行改標 quoteExpanded", () => {
    const result = new Array(TEXTS.length);
    applyQuoteCollapse(result, [KEY()], TEXTS);
    expect(result[2]).toEqual({ quoteKey: KEY(), quoteExpanded: 5 });
    for (let r = 3; r <= 7; ++r) expect(result[r]).toBeUndefined();
  });

  test("key 對不上（例如舊格式的段首文字）⇒ 照樣收起", () => {
    const result = new Array(TEXTS.length);
    applyQuoteCollapse(result, [TEXTS[1]], TEXTS);
    expect(result[2].quoteSkip).toBe(5);
  });

  test("同段首文字的兩段各自展開", () => {
    const texts = [...quote(5), "回文", ...quote(5), "回文"];
    const keys = quoteRunKeys(texts, findQuoteRuns(texts));
    const result = new Array(texts.length);
    applyQuoteCollapse(result, [keys[1]], texts);
    expect(result[1].quoteSkip).toBe(3);
    expect(result[2].quoteHidden).toBe(true);
    expect(result[7].quoteExpanded).toBe(3);
    expect(result[8]).toBeUndefined();
  });

  test("原本有的標註保留；展開時只拿掉自己加的標記", () => {
    const result = new Array(TEXTS.length);
    result[4] = { floor: 3 };
    applyQuoteCollapse(result, null, TEXTS);
    expect(result[4]).toEqual({ floor: 3, quoteHidden: true, quoteKey: KEY() });
    applyQuoteCollapse(result, [KEY()], TEXTS);
    expect(result[4]).toEqual({ floor: 3 });
  });

  test("別的功能已經藏起來的列不動：不掛 quoteHidden，展開後仍藏著", () => {
    const result = new Array(TEXTS.length);
    const other = { hidden: true, commentFilterHidden: true };
    result[5] = other;
    applyQuoteCollapse(result, null, TEXTS);
    expect(result[5]).toBe(other);
    applyQuoteCollapse(result, [KEY()], TEXTS);
    expect(result[5]).toBe(other);
  });

  test("再跑一次內容沒變 ⇒ 同一批物件（前沿快路徑要的穩定前綴）", () => {
    const result = new Array(TEXTS.length);
    applyQuoteCollapse(result, null, TEXTS);
    const before = result.slice();
    applyQuoteCollapse(result, null, TEXTS);
    result.forEach((a, i) => expect(a).toBe(before[i]));
  });

  test("短引言、沒有引言 ⇒ 一列都不動", () => {
    const texts = ["內文", ...quote(4), "回文"];
    const result = new Array(texts.length);
    applyQuoteCollapse(result, null, texts);
    expect(result.every((a) => a === undefined)).toBe(true);
  });
});

// ---- pmore 折行續行（2026-12-20 錄製：Stock「Re: [新聞] 輝達不賣晶片反而更賺？」）----
// 轉貼新聞的原文行本來就接近 80 欄，被引用加上「: : 」後超過 pmore 的顯示寬度 ⇒ pmore 把一個檔案行
// 折成兩列，續行（「備所」「出租」…）沒有「: 」。以前 findQuoteRuns 只認「: 」開頭 ⇒ 一段四十幾行的
// 引言被續行切成好幾截，只有剛好連滿 5 行的那幾截收起來（使用者回報「只收一部分」）。
// 下面的列文字照錄製檔第 2 頁（t=545812）逐字抄；顏色照 pmore：檔案行行首是「: 」⇒ 整個檔案行
// （含折下來的續行）都是 ANSI_COLOR(0;36)。
const CYAN = color(6, 0, false);
const STOCK_ROWS = [
  [": : 發布時間： 2026-12-19 13:33", CYAN],
  [": : 記者署名： 羅昀玫", CYAN],
  [": : 原文內容：", CYAN],
  [": : 輝達 (NVDA-US) 執行長黃仁勳為防堵人工智慧 (AI) 晶片遭違規轉運，提出保留設", CYAN],
  ["備所", CYAN],
  [": : 有權的新商業模式。華爾街投行伯恩斯坦 (Bernstein) 最新試算顯示，若輝達改採", CYAN],
  ["出租", CYAN],
  [": :  GPU 的方式與雲端業者分潤，五年自由現金流現值可達直接出售硬體稅後貢獻利潤的", CYAN],
  [": :  2.17 倍，但租金水準與設備使用率將是左右收益的關鍵。", CYAN],
  [": : 黃仁勳 12 月 10 日在為美國眾議院閉門聽證會準備的聲明中提出，輝達將完整 AI ", CYAN],
  ["系統", CYAN],
  [": : 交付區域雲端服務業者後，仍保留設備整個生命週期的所有權，藉此限制硬體轉售，", CYAN],
  ["並方", CYAN],
  [": : 便查核設備流向與最終使用者。", CYAN],
  ["", undefined],
  ["--", undefined],
];
const build = (rows) => ({
  texts: rows.map(([t]) => t.replace(/\s+$/, "")),
  lines: rows.map(([t, c]) => row(c ? seg(t, c) : seg(t))),
});

describe("pmore 折行續行（引言行太長被折到下一列）", () => {
  test("錄製實例：續行接回同一段 ⇒ 整段一起收，不再被切成好幾截", () => {
    const { texts, lines } = build(STOCK_ROWS);
    // 只看文字（舊行為）：被續行切成 3／1／2／2／1 行的小段，沒有一段夠 5 行。
    expect(findQuoteRuns(texts)).toEqual([]);
    // 帶上格子：14 列是同一段。
    expect(findQuoteRuns(texts, QUOTE_COLLAPSE_MIN, lines)).toEqual([{ start: 0, end: 14 }]);
    const result = new Array(texts.length);
    applyQuoteCollapse(result, null, texts, lines);
    expect(result[1].quoteSkip).toBe(12);
    for (let r = 2; r < 14; ++r) expect(result[r].quoteHidden).toBe(true);
    expect(result[14]).toBeUndefined();
  });

  test("各個續行都認得；續行的續行（一個檔案行折成三列）也接得上", () => {
    const { texts, lines } = build([
      [": " + "長".repeat(38), CYAN],
      ["續".repeat(39), CYAN],
      ["尾巴", CYAN],
      [": 下一行", CYAN],
    ]);
    expect(isQuoteWrapContinuation(lines[0], lines[1], texts[1])).toBe(true);
    expect(isQuoteWrapContinuation(lines[1], lines[2], texts[2])).toBe(true);
    expect(findQuoteRuns(texts, 1, lines)).toEqual([{ start: 0, end: 4 }]);
  });

  test("寫滿的引言後面緊接預設色的回文 ⇒ 不是續行（寧可少收，不收錯）", () => {
    const { texts, lines } = build([
      [STOCK_ROWS[3][0], CYAN],
      ["我覺得這篇分析有問題", undefined],
    ]);
    expect(isQuoteWrapContinuation(lines[0], lines[1], texts[1])).toBe(false);
  });

  test("上一列沒寫滿 ⇒ 下一列就算同色也不是續行", () => {
    const { texts, lines } = build([
      [": : 原文內容：", CYAN],
      ["同色但不是續行", CYAN],
    ]);
    expect(isQuoteWrapContinuation(lines[0], lines[1], texts[1])).toBe(false);
  });

  test("「※ 引述」（綠色）、空白列、「> 」開頭的列都不算續行", () => {
    const green = color(2, 0, false);
    const { texts, lines } = build([
      [STOCK_ROWS[3][0], CYAN],
      ["※ 引述《someone (某人)》之銘言：", green],
      ["", CYAN],
      ["> 別的引言格式", CYAN],
    ]);
    expect(isQuoteWrapContinuation(lines[0], lines[1], texts[1])).toBe(false);
    expect(isQuoteWrapContinuation(lines[0], lines[2], texts[2])).toBe(false);
    expect(isQuoteWrapContinuation(lines[0], lines[3], texts[3])).toBe(false);
  });

  test("上一列不是引言段 ⇒ 不會憑空開始一段", () => {
    const { texts, lines } = build([
      ["內文".repeat(19) + "寫滿", CYAN],
      ["續", CYAN],
    ]);
    expect(findQuoteRuns(texts, 1, lines)).toEqual([]);
  });
});
