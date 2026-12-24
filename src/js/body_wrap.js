// 內文跨行連結（無 DOM / 無網路，守護測試 tests/unit/body_wrap.test.js）。
//
// PTT 的文章內文一列放不下整條網址時會被切成兩列，兩層逐列偵測因此都失效：
//   08/30/2026 06:06:19 ※ 文章網址: https://www.ptt.cc/bbs/PttBug/M.1788041180.A.
//   404.html
// TermBuf.uriRegEx 只看到左邊的殘段（渲染成一條指向 404 的連結），右邊的
// `404.html` 沒有 scheme 根本不成立 ⇒ 右鍵選單的「複製文章代碼／複製文章 deep
// link」（articleTargetFromAnchor → parseArticleUrl）整組消失，hover/行內預覽也
// 因為 isImageLikeUrl 判不出圖而失效。
//
// 本模組把兩列的殘段接回去，**兩列都渲染成同一條 <a class="y">**（href 是接好的
// 完整網址）。與 url_fix / url_wrap 的「原文不動、下面補一行 ↳」不同——內文這裡
// 要的就是連結本身跨行成立。
//
// ---- 判別合約（對稱 src/js/url_wrap.js 的推文版）----
// 三個訊號缺一不可，外加一條反向守門：
//   1. 左列寫滿   URL 字元一路到 maxcol 為止，且 maxcol+1 不是 URL 字元
//   2. 右列續上   下一列的 col 0 就是 URL 字元（中間有空白就不是續行）
//   3. URL 形狀   併起來要有合法 host（TLDS）＋（scheme 或 path），見 url_join.js
//   反向守門      左片段自己就以媒體副檔名收尾 ⇒ 那是剛好寫滿的完整網址，不接
//
// 為什麼「寫滿 maxcol」這條單獨看很弱、合起來卻夠：pmore 是**逐字元**硬折行
// （不斷詞，pmore.c#mf_display 的 MFDISP_WRAP_WRAP），所以「URL 字元一路跑到 maxcol、下一列 col 0 接
// 著仍是 URL 字元」在折行情形下**必然**是同一個 token 被切開。剩下的誤判只有
// 「某個檔案行剛好正好 78 欄且以網址收尾，而下一個檔案行以 URL 合法 ASCII 起頭、
// 併起來還是合法 TLD」。
//
// ---- 為什麼不在 term_buf 做 ----
// term_buf.updateCharAttr 的 line.uris / fullurl 是**逐列**語意（且已有既知的座標
// 脫勾問題，見該檔的 KNOWN 註解），而且它跑在活的 24 列 buffer 上；好讀模式的左
// 列可能來自更早、已經快照進 buf.pageLines 的那一頁。跨列資訊只有標註層
// （screen_annotations.computeAnnotations）手上齊全。
import { endsWithMediaExt } from './url_fix';
import { isUrlCell, validateJoined } from './url_join';

// pmore 的內文顯示寬度 → 最後一個可寫的欄號（pmore.c#mf_display 開頭）：
//   headerw = MFDISP_DBCS_HEADERWIDTH(t_columns-1)   // 無條件捨去成偶數，不切半個中文字
//   dispw   = headerw - (t_columns - headerw < 2)
//   maxcol  = dispw - 1
// 80 欄 ⇒ 78 - 1 = 77。**不寫死 77**，與 comment_merge.js 不寫死 66/51 同一個約定。
export function pmoreMaxCol(cols) {
  const w = cols - 1;
  const headerw = w - (w % 2);
  const dispw = headerw - (cols - headerw < 2 ? 1 : 0);
  return dispw - 1;
}

// chars[from, to) 串成字串。
function textOf(chars, from, to) {
  let s = '';
  for (let i = from; i < to; ++i) s += chars[i].ch;
  return s;
}

// 這一列的 URL 字元是不是「一路寫到 maxcol 為止」。maxcol+1 那格若是 pmore 的折行
// 符號 `\`，因為反斜線不在 URL_CHAR_RE 內，這個條件自然成立（見 url_join.js）。
function endsAtMaxCol(chars, maxcol) {
  return isUrlCell(chars, maxcol) && !isUrlCell(chars, maxcol + 1);
}

// detectBodyWrappedUrls(lines, isSkipRow)
//   lines     : TermChar[][]（整篇；好讀模式下就是 buf.pageLines）
//   isSkipRow : (row) => boolean，推文列／被黑名單隱藏的列一律排除
// -> Array<{ href, host, parts: [{ row, startCol, endCol, preview }] }>
//    parts 依列序，長度 ≥ 2；preview 只有最後一段為 true（一條網址只開一張圖）。
// 絕大多數文章回 []。
export function detectBodyWrappedUrls(lines, isSkipRow) {
  if (!lines || lines.length < 2) return [];
  const cols = lines[0] ? lines[0].length : 0;
  if (cols < 4) return [];
  const maxcol = pmoreMaxCol(cols);
  const out = [];
  let row = 0;
  while (row < lines.length - 1) {
    const prev = lines[row];
    if (isSkipRow(row) || !prev || !endsAtMaxCol(prev, maxcol)) {
      ++row;
      continue;
    }
    // 左片段：緊貼 maxcol 往左取連續 URL 字元。
    let l = maxcol;
    while (isUrlCell(prev, l - 1)) --l;
    const left = textOf(prev, l, maxcol + 1);
    // 反向守門：左片段自己就是完整的媒體網址 ⇒ 只是剛好寫滿，不是殘段。
    if (endsWithMediaExt(left)) {
      ++row;
      continue;
    }
    // 續行鏈：一路往下吃，直到某一列沒有寫滿 maxcol（那就是最後一段）。
    const parts = [{ row, startCol: l, endCol: maxcol + 1, preview: false }];
    let joined = left;
    let r = row + 1;
    while (r < lines.length && !isSkipRow(r) && isUrlCell(lines[r], 0)) {
      const cur = lines[r];
      let e = 0;
      while (isUrlCell(cur, e + 1)) ++e;
      joined += textOf(cur, 0, e + 1);
      parts.push({ row: r, startCol: 0, endCol: e + 1, preview: false });
      if (e === maxcol && !isUrlCell(cur, maxcol + 1)) {
        ++r;
        continue; // 這一列也寫滿了 ⇒ 還沒到結尾
      }
      break;
    }
    const last = finishParts(joined, parts, out);
    row = last == null ? row + 1 : last + 1;
  }
  return out;
}

// ---- 新留言系統的留言（一則多行）----
// 一列內容最多 60 欄（nest 的 commenttext.go#WrapComment，逐字元硬折、不去空白），較長的網址從第 61 格切到
// 下一列的內容欄。三個訊號比照內文：左列的內容寫滿、下一列是同一則的續行而且內容欄就是 URL 字元、
// 併起來是合法網址。欄位由標註層給（comment_parse 的 contentCol／contentEnd）。
//   colsAt(row) => { start, end, cont } | null   這一列的留言內容 [start, end)；cont ＝第二行以後
const COMMENT_LINE_LEN = 60;
export function detectCommentWrappedUrls(lines, colsAt) {
  const out = [];
  let row = 0;
  while (row < lines.length - 1) {
    const c = colsAt(row);
    const full = (x) => !!x && x.end - x.start === COMMENT_LINE_LEN;
    if (!full(c) || !isUrlCell(lines[row], c.end - 1)) {
      ++row;
      continue;
    }
    let l = c.end - 1;
    while (l > c.start && isUrlCell(lines[row], l - 1)) --l;
    const parts = [{ row, startCol: l, endCol: c.end, preview: false }];
    let joined = textOf(lines[row], l, c.end);
    // 剛好寫滿的完整圖片網址：不接（同內文的反向守門）。
    if (endsWithMediaExt(joined)) {
      ++row;
      continue;
    }
    for (let r = row + 1; r < lines.length; ++r) {
      const n = colsAt(r);
      if (!n || !n.cont || !isUrlCell(lines[r], n.start)) break;
      let e = n.start + 1;
      while (e < n.end && isUrlCell(lines[r], e)) ++e;
      joined += textOf(lines[r], n.start, e);
      parts.push({ row: r, startCol: n.start, endCol: e, preview: false });
      if (!(full(n) && e === n.end)) break;
    }
    const last = finishParts(joined, parts, out);
    row = last == null ? row + 1 : last + 1;
  }
  return out;
}

// 接好的字串＋各段 → 合法就收進 out、回最後一段的列號；不合法回 null。
function finishParts(joined, parts, out) {
  if (parts.length < 2) return null;
  const v = validateJoined(joined);
  if (!v) return null;
  // validateJoined 砍掉的句尾標點／括號：各段是自己數格子數出來的 ⇒ 跟著縮，底線才不會比 href 長。
  if (v.trimmed) {
    const last = parts[parts.length - 1];
    last.endCol -= v.trimmed;
    if (last.endCol <= last.startCol) parts.pop();
    if (parts.length < 2) return null;
  }
  parts[parts.length - 1].preview = true;
  out.push({ href: v.fixed, host: v.host, parts });
  return parts[parts.length - 1].row;
}

// 增量前沿：最後一列是寫滿、以 URL 字元收尾的留言內容 ⇒ 鏈還開著，從連續寫滿的第一列起重算。
export function commentWrapFrontier(lines, colsAt) {
  let k = lines.length;
  while (k > 0) {
    const c = colsAt(k - 1);
    if (!c || c.end - c.start !== COMMENT_LINE_LEN || !isUrlCell(lines[k - 1], c.end - 1)) break;
    --k;
  }
  return k;
}

// ---- OSC 8 跨列連結（server 指定）----
// PTT 2026-09-30 起內文網址由 server 以 OSC 8 指定（ansi_parser → TermChar.hyperlink）。
// pmore 把一條網址畫成好幾列時——顯示寬度折行（pmore.c#MFDISP_URL_LIMIT），或作者
// 硬斷行、結尾落在 74～80 欄（common/sys/string.c#url_tracker_init，續行可帶 `: `／
// `> ` 引言前綴）——**每一列各自**帶同一個完整 href。href 已經是定論、不需要猜，
// 但逐列渲染時每一列都會各開一張行內預覽 ⇒ 同一張圖出現兩次。這裡只把它們認成同
// 一條鏈，輸出形狀與 detectBodyWrappedUrls 相同 ⇒ 走同一條 wrapUrls（preview 只在
// 最後一段）。不受「自動修復網址」開關影響（那個開關管的是猜測）。

// 列尾以外可以忽略的格子：空白、pmore 折行符號 `\`（MFDISP_WRAP_INDICATOR）。
function isTrailingFiller(c) {
  return !c || (!c.hyperlink && (c.ch === ' ' || c.ch === '' || c.ch === '\\'));
}

// 這一列以 OSC 8 連結收尾（後面只剩空白／折行符號）→ { href, startCol, endCol }，否則 null。
function oscTail(chars) {
  if (!chars) return null;
  let k = chars.length - 1;
  while (k >= 0 && isTrailingFiller(chars[k])) --k;
  if (k < 0 || !chars[k].hyperlink) return null;
  const href = chars[k].hyperlink;
  let l = k;
  while (l > 0 && chars[l - 1].hyperlink === href) --l;
  return { href, startCol: l, endCol: k + 1 };
}

// 這一列從列首（或引言前綴 `: `／`> ` 之後）接續 href → { startCol, endCol }，否則 null。
function oscHead(chars, href) {
  if (!chars || !chars.length) return null;
  let s = 0;
  if (chars[0].hyperlink !== href) {
    const quoted =
      (chars[0].ch === ':' || chars[0].ch === '>') &&
      chars[1] && chars[1].ch === ' ' && !chars[1].hyperlink &&
      chars[2] && chars[2].hyperlink === href;
    if (!quoted) return null;
    s = 2;
  }
  let e = s;
  while (e < chars.length && chars[e].hyperlink === href) ++e;
  return { startCol: s, endCol: e };
}

function hostOf(href) {
  const m = /^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i.exec(href);
  return m ? m[1].toLowerCase() : '';
}

// detectOscWrappedLinks(lines, isSkipRow) -> 同 detectBodyWrappedUrls 的輸出形狀。
export function detectOscWrappedLinks(lines, isSkipRow) {
  if (!lines || lines.length < 2) return [];
  const out = [];
  let row = 0;
  while (row < lines.length - 1) {
    const tail = isSkipRow(row) ? null : oscTail(lines[row]);
    if (!tail) {
      ++row;
      continue;
    }
    const parts = [{ row, startCol: tail.startCol, endCol: tail.endCol, preview: false }];
    let r = row + 1;
    while (r < lines.length && !isSkipRow(r)) {
      const head = oscHead(lines[r], tail.href);
      if (!head) break;
      parts.push({ row: r, startCol: head.startCol, endCol: head.endCol, preview: false });
      // 這一段一路到列尾（整列都是這條連結）⇒ 鏈還可能往下接
      const t = oscTail(lines[r]);
      if (t && t.href === tail.href && t.startCol === head.startCol) {
        ++r;
        continue;
      }
      break;
    }
    if (parts.length < 2) {
      ++row;
      continue;
    }
    parts[parts.length - 1].preview = true;
    out.push({ href: tail.href, host: hostOf(tail.href), parts });
    // 最後一列可能在後面又起一條別的鏈 ⇒ 從它重新看（列號一定往前走）。
    row = parts[parts.length - 1].row;
  }
  return out;
}

// 「後面再接新列」可能改變偵測結果的最早一列（好讀累積長頁的增量標註前沿，見
// screen_annotations.js）。續行鏈只在最後一列寫滿 maxcol 時還「開著」——那時往回
// 走過連續寫滿的列，鏈的左片段一定在其中（左片段本身也寫滿）。最後一列沒寫滿 ⇒
// 所有鏈都已收口，新列影響不到 ⇒ 回 lines.length。保守：寧可多算幾列。
// isSkipRow 與 detectBodyWrappedUrls 的同一個（推文列／黑名單列不屬於任何鏈）：
// **必須傳**——真實推文列的時間戳最後一格剛好落在 maxcol，不排除的話每一則推文都
// 「寫滿」⇒ 前沿一路退回第一則推文，快路徑在真實文章裡從不生效。
// OSC 8 鏈（detectOscWrappedLinks）一律算：以 OSC 連結收尾的列同樣「開著」。
// opts.guess=false ＝純文字的猜測接合沒開（autoFixUrl 關），寫滿 maxcol 不算開著。
export function bodyWrapFrontier(lines, isSkipRow, opts) {
  const n = lines ? lines.length : 0;
  if (!n) return 0;
  const cols = lines[0] ? lines[0].length : 0;
  if (cols < 4) return n;
  const maxcol = pmoreMaxCol(cols);
  const guess = !opts || opts.guess !== false;
  const full = (r) =>
    !!lines[r] &&
    !(isSkipRow && isSkipRow(r)) &&
    ((guess && endsAtMaxCol(lines[r], maxcol)) || !!oscTail(lines[r]));
  if (!full(n - 1)) return n;
  let k = n - 1;
  while (k > 0 && full(k - 1)) --k;
  return k;
}

// 把一段接好的範圍寫進某一列的標註，並把落在該範圍內的其他連結候選拿掉。
//
// 重疊排除是硬規則（docs/enhanced-addon.md「額外連結偵測器一律要排除已被 uriRegEx
// 標成 URL 的格子」）：左列殘段本來就被 uriRegEx 標了所以其他偵測器自己會避開，
// **右列的殘段沒有**（`404.html` 之類對 uriRegEx 完全不成立）⇒ 這條必須自己補，
// 否則同一段文字會同時被包成兩個 <a>。
export function applyWrapUrlRange(ann, range) {
  const out = Object.assign({}, ann || {});
  out.wrapUrls = (out.wrapUrls || []).concat(range);
  const overlaps = (c) => c.startCol < range.endCol && c.endCol > range.startCol;
  const keys = ['mentions', 'aids', 'giveaways', 'bareDomains'];
  for (let i = 0; i < keys.length; ++i) {
    const k = keys[i];
    if (!out[k]) continue;
    const kept = out[k].filter((c) => !overlaps(c));
    if (kept.length) out[k] = kept;
    else delete out[k];
  }
  // fixedUrls 是整列的「↳ 修復連結」（沒有欄座標）：同一條網址已經原位接好了，
  // 不需要下面再補一行一模一樣的。
  if (out.fixedUrls) {
    const kept = out.fixedUrls.filter((f) => f.fixed !== range.href);
    if (kept.length) out.fixedUrls = kept;
    else delete out.fixedUrls;
  }
  return out;
}
