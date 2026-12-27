// 新留言系統的長留言：被 PTT 每 60 格切開的同一行接回來（純函式，無 DOM；docs/article-paragraphs.md「留言」）。
//
// 切行規則（pttbbs bof/service/nest/model/commenttext.go#WrapComment／wrapRow，跟 mbbsd 的 mbs_wrap_row 同一套）：
// 一列放到下一個字會超過 60 格才切、不看單字、不丟字。所以被切開的列只有兩種寬度：60 格，或 59 格（下一個字是全形）。
// 畫面上看不到列尾的空白 ⇒「再加下一個字剛好 60 格」多半是切在空白上（英文每五六次就有一次），接起來要補一格；
// 列尾連續兩格以上空白的不接（跟作者自己換行分不出來）。
//
// 拿不準就不接：條列、`>>樓號`、分隔線開頭的行，就算上一列剛好寫滿也當成作者自己換行。
import { rowToText } from './comment_parse';
import { LIST_ITEM_RE, RULE_RE } from './article_paragraphs';
import { textCellWidth } from './string_util';

export const COMMENT_ROW_CELLS = 60;
const HALF_RE = /[\x21-\x7e]/;
const OWN_LINE_RE = /^(>>\d|　)/;

/**
 * 同一則留言的上一列、下一列（只有內容、列尾空白已去掉）是不是同一行。
 * @returns {null | { space: boolean }} space ＝中間要補一格空白
 */
export function commentRowsJoin(a, b) {
  if (!a || !b || LIST_ITEM_RE.test(b) || OWN_LINE_RE.test(b) || RULE_RE.test(a) || RULE_RE.test(b)) return null;
  const width = textCellWidth(a);
  if (width > COMMENT_ROW_CELLS) return null; // 不是這一代的格式
  const need = width + textCellWidth(b[0]);
  if (need > COMMENT_ROW_CELLS) return { space: false };
  // 差剛好一格：切在空白上、那一格看不到。兩邊都是全形字時不會有空白 ⇒ 當成作者自己換行。
  return need === COMMENT_ROW_CELLS && b[0] !== ' ' && (HALF_RE.test(a.slice(-1)) || HALF_RE.test(b[0]))
    ? { space: true }
    : null;
}

// 這一列的留言內容；不是看得到的新格式留言 ⇒ null。
const contentOf = (a, chars) =>
  a && !a.hidden && a.contentCol != null && (a.modern || a.modernBody)
    ? rowToText(chars.slice(a.contentCol, a.contentEnd)).trimEnd()
    : null;

/**
 * 把同一行的列標起來（只寫 result[row]）：第一列 `commentParagraph`＝幾列，其餘 `mergedIntoParagraph`；
 * 列尾要補一格空白的那一列 `joinSpace`。內容沒變就沿用 cache 裡同一批物件（節點才不會重建）。
 * 參數同 article_paragraphs.applyParagraphs。
 */
export function applyCommentParagraphs(result, lines, from, cache) {
  const n = lines.length;
  let row = from;
  let text = row < n ? contentOf(result[row], lines[row]) : null;
  while (row < n) {
    let end = row;
    const spaces = [];
    let next = null;
    for (;;) {
      const a = result[end + 1];
      next = end + 1 < n ? contentOf(a, lines[end + 1]) : null;
      const j = a && a.modernBody ? commentRowsJoin(text, next) : null;
      if (!j) break;
      spaces.push(j.space);
      text = next;
      ++end;
    }
    if (end > row) {
      const count = end - row + 1;
      let hit = cache.get(lines[row]);
      if (!(hit && hit.base.length === count && hit.base.every((b, i) => b === result[row + i] && hit.lines[i] === lines[row + i]))) {
        const base = result.slice(row, end + 1);
        const marked = base.map((a, i) => ({
          ...a,
          ...(i ? { mergedIntoParagraph: true } : { commentParagraph: count }),
          ...(spaces[i] ? { joinSpace: true } : {}),
        }));
        hit = { base, lines: lines.slice(row, end + 1), marked };
        cache.set(lines[row], hit);
      }
      for (let i = 0; i < count; ++i) result[row + i] = hit.marked[i];
    }
    row = end + 1;
    text = next;
  }
}

/**
 * 接成一段的留言，每一列在畫面上的哪幾格是這一段的字：第一列從行首（帳號）到內容結尾，其餘只有內容。
 * 第一列 end 之後是時間與樓號，要整段當文字用的人（選取文字頁、複製）放到段尾。row＝標了 `commentParagraph` 的那一列。
 * @returns {{ start: number, end: number, space: boolean }[]} space ＝後面要補一格空白
 */
export function commentParagraphSpans(annotations, row) {
  return annotations
    .slice(row, row + annotations[row].commentParagraph)
    .map((a, i) => ({ start: i ? a.contentCol : 0, end: a.contentEnd, space: !!a.joinSpace }));
}

/** 之後往後接新列時最早可能改變的列：最後一列是留言 ⇒ 它可能再接下去（退到段首由 paragraphFrontier 做）。 */
export function commentParagraphFrontier(result, frontier) {
  const last = result[result.length - 1];
  return last && !last.hidden && (last.modern || last.modernBody) ? Math.min(frontier, result.length - 1) : frontier;
}
