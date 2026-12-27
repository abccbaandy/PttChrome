// @ts-check
// 看過的文章只記了文字（read_articles.js）；離線打開時還原成畫得出來的列，交給同一個唯讀頁
// （term_view.showStaticArticle）。設計見 docs/read-article-search.md「離線打開」。
//
// 做法：文字照原來的列餵給一個跟文章一樣高的終端機緩衝區，全形字、網址由它照平常的規則認。
// 作者自己上的顏色沒有記，找不回來；PTT 固定的顏色（檔頭、引言、推文、系統列）照列的樣子補上。
// 只能在唯讀頁用：它把這一頁切成 Unicode 格子（setUnicodeCells），連著線的頁面不可以動。
import { TermBuf } from './term_buf';
import { AnsiParser } from './ansi_parser';
import { noteServerCodePoint, setUnicodeCells } from './unicode_cells';
import { createUtf8Inbound } from './wire_charset';
import { textCellWidth } from './string_util';

const COLS = 80;
const HEADER_ROWS = 3;
const HEADER_RE = /^( ?(?:作者|標題|時間) )(.*)$/;
const RULE_RE = /^─+$/;
const QUOTE_RE = /^[:>] /;
// 推文：「推 帳號: 內容   (IP) 月/日 時:分」。
const COMMENT_RE = /^([推噓→]) ([0-9A-Za-z]+)( *:)(.*?)((?: +\d+(?:\.\d+){3})? +\d\d\/\d\d \d\d:\d\d)?$/;

/**
 * 一列文字 → 帶色碼的一列（ptt 固定的配色：mbbsd/pmore.c 檔頭與引言、comments 的 FormatCommentString）。
 * @param {string} line
 * @param {number} row
 */
export function colorizeLine(line, row) {
  const head = row < HEADER_ROWS && HEADER_RE.exec(line);
  if (head) {
    const pad = ' '.repeat(Math.max(0, COLS - textCellWidth(line)));
    return `\x1b[0;34;47m${head[1]}\x1b[0;37;44m${head[2]}${pad}\x1b[m`;
  }
  if (row === HEADER_ROWS && RULE_RE.test(line)) return `\x1b[36m${line}\x1b[m`;
  if (QUOTE_RE.test(line)) return `\x1b[36m${line}\x1b[m`;
  if (line.startsWith('※ ')) return `\x1b[32m${line}\x1b[m`;
  const c = COMMENT_RE.exec(line);
  if (c)
    return `\x1b[1;${c[1] === '推' ? 37 : 31}m${c[1]} \x1b[33m${c[2]}\x1b[0;33m${c[3]}${c[4]}\x1b[m${c[5] || ''}`;
  return line;
}

/**
 * @param {string} text read_articles_store 的 text（一列一行，列尾空白已去掉）
 * @returns {any[]} 列（TermChar 陣列），列數＝行數
 */
export function rowsFromText(text) {
  // 控制字元不可能是文章的字；留著的話紀錄裡混進來的 ESC 會變成控制碼。
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/[\x00-\x09\x0b-\x1f\x7f]/g, '').split('\n');
  setUnicodeCells(true);
  // 「✓」這類字佔一格還是兩格，要看記的時候 PTT 是哪種寬度（unicode_cells.js 檔頭「格寬」）：有 Big5 收不下的字、
  // 或照兩格算會超過一列，就是一格的那種。整篇先看過再開始排，前後才一致。
  for (const ch of text) noteServerCodePoint(/** @type {number} */ (ch.codePointAt(0)));
  if (lines.some((line) => textCellWidth(line) > COLS)) noteServerCodePoint(0xd55c);
  /** @type {any} */
  const buf = Reflect.construct(/** @type {any} */ (TermBuf), [COLS, lines.length]);
  // 沒有畫面：解析器只問收到的是哪種編碼（格子編碼一律走 big5 那條，跟連線時一樣）。
  buf.view = { charset: 'big5' };
  buf.queueUpdate = () => {};
  const parser = Reflect.construct(/** @type {any} */ (AnsiParser), [buf]);
  const inbound = createUtf8Inbound();
  const utf8 = new TextEncoder();
  parser.feed('\x1b[?7l');
  lines.forEach((line, r) => {
    let bytes = '';
    for (const b of utf8.encode(`\x1b[${r + 1};1H` + colorizeLine(line, r))) bytes += String.fromCharCode(b);
    parser.feed(inbound.decode(bytes));
  });
  buf.updateCharAttr();
  return buf.lines;
}
