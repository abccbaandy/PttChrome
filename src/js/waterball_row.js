// 底列被水球蓋住時的判定（docs/mouse.md「底列是水球時」）：認那一列、把 PTT 可能正在等的那個鍵
// 讓掉、找回列表的游標。零 DOM；讀的是畫面格子（收到的位元組那一份在 string_util.WATERBALL_SCAN_RE）。
//
// pttbbs（CONFIRMED @ 20604ea，mbbsd/chat.c#chat_on_msg_deliver）：outmsg 蓋掉底列 → vkey() 等一個鍵，
// 什麼鍵都收、收了就丟掉。之後不重畫底列 ⇒ 光看畫面分不出是不是還在等。
//   - 還在等：送 ↑↓…⏎ 的第一個被吃掉，開到差一列的項目。
//   - outmsg 把游標留在底列；關掉後要等列表收到下一個鍵才放回項目上（psb.c#psb_main 迴圈開頭）
//     ⇒ 這段期間 cur_y 不是列表的游標，要從列首的記號讀。
import { rowHasTitle, rowHasAnyTitle, BOARD_LIST, CLASS_LIST, ARCHIVE_LIST, HELP_TITLE } from './screen_titles';
import { MENU_BANNER_LAST_ROW, parseMenuItemRow } from './menu_items';
import { CLASS_ROOT_FIRST_ROW } from './class_root';
import { PAGE_STATE } from './screen_model';
import { b2u } from './string_util';

// F12。還在等 ⇒ 被吃掉；沒在等 ⇒ 沒有作用：vtkbd.c 把它解成單一的 KEY_F12，各 vkey hook 都不攔，
// 列表／選單的指令表（psb.c#cmd_dispatch_layers、menu.c#menu_on_key）沒有綁它，也不響鈴、不重畫。
// 不能用 ^L：io.c#system_key_hook 吃掉它、不算一個鍵。
export const KEY_ABSORB = '\x1b[24~';
const KEY_HOME = '\x1b[1~';

// 這一列是不是水球（chat.c#format_msg_alert：`<色>★寄件人 ESC[37;45m 內文 ESC[m`，色是 1;33;46，
// 自己的小天使回話是 1;37;46）。要素：★、寄件人那段的底色、內文那段的底色與前導空白、後面全空。
// 系統廣播（ipc.c 的 outmsg）不是這個格式，也不等鍵。
export function isWaterballRow(buf, row) {
  return !!readWaterballRow(buf, row);
}

// 同上，是的話回 { from, text, end }（end＝水球後面第一欄）。直接讀格子的位元組：資料剛寫進來、
// 還沒 notify 時 isLeadByte 還沒算好，getRowText 轉不出中文。
function readWaterballRow(buf, row) {
  const line = buf && buf.lines && buf.lines[row];
  if (!line || !line[0]) return null;
  const cols = buf.cols;
  const head = line[0];
  if (!(head.bright && (head.fg === 3 || head.fg === 7) && head.getBg() === 6)) return null;
  const read = (a, b) => b2u(line.slice(a, b).map((c) => c.ch).join(''));
  if (read(0, 2) !== '★') return null;
  let x = 2;
  while (x < cols && line[x].getBg() === 6 && line[x].fg === head.fg) ++x;
  if (x === 2 || x >= cols || line[x].ch !== ' ') return null;
  const text = x;
  while (x < cols && line[x].getBg() === 5 && line[x].fg === 7) ++x;
  if (x - text < 3) return null;
  const end = x;
  for (; x < cols; ++x) if (line[x].ch !== ' ' || line[x].getBg() !== 0) return null;
  return { from: read(2, text), text: read(text, end).trim(), end };
}

// 底列那一則已經畫完的水球，{ from, text }；沒有回 null。PTT 一列可能分幾包到，畫完的記號是游標
// 停在內文後面（outmsg 之後 pfterm 最後把游標放到那裡）。
export function readFooterWaterball(buf) {
  const ball = buf ? readWaterballRow(buf, buf.rows - 1) : null;
  if (!ball || buf.cur_y !== buf.rows - 1 || buf.cur_x !== Math.min(ball.end, buf.cols - 1)) return null;
  return { from: ball.from, text: ball.text };
}

export function isFooterWaterball(buf) {
  return !!buf && isWaterballRow(buf, buf.rows - 1);
}

// 我們自己請 PTT 重畫（server_wake.js 的 ^L）時，底列那一則會再送一次：這麼久內再看到同一則，不通知、不收進收件匣。
const OWN_REDRAW_MS = 5000;

export function noteOwnRedraw(core) {
  const { buf } = core;
  core._waterballRedraw = { row: buf.getRowText(buf.rows - 1, 0, buf.cols), until: Date.now() + OWN_REDRAW_MS };
}

export function isOwnRedraw(core, from, text) {
  const r = core && core._waterballRedraw;
  return !!r && Date.now() < r.until && r.row.replace(/\s+/g, '') === ('★' + from + text).replace(/\s+/g, '');
}

// 多鍵序列要不要先墊一個 KEY_ABSORB。只給查證過 F12 沒有作用的畫面（列表、選單），
// 或反正要離開的第一個 ← 前面用（docs/pttbbs-screen-protocol.md §9）。
export function waterballGuardKey(buf) {
  return isFooterWaterball(buf) ? KEY_ABSORB : '';
}

const MENU_CURSOR_RE = /^ *[>●] *\([0-9A-Za-z]\)/;
const CLASS_ROOT_CURSOR_RE = /^ {10}[>●]/;
const LIST_CURSOR_RE = /^[>●]/;

// PTT 列表／選單的游標在第幾列，讀列首的游標記號（stuff.c#cursor_show，`>` 或 `●`：分類根第 10 欄、選單在
// `(X)` 前、其餘第 0 欄）。找不到或不只一個 ⇒ -1（不知道，呼叫端不送鍵）。
export function markedCursorRow(buf) {
  const last = buf.rows - 1;
  const text = (y) => buf.getRowText(y, 0, buf.cols);
  const only = (re, from) => {
    let found = -1;
    for (let y = from; y < last; ++y) {
      if (!re.test(text(y))) continue;
      if (found >= 0) return -1;
      found = y;
    }
    return found;
  };
  if (rowHasTitle(text(0), CLASS_LIST)) return only(CLASS_ROOT_CURSOR_RE, CLASS_ROOT_FIRST_ROW);
  const menu = buf.pageState === PAGE_STATE.MENU ? only(MENU_CURSOR_RE, MENU_BANNER_LAST_ROW + 1) : -1;
  return menu >= 0 ? menu : only(LIST_CURSOR_RE, 1);
}

// 終端機游標此刻真的停在那個記號上（cursor_show 收尾：`>` 停在記號上，`●` 停在它的右半）。
export function cursorOnMark(buf) {
  if (buf.cur_y === buf.rows - 1 || markedCursorRow(buf) !== buf.cur_y) return false;
  const x = buf.cur_x;
  return buf.getRowText(buf.cur_y, x, x + 1) === '>' || (x > 0 && buf.getRowText(buf.cur_y, x - 1, x + 1) === '●');
}

const isCoveredHelp = (buf) => isFooterWaterball(buf) && buf.getRowText(0, 0, buf.cols).indexOf(HELP_TITLE) >= 0;

// 游標還停在底列（outmsg 之後）、列表還在 ⇒ 不知道 PTT 是不是在等輸入，要先把游標叫回來才能送 ↑↓⏎
// （row_enter_sync.js）。說明選單除外（見 rowEnterKeys）。
export function needsCursorSync(buf) {
  return buf.cur_y === buf.rows - 1 && !isCoveredHelp(buf) && markedCursorRow(buf) >= 0;
}

// 點第 targetRow 列要送的鍵（移游標＋⏎）；不該送回 ''。游標在底列時算不出來，先問 needsCursorSync。
export function rowEnterKeys(buf, targetRow) {
  if (!(targetRow >= 0)) return '';
  // 說明選單（psb.c#cmd_show_help_layers_inner）：沒綁的鍵一律離開 ⇒ 不能墊 F12。游標還在底列
  // （可能在等）就只送 Home：關掉水球，或把游標放回第一項，下一次點就算得出來。
  const covered = isFooterWaterball(buf);
  const help = isCoveredHelp(buf);
  if (buf.cur_y === buf.rows - 1) return help ? KEY_HOME : '';
  const delta = targetRow - buf.cur_y;
  return (covered && !help ? KEY_ABSORB : '') + (delta > 0 ? '\x1b[B' : '\x1b[A').repeat(Math.abs(delta)) + '\r';
}

// 底列被水球蓋住的選單（標題不是主功能表的子選單平常靠底列認，menu_items.isMenuScreen）：
// 改認【標題】＋至少兩個選單項、其中剛好一項有游標記號。
export function isMenuUnderWaterball(buf) {
  if (buf.pageState !== PAGE_STATE.MENU) return false;
  const row0 = buf.getRowText(0, 0, buf.cols);
  if (row0.indexOf('【') !== 0 || rowHasAnyTitle(row0, [BOARD_LIST, CLASS_LIST, ARCHIVE_LIST])) return false;
  let items = 0;
  let cursors = 0;
  for (let y = MENU_BANNER_LAST_ROW + 1; y < buf.rows - 1; ++y) {
    const t = buf.getRowText(y, 0, buf.cols);
    if (!parseMenuItemRow(t, y)) continue;
    items++;
    if (MENU_CURSOR_RE.test(t)) cursors++;
  }
  return items >= 2 && cursors === 1;
}
