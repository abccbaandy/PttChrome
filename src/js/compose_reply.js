// 「寫文章」頁的回文：引言怎麼帶進來（docs/compose-page.md「回文」）。純函式，不碰 DOM、不送鍵。
//
// PTT 自己的引言（mbbsd/edit.c#edit_quote_into）要送出之後才塞進編輯器，寫的時候看不到、也不能先刪。這裡照同一套
// 規則從好讀已經讀到的文章做出一樣的引言，放進草稿讓使用者自己刪改；發的時候對 PTT 回答「不引用」。
import { textCellWidth } from './string_util';
import { pmoreMaxCol } from './body_wrap';

const HEADER_RULE_RE = /^\s*─{10,}/;
const QUOTE_HEAD_RE = /^※ 引述《.*》之銘言：$/;

// 檔頭第一列「 作者  id (暱稱)        看板  Test」→「id (暱稱)」（edit.c#quote_author 取到最後一個「)」）。
// 站內信的檔頭沒有看板。
export function quoteAuthor(row0) {
  const m = /^\s*作者[:：]?\s+(.+?)(?:\s+看板[:：]?\s+\S+)?\s*$/.exec(row0 || '');
  if (!m) return '';
  const name = m[1].trim();
  const end = name.lastIndexOf(')');
  return end >= 0 ? name.slice(0, end + 1) : name;
}

// edit.c#garbage_line：引言裡再引的那一層、空行、被引的「※ …」不帶進來。
function isGarbage(line) {
  let s = line;
  let level = 0;
  while (/^[:>]/.test(s)) {
    s = s.slice(1).replace(/^ /, '');
    if (level++ >= 1) return true;
  }
  s = s.trim();
  if (!s) return true;
  return level >= 1 && (/^※/.test(s) || s.indexOf('==>') === 0);
}

// 畫面上寫滿一列的是同一段折開的 ⇒ 接回去（折行符號「\」寫在內容寬度外面，一起拿掉）。整列都是符號的是分隔線，不接。
function joinWrapped(rows, cols) {
  const full = pmoreMaxCol(cols);
  const out = [];
  let open = false;
  for (const r of rows) {
    let t = r.trimEnd();
    if (t.endsWith('\\') && textCellWidth(t) > full + 1) t = t.slice(0, -1).trimEnd();
    if (open && t) out[out.length - 1] += t;
    else out.push(t);
    open = textCellWidth(t) >= full && /[\p{L}\p{N}]/u.test(t);
  }
  return out;
}

/**
 * 好讀累積頁的列文字 → 引言的每一行（含「※ 引述《…》之銘言：」）。認不出檔頭 ⇒ []（不猜，讓使用者自己寫）。
 * @param {string[]} rowTexts 從文章第一列開始
 * @param {number} cols
 */
export function buildReplyQuote(rowTexts, cols) {
  const author = quoteAuthor(rowTexts[0]);
  const rule = rowTexts.slice(0, 6).findIndex((t) => HEADER_RULE_RE.test(t));
  if (!author || rule < 0) return [];
  const body = [];
  for (let r = rule + 1; r < rowTexts.length; ++r) {
    const t = rowTexts[r].trimEnd();
    if (t === '--' || t.indexOf('※ 發信站:') === 0) break;
    body.push(rowTexts[r]);
  }
  const lines = joinWrapped(body, cols).filter((t) => !isGarbage(t));
  return lines.length ? ['※ 引述《' + author + '》之銘言：'].concat(lines.map((t) => ': ' + t)) : [];
}

// 引言行（edit.c#check_quote 的判準），「※ 引述」那行另外算。
const isQuoteLine = (l) => /^[:>] /.test(l) || l === ':';

export const isQuoted = (l) => isQuoteLine(l) || QUOTE_HEAD_RE.test(l);

// 有沒有自己寫的字。
export const hasOwnText = (lines) => lines.some((l) => l.trim() && !isQuoted(l));

// edit.c#check_quote：引言行數的四分之一比其他有字的行多 ⇒ PTT 存檔時會擋下來問。「--」之後不算。
export function tooMuchQuote(lines) {
  const end = lines.indexOf('--');
  const own = end < 0 ? lines : lines.slice(0, end);
  const quoted = own.filter((l) => /^[:>] /.test(l)).length;
  const rest = own.filter((l) => !/^[:>] /.test(l) && l.trim()).length;
  return quoted >> 2 > rest;
}

// 內文裡有引言 ⇒ 全部拿掉；沒有 ⇒ 把當初的引言放回最前面。
export function toggleQuote(body, quote) {
  const lines = body.split('\n');
  if (lines.some(isQuoted)) return lines.filter((l) => !isQuoted(l)).join('\n').replace(/^\n+/, '');
  return quote + '\n\n' + body;
}
