// 整理我的最愛（js/fav_order.js）的純函式：一頁怎麼讀成一項一項、要刪要加要搬哪幾個、號碼怎麼算、
// 別處改過時使用者改的怎麼接回去。規則見 docs/home-dashboard.md「整理我的最愛」。

import {
  BRD_HEADER_ROWS,
  classifyBoardListScreen,
  isBoardListSeparatorRow,
  parseBoardListNum
} from './board_list_parse';
import { parseFavDesc } from './home_dashboard';
import { stripNonBig5 } from './long_push';
import { b2u, textCellWidth, u2b } from './string_util';

// board.c#imovefav：getdata(b_lines - 1, 0, "請輸入新次序:", …)。
const MOVE_PROMPT = '請輸入新次序';
// board.c#fav_cmd_toggle_or_del：vans("你確定刪除嗎? [N/y]")，最後一列。整句都要對，後面還沒打字。
const DELETE_PROMPT = '你確定刪除嗎';
const DELETE_ASK_RE = /^你確定刪除嗎\? \[N\/y\]\s*$/;
// board.c#fav_cmd_edit_title：getdata_buf(b_lines - 1, 0, "請修改名稱: ", …)，欄位帶著舊名字。
const RENAME_RE = /^請修改名稱[:：](.*)$/;
// board.c#fav_cmd_add_folder 加出來的名字；fav.h#FAV_FOLDER_TITLE_LEN。
export const NEW_FOLDER = '新的目錄';
export const FOLDER_NAME_COLS = 48;
// 最深的目錄在第幾層（最上層是 0）：fav.h#FAV_MAXDEPTH 是 5，含最上層。
export const FOLDER_DEPTH = 4;
// 搬到上一層的看板，into 記這個（搬進目錄的記目錄的 id）。
export const UP = 'up';

// 編號後面（board.c 的 brdlist_folder／brdlist_hidden／brdlist_renderer）：一格隱板標記、兩格未讀或標記，再來才是名稱。
const FOLDER_RE = /^ (?:D| ) MyFavFolder\s+目錄\s*□(.*)$/;
const BLOCKED_RE = /^X(?:D| ) (\S+)\s+\[(?:隱板|禁入)\]/;
const BOARD_RE = /^[ )\-X](?:D |(ˇ)| {2})\s*([A-Za-z0-9][\w.-]*)(?=\s)/;

// 我的最愛的一列 → { num, kind, key, name, desc, unread, blocked, tagged }；認不出 ⇒ null。
// key ＝ 重讀時拿來比「還是同一項」：看板看板名、目錄看名稱，分隔線彼此分不出來。人氣、未讀、標記會變，不算。
export function parseFavOrderRow(text) {
  const num = parseBoardListNum(text);
  if (num == null) return null;
  const rest = text.replace(/^[\s>]*\d+/, '');
  const item = (kind, name, more) => ({
    num: num,
    kind: kind,
    key: kind + ':' + (kind === 'board' ? name.toLowerCase() : name),
    name: name,
    desc: '',
    unread: false,
    blocked: false,
    tagged: rest.startsWith('D ', 1),
    ...more
  });
  if (isBoardListSeparatorRow(text)) return item('line', '');
  const folder = FOLDER_RE.exec(rest);
  if (folder) return item('folder', folder[1].trim());
  const blocked = BLOCKED_RE.exec(rest);
  if (blocked) return item('board', blocked[1], { blocked: true });
  const board = BOARD_RE.exec(rest);
  if (!board) return null;
  return item('board', board[2], { desc: parseFavDesc(rest.slice(board[0].length)), unread: !!board[1] });
}

// 畫面上有沒有哪一列有標記。
export const anyTagged = (facts) => facts.rowTexts.some((text) => /^[\s>]*\d+[^\d]D /.test(text));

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

// 底列被提問或訊息蓋掉、上面的清單還在：當成底列還在來讀。這時終端機的游標不在清單上，第幾項看列首的「>」。
export function favListUnder(facts) {
  const rows = facts.rows || facts.rowTexts.length;
  const marked = [];
  for (let r = BRD_HEADER_ROWS; r <= rows - 2; ++r) if (/^>/.test(facts.rowTexts[r] || '')) marked.push(r);
  if (marked.length > 1) return null;
  const rowTexts = facts.rowTexts.slice(0, rows - 1).concat(' 我的最愛  (a)增加看板');
  return favOrderPage({ ...facts, rowTexts: rowTexts, curY: marked.length ? marked[0] : rows - 1, curX: 0 });
}

// 列表上按 d 之後的提問（只看是不是在問，要收掉它用的）。
export function isDeletePrompt(facts) {
  const rows = facts.rows || facts.rowTexts.length;
  return facts.curY === rows - 1 && (facts.rowTexts[rows - 1] || '').indexOf(DELETE_PROMPT) === 0;
}

// 可不可以答 y：問句一字不差、還沒打字，而且上面那一頁就是 list 的那一段、標著的正是第 at 項。
export function canConfirmDelete(facts, list, at) {
  const rows = facts.rows || facts.rowTexts.length;
  if (!isDeletePrompt(facts) || !DELETE_ASK_RE.test(facts.rowTexts[rows - 1])) return false;
  const page = favListUnder(facts);
  return !!page && page.cursorNum === at && pageMatches(page, list);
}

// 列表上按 T 之後的提問 → { field: 欄位裡的字 } 或 null。
export function renamePrompt(facts) {
  const rows = facts.rows || facts.rowTexts.length;
  const m = facts.curY === rows - 2 && RENAME_RE.exec(facts.rowTexts[rows - 2] || '');
  return m ? { field: m[1].trim() } : null;
}

// 使用者打的目錄名稱 → { name } 或 { problem: i18n 的 key, chars }。
export function folderName(text) {
  const { text: kept, dropped } = stripNonBig5(String(text == null ? '' : text).trim());
  if (dropped.length) return { problem: 'favOrder_nameChars', chars: [...new Set(dropped)].join(' ') };
  const name = b2u(u2b(kept)).trim();
  if (!name) return { problem: 'favOrder_nameEmpty' };
  if (textCellWidth(name) > FOLDER_NAME_COLS) return { problem: 'favOrder_nameLong' };
  return { name: name };
}

const sameKey = (a, b) => a.key === b.key;
const keyOf = (kind, name) => kind + ':' + name; // 目錄、分隔線的（看板的另外轉小寫）

// 兩份清單每一項都一樣（名稱與順序）。
export const sameList = (a, b) => a.length === b.length && a.every((x, i) => sameKey(x, b[i]));

// 記得的 list 裡第 at 項那個目錄，在剛讀到的 fresh 裡是第幾項；兩份不一樣、名稱又不是只有一個 ⇒ null（分不出來）。
export function findFolder(list, at, fresh) {
  if (sameList(list, fresh)) return at;
  const places = (l) => l.flatMap((x, i) => (sameKey(x, list[at - 1]) ? [i + 1] : []));
  const now = places(fresh);
  return places(list).length === 1 && now.length === 1 ? now[0] : null;
}

// 這一頁就是 list 的那一段，而且整頁都畫完了。
export function pageMatches(page, list) {
  if (page && page.empty) return !list.length;
  if (!page || (!page.full && page.lastNum !== list.length)) return false;
  return sameList(page.items, list.slice(page.topNum - 1, page.lastNum));
}

// 有沒有真的換過順序（兩邊是同樣那幾項）：分隔線長得都一樣，互換不算。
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
// 所以往下搬時不用另外加一。base 可以比 order 多幾項（等一下要搬走的），它們不動。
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

// 看板搬進這一層的目錄、或搬到上一層（inFolder ＝現在在目錄裡）：items 每一項的 into ＝目錄的 id 或 UP。能搬的只有看板
// （目錄搬進目錄，層數超過上限 PTT 之後進去會當掉，fav.c#fav_add_all_tagged_item 的 TODO）；同一個看板有兩個時標到的
// 一定是前面那個（fav.c#fav_tag）⇒ 不給搬。
export function folderMoves(items, inFolder) {
  const folders = items.filter((x) => x.kind === 'folder' && !x.removed);
  const count = new Map();
  for (const x of items) if (x.kind === 'board') count.set(x.key, (count.get(x.key) || 0) + 1);
  const single = (x) => x.kind === 'board' && !x.removed && count.get(x.key) === 1;
  return {
    folders: folders,
    movable: (x) => single(x) && (!!folders.length || !!inFolder),
    // 存回去時要搬進哪個目錄；沒有要搬、那個目錄要刪掉 ⇒ null。
    into: (x) => (x.into != null && single(x) && folders.find((f) => f.id === x.into)) || null,
    up: (x) => x.into === UP && single(x)
  };
}

// 從 PTT 上的 base 改成使用者要的 items，一步一步做什麼（at、to 都是那一刻畫面上的編號，1 起算）：
//   { do: 'delete', at } | { do: 'rename', at, name } | { do: 'add', at, item } | { do: 'move', at, to }
//   | { do: 'into', at: 目錄的編號, boards: [要搬進去的編號，由小到大] } | { do: 'up', boards: [要搬到上一層的] }
// items 每一項 { id, kind, name, removed, into }：removed ＝要刪；base 裡沒有的 id ＝要加的。
// 刪除由下往上，前面的編號不會變。加出來的會插在游標那一項前面（board.c#fav_cmd_add_folder 加在最後再搬過來）⇒
// 由後往前加，各自插在排它後面那一項的前面；新目錄的名字是固定的，加完馬上改。
export function planSteps(base, items) {
  const want = new Map(items.map((x) => [x.id, x]));
  const steps = [];
  let cur = base;
  const step = (s) => {
    steps.push(s);
    cur = applyStep(cur, s);
  };
  for (let i = base.length - 1; i >= 0; --i) if (want.get(base[i].id).removed) step({ do: 'delete', at: i + 1 });
  const rename = (i, name) => {
    if (cur[i].kind === 'folder' && cur[i].name !== name) step({ do: 'rename', at: i + 1, name: name });
  };
  cur.forEach((x, i) => rename(i, want.get(x.id).name));
  const order = items.filter((x) => !x.removed);
  const known = new Set(base.map((x) => x.id));
  for (let i = order.length - 1; i >= 0; --i) {
    if (known.has(order[i].id)) continue;
    const next = order[i + 1];
    const at = next ? cur.findIndex((x) => x.id === next.id) : Math.max(0, cur.length - 1);
    step({ do: 'add', at: at + 1, item: order[i] });
    rename(at, order[i].name);
  }
  const moves = folderMoves(items);
  const goes = new Map(order.map((x) => [x.id, moves.into(x)]));
  for (const folder of moves.folders) {
    const boards = cur.flatMap((x, i) => (goes.get(x.id) === folder ? [i + 1] : []));
    if (boards.length) step({ do: 'into', at: cur.findIndex((x) => x.id === folder.id) + 1, boards: boards });
  }
  const stay = order.filter((x) => !goes.get(x.id) && !moves.up(x));
  const stays = new Set(stay.map((x) => x.id));
  const now = cur.filter((x) => stays.has(x.id));
  if (orderChanged(now, stay)) planMoves(cur, stay).forEach((m) => step({ do: 'move', at: m.from, to: m.to }));
  const boards = cur.flatMap((x, i) => (stays.has(x.id) ? [] : [i + 1]));
  if (boards.length) step({ do: 'up', boards: boards });
  return steps;
}

// 算幾項：搬進目錄、搬到上一層的一個看板算一項。
const stepSize = (step) => (step.boards ? step.boards.length : 1);
export const stepsSize = (steps) => steps.reduce((n, s) => n + stepSize(s), 0);

// 前 max 項。
export function takeSteps(steps, max) {
  const out = [];
  let left = max;
  for (const s of steps) {
    if (!left) break;
    out.push(stepSize(s) > left ? { ...s, boards: s.boards.slice(0, left) } : s);
    left -= Math.min(left, stepSize(s));
  }
  return out;
}

// 剛加出來、還沒改名的樣子。
const pristine = (item) => {
  const name = item.kind === 'folder' ? NEW_FOLDER : '';
  return { id: item.id, kind: item.kind, key: keyOf(item.kind, name), name: name, desc: '' };
};

// 做完一步之後 PTT 上的清單。
export function applyStep(list, step) {
  if (step.boards) return list.filter((x, j) => !step.boards.includes(j + 1));
  const i = step.at - 1;
  if (step.do === 'move') return moveItem(list, i, step.to - 1);
  const out = list.slice();
  if (step.do === 'delete') out.splice(i, 1);
  else if (step.do === 'add') out.splice(i, 0, pristine(step.item));
  else out[i] = { ...out[i], name: step.name, key: keyOf('folder', step.name) };
  return out;
}

// 給每一項一個這一頁用的代號（同名的目錄、分隔線才分得開）。
export const withIds = (items, from = 0) => items.map((x, i) => ({ ...x, id: from + i }));
export const nextId = (...lists) => 1 + Math.max(-1, ...lists.flat().map((x) => x.id));

// PTT 上的是 fresh，跟記著的 base 不一定一樣：把使用者改的 items 接到 fresh 上 → { base, items, gone, away, stuck }。
//   不見了的拿掉（要刪的就當刪好了；要改名的目錄列進 gone）、多出來的排在最後、還沒加的留著。
//   兩份不一樣、又有同名的目錄 ⇒ 分不出哪一個才是當初那個，刪除與改名都不帶過去。
//   要搬走的：看板不在這一層了列進 away；看板還在、目錄不在了或分不出是哪一個列進 stuck，留在原位。
//   lost ＝加的鍵送出去了、沒看到結果的那一項：多出一個剛加的樣子就是它。
export function rebaseEdits(items, base, fresh, lost) {
  const next = withIds(fresh, nextId(items, base));
  const left = next.slice();
  const take = (key) => {
    const i = left.findIndex((x) => x.key === key);
    return i < 0 ? null : left.splice(i, 1)[0];
  };
  const want = new Map(items.map((x) => [x.id, x]));
  const same = sameList(base, fresh);
  // 分隔線、有兩個的看板彼此分不出來：變少了 ⇒ 少掉的當成要刪的那一個，留下來的先認。
  const count = (list, key) => list.filter((x) => x.key === key).length;
  const done = (x) => !!(want.get(x.id) || {}).removed && count(fresh, x.key) < count(base, x.key);
  const found = new Map([...base.filter((x) => !done(x)), ...base.filter(done)].map((x) => [x.id, take(x.key)]));
  const unclear = (key) => !same && [base, fresh].some((l) => l.filter((x) => x.kind === 'folder' && x.key === key).length > 1);
  const gone = [];
  for (const x of base) {
    const w = want.get(x.id);
    if (!w || w.name === x.name || found.get(x.id) || w.removed) continue;
    // 改名的鍵送出去了、沒看到結果：已經是新名字。
    const got = take(keyOf('folder', w.name));
    if (got) found.set(x.id, got);
    else gone.push(x.name);
  }
  const out = [];
  const now = new Map([[UP, UP]]); // 認得出是同一項的：原來的 id → 現在的 id
  for (const x of items) {
    if (!found.has(x.id)) {
      const got = x.id === lost && !same ? take(pristine(x).key) : null;
      out.push(got ? { ...got, name: x.name, removed: x.removed } : x);
      now.set(x.id, got ? got.id : x.id);
      continue;
    }
    const got = found.get(x.id);
    if (!got) continue;
    const was = base.find((y) => y.id === x.id);
    if (unclear(was.key)) {
      out.push(got);
      continue;
    }
    out.push({ ...got, name: x.kind === 'folder' ? x.name : got.name, removed: x.removed, into: x.into });
    now.set(x.id, got.id);
  }
  const merged = out.map((x) => (x.into == null ? x : { ...x, into: now.get(x.into) })).concat(left);
  const before = folderMoves(items);
  const after = folderMoves(merged);
  const moving = items.filter((x) => before.into(x) || before.up(x));
  const isStuck = (x) => {
    const y = merged.find((m) => m.id === now.get(x.id));
    return !!y && !after.into(y) && !after.up(y);
  };
  return {
    base: next,
    items: merged,
    gone: gone,
    away: moving.filter((x) => !now.has(x.id)).map((x) => x.name),
    stuck: moving.filter(isStuck).map((x) => x.name)
  };
}
