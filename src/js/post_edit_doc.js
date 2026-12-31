// 修改自己發過的文章——讀編輯器畫面、鎖檔頭檔尾、算出要動哪幾行與鍵序（純函式，無 DOM／無網路）。
// 流程在 post_edit.js，規則與畫面序列見 docs/post-edit.md。upstream：bbs.c#edit_post、edit.c。
//
// lines ＝編輯器裡的每一行（含檔頭；PTT 的檔案以換行結尾，最後多一個空行）。行尾空白一律去掉：編輯器畫不
// 出來，PTT 存檔時也會去掉（edit.c#write_file 的 trim）。
// locks ＝每一行能不能改：null ＝可以；字串＝有顏色（去掉顏色碼剩下的字）；數字＝太長（真正的寬度）。

import { b2u, charCells, textCellWidth, u2b } from './string_util';
import { classifyEditScreen } from './comment_edit';
import { atPagerStatusRow } from './long_push_gate';
import { cleanBody, splitLongLine } from './compose_post';
import { stripNonBig5 } from './long_push';

const ABANDON_RE = /◆ 結束但不儲存 \[y\/N\]/;
const MARKDOWN_RE = /^請選擇: \[1\] 繼續 Markdown 編輯 /;
const PAID_RE = /^文章已封存，修改文章要付 .*確定嗎？/;
const SAVE_PROMPT = '確定要儲存檔案嗎？';
const OLD_TITLE = '舊標題：';
const NEW_TITLE = '新標題：';
const SAVE_KEYS_RE = /^\s*[[(]S(?:\/V)?[\])]儲存/;
const RACED_TEXT = '新內容已存入您的暫存檔';
const PAUSE_RE = /請按任意鍵繼續|請按 空白鍵 繼續|\[按任意鍵繼續\]/;
const POS_RE = /(\d+):\s*(\d+)\s*$/;
// 編輯器剛打開的樣子：插入模式，彩色預覽、自動縮排、符號輸入都沒開（edit.c#edit_msg：開著的是大寫）。
const PLAIN_MODE_RE = /║插入│aip/;

// 一列最多畫 79 欄，切掉的地方沒有記號（edit.c#edit_outs_attr_n）。第 79 欄放不下全形字：內部用 UTF-8 的站停在 78；
// 內部用 Big5 的站照樣印出左半邊，pfterm 換成一個「?」（fterm_reset_mb）。
const EDITOR_ROW_COLS = 79;
const EDITOR_CLIP_FROM = 78;
// 每頁一個來回，改一篇要讀三次（打開、存之前、打完核對）。1000 行＝46 頁，一次約 5 秒：再長使用者等不下去，
// 途中被別人改到的機會也大。
export const EDIT_MAX_LINES = 1000;
// 寫到最右邊的行要一行一行按 End 量，也各是一個來回。
export const EDIT_MAX_WIDE = 100;
// 鎖住的行最多分成幾塊：再多（彩色圖文）頁面切得太碎，沒辦法改。
export const EDIT_MAX_LOCKED = 40;
const HEADER_LINES = 4;
// 標題欄放得下幾格：getdata_buf(4, 0, "新標題：", ans, sizeof(ans))，ans[TTLEN]＝64（edit.c#write_file）。比發文時多
// （compose_post.js 的 POST_TITLE_COLS）：回文的「Re: 」之類本來就會超過那 45 格。
export const EDIT_TITLE_COLS = 63;
const TITLE_LINE = 1;
const ANNOUNCE = '[公告]'; // bbs.c 的 TN_ANNOUNCE

const rtrim = (s) => String(s || '').replace(/[ \t]+$/, '');

// 這一幀是哪一種畫面。f：{ rowTexts, rows, curY, curX, typing, listed }，typing ＝打字會進編輯器內文，
// listed ＝文章列表，field ＝游標所在的輸入欄裡已經有的字（不在輸入欄上是 null）。
export function classifyPostEditScreen(f) {
  const last = String(f.rowTexts[f.rows - 1] || '');
  if (ABANDON_RE.test(last)) return { kind: 'abandon' };
  if (f.typing) {
    const m = POS_RE.exec(last);
    // 游標還在底列＝畫到一半。
    if (!m || f.curY >= f.rows - 1) return { kind: 'other' };
    const line = Number(m[1]);
    return {
      kind: 'editor',
      line: line,
      col: Number(m[2]),
      y: f.curY,
      x: f.curX,
      top: line - 1 - f.curY,
      plainMode: PLAIN_MODE_RE.test(last)
    };
  }
  // 訊息只蓋掉底列，上面還是原來那張 ⇒ 先看底列。
  const s = classifyEditScreen(f.rowTexts, f.rows);
  if (s.kind === 'notice' || s.kind === 'ownChoice' || s.kind === 'liveRepeat') return s;
  if (
    String(f.rowTexts[0]).indexOf('檔案處理') >= 0 &&
    SAVE_KEYS_RE.test(String(f.rowTexts[1])) &&
    String(f.rowTexts[2]).indexOf(SAVE_PROMPT) === 0
  ) {
    // 改標題（t⏎）問在同一張畫面的下面兩列。
    const asked = String(f.rowTexts[4]).indexOf(NEW_TITLE) === 0;
    if (!asked) return { kind: 'save' };
    if (String(f.rowTexts[3]).indexOf(OLD_TITLE) !== 0 || f.curY !== 4 || f.field == null) return { kind: 'other' };
    return { kind: 'title', field: f.field.trim() };
  }
  const paused = PAUSE_RE.test(last);
  if (paused && f.rowTexts.some((t) => String(t).indexOf(RACED_TEXT) >= 0)) return { kind: 'raced' };
  if (MARKDOWN_RE.test(last)) return { kind: 'markdown' };
  if (PAID_RE.test(last)) return { kind: 'paid' };
  if (f.listed) return { kind: 'list' };
  if (atPagerStatusRow(last)) return { kind: 'article' };
  return { kind: paused ? 'pause' : 'other' };
}

// 編輯器這一頁的每一列（不含底列）。
export const pageRows = (f) => f.rowTexts.slice(0, f.rows - 1).map(rtrim);

// 這一頁的每一列有沒有顏色：沒有 → null；有 → 去掉顏色碼之後留下哪幾格 [[from, to), …]。編輯器把 ESC 畫成亮白的 *，
// 使用者自己打的 * 是灰的（edit.c#edit_outs_attr_n）；BBS-Lua、動畫的行整行上色。內文本來全是預設的灰字黑底 ⇒
// 有字的格子不是就算。cell(y, x) → { ch, fg, bg }。
export function colorCells(cell, rows, cols) {
  return Array.from({ length: rows - 1 }, (_, y) => {
    const keep = [];
    let colored = false;
    let from = 0;
    for (let x = 0; x < cols; ++x) {
      const c = cell(y, x);
      if (c.ch && c.ch !== ' ' && (c.fg !== 7 || c.bg !== 0)) colored = true;
      if (c.ch !== '*' || c.fg !== 15) continue;
      if (x > from) keep.push([from, x]);
      from = x + 1;
      if (from < cols && cell(y, from).ch === '[') {
        do ++from;
        while (from < cols && /[\d;]/.test(cell(y, from).ch));
        if (from < cols && /[A-Za-z]/.test(cell(y, from).ch)) ++from;
      }
      x = from - 1;
    }
    if (from < cols) keep.push([from, cols]);
    return colored ? keep : null;
  });
}

// 把一頁併進讀到一半的內容（每一列的字，或每一列的顏色）。跟之前讀到的重疊的列不一樣 ⇒ false。
export function mergePage(lines, rows, top, total) {
  for (let y = 0; y < rows.length && top + y < total; ++y) {
    const at = top + y;
    if (at < 0 || (lines[at] !== undefined && lines[at] !== rows[y])) return false;
    lines[at] = rows[y];
  }
  return true;
}

const ORIGIN_RE = /^※ 發信站:/;

// 鎖住檔頭與檔尾 → { head, end, board, title, tail }：lines[head..end) 是使用者改得到的內文，tail ＝後面有 PTT
// 加的東西。認不出四行檔頭回 null。
//   檔頭：作者／標題／時間／空行（edit.c#write_header）。
//   檔尾：新系統的編輯器裡只有內文，不算最後那個空行。還沒換系統的 PTT 把整個檔案放進編輯器，內文後面是發文時
//   加的「空行、--、※ 發信站:」（edit.c#addsimplesignature），再後面是文章網址、編輯記錄、推文 ⇒ 從那個空行起
//   全部鎖住。更上面使用者自己選的簽名檔算內文（原生的 E 也改得到）。
export function lockDoc(lines) {
  const author = /^作者: .*(?:看板|站內): ([0-9A-Za-z_.-]+)$/.exec(lines[0] || '');
  if (!author || !/^標題:/.test(lines[1] || '') || !/^時間: /.test(lines[2] || '') || lines[3] !== '') return null;
  const origin = lines.findIndex((l, i) => i >= HEADER_LINES && ORIGIN_RE.test(l));
  let end = origin < 0 ? lines.length : origin;
  if (origin >= 0 && end > HEADER_LINES && lines[end - 1] === '--') --end;
  if (end > HEADER_LINES && lines[end - 1] === '') --end;
  return {
    head: HEADER_LINES,
    end: end,
    board: author[1],
    title: lines[TITLE_LINE].replace(/^標題:\s*/, ''),
    tail: origin >= 0
  };
}

// 可能被切掉的行：畫面上已經寫到最右邊。
export function wideLines(lines, from, to) {
  const out = [];
  for (let i = from; i < to; ++i) if (textCellWidth(lines[i]) >= EDITOR_CLIP_FROM) out.push(i);
  return out;
}

// 一行在編輯器裡看得到的部分。half ＝第 79 欄只放得下全形字的左半邊時畫什麼。
export function visiblePart(line, half = '') {
  let cols = 0;
  let out = '';
  for (const ch of line) {
    const from = cols;
    cols += charCells(ch);
    if (cols > EDITOR_ROW_COLS) {
      if (from === EDITOR_CLIP_FROM) out += half;
      break;
    }
    out += ch;
  }
  return rtrim(out);
}

// 畫面上的這一列是不是這一行。
const rowIs = (row, line) => row === visiblePart(line) || row === visiblePart(line, '?');

// 讀到的 doc（{ lines, colored, widths }）→ locks。colored：每一行去掉顏色碼剩下的字，沒有顏色是 null；widths：
// 第幾行 → 按 End 量到的寬度。
export const lineLocks = (doc) =>
  doc.lines.map((l, i) => {
    if (doc.colored[i] !== null) return doc.colored[i];
    const cols = doc.widths.get(i);
    return cols === undefined || cols === textCellWidth(l) ? null : cols;
  });

// 讀到的 doc 是不是 want（{ lines, locks }）：字、哪幾行有顏色、量過的寬度都一樣。
export const docIs = (doc, want) =>
  doc.lines.length === want.lines.length &&
  doc.lines.every((l, i) => {
    const lock = want.locks[i];
    const cols = doc.widths.get(i);
    return (
      rowIs(l, want.lines[i]) &&
      doc.colored[i] === (typeof lock === 'string' ? lock : null) &&
      (typeof lock === 'number' ? cols === lock : cols === undefined || cols === textCellWidth(want.lines[i]))
    );
  });

// 內文照鎖住的行切成幾段 → [{ at, locked, lines }]：at ＝從第幾行起；鎖住的 lines 是給人看的字。開頭、結尾一定是
// 可以打字的一段（可能一行都沒有）；沒有鎖住的行就只有一段。
export function splitBody({ lines, locks, head, end }) {
  const parts = [{ at: head, locked: false, lines: [] }];
  for (let i = head; i < end; ++i) {
    const lock = locks[i];
    const locked = lock !== null;
    if (locked !== parts[parts.length - 1].locked) parts.push({ at: i, locked: locked, lines: [] });
    let text = typeof lock === 'string' ? lock : lines[i];
    const cols = textCellWidth(lines[i]);
    // 第 79 欄的「?」多半是切掉一半的全形字。
    if (locked && cols >= EDITOR_CLIP_FROM) text = (cols === EDITOR_ROW_COLS ? text.replace(/\?$/, '') : text) + '…';
    parts[parts.length - 1].lines.push(text);
  }
  if (parts[parts.length - 1].locked) parts.push({ at: end, locked: false, lines: [] });
  return parts;
}

// 一段欄位裡的字 → 幾行。空的欄位看原來有什麼：原來就是空行 ⇒ 還是一個空行；原來沒有行、或把字刪光 ⇒ 沒有行。
function partLines(part, text, toLines) {
  if (!/^[ \t]*$/.test(text)) return toLines(text);
  return part.lines.length && part.lines.every((l) => !l) ? [''] : [];
}

// 每一段接回整篇（給人看的：預覽、複製）。texts ＝每一段欄位裡的字。
export const joinParts = (parts, texts) =>
  parts.flatMap((p, i) => (p.locked ? p.lines : partLines(p, texts[i], (t) => t.split('\n')))).join('\n');

// 每一段改了什麼 → { hunks, empty }：hunks 的 at 是整篇的第幾行，由上往下；empty ＝整篇都沒有字了。一段一段比：使用者
// 自己打的灰色「*[1;31m」跟顏色碼的字一樣，整篇比會認錯行。
export function bodyHunks(parts, texts) {
  const known = parts.flatMap((p) => (p.locked ? [] : p.lines));
  const next = parts.map((p, i) => (p.locked ? p.lines : partLines(p, texts[i], (t) => editedLines(t, known))));
  return {
    hunks: parts.flatMap((p, i) => (p.locked ? [] : diffLines(p.lines, next[i]).map((h) => ({ ...h, at: p.at + h.at })))),
    empty: parts.length === 1 && !next[0].some((l) => l.trim())
  };
}

// 送鍵之前再看一次：要動的那幾行真的是那幾行，而且沒有鎖住的。
export const hunkFits = (h, doc) => h.del.every((l, i) => doc.locks[h.at + i] === null && doc.lines[h.at + i] === l);

// 編輯器這一頁是不是這幾行（檔尾以下 PTT 畫「~」）。
export const pageIs = (f, top, lines) =>
  pageRows(f).every((t, y) => (top + y < lines.length ? rowIs(t, lines[top + y]) : t === '~'));

// 使用者改好的內文 → 每一行。原文裡有的行一個字都不動（可能有 Big5 收不下、PTT 照樣畫得出來的字）；其他的照
// 「寫文章」頁整理：濾掉 PTT 畫不出來的字、Tab 換空白、太長的先斷行。最後換成 PTT 會畫回來的字：幾個 Unicode
// 字共用同一個 Big5 碼，畫回來的不一定是打的那個。
export function editedLines(text, original) {
  const known = new Set(original);
  return String(text == null ? '' : text)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .flatMap((l) => (known.has(l) ? [l] : cleanBody(l).split('\n').flatMap(splitLongLine).map((x) => rtrim(b2u(u2b(x))))));
}

// 使用者改好的標題 → { title }（null ＝沒有改）或 { problem, chars }（不能用的原因，i18n key）。原來的標題就算不合
// 這些規矩也不擋：沒改就不會送。
export function editedTitle(text, original) {
  const typed = String(text == null ? '' : text).trim();
  if (typed === original) return { title: null };
  const { text: kept, dropped } = stripNonBig5(typed);
  if (dropped.length) return { problem: 'postEdit_titleChars', chars: [...new Set(dropped)].join(' ') };
  const title = b2u(u2b(kept)).trim();
  if (!title) return { problem: 'compose_needTitle' };
  if (title === original) return { title: null };
  if (textCellWidth(title) > EDIT_TITLE_COLS) return { problem: 'postEdit_titleTooLong' };
  // 不是板主的話，存檔時會被默默拿掉（bbs.c#tn_safe_strip）。
  if (title.startsWith(ANNOUNCE) && !original.startsWith(ANNOUNCE)) return { problem: 'postEdit_titleAnnounce' };
  return { title: title };
}

// 檔頭的標題那一行換成新標題：只換冒號後面。
export function titleHunk(lines, title) {
  const line = lines[TITLE_LINE];
  return { at: TITLE_LINE, del: [line], ins: [/^標題:\s*/.exec(line)[0] + title] };
}

// 比對表的格數上限。頭尾相同的行先去掉，平常很小；超過（整篇重貼）就當成整段換掉。
const DIFF_MAX_CELLS = 4000000;

// 兩份行的差別 → [{ at, del, ins }]：舊的第 at 行起，del 換成 ins。由上往下。
export function diffLines(a, b) {
  let from = 0;
  let endA = a.length;
  let endB = b.length;
  while (from < endA && from < endB && a[from] === b[from]) ++from;
  while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) {
    --endA;
    --endB;
  }
  const n = endA - from;
  const m = endB - from;
  if (!n && !m) return [];
  if (!n || !m || n * m > DIFF_MAX_CELLS) return [{ at: from, del: a.slice(from, endA), ins: b.slice(from, endB) }];
  const w = m + 1;
  // same[i, j]：舊的第 i 行、新的第 j 行到結尾，最多留得住幾行。
  const same = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; --i)
    for (let j = m - 1; j >= 0; --j)
      same[i * w + j] =
        a[from + i] === b[from + j] ? same[(i + 1) * w + j + 1] + 1 : Math.max(same[(i + 1) * w + j], same[i * w + j + 1]);
  const out = [];
  let cur = null;
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[from + i] === b[from + j]) {
      cur = null;
      ++i;
      ++j;
      continue;
    }
    if (!cur) {
      cur = { at: from + i, del: [], ins: [] };
      out.push(cur);
    }
    if (j >= m || (i < n && same[(i + 1) * w + j] >= same[i * w + j + 1])) cur.del.push(a[from + i++]);
    else cur.ins.push(b[from + j++]);
  }
  return out;
}

export const applyHunk = (lines, h) => lines.slice(0, h.at).concat(h.ins, lines.slice(h.at + h.del.length));

// 換掉一段之後的 { lines, locks }：鎖住的行跟著移動，新打的都沒有鎖。
export const nextDoc = (doc, h) => ({
  lines: applyHunk(doc.lines, h),
  locks: applyHunk(doc.locks, { ...h, ins: h.ins.map(() => null) })
});

const DOWN = '\x1b[B';
export const RIGHT = '\x1b[C'; // 已經在行尾 ⇒ 到下一行行首（edit.c#edit_cmd_right）
const UP = '\x1b[A';
const PGUP = '\x1b[5~';
const PGDN = '\x1b[6~';
const HOME = '\x01'; // ^A
const END = '\x05'; // ^E
const CLEAR_FIELD = '\x19'; // 輸入欄裡的 ^Y：整欄清空（vtuikit.c#vgetstring）
const KILL = '\x0b'; // ^K：清空這一行；空行按了會把整行刪掉（edit.c#edit_cmd_del_eol）
const DEL_LINE = '\x19'; // ^Y

// 游標從第 from 行走到第 to 行（都從 1 起），停在行首。翻一頁剛好 rows－2 行（edit.c#edit_cmd_pgdn）。
export function moveKeys(from, to, rows) {
  const n = Math.abs(to - from);
  const page = rows - 2;
  const down = to > from;
  return HOME + (down ? PGDN : PGUP).repeat(Math.floor(n / page)) + (down ? DOWN : UP).repeat(n % page);
}

// 走過去按 End：底列的欄數－1 就是這一行真正的寬度。
export const measureKeys = (from, to, rows) => moveKeys(from, to, rows) + END;

// 標題欄：清掉帶好的舊標題，打新的。
export const titleKeys = (title) => CLEAR_FIELD + u2b(title);

// 換掉一段 → { start, keys, land }：從第 start 行的行首送 keys，做完游標在第 land 行的行首（都從 1 起）。
// lines ＝這一刻編輯器裡的每一行。一行換一行的清空重打，不動行數；多的刪掉，少的插進去。旁邊那一行可能是鎖住的
// （有顏色、比畫面寬）：只會停在它的行首或行尾按 ⏎，它自己的字一個都不動（為什麼見 docs/post-edit.md）。
export function hunkKeys(h, lines) {
  const swap = Math.min(h.del.length, h.ins.length);
  const more = h.ins.slice(swap).map((l) => u2b(l));
  const fewer = h.del.length - swap;
  const next = h.at + swap; // 換完之後的下一行（從 0 起）
  let start = h.at;
  let land = next - 1;
  let keys = '';
  for (let i = 0; i < swap; ++i) keys += (i ? DOWN + HOME : '') + (h.del[i] ? KILL : '') + u2b(h.ins[i]);
  if (more.length && next >= lines.length) {
    // 接在最後一行後面（那個檔案的結尾沒有換行）。
    if (!swap) start = lines.length - 1;
    keys += END + '\r' + more.join('\r');
    land = next + more.length - 1;
  } else if (more.length) {
    // 先開一個空行再打：直接在舊的那行前面打，字會先跟它併成一行，太長就被 PTT 折開。
    keys += (swap ? DOWN + HOME : '') + '\r' + UP + more.join('\r');
    land = next + more.length - 1;
  } else if (fewer) {
    keys += (swap ? DOWN + HOME : '') + DEL_LINE.repeat(fewer);
    land = Math.min(next, lines.length - fewer - 1);
  }
  return { start: start + 1, keys: keys + HOME, land: land + 1 };
}
