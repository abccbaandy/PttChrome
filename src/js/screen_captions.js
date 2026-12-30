// 底部狀態列（最後一列）**左側 Caption** 的畫面判定 —— 純函式，零 DOM、零狀態。
//
// pttbbs 的列表底列一律是 `vtuikit.c#vs_footer(caption, hints)`：caption 從 col 0
// 起印（配色 VCLR_FOOTER_CAPTION），後面接按鍵提示。本專案靠這個 caption 分辨
// 「文章列表／信箱／看板列表／編輯器」。
//
// ── 兩種格式必須同時吃 ─────────────────────────────────────────────────────
//
// 舊格式（CONFIRMED @ pttbbs 03cdf5eb）：
//   read.c:1237    " 文章選讀 "   —— 非信箱的**所有** i_read 列表（一般／搜尋結果／文摘）
//   read.c:1234    " 鴻雁往返 "   —— currstat == RMAIL
//   board.c:1285   "  選擇看板  " —— 看板列表三變體（最愛／分類子層／全部）共用
//   edit.c:470     " 編輯文章 "
//
// 新格式（CONFIRMED @ pttbbs origin/piaip.newui 7e35b24e；PTT2 09/20、PTT1 10/18 預定）：
//   read.c#i_read_caption    RMAIL→" 信件列表 "、MODE_DIGEST→" 文摘列表 "、
//                            MODE_SELECT→" 系列文章 "、其餘→" 文章列表 "
//   board.c#brdlist_caption  IN_CLASSROOT→" 分類看板 "、IN_FAVORITE→" 我的最愛 "、
//                            其餘→" 看板列表 "
//   edit.c#edit_msg          " 編輯文章 "（不變）；Markdown 格式的文章（EDITFLAG_MARKDOWN）是
//                            " 編輯 Markdown "，中間有空白。沒有其他變體。
// 舊版「文章選讀」涵蓋的正好就是新版那三種 ⇒ 集合一對一，信箱照舊排除。
//
// ⚠️ 看板列表的 caption **不等於**變體：IN_FAVORITE 是 `class_bid == 0`，不看
// yank_flag ⇒ 在我的最愛按 `y` 列出全站看板時 caption 仍是「我的最愛」。變體判定
// 在 board_list_parse.js#boardListVariant。
//
// PTT1/PTT2 上線時間不同，兩種格式會並存 ⇒ **不要刪舊格式**。
// 精華區 caption（announce.c）本專案沒有消費端（精華區靠 row 0【精華文章】），故不收。
//
// 只認**行首**第一個 token（允許前導空白）：caption 本來就從 col 0 起印；新版中段
// 提示是動態的（psb.c#vs_cmd_bar 依 prio／權限／寬度增減），只做 indexOf 會讓提示
// 文字裡剛好出現的「我的最愛」之類誤命中。
//
// 守護：tests/unit/screen_captions.test.js

// 封存的舊文章（upstream 77d7fac 起，bbs.c#read_archive_year）：看板按 Tab 先到年份清單（isArchiveYearsScreen），
// 選一年就是同一套 i_read 列表，底列「封存文章」（在裡面搜尋也是這四個字）。按鍵比看板少：s 選看板、^P 發文、
// b 進板畫面、z 精華區、Tab、i、^V 都沒有綁（bbs.c#archive_comms）⇒ 只給 isArchiveListFooter 為 false 時能用的功能。
export const ARCHIVE_LIST_CAPTION = '封存文章';
export const ARTICLE_LIST_CAPTIONS = ['文章選讀', '文章列表', '系列文章', '文摘列表', ARCHIVE_LIST_CAPTION];
export const MAIL_LIST_CAPTIONS = ['鴻雁往返', '信件列表'];
export const BOARD_LIST_CAPTIONS = ['選擇看板', '看板列表', '我的最愛', '分類看板'];
export const EDITOR_CAPTIONS = ['編輯文章', '編輯 Markdown'];

const KNOWN_CAPTIONS = new Set(
  [].concat(ARTICLE_LIST_CAPTIONS, MAIL_LIST_CAPTIONS, BOARD_LIST_CAPTIONS, EDITOR_CAPTIONS)
);

// 最後一列的 caption；不是已知 caption 回 null。
export function footerCaption(lastRowText) {
  if (!lastRowText) return null;
  const m = /^\s*(編輯 Markdown(?!\S)|\S+)/.exec(lastRowText);
  if (!m) return null;
  return KNOWN_CAPTIONS.has(m[1]) ? m[1] : null;
}

// 新留言系統（CONFIG_NEST）的留言清單（psb.c#pvcm_main）：文章裡按 E 的「我的留言」、板主的「留言管理」。
// 看欄位標題列（pvcm_header）＋底列 caption 兩件；底列被提問、訊息蓋住 ⇒ 不是。
const COMMENT_LIST_HEADER_RE = /^\s*樓 層 \| 作  者\s+\| 內  容\s*$/;
const COMMENT_LIST_CAPTION_RE = /^\s*(?:我的留言|留言管理)\s/;
export function isCommentListScreen(headerRowText, lastRowText) {
  return COMMENT_LIST_CAPTION_RE.test(lastRowText || '') && COMMENT_LIST_HEADER_RE.test(headerRowText || '');
}

// 編輯器（vedit）底列最右側的狀態框：`%s│%c%c%c%c%3d:%3d`（插入/取代、aipm 四旗標、
// 行:欄）。第四個旗標 upstream 803c4c3 起是 m/M（Markdown），以前是 r/R。舊版 edit.c:471-479、新版 edit.c#edit_msg（CONFIRMED 讀碼 @ piaip.newui
// 7e35b24e）格式相同，caption 是 EDITOR_CAPTIONS 之一，只有中段改成動態按鈕 ⇒ 兩者就是
// 新舊都成立的錨點（公告範例 `||插入|5ipr||` 與 source 不符，以 source 為準）。
// 只要求結尾是行:欄；它擋掉「內文剛好以 編輯文章 開頭」的誤判。
const EDITOR_STATUS_BOX_RE = /(插入|取代).*\d+:\s*\d+\s*$/;

// 這一列是編輯器的底列（caption＋狀態框兩個要素）。
export function isEditorFooter(lastRowText) {
  return EDITOR_CAPTIONS.indexOf(footerCaption(lastRowText)) >= 0 && EDITOR_STATUS_BOX_RE.test(lastRowText);
}

// 「只等一個鍵」的底列指令列（psb.c#cmd_footer_select，CONFIRMED 讀碼 @ 0c331dc；全 source 只有這兩處）：
//   menu.c#ZA_Select（Ctrl-Z）  " 快速切換  (b)文章列表 (c)分類 … (←)離開 "
//   bbs.c#view_postinfo（Q；CONFIG_RATING）" 文章資訊  (Q)價格列表 (C)推噓列表 … (←)離開 (h)說明 "
// 只重畫底列、上面的畫面原樣留著，vkey() 一次：綁了的鍵執行，**其餘任何鍵都是取消，那個鍵丟掉**。
// 舊版 ZA_Select 是 vs_footer("★快速切換:", " (b)文章列表 …") ＋ vkey()，沒有「(←)離開」。
// 兩個要素：行首 caption ＋ 右端固定的離開鈕（舊版是緊接著的第一個選項）。
const FOOTER_SELECT_RE = /^\s*(快速切換|文章資訊)\s.*\(←\)離開(?:\s+\(h\)說明)?\s*$/;
const OLD_ZA_FOOTER_RE = /^\s*★快速切換[:：]\s*\(b\)文章列表/;

// 底列是哪一種 cmd_footer_select：'快速切換'｜'文章資訊'；不是回 null。
export function footerSelectCaption(lastRowText) {
  if (!lastRowText) return null;
  const m = FOOTER_SELECT_RE.exec(lastRowText);
  if (m) return m[1];
  return OLD_ZA_FOOTER_RE.test(lastRowText) ? '快速切換' : null;
}

// Q 文章資訊框開著（新留言系統的版本；舊版底列是「請按任意鍵繼續」）。
export function isPostInfoFooter(lastRowText) {
  return footerSelectCaption(lastRowText) === '文章資訊';
}

// 文章列表的子模式：搜尋結果（MODE_SELECT）與文摘（MODE_DIGEST）。獨立的編號空間、
// `#` AID 搜尋被拒（read.c select_by_aid）；在列表上 ← 只離開子模式（read_cmd_quit）。
// 舊版 caption 一律「文章選讀」分不出來 ⇒ 不算（已知限制）。
// 封存文章也是獨立的編號空間、← 離開（回到年份清單，不是完整列表）。
export const SUB_LIST_CAPTIONS = ['系列文章', '文摘列表', ARCHIVE_LIST_CAPTION];
export function isSubListFooter(lastRowText) {
  return SUB_LIST_CAPTIONS.indexOf(footerCaption(lastRowText)) >= 0;
}

export function isArchiveListFooter(lastRowText) {
  return footerCaption(lastRowText) === ARCHIVE_LIST_CAPTION;
}

// 「文摘與已封存文章」的年份清單（bbs.c#enter_archive）：標題列＋底列 caption 兩件。
export function isArchiveYearsScreen(row0Text, lastRowText) {
  return /^\s*文摘與已封存文章\s/.test(row0Text || '') && /^\s*已封存\s/.test(lastRowText || '');
}

// 文章列表（非信箱）的底列。
export function isArticleListFooter(lastRowText) {
  return ARTICLE_LIST_CAPTIONS.indexOf(footerCaption(lastRowText)) >= 0;
}

// 看板列表（choose_board）的底列。分類看板根也算（呼叫端另以 row 0 區分）。
export function isBoardListFooter(lastRowText) {
  return BOARD_LIST_CAPTIONS.indexOf(footerCaption(lastRowText)) >= 0;
}
