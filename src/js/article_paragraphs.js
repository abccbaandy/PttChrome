// 文章裡被切成好幾列的段落，判斷哪幾列其實是同一段（純函式，無 DOM；規則與「不接」清單見
// docs/article-paragraphs.md，守護 tests/unit/article_paragraphs.test.js）。
//
// 用在手機好讀文章：接起來照螢幕寬度排（screen_annotations.js 標註、render/screen.js 畫），以及複製文章的字
// （render/copy_paragraphs.js）。
//
// 列為什麼會斷在 78 欄左右：檔案裡一行太長時 pmore 逐字元硬折（pmore.c#mf_display，一列最多寫到
// body_wrap.pmoreMaxCol＝77 欄，放不下的整個字移到下一列）；Markdown 文章則由 nest.svc 事先照字折好
// （service/mdansi/mdansi.go，Width 78，斷在空白時那個空白丟掉）。編輯器自己的上限是 511
// （config.h#WRAPMARGIN），跟這裡無關。
//
// 原則：拿不準就不接。接錯會毀掉表格和圖，沒接只是跟原本一樣。
import { articleLineClasses, LINE_TIGHT } from './line_spacing';
import { pmoreMaxCol } from './body_wrap';
import { isQuoteLine, isQuoteWrapContinuation } from './quote_collapse';
import { textCellWidth } from './string_util';

// 一列加上下一列第一個字超過這個寬度 ⇒ 是放不下才換行的。
export const JOIN_MIN_CELLS = 77;

// 推文、系統列、簽名檔分隔、引言、分隔線開頭的列。
const NOT_BODY_RE = /^\s*(推|噓|→|※|--|:|>|─)/;
const TABLE_GAP_RE = /\S {2,}\S|\S \d[\d.]* /g;
export const RULE_RE = /[=\-_─━]{8,}/;
// 條列的開頭：「2.」「2、」「2)」（「1.5」不是）、「(2)」「二、」、符號加空白。Markdown 的「•」經 Big5 變成「‧」。
export const LIST_ITEM_RE = /^(\d+([、)]|\.(?!\d))|[（(]\d+[)）]|[一二三四五六七八九十]+、|[•‧◦*●○■◆◇\-+]\s)/;
const FIRST_WORD_RE = /^([\x21-\x7e]+|.)/u;
const ASCII_END_RE = /[\x21-\x7e]$/;
const ASCII_START_RE = /^[\x21-\x7e]/;
// 這些字的前面／後面本來就不會有空白（句子裡的標點、括號）。
const NO_SPACE_BEFORE_RE = /^[,.;:!?)\]}%]/;
const NO_SPACE_AFTER_RE = /[([{]$/;

// pmore 折行時可以在列尾畫一個亮白的「\」（pmore.c#MFDISP_WRAP_INDICATOR，使用者可開關）。
// 它不是文章的字，接起來時不畫。使用者把 pmore 切成「截斷」時同一格改畫「>」：後面的字沒顯示出來，不能接。
function isPmoreMark(chars, col, mark) {
  const c = chars[col];
  if (!c || c.ch !== mark || col < pmoreMaxCol(chars.length)) return false;
  const color = c.getColor();
  return color.fg === 15 && !color.bg;
}

/**
 * 一列自己的事實。回 null ＝這一列不可能是段落的一部分。只看該列自己 ⇒ 算一次就能留著。
 * @param {ReadonlyArray<any>} chars 該列的 TermChar
 * @param {string} text 該列文字（comment_parse.rowToText）
 */
export function rowFacts(chars, text) {
  let t = (text || '').trimEnd();
  if (!t || NOT_BODY_RE.test(t)) return null;
  if (articleLineClasses(chars).includes(LINE_TIGHT)) return null; // 底色、框線、色塊
  let hasUrl = false;
  for (let i = 0; i < chars.length; ++i) {
    const c = chars[i];
    if (!c) continue;
    if (c.getColor().blink) return null;
    if (c.isStartOfURL()) hasUrl = true;
  }
  const end = textCellWidth(t);
  const mark = isPmoreMark(chars, end - 1, '\\');
  const cut = isPmoreMark(chars, end - 1, '>');
  if (mark) t = t.slice(0, -1);
  return {
    text: t,
    // 內容的寬度（不含折行符號）；折行符號前面的空白是文章的字，要留著。
    width: mark ? end - 1 : end,
    mark,
    // 有連結的列後面可能要放預覽圖，只能當段落的最後一列。
    canContinue: !cut && !hasUrl && !/https?:\/\/\S*$/.test(t) && (t.match(TABLE_GAP_RE) || []).length < 2 && !RULE_RE.test(t),
    canFollow:
      t[0] !== ' ' && t[0] !== '　' && !/^https?:\/\//.test(t) && !LIST_ITEM_RE.test(t) && !RULE_RE.test(t),
    firstWidth: textCellWidth(FIRST_WORD_RE.exec(t.trimStart() || ' ')[0]),
  };
}

/** 兩列（上一列、下一列的 rowFacts）是不是同一段。 */
export function rowsJoin(a, b) {
  return !!a && !!b && a.canContinue && b.canFollow && a.width + b.firstWidth > JOIN_MIN_CELLS;
}

/**
 * 一段的每一列要留幾格（最後一列 0＝整列照舊）。列尾補滿 80 欄的空白拿掉；兩邊都是英文／數字時留一格
 * 空白，中文直接相連。
 *
 * 英文剛好寫滿 78 欄時分不出是「硬切在單字中間」還是「照字折、空白被丟掉」⇒ 看同一段的其他列：
 * pmore 硬折的列一定寫到 77 欄以上，有任何一列更短就是照字折的。
 * @param {ReadonlyArray<NonNullable<ReturnType<typeof rowFacts>>>} facts
 * @param {number} cols
 */
export function paragraphKeeps(facts, cols) {
  const full = pmoreMaxCol(cols) + 1;
  const last = facts.length - 1;
  const byWord = facts.some((f, i) => i < last && !f.mark && f.width < full - 1);
  return facts.map((f, i) => {
    if (i === last) return 0;
    if (f.mark) return f.width;
    const next = facts[i + 1].text;
    const latin =
      ASCII_END_RE.test(f.text) &&
      ASCII_START_RE.test(next) &&
      !NO_SPACE_AFTER_RE.test(f.text) &&
      !NO_SPACE_BEFORE_RE.test(next);
    const cutInWord = f.width >= full && (!byWord || !/\s/.test(f.text));
    return latin && !cutInWord ? Math.min(cols, f.width + 1) : f.width;
  });
}

// 文章檔頭（作者／標題／時間／分隔線）的列數：不接。
const HEADER_ROWS = 4;

/**
 * 逐列算 rowFacts；檔頭、簽名檔分隔「--」之後、引言（含 pmore 折下來、沒有「: 」的續行）一律 null。
 * prev＝上一次的結果（那些列沒變、只往後長）⇒ 只算新的列。
 * @returns {{ facts: Array<ReturnType<typeof rowFacts>>, signature: boolean, quote: boolean }}
 */
export function scanRows(lines, texts, prev) {
  const facts = prev ? prev.facts.slice() : [];
  let signature = !!prev && prev.signature;
  let quote = !!prev && prev.quote;
  for (let row = facts.length; row < lines.length; ++row) {
    const text = texts[row];
    if (text.trimEnd() === '--') signature = true;
    quote =
      isQuoteLine(text) || text.startsWith('> ') || (quote && isQuoteWrapContinuation(lines[row - 1], lines[row], text));
    facts.push(row < HEADER_ROWS || signature || quote ? null : rowFacts(lines[row], text));
  }
  return { facts, signature, quote };
}

// 這一列已經是別的東西（推文、被藏起來、圖文並排、收起的引言…）⇒ 不參加。
function taken(a) {
  return !!(
    a &&
    (a.hidden ||
      a.userid !== undefined ||
      a.pusher !== undefined ||
      a.modern ||
      a.modernBody ||
      a.mergeBlock ||
      a.mergedInto !== undefined ||
      a.quoteHidden ||
      a.quoteSkip ||
      a.quoteExpanded)
  );
}
// 這一列下面會多出別的東西（修好的連結、接好的長網址的預覽圖）⇒ 後面不能再接。
const endsHere = (a) => !!(a && (a.fixedUrls || a.wrapUrls));

/**
 * 把同一段的列標起來（只寫 result[row]）：第一列 `paragraph`＝每一列留幾格，其餘列
 * `mergedIntoParagraph: true`。標註不含列號；內容沒變就沿用 cache 裡同一批物件（節點才不會重建）。
 * @param {Array<any>} result 逐列標註
 * @param {ReadonlyArray<ReadonlyArray<any>>} lines
 * @param {Array<ReturnType<typeof rowFacts>>} facts scanRows 的 facts
 * @param {number} from 從哪一列開始（前面的已經標好）
 * @param {WeakMap<any, any>} cache 第一列的列物件 → 上次的結果
 */
export function applyParagraphs(result, lines, facts, from, cache) {
  const n = lines.length;
  const usable = (r) => !!facts[r] && !taken(result[r]);
  let row = from;
  while (row < n) {
    let end = row;
    if (usable(row))
      while (end + 1 < n && !endsHere(result[end]) && usable(end + 1) && rowsJoin(facts[end], facts[end + 1])) ++end;
    if (end > row) {
      const count = end - row + 1;
      let hit = cache.get(lines[row]);
      const same =
        hit &&
        hit.base.length === count &&
        hit.base.every((b, i) => b === result[row + i] && hit.lines[i] === lines[row + i]);
      if (!same) {
        const base = result.slice(row, end + 1);
        const paragraph = paragraphKeeps(facts.slice(row, end + 1), lines[row].length);
        hit = {
          base,
          lines: lines.slice(row, end + 1),
          marked: base.map((a, i) => (i ? { ...a, mergedIntoParagraph: true } : { ...a, paragraph })),
        };
        cache.set(lines[row], hit);
      }
      for (let i = 0; i < count; ++i) result[row + i] = hit.marked[i];
    }
    row = end + 1;
  }
}

/**
 * 之後往後接新列時，最早可能改變的那一列（annotationFrontier）：最後一列可能再接下去 ⇒ 它所在段落的
 * 第一列；別的規則把前沿放在段落中間時也退到段首（一段是一個節點）。
 */
export function paragraphFrontier(result, facts, frontier) {
  const n = result.length;
  let f = frontier;
  if (n && facts[n - 1] && !taken(result[n - 1])) f = Math.min(f, n - 1);
  while (f > 0 && f < n && result[f] && result[f].mergedIntoParagraph) --f;
  return f;
}
