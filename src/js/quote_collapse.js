// @ts-check
// 好讀文章把長引言收起來（P106，L 11/18 同意）：標註層。接線在 screen_annotations.computeAnnotations
// （PAGE_READING＋好讀＋pref enableQuoteCollapse，反向讀取接合中不收），畫法在 render/screen.js：
// 收起的列**還在 DOM**、包在 hidden="until-found" 裡（瀏覽器的找字命中會自己打開，beforematch 時
// 我們把整段記成展開；複製由 screen_chunk.readSelectionText 暫時打開再讀），所以收起的列**不**標
// `hidden`（那是「整列移除」的語意，黑名單／推文篩選在用），只標 `quoteHidden`。
//
// 引言的形狀照 pttbbs mbbsd/edit.c 回文引用：先一行「※ 引述《作者》之銘言：」，原文每一行前面加
// 「: 」（色碼拔掉）、讀到簽名檔分隔「--」就停；多層引言就是引文本身已經以「: 」開頭（「: : 」）。
// 使用者可以在編輯器裡手改引言，所以判準只有一條：**連續**以「: 」開頭的行（原文的空行引用後是
// 「: 」，畫面上去掉行尾空白剩「:」，也算）。「:)」「:D」這種表情不是引言。
import { pmoreMaxCol } from './body_wrap';

// 引言行太長時 pmore 會把它折到下一列（逐字元硬折，pmore.c#mf_display 的 MFDISP_WRAP_WRAP），續行
// 沒有「: 」。以前這種續行把引言段切斷 ⇒ 一段長引言只收起其中幾截（2026-12-20 Stock 轉貼新聞的回文
// 實錄，見 tests/unit/quote_collapse.test.js）。續行的判準見 isQuoteWrapContinuation：上一列是引言列
// 且寫滿 pmore 的顯示寬度、這一列開頭的顏色跟上一列開頭一樣（pmore 依**檔案行**的行首決定要不要上
// 引言色，折出來的續行也上同一個色）。只有文字、沒有格子（測試或舊呼叫端）時不認續行，行為同以前。

/** 連續幾行以上才收。 */
export const QUOTE_COLLAPSE_MIN = 5;
/** 收起時留幾行在外面。 */
export const QUOTE_KEEP = 2;

/**
 * 這一行是不是引言行（畫面文字，行尾空白可有可無）。
 * @param {string | null | undefined} text
 */
export function isQuoteLine(text) {
  const t = text == null ? '' : String(text);
  return t.charAt(0) === ':' && (t.length === 1 || t.charAt(1) === ' ');
}

/** @param {any} c */
function isBlankCell(c) {
  return !c || !c.ch || c.ch === ' ';
}

/** @param {any} c */
function cellColor(c) {
  return c && typeof c.getColor === 'function' ? c.getColor() : null;
}

/**
 * cur 這一列是不是上一列（引言列或它的續行）被 pmore 折下來的續行。三個條件缺一不可：
 *   1. 上一列寫滿：最後一個非空白格落在 maxcol-1 以後（pmore 逐字元折行，中文字放不下最後一格時
 *      提早一格折，所以是 maxcol-1 或 maxcol；maxcol 照 body_wrap.pmoreMaxCol，80 欄＝77）。
 *   2. 這一列本身不是引言列、也不是空白列，也不以「> 」開頭（那種列 pmore 自己就上引言色）。
 *   3. 這一列第一格的顏色跟上一列第一格一樣，而且不是預設色：pmore 只看**檔案行**的行首決定上不上
 *      引言色（pmore.c 的「first check quote」：行首「: 」⇒ ANSI_COLOR(0;36)），折出來的續行同色；
 *      緊接在長引言後面的回文是預設色，不會被當成續行（寧可少收，不收錯）。
 * @param {ReadonlyArray<any> | null | undefined} prev 上一列的格子
 * @param {ReadonlyArray<any> | null | undefined} cur 這一列的格子
 * @param {string} curText 這一列的文字
 */
export function isQuoteWrapContinuation(prev, cur, curText) {
  if (!prev || !cur || !curText || !curText.trim() || isQuoteLine(curText)) return false;
  // 「> 」開頭的列 pmore 也上引言色（看的是它自己的行首），分不出是不是續行 ⇒ 不認。
  if (curText.charAt(0) === '>' && curText.charAt(1) === ' ') return false;
  const maxcol = pmoreMaxCol(prev.length);
  let last = prev.length - 1;
  while (last >= 0 && isBlankCell(prev[last])) --last;
  if (last < maxcol - 1) return false;
  const a = cellColor(prev[0]);
  const b = cellColor(cur[0]);
  if (!a || !b) return false;
  if (a.fg === 7 && a.bg === 0) return false;
  return a.fg === b.fg && a.bg === b.bg;
}

/**
 * 每一列算不算引言段的一部分（引言列，或接在引言列後面的 pmore 折行續行）。
 * @param {ReadonlyArray<string>} texts 每一列的文字
 * @param {ReadonlyArray<ReadonlyArray<any>> | null} [lines] 每一列的格子（TermChar）；沒給就只看文字
 * @returns {boolean[]}
 */
export function quoteRowFlags(texts, lines) {
  const n = texts ? texts.length : 0;
  const out = new Array(n);
  for (let row = 0; row < n; ++row) {
    out[row] =
      isQuoteLine(texts[row]) ||
      (row > 0 && !!out[row - 1] && !!lines && isQuoteWrapContinuation(lines[row - 1], lines[row], texts[row]));
  }
  return out;
}

/**
 * 找出所有夠長的連續引言段（引言列與它們的折行續行連在一起算）。
 * @param {ReadonlyArray<string>} texts 每一列的文字
 * @param {number} [min]
 * @param {ReadonlyArray<ReadonlyArray<any>> | null} [lines] 每一列的格子；沒給就不認折行續行
 * @returns {Array<{ start: number, end: number }>} end 不含
 */
export function findQuoteRuns(texts, min = QUOTE_COLLAPSE_MIN, lines = null) {
  const out = [];
  const flags = quoteRowFlags(texts, lines);
  const n = flags.length;
  let row = 0;
  while (row < n) {
    if (!flags[row]) {
      ++row;
      continue;
    }
    const start = row;
    while (row < n && flags[row]) ++row;
    if (row - start >= min) out.push({ start, end: row });
  }
  return out;
}

/**
 * 段落的展開 key：段首文字＋「這段首文字在這篇裡第幾次當段首」（同一篇兩段都以「: 同意」或「:」
 * 開頭時，各自展開）。不用列號：反向讀取會往中間插列。
 * @param {ReadonlyArray<string>} texts
 * @param {Array<{ start: number, end: number }>} runs
 */
export function quoteRunKeys(texts, runs) {
  const seen = new Map();
  return runs.map(({ start }) => {
    const head = texts[start];
    const k = seen.get(head) || 0;
    seen.set(head, k + 1);
    return head + '\u0000' + k;
  });
}

/**
 * 把長引言段標進標註（只寫 result[row]，同 applyCommentFilterSkips 的規則）。
 *   - 收起：第 QUOTE_KEEP 行之後 `quoteHidden: true, quoteKey`（render 包進 until-found）；最後一個
 *     露出來的行標 `quoteSkip: N`（收起幾行）、`quoteKey`（quoteRunKeys）。別的功能已經藏起來
 *     （hidden）的列不動（不掛 quoteHidden）。
 *   - 展開（expanded 含這段的 key）：都不收，同一行改標 `quoteExpanded: N`。
 * 標註內容沒變就不換物件（前沿快路徑沿用的前綴要保持同一批物件）。
 * **不清舊標註**：引言段變短／消失時殘留的 quoteHidden／quoteSkip 要靠呼叫端每次給新的 result
 * （computeAnnotations 每幀都是新陣列；前沿快路徑沿用的前綴不會再變）。
 * @param {Array<any>} result computeAnnotations 的逐列標註（可有空洞）
 * @param {ReadonlyArray<string> | null | undefined} expanded 這篇展開過的段落 key
 * @param {ReadonlyArray<string>} texts
 * @param {ReadonlyArray<ReadonlyArray<any>> | null} [lines] 每一列的格子（認 pmore 折行續行用）
 */
export function applyQuoteCollapse(result, expanded, texts, lines = null) {
  const runs = findQuoteRuns(texts, QUOTE_COLLAPSE_MIN, lines);
  const keys = quoteRunKeys(texts, runs);
  runs.forEach(({ start, end }, i) => {
    const key = keys[i];
    const open = !!(expanded && expanded.includes(key));
    const count = end - start - QUOTE_KEEP;
    const head = start + QUOTE_KEEP - 1;
    for (let r = head + 1; r < end; ++r) {
      const a = result[r] || {};
      if (open) {
        if (a.quoteHidden) {
          const next = { ...a };
          delete next.quoteHidden;
          delete next.quoteKey;
          result[r] = next;
        }
      } else if (!a.hidden && (!a.quoteHidden || a.quoteKey !== key)) {
        result[r] = { ...a, quoteHidden: true, quoteKey: key };
      }
    }
    const a = result[head] || {};
    const skip = open ? undefined : count;
    const exp = open ? count : undefined;
    if (a.quoteSkip !== skip || a.quoteExpanded !== exp || a.quoteKey !== key) {
      const next = { ...a, quoteKey: key };
      if (open) {
        delete next.quoteSkip;
        next.quoteExpanded = count;
      } else {
        delete next.quoteExpanded;
        next.quoteSkip = count;
      }
      result[head] = next;
    }
  });
}
