// 整理我的最愛（js/fav_order.js）的純函式：一頁怎麼讀成一項一項、要搬哪幾個、號碼怎麼算、
// 別處改過時使用者排的順序怎麼接回去。規則見 docs/home-dashboard.md「整理我的最愛」。

import {
  BRD_HEADER_ROWS,
  classifyBoardListScreen,
  isBoardListSeparatorRow,
  parseBoardListNum
} from './board_list_parse';
import { parseFavDesc } from './home_dashboard';

// board.c#imovefav：getdata(b_lines - 1, 0, "請輸入新次序:", …)。
const MOVE_PROMPT = '請輸入新次序';

// 編號後面（board.c 的 brdlist_folder／brdlist_hidden／brdlist_renderer）：一格隱板標記、兩格未讀或標記，再來才是名稱。
const FOLDER_RE = /^ (?:D| ) MyFavFolder\s+目錄\s*□(.*)$/;
const BLOCKED_RE = /^X(?:D| ) (\S+)\s+\[(?:隱板|禁入)\]/;
const BOARD_RE = /^[ )\-X](?:D |(ˇ)| {2})\s*([A-Za-z0-9][\w.-]*)(?=\s)/;

// 我的最愛的一列 → { num, kind, key, name, desc, unread, blocked }；認不出 ⇒ null。
// key ＝ 重讀時拿來比「還是同一項」：看板看板名、目錄看名稱，分隔線彼此分不出來。人氣、未讀會變，不算。
export function parseFavOrderRow(text) {
  const num = parseBoardListNum(text);
  if (num == null) return null;
  const item = (kind, name, more) => ({
    num: num,
    kind: kind,
    key: kind + ':' + (kind === 'board' ? name.toLowerCase() : name),
    name: name,
    desc: '',
    unread: false,
    blocked: false,
    ...more
  });
  if (isBoardListSeparatorRow(text)) return item('line', '');
  const rest = text.replace(/^[\s>]*\d+/, '');
  const folder = FOLDER_RE.exec(rest);
  if (folder) return item('folder', folder[1].trim());
  const blocked = BLOCKED_RE.exec(rest);
  if (blocked) return item('board', blocked[1], { blocked: true });
  const board = BOARD_RE.exec(rest);
  if (!board) return null;
  return item('board', board[2], { desc: parseFavDesc(rest.slice(board[0].length)), unread: !!board[1] });
}

// 一幀畫面 → { items, topNum, lastNum, cursorNum, full, empty } 或 null（不是我的最愛、按 c 的新文章模式、
// 有一列認不出、編號不連續、問次序的提問還在）。這裡放過一列，搬的號碼就會全部差一。
export function favOrderPage(facts) {
  const brd = classifyBoardListScreen(facts);
  if (!brd || brd.variant !== 'fav' || brd.newflag) return null;
  const rows = facts.rows || facts.rowTexts.length;
  const items = [];
  let ended = false;
  for (let r = BRD_HEADER_ROWS; r <= rows - 2; ++r) {
    const text = facts.rowTexts[r] || '';
    if (!text.trim()) {
      ended = true;
      continue;
    }
    // 一項都沒有：第一列是一句話（board.c#brdlist_empty_renderer）。
    if (r === BRD_HEADER_ROWS && /^\s*--- .*(空目錄|新增看板).* ---/.test(text)) return { items: [], empty: true };
    const it = ended ? null : parseFavOrderRow(text);
    if (!it || (items.length && it.num !== items[items.length - 1].num + 1)) return null;
    items.push(it);
  }
  if (!items.length || brd.cursorNum == null) return null;
  return {
    items: items,
    topNum: items[0].num,
    lastNum: items[items.length - 1].num,
    cursorNum: brd.cursorNum,
    full: items.length === rows - 1 - BRD_HEADER_ROWS,
    empty: false
  };
}

// 列表上按 M 之後的提問：倒數第二列，其餘照舊。
export function isMovePrompt(facts) {
  const rows = facts.rows || facts.rowTexts.length;
  return facts.curY === rows - 2 && (facts.rowTexts[rows - 2] || '').trimStart().indexOf(MOVE_PROMPT) === 0;
}

const sameKey = (a, b) => a.key === b.key;

// 兩份清單每一項都一樣（名稱與順序）。
export const sameList = (a, b) => a.length === b.length && a.every((x, i) => sameKey(x, b[i]));

// 這一頁就是 list 的那一段，而且整頁都畫完了。
export function pageMatches(page, list) {
  if (!page || page.empty || (!page.full && page.lastNum !== list.length)) return false;
  return sameList(page.items, list.slice(page.topNum - 1, page.lastNum));
}

// 使用者有沒有真的換過順序：分隔線長得都一樣，互換不算。
export const orderChanged = (base, order) =>
  order.some((x, i) => x.id !== base[i].id && !(x.kind === 'line' && base[i].kind === 'line'));

export function moveItem(list, from, to) {
  const out = list.slice();
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
}

// 最長遞增子序列用到的位置（patience sorting）。
function longestIncreasing(values) {
  const tails = []; // tails[k] ＝ 長度 k+1 的子序列最後一個在哪
  const prev = [];
  values.forEach((v, i) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (values[tails[mid]] < v) lo = mid + 1;
      else hi = mid;
    }
    prev[i] = lo ? tails[lo - 1] : -1;
    tails[lo] = i;
  });
  const out = new Set();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) out.add(i);
  return out;
}

// 從 base 排成 order 要搬哪幾個、按什麼順序搬：[{ from, to }]（1 起算，PTT 畫面上的編號）。
// 本來就照順序的那些（最長遞增子序列）不動，其餘由前往後，各自插到排在它前面那一項的後面。
// to 是**搬完之後它在第幾個**（fav.c#move_in_folder：先記下 dst 位置那格，中間的往回補一格，再放進去），
// 所以往下搬時不用另外加一。
export function planMoves(base, order) {
  const at = new Map(base.map((x, i) => [x.id, i]));
  const keep = longestIncreasing(order.map((x) => at.get(x.id)));
  let cur = base.map((x) => x.id);
  const moves = [];
  order.forEach((x, i) => {
    if (keep.has(i)) return;
    const from = cur.indexOf(x.id);
    const rest = cur.filter((id) => id !== x.id);
    const to = i ? rest.indexOf(order[i - 1].id) + 1 : 0;
    moves.push({ from: from + 1, to: to + 1 });
    cur = moveItem(cur, from, to);
  });
  return moves;
}

// 給每一項一個這一頁用的代號（同名的目錄、分隔線才分得開）。
export const withIds = (items) => items.map((x, i) => ({ ...x, id: i }));

// 清單在別處改過：照使用者排的順序排新的那一份。不見了的拿掉，多出來的排在最後。
export function rebaseOrder(order, fresh) {
  const left = fresh.slice();
  const kept = [];
  for (const x of order) {
    const i = left.findIndex((y) => sameKey(x, y));
    if (i >= 0) kept.push(...left.splice(i, 1));
  }
  return kept.concat(left);
}
