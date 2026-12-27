// 複製文章時，被 PTT 每 78 欄切開的同一段不帶換行（pref copyJoinParagraphs，規則 docs/article-paragraphs.md）。
//
// 畫面不變，只改剪貼簿的字。瀏覽器給的選取文字照行對回畫面的列（data-row），對得上、而且那幾列本來就是
// 同一段（article_paragraphs.js，同手機畫面那一套）才把中間的換行拿掉；對不上就原樣。
// 手機好讀文章的段落已經在畫面上接好（選取文字裡本來就沒有換行）⇒ 在這裡自然對不上，不會動到。
import { applyParagraphs, scanRows } from "../js/article_paragraphs";
import {
  applyCommentParagraphs,
  commentParagraphSpans,
} from "../js/comment_paragraphs";
import { rowToText } from "../js/comment_parse";
import { runIsolated } from "../js/event";
import { readEffectivePrefs } from "../js/pref_storage";
import { parseStatusRow } from "../js/string_util";

// 畫面這一份的逐列標註，段落標好；不是文章 ⇒ null。
// 好讀長頁（含存到本機的唯讀頁）認 stableRows；原生 24 列認最下面的 pmore 狀態列，
// 認不出（列表、選單、編輯器、推文選單蓋住狀態列）就不動。
function markedRows({ lines, annotations, enhance }, texts) {
  const n = lines.length;
  let page = null;
  if (!enhance || !enhance.stableRows) {
    page = n ? parseStatusRow(texts[n - 1]) : null;
    if (!page) return null;
  } else if (enhance.reverseJunction != null) return null; // 反向讀取接合中：接合點上下不相鄰
  // 檔頭只有第一頁有。原生畫面翻到後面時墊幾列空的，scanRows 才不會把內文當檔頭。
  const pad = page && page.rowIndexStart > 1 ? 4 : 0;
  const blank = new Array(pad).fill("");
  const { facts } = scanRows(
    blank.map(() => []).concat(lines),
    blank.concat(texts),
    null,
  );
  const out = Array.from(lines, (_, r) => annotations[r]);
  applyParagraphs(out, lines, facts.slice(pad), 0, new WeakMap());
  applyCommentParagraphs(out, lines, 0, new WeakMap());
  return out;
}

// 選取的一端落在哪一列；不在某一列裡（整頁全選、落在兩列之間）⇒ null。
function rowOf(node, root) {
  const at = node.nodeType === 1 ? node : node.parentElement;
  const el = at && root.contains(at) ? at.closest("[data-row]") : null;
  const row = el ? Number(el.getAttribute("data-row")) : NaN;
  return Number.isInteger(row) ? row : null;
}

const clean = (s) => s.replace(/\u00a0/g, " ").trimEnd();

// 長留言的幾列接成一行：續行前面的縮排或帳號拿掉，第一列的時間與樓號移到最後。
// got＝那一列選到的字（只有頭尾兩列可能是一部分）。
function joinComment(rows) {
  let out = "";
  let tail = "";
  rows.forEach(({ line, text, got, span, first }, j) => {
    const full = clean(text);
    // 頭一列選的是列尾那一截、最後一列是列首那一截；整列都選到時兩者一樣。
    const from = j ? 0 : full.length - got.length;
    const to = from + got.length;
    const end = rowToText(line.slice(0, span.end)).trimEnd().length;
    const start = rowToText(line.slice(0, span.start)).length;
    out += text.slice(Math.max(from, start), Math.min(to, end));
    if (span.space && j < rows.length - 1) out += " ";
    if (first) tail = full.slice(Math.max(from, end));
  });
  return (out + tail).trimEnd();
}

/**
 * 選取文字裡同一段的列接起來（純函式）。start／end＝選取頭尾所在的列，null＝不在某一列裡。
 * marked＝逐列標註（段落第一列 `paragraph`＝每一列留幾格，長留言是 `commentParagraph`＝幾列；其餘列 `mergedIntoParagraph`）。
 */
export function joinSelectedLines(text, { lines, texts, marked, start, end }) {
  const src = text.split("\n");
  const got = src.map(clean);
  const at = new Map();
  got.forEach((t, i) => {
    if (!t) return;
    if (at.has(t)) at.get(t).push(i);
    else at.set(t, [i]);
  });
  const last = src.length - 1;
  // 第 r 列是不是第 i 行：整列相同；頭尾可以只選到一部分（頭要連到列尾、尾要從列首開始）。
  const matches = (r, i) => {
    const t = got[i];
    const full = clean(texts[r]);
    return (
      !!t &&
      (t === full ||
        (i === 0 && r === start && full.endsWith(t)) ||
        (i === last && r === end && full.startsWith(t)))
    );
  };
  const out = [];
  let done = 0; // src 處理到第幾行
  const find = (r) => {
    if (done === 0 && matches(r, 0)) return 0;
    const list = at.get(clean(texts[r]));
    const i = list ? list.find((x) => x >= done) : undefined;
    return i === undefined ? -1 : i;
  };
  const to = Math.min(end == null ? lines.length - 1 : end, lines.length - 1);
  for (let head = 0; head <= to; ++head) {
    const a = marked[head];
    const keeps = a && a.paragraph;
    const spans =
      a && a.commentParagraph && commentParagraphSpans(marked, head);
    if (!keeps && !spans) continue;
    const count = (keeps || spans).length;
    const stop = Math.min(head + count - 1, to);
    let r = Math.max(head, start || 0);
    while (r < stop) {
      const i = find(r);
      if (i < 0) {
        ++r;
        continue;
      }
      let k = 1;
      while (r + k <= stop && i + k <= last && matches(r + k, i + k)) ++k;
      if (k > 1) {
        while (done < i) out.push(src[done++]);
        if (spans) {
          out.push(
            joinComment(
              Array.from({ length: k }, (_, j) => ({
                line: lines[r + j],
                text: texts[r + j],
                got: got[i + j],
                span: spans[r + j - head],
                first: r + j === head,
              })),
            ),
          );
          done = i + k;
          r += k;
          continue;
        }
        let joined = "";
        for (let j = 0; j < k - 1; ++j) {
          const row = r + j;
          // 只選到後半列時，從選到的地方開始留。
          const from = clean(texts[row]).length - got[i + j].length;
          joined += rowToText(lines[row].slice(0, keeps[row - head])).slice(
            from,
          );
        }
        // 接起來的最後一行照舊（後面補滿的空白由各複製路徑自己處理，同別的行）。
        out.push(joined + src[i + k - 1]);
        done = i + k;
      }
      r += k;
    }
    head += count - 1;
  }
  if (!done) return text;
  while (done <= last) out.push(src[done++]);
  return out.join("\n");
}

/** 選取文字 → 要複製的字。不是文章、開關關著、對不上、出錯 ⇒ 原樣。 */
export function joinCopiedParagraphs(text, sel, root) {
  if (!text || !text.includes("\n") || !root || !root.__copyRows) return text;
  const joined = runIsolated("copyJoinParagraphs", () => {
    if (sel.rangeCount !== 1 || !readEffectivePrefs().copyJoinParagraphs)
      return text;
    const range = sel.getRangeAt(0);
    if (!range.intersectsNode(root)) return text;
    const source = root.__copyRows();
    if (!source) return text;
    const texts = Array.from(source.lines, (l) => rowToText(l));
    const marked = markedRows(source, texts);
    if (!marked) return text;
    return joinSelectedLines(text, {
      lines: source.lines,
      texts,
      marked,
      start: rowOf(range.startContainer, root),
      end: rowOf(range.endContainer, root),
    });
  });
  return typeof joined === "string" ? joined : text;
}
