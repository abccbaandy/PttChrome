// 看過的文章（只有文字）還原成列（src/js/read_article_rows.js，docs/read-article-search.md「離線打開」）。
import { colorizeLine, rowsFromText } from "../../src/js/read_article_rows";
import { rowToText } from "../../src/js/comment_parse";
import { setUnicodeCells } from "../../src/js/unicode_cells";
import { computeAnnotations } from "../../src/js/screen_annotations";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(() => loadBig5Tables());
afterEach(() => setUnicodeCells(false));

const TEXT = [
  " 作者  abc (阿不幸)                                             看板  Stock",
  " 標題  [新聞] 한국 熊 測試",
  " 時間  Sat Jun  6 16:38:19 2026",
  "─".repeat(39),
  "",
  "內文第一行 https://www.ptt.cc/bbs/Stock/M.1780735101.A.DC3.html",
  ": 引言",
  "剛好寫滿八十格的一列" + "字".repeat(30),
  "※ 發信站: 批踢踢實業坊(ptt.cc)",
  "推 someone: 推一個                                             06/06 16:40",
  "→ other   : 接話                             1.2.3.4 06/06 16:41",
];
const colors = (row, col) => {
  const c = row[col].getColor();
  return [c.fg, c.bg];
};

test("字、列數一個不差（全形字、Big5 收不下的字、寫滿的列、空行）", () => {
  const rows = rowsFromText(TEXT.join("\n"));
  expect(rows).toHaveLength(TEXT.length);
  expect(rows.map((r) => rowToText(r).trimEnd())).toEqual(TEXT);
  for (const r of rows) expect(r).toHaveLength(80);
});

test("記的時候「✓」只佔一格（一列 79 個）⇒ 不會被切掉一半", () => {
  const lines = ["✓".repeat(79), "內文 ✓ 測試"];
  expect(rowsFromText(lines.join("\n")).map((r) => rowToText(r).trimEnd())).toEqual(lines);
});

test("網址認得出來，可以點", () => {
  const row = rowsFromText(TEXT.join("\n"))[5];
  const at = row.findIndex((c) => c.isStartOfURL());
  expect(rowToText(row.slice(0, at))).toBe("內文第一行 ");
  expect(row[at].getFullURL()).toBe("https://www.ptt.cc/bbs/Stock/M.1780735101.A.DC3.html");
});

test("PTT 固定的顏色補回來：檔頭、分隔線、引言、系統列、推文", () => {
  const rows = rowsFromText(TEXT.join("\n"));
  expect(colors(rows[0], 1)).toEqual([4, 7]);
  expect(colors(rows[0], 79)).toEqual([7, 4]);
  expect(colors(rows[3], 0)).toEqual([6, 0]);
  expect(colors(rows[6], 0)).toEqual([6, 0]);
  expect(colors(rows[8], 0)).toEqual([2, 0]);
  expect(colors(rows[9], 0)).toEqual([15, 0]);
  expect(colors(rows[9], 3)).toEqual([11, 0]);
  expect(colors(rows[9], 12)).toEqual([3, 0]);
  expect(colors(rows[9], 79)).toEqual([7, 0]);
  expect(colors(rows[10], 0)).toEqual([9, 0]);
});

test("推文照樣認得出是誰、第幾樓", () => {
  const rows = rowsFromText(TEXT.join("\n"));
  const enhance = { blacklist: new Set(), titleBlacklist: [], pageState: 3, easyReading: true, stableRows: true, articleId: 1 };
  const anns = computeAnnotations(rows, enhance, null, true, {}, {}, {}, null, null).annotations;
  expect([9, 10].map((r) => anns[r] && anns[r].userid)).toEqual(["someone", "other"]);
});

test("檔頭的樣子出現在內文裡不上色；混進來的控制碼當沒有", () => {
  expect(colorizeLine(" 作者  abc", 7)).toBe(" 作者  abc");
  const rows = rowsFromText("甲\x1b[31m乙\r\n丙");
  expect(rows.map((r) => rowToText(r).trimEnd())).toEqual(["甲[31m乙", "丙"]);
});
