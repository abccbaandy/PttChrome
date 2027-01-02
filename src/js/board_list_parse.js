// 看板列表（PTT `choose_board`）的**純解析層**：畫面指紋、逐列編號、抓頁判定。
// 零 DOM、零 app 狀態 ⇒ 全部在 tests/unit/board_list_parse.test.js 守護。
//
// 事實來源一律是 `3rd_script/pttbbs/mbbsd/board.c#show_brdlist` / `#choose_board`
// （CLAUDE.md：PTT 邏輯不准猜）。三個承重事實：
//   1. 版型：showtitle row0 → 熱鍵列 row1 → vbarf 欄位列 row2 → body row 3..22
//      （`while (++myrow < b_lines)`，b_lines=23）→ vs_footer 在 row 23。
//   2. 序號欄是 `prints("%7d", head)`（head 已 ++）⇒ **編號＝1-based 絕對位置**，
//      而且 `head = (num / p_lines) * p_lines` ⇒ 分頁對齊、跨頁零重疊。
//      例外：`newflag`（按 `c` 的「新文章」模式）印的是文章總數 `B_TOTAL`，
//      群組板／無權限板則印 `%7s` 空白 —— 那種畫面**一律不 engage**，靠 row2
//      的「總數／編號」字樣就分得出來（board.c#brdlist_header 依 newflag 選
//      brdlist_coldefs_unread／brdlist_coldefs 欄名）。
//   3. 變體（我的最愛／分類子分類／全部看板）的指紋，新舊兩版不同 —— 見 boardListVariant。
//
// 本期只 engage 我的最愛（fav）與分類看板子分類（class）；全部看板／熱門看板
// （all）與分類看板根（row0 是【分類看板】，這裡直接不命中）不做。

import {
  BOARD_LIST,
  ARCHIVE_LIST,
  MENU_TITLES,
  isArticleListTitleRow,
  rowHasAnyTitle,
  rowHasTitle
} from './screen_titles';
import {
  footerCaption,
  isArticleListFooter,
  isBoardListFooter
} from './screen_captions';

// 渲染後畫面裡 body 從第幾列開始（row0 標題、row1 熱鍵、row2 欄位列）。
// 與文章列表好讀的 LIST_HEADER_ROWS 同值但**語意不同**（那是 bbs.c 的表頭），
// 刻意各自宣告，日後其中一邊改版才不會靜默連坐。
export const BRD_HEADER_ROWS = 3;

// `%7d` 欄寬：序號右對齊塞在 cells [0,7)。游標 `>` 只蓋 cell 0（半形，
// pttbbs b9a5029f），而看板數量遠小於 10^6 ⇒ 永遠不會蓋到數字。
const NUM_COL_END = 7;

// 一列的看板編號。null ＝這一列沒有編號（標題／熱鍵列／欄位列／footer／
// body 尾端的空白列／newflag 的 `%7s` 空白）。
//
// **不要求數字後面接空白**：無權限板印的是 `prints("%7d", head)` 緊接
// `prints("X%c ...")`（board.c#brdlist_hidden）⇒ `      5X ...`，用 `\d+\s` 會漏掉。
// 改以「數字必須落在 `%7d` 欄位內」當守門（結束位置 ≤ 7），這正是欄位定義本身。
export function parseBoardListNum(text) {
  if (!text) return null;
  const m = /^[\s>]*(\d+)/.exec(text);
  if (!m || m[0].length > NUM_COL_END) return null;
  return parseInt(m[1], 10);
}

// 分隔線列（`NBRD_LINE`，board.c#brdlist_separator）：`%7d %c ` 之後整段都是 `-`。
// **必須認得出來**：對它按 Enter 時 board.c 直接 `break` ⇒ server 一個 byte 都不回，
// 開文交易只能等到逾時。認出來就在本地擋掉並提示，零 round-trip。
//
// 欄位照 board.c#brdlist_separator：
//   - 一般：`"%7d %c "`，`%c` 是標記欄 —— 被 t 標記（NBRD_TAG）時印 'D'，所以 col 8
//     可能是 'D' 而不是空白；
//   - newflag：`"%7s   "`，序號欄整段空白、沒有數字。
export function isBoardListSeparatorRow(text) {
  if (!text) return false;
  const rest = text.slice(NUM_COL_END + 1);
  if (parseBoardListNum(text) == null) {
    return /^\s*$/.test(text.slice(0, NUM_COL_END + 1)) && /^\s+-{6,}/.test(rest);
  }
  return /^D?\s*-{6,}/.test(rest);
}

// 禁入／隱板列（board.c#brdlist_hidden）：`HasBoardPerm` 為假的看板。Enter 同樣
// **零回應**（外層 `if (HasBoardPerm(...))` 直接落空），理由同上。
// 版型 `%7dX%c %-13.13s%-7.7s`：這兩個字要在板名後面那一欄才算，一般看板的敘述裡也可能寫到。
export function isBoardListBlockedRow(text) {
  return /^[\s>]*\d*X[D ] \S+\s+\[(?:禁入|隱板)\]/.test(text || '');
}

// 目錄列（`NBRD_FOLDER`，board.c#brdlist_folder）：Enter 會遞迴進一層新的 choose_board
// （＝另一份看板列表、另一個編號空間），不是進文章列表。
// 名稱那欄固定印 `MyFavFolder  目錄 □`；只找「目錄」會把敘述裡有這兩個字的看板當成目錄（首頁的最愛就少那一板）。
export function isBoardListFolderRow(text) {
  return parseBoardListNum(text) != null && /^[\s>]*\d+ [D ] MyFavFolder\s+目錄\s*□/.test(text);
}

// 看板列（board.c#brdlist_renderer）的兩個標記，按 cell 判（TermChar 陣列，不走 rowToText）：
//   未讀「ˇ」在 cells [8,10)（Big5 A3 BE；`unread[1]` ＝ ANSI 1;31 的 ˇ，讀過是兩格空白）；
//   一般看板的「◎」在 [28,30)（Big5 A1 B7）—— 目錄／分隔線／禁入列沒有，拿它當「這是一般看板列」
//   的守門。P54 的兩處畫法（手機卡片 render/list_card.js、桌機原生列 screen_annotations
//   #applyBoardUnreadMarks）共用這兩支：認不出 ⇒ 照原樣畫。
const BOARD_UNREAD_COL = 8;
const BOARD_BULLET_COL = 28;
function cellPair(chars, col, lead, trail) {
  const a = chars && chars[col];
  const b = chars && chars[col + 1];
  return !!(a && b && a.isLeadByte && a.ch === lead && b.ch === trail);
}
export function isBoardUnreadMark(chars) {
  return cellPair(chars, BOARD_UNREAD_COL, '\xa3', '\xbe');
}
export function isBoardBulletMark(chars) {
  return cellPair(chars, BOARD_BULLET_COL, '\xa1', '\xb7');
}

// 這一列的**板名**（`%-13s` 的 `B_BH(ptr)->brdname`，board.c#brdlist_renderer）。
// 用途：退出看板回到看板列表時，確認「同一號碼還是同一個看板」——編號是絕對位置，
// 但**同變體的不同清單共用同一個編號空間形狀**（分類看板的目錄列 Enter 會遞迴進
// 另一份 choose_board，footer 變體一模一樣）⇒ 只比編號會把兩份清單混在一起。
//
// **不用固定欄位**：`prints("%7d%c%s", head, hideChar, unread)` 佔 10 格，但未讀
// 標記 `unread[1]` 是全形「ˇ」（board.c#brdlist_renderer），`rowToText` 把它收成**一個**字元
// ⇒ 板名的字串索引隨已讀/未讀位移一格。改抓「編號之後的第一個 ASCII 識別字」，
// 與欄寬脫鉤。板名的字元集是 `[A-Za-z0-9_-]`（PTT brdname）。
// 回 '' ＝這一列沒有板名（分隔線列／空白列）——比對時兩邊都是 '' 仍算相符，
// 判定的重量落在有板名的那些列上。
export function parseBoardListName(text) {
  if (!text) return '';
  const m = /^[\s>]*\d+[^A-Za-z0-9_]*([A-Za-z0-9_][A-Za-z0-9_-]*)/.exec(text);
  return m ? m[1] : '';
}

// 一列能不能「設為已讀」（看板列表的 `v`，board.c#board_cmd_mark_read，見 board_mark_read.js）：
// 要有編號、有板名，而且不是分隔線／禁入／目錄（`bid < 0` 或沒權限時 server 什麼都不做，
// 目錄設成已讀也沒有意義）。回 { num, name } 或 null。
export function boardMarkReadTargetOfText(text) {
  const num = parseBoardListNum(text);
  if (num == null) return null;
  if (isBoardListSeparatorRow(text) || isBoardListBlockedRow(text) || isBoardListFolderRow(text))
    return null;
  const name = parseBoardListName(text);
  if (!name) return null;
  return { num: num, name: name };
}

// 整頁逐列編號。與 comment_parse.pageArticleNums **刻意不共用**：那支為文章列表
// 寫了「游標蓋住高位數字→從鄰居回推」與「單調修復」兩段補救，而看板列表的
// `%7d` 是右對齊、`>` 只蓋前置空白 ⇒ 那些補救在這裡只會是憑空修改的風險。
export function boardListRowNums(rowTexts, rows) {
  const n = rows == null ? rowTexts.length : rows;
  const out = new Array(n).fill(null);
  for (let r = BRD_HEADER_ROWS; r <= n - 2; ++r)
    out[r] = parseBoardListNum(rowTexts[r] || '');
  return out;
}

// 看板列表變體。'unknown' ＝不 engage＝原生，安全。
//
// 舊版（CONFIRMED @ 03cdf5eb board.c:1279-1290）：caption 一律「選擇看板」，變體只能
// 看 footer 三元式 —— IS_LISTING_FAV →「(a)增加看板…」；IN_CLASS →「(m)加入/移出最愛
// (s)進入已知板名…」；其餘 →「(m)加入/移出最愛 (y)只列最愛…」。'all' 要**先於**
// 'class' 判：兩者都以 `(m)加入/移出最愛` 開頭。
//
// 新版（CONFIRMED @ piaip.newui 7e35b24e）：caption＝board.c#brdlist_caption，提示＝
// psb.c#vs_cmd_bar(VS_SUB_HEADER|VS_FOOTER)：prio ≥ HIGH 進底列 " (k)名"、≤ NORM 進
// row1 "[k]名"。IS_LISTING_FAV 用 myfav_cmds（`(a)增加看板` HIGH），否則 board_fav_cmds
// （`(m)加入最愛` HIGH、`[y]只列最愛` NORM）。
//   「我的最愛」＝class_bid==0，**不看 yank_flag** ⇒ 按 `y` 列出全站看板時 caption 不變，
//     必須靠提示分 fav／all。
//   「看板列表」＝class_bid<0（熱門）或 >1（分類子層）：指令表是靜態的，兩者畫面
//     **完全相同** ⇒ 一律當 class（使用者 2026-09-25 定案）。代價：熱門看板的排序
//     會動態變化，跨頁拼接可能出現重複／漏板；退出看板時仍有板名比對兜底。
// `(a)增加看板` 新舊字面相同，放最前面兩版共用。
function boardListVariant(foot, row1) {
  if (foot.indexOf('(a)增加看板') >= 0) return 'fav';
  switch (footerCaption(foot)) {
    case '我的最愛':
      if (row1.indexOf('[y]列出全部') >= 0) return 'fav';
      if (foot.indexOf('(m)加入最愛') >= 0 || row1.indexOf('[y]只列最愛') >= 0) return 'all';
      return 'unknown';
    case '看板列表':
      return 'class';
    default:
      if (foot.indexOf('(y)只列最愛') >= 0) return 'all';
      if (foot.indexOf('(m)加入/移出最愛') >= 0) return 'class';
      return 'unknown';
  }
}

// 每列編號、游標停在哪一項、這一頁第一項。
function listPosition(facts, rowTexts, rows) {
  const nums = boardListRowNums(rowTexts, rows);
  const curY = facts.curY;
  const curX = facts.curX;
  const parked =
    curY != null && curY >= BRD_HEADER_ROWS && curY <= rows - 2 && (curX || 0) <= 1;
  const cursorNum = parked ? nums[curY] : null;
  let topNum = null;
  for (let r = BRD_HEADER_ROWS; r <= rows - 2; ++r) {
    if (nums[r] != null) {
      topNum = nums[r];
      break;
    }
  }
  return { nums, cursorNum, topNum, parked };
}

// 一幀畫面是不是看板列表，以及是哪一種。回 null ＝根本不是（文章列表／主功能表／
// 【分類看板】根／文章／prompt…）。
//
// facts = { rowTexts, curX, curY, rows }（與 ListSession._collectFacts 同形，
// 兩個 session 的 facts 都餵得進來）。回傳：
//   { variant, newflag, nums, cursorNum, topNum, parked, engageable }
// variant: 'fav' 我的最愛／'class' 分類子分類／'all' 全部看板・熱門看板／'unknown'
// engageable: 只有 fav / class ＋ 非 newflag ＋ 游標停在 body ＋ 有編號才為真。
export function classifyBoardListScreen(facts) {
  if (!facts) return null;
  const rowTexts = facts.rowTexts || [];
  const rows = facts.rows || rowTexts.length;
  if (!rowHasTitle(rowTexts[0] || '', BOARD_LIST)) return null;
  const foot = rowTexts[rows - 1] || '';
  if (!isBoardListFooter(foot)) return null;
  const header = rowTexts[2] || '';
  // row2 是 舊版 `vbarf(... newflag ? "總數" : "編號")`；upstream 是 board.c#brdlist_header
  // 依 newflag 選 VCOL 表（brdlist_coldefs_unread「總數」／brdlist_coldefs「編號」）：畫面自己就分得出
  // newflag，不必去攔 `c` 鍵。newflag 下 `%7d` 印的是文章總數，編號 key 立刻失真。
  const newflag = header.indexOf('總數') >= 0;
  if (!newflag && header.indexOf('編號') < 0) return null;

  const variant = boardListVariant(foot, rowTexts[1] || '');

  const { nums, cursorNum, topNum, parked } = listPosition(facts, rowTexts, rows);
  return {
    variant: variant,
    newflag: newflag,
    nums: nums,
    cursorNum: cursorNum,
    topNum: topNum,
    parked: parked,
    engageable:
      !newflag &&
      (variant === 'fav' || variant === 'class') &&
      parked &&
      cursorNum != null &&
      topNum != null
  };
}

// 精華區的目錄（含 c0ce95bf 起搬進精華區的文摘：看板按 Tab）。跟看板列表同一個 psb 清單：編號在同一個
// 欄位（gem.c#announce_renderer 的 1 格游標＋`%6d`）、從 1 起的絕對位置、分頁對齊，跳號、離開也同一組鍵
// ⇒ 同一支 session 接管，variant 'essence'。回傳形狀同 classifyBoardListScreen。
//
// 只認一般使用者的「精華列表」：板主的「精華管理」n／p／e 是新增、貼上、編輯，有標記項目時 c 的記號要看得到
// ⇒ 照舊原生。舊版精華區（沒有「精華列表」這個 caption）沒驗過分頁，也照舊。
const ESSENCE_FOOT_RE = /^\s*精華列表\s/;
const ESSENCE_COLS_RE = /^\s*編\s*號\s+標\s*題\s+編\s*選\s+日\s*期/;
export function classifyEssenceListScreen(facts) {
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  if (!rowHasTitle(rowTexts[0] || '', ARCHIVE_LIST)) return null;
  if (!ESSENCE_FOOT_RE.test(rowTexts[rows - 1] || '') || !ESSENCE_COLS_RE.test(rowTexts[2] || '')) return null;
  const pos = listPosition(facts, rowTexts, rows);
  return Object.assign({ variant: 'essence', newflag: false }, pos, {
    engageable: pos.parked && pos.cursorNum != null && pos.topNum != null
  });
}

// 精華區一列有沒有限制閱讀（gem.c#announce_renderer 的編號後綴）：'X' 板主限定、')' 隱藏，其餘 ''。
// 沒有權限時按 Enter，PTT 一個 byte 都不回（gem.c#isvisible_man）：「精華列表」的人看 'X' 一定沒有，
// 看 ')' 則是板友可以、畫面上分不出來。
export function essenceRowLock(text) {
  const m = /^[\s>]*\d+([X)])/.exec(text || '');
  return m ? m[1] : '';
}

// 判斷「還是不是同一份清單」用的那一列的名字。看板列表＝板名；精華區＝編號後面的中英數字（裝飾字、
// 半形拼字轉換可能不同，不比）。空字串＝沒有可以比的。
export function listRowIdentity(text, variant) {
  if (variant !== 'essence') return parseBoardListName(text);
  const m = /^[\s>]*\d+(.*)$/.exec(text || '');
  return m ? m[1].replace(/[^0-9A-Za-z\u4e00-\u9fff]/g, '') : '';
}

// 這一幀屬於哪一種「情境」——state machine 只吃這個枚舉。
//   'brdlist'       可 engage 的看板列表（我的最愛／分類子分類）
//   'brdlist-other' 看板列表但不在本期範圍（全部看板／熱門／newflag）
//   'article-list'  文章列表（《看板》＋文章列表 caption）⇒ ListSession 的地盤
//   'menu'          主功能表／分類看板根／精華文章 ⇒ 已離開看板列表
//   'other'         prompt／半繪／說明畫面…（原生鏡像照畫即可）
export function boardListContextKind(facts) {
  const brd = classifyBoardListScreen(facts);
  if (brd) return brd.engageable ? 'brdlist' : 'brdlist-other';
  const rowTexts = (facts && facts.rowTexts) || [];
  const rows = (facts && facts.rows) || rowTexts.length;
  const row0 = rowTexts[0] || '';
  const foot = rowTexts[rows - 1] || '';
  if (isArticleListTitleRow(row0) && isArticleListFooter(foot)) return 'article-list';
  if (rowHasAnyTitle(row0, MENU_TITLES)) return 'menu';
  return 'other';
}

// 「往這個方向再抓一頁」的跳號目標。看板列表的分頁是對齊的，而且編號＝絕對位置，
// 所以**不必用 PgUp/PgDn**：跳到緊鄰緩衝邊界的那一號，server 自己會把
// `head = (num / p_lines) * p_lines` 對齊到含它的那一頁（舊版 board.c#choose_board；upstream 改 psb 分頁，
// 跳號走 board.c#board_cmd_num → search_num，對齊未逐行重驗）。
//
// 刻意不照抄 ListSession 的「錨點跳號 ＋ PgUp/PgDn」兩腿：board.c 的翻頁鍵會
// **wrap**（第一項 PgUp fall-through 到 KEY_END、最後一項 PgDn 回到第 1 項，
// 舊版 board.c#choose_board 的 switch；upstream 改 psb cmd 表，wrap 行為未重驗），拿它抓頁得多一套 wrap-aware 判定，而跳號一腿就搞定且
// 每次只要一個 round-trip。
export function boardListFetchTarget({ base, dir }) {
  if (base == null) return null;
  const t = dir < 0 ? base - 1 : base + 1;
  return t >= 1 ? t : null;
}

// 抓頁落地判定。`search_num` 會把超過 brdnum 的輸入夾到 brdnum（stuff.c#search_num）
// ⇒ **往下跳一號卻停在原地就是板尾**，一腿同時做到「抓頁」與「探邊」。
// 往上同理（跳到 base-1 卻沒往上 ⇒ 只可能是被夾住了）。
export function boardListFetchVerdict({ base, landed, dir }) {
  if (landed == null) return { edge: false, ok: false };
  if (dir < 0) return { ok: true, edge: landed >= base };
  return { ok: true, edge: landed <= base };
}
