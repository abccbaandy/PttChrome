// 手機 Phase 4：列表好讀 body 列的卡片版（docs/mobile.md「Phase 4」）。
// 只在 term_view.listCards（手機＋列表好讀視窗）時由 render/screen.js#_renderRow 取代
// buildRow；桌機零改動（golden 快照不經過這裡）。
//
// 一筆 ＝ 固定 LIST_CARD_ROWS（3）個列高＝兩行內容＋卡片間距：list_scroll.js 的
// 位置↔scrollTop 換算是純乘除，卡片高一旦不固定整套捲動數學就失效（CSS `.listCard`
// 鎖 height: 3em，em ＝ chh；間距是 border-box 內的 padding-block）。
//
// 欄位一律**按 cell 切**（TermChar 陣列恆 80 格、DBCS 佔兩格）——不走 rowToText 的
// 字串索引，所以舊游標 ●／置底 ★ 這類全形前綴造成的位移（comment_parse.realignListColumns
// 要補的那件事）在這裡不存在。顏色沿用 LinkSegmentBuilder，與原列逐格同色。
// 欄位出處（不猜，CLAUDE.md）：
//   文章列表 pttbbs `mbbsd/bbs.c#readdoent`：%7d 序號 [0,7)、標記 [7,9)、推文數 [9,11)、
//     日期 %-6.5s [11,17)、作者 %-13.12s（12 字＋1 空白）[17,30)、標題（含 □/R:/轉
//     前綴）從 30 起。切點與 comment_parse 同一組（parseListAuthor [17,29)、
//     parseListTitleRaw 從 29 起）：col 29 恆為作者欄的補白，前後空白一律剪掉。
//   看板列表 pttbbs `mbbsd/board.c#brdlist_renderer`：%7d 序號 [0,7)、隱板字 [7]、
//     未讀 ˇ [8,10)、板名 %-13s [10,23)、類別 %5.5s [23,28)、◎ [28,30)、中文敘述
//     %-34.34s [30,64)、人氣 3 格 [64,67)、板主 [67,80)。目錄列／禁入列／分隔線的
//     前 30 格同形（brdlist_folder／brdlist_hidden／brdlist_separator）。
//
// 保留的外部契約（同 row.js 檔頭）：外層 span[type=bbsrow][srow]、data-list-author／
// data-list-title（右鍵加黑名單）、內層 [data-type=bbsline][data-row]（游標底色
// screen.js#_toggleRowClass 靠它，class 下在卡片本體 ⇒ 整張卡片上色）。
import cx from "classnames";
import { el } from "./dom";
import LinkSegmentBuilder from "./link_segment";
import {
  LIST_AUTHOR_COL_START,
  LIST_AUTHOR_COL_END,
  hasServerCursorMark,
} from "../js/comment_parse";
import { isBoardUnreadMark, isBoardBulletMark } from "../js/board_list_parse";
import { i18n } from "../js/i18n";

// [start, end) cell 範圍 → 一段上色的 DOM（沒有內容回 null）。邊界落在 DBCS 中間時
// 往外擴成完整的字；前後空白剪掉（卡片的欄位不需要補齊寬度，右對齊的序號也不必）。
export function cardSegment(chars, start, end, forceWidth, row, className) {
  const line = chars || [];
  let a = Math.max(0, start);
  let b = Math.min(line.length, end);
  if (a > 0 && line[a - 1] && line[a - 1].isLeadByte) a--;
  if (b > 0 && b < line.length && line[b - 1] && line[b - 1].isLeadByte) b++;
  while (b > a && isBlankCell(line[b - 1])) b--;
  while (a < b && isBlankCell(line[a])) a++;
  if (b <= a) return null;
  const builder = new LinkSegmentBuilder(row, false, forceWidth);
  for (let i = a; i < b; ++i) builder.readChar(line[i], i);
  return el("span", { class: className }, builder.build());
}

function isBlankCell(ch) {
  return (
    !ch ||
    ((ch.ch === " " || ch.ch === "" || ch.ch === "\u3000") && !ch.isLeadByte)
  );
}

// 兩種列表各自的「兩行裡放哪些 cell 範圍」。純資料，測試直接讀。
// 每行三段：lead（左欄固定寬，兩行上下對齊：推文數／已讀標記一眼掃得到）、main
// （吃剩餘寬度，放不下省略號）、end（靠右，包在 endClass 裡）。
export const CARD_LAYOUT = {
  article: {
    // 第一行：推文數 [9,11)｜標題；第二行：標記 [7,9)（+ 未讀／~ 有新推文）｜作者
    // ……序號・日期。
    title: {
      lead: [9, 11, "listCardPush"],
      main: [[LIST_AUTHOR_COL_END, 80, "listCardTitleText"]],
      end: [],
    },
    meta: {
      lead: [7, 9, "listCardMark"],
      main: [[LIST_AUTHOR_COL_START, LIST_AUTHOR_COL_END, "listCardAuthor"]],
      end: [
        [0, 7, "listCardNum"],
        [11, 17, "listCardDate"],
      ],
      endClass: "listCardInfo",
    },
  },
  board: {
    // 第一行：未讀 ˇ [8,10)｜板名・類別……人氣；第二行：◎中文敘述……板主・序號。
    title: {
      lead: [8, 10, "listCardMark"],
      main: [
        [10, 23, "listCardBoard"],
        [23, 28, "listCardClass"],
      ],
      end: [[64, 67, "listCardPopularity"]],
    },
    meta: {
      lead: null,
      main: [[28, 64, "listCardTitleText"]],
      end: [
        [67, 80, "listCardBM"],
        [0, 8, "listCardInfo"],
      ],
    },
  },
};

// 文章卡片的已讀標記分類（cell 8，pttbbs `mbbsd/bbs.c#readdoent` 的 type 字元）→
// data-list-mark：'unread'（+、M：brc_unread == 1）／'updated'（~、=：brc_unread == 2，
// 讀過但有新推文；= 是已標記 FILE_MARKED 的那一版）。
// 次行縮了字之後 + 與 ~ 幾乎分不出來，CSS 依它放大未讀標記、把 ~ 調暗一階。
export function articleCardMark(chars) {
  const ch = chars && chars[8] ? chars[8].ch : "";
  if (ch === "+" || ch === "M") return "unread";
  if (ch === "~" || ch === "=") return "updated";
  return undefined;
}

// 文章列的標題型別符（bbs.c#readdoent 的 mark，cells [30,32)）是原文的「□」嗎（Big5 A1 BC）。
// R:／轉／鎖／隱／ˇ 帶資訊，照留；只有原文的空框是純裝飾（P55，pref mobileCardHideTitleBox）。
// 欄位按 cell 固定：游標 >／舊游標 ●／置底 ★ 都不改 cell 30 的位置（見 comment_parse 檔頭欄位表）。
const TITLE_MARK_COL = 30;
export function isTitleBoxMark(chars) {
  const a = chars && chars[TITLE_MARK_COL];
  const b = chars && chars[TITLE_MARK_COL + 1];
  return !!(a && b && a.isLeadByte && a.ch === "\xa1" && b.ch === "\xbc");
}

// 看板列的「ˇ」／「◎」判準住在 js/board_list_parse.js（桌機原生列表 P54 電腦版也用，見那裡）。
// P54（pref mobileBoardCardUnread）：有新文章的卡片左欄換成圓點、板名提亮；一般看板沒有新文章的
// 調暗一階；「◎」不畫，敘述多兩格。目錄列不動。
const BOARD_BULLET_COL = 28;
export { isBoardUnreadMark, isBoardBulletMark };

// 整列都是空白（這頁不滿時 PTT 補的空列）。P85：這種卡片不畫分隔線，第一張空卡片
// 顯示「沒有更多了」——「第一張」由 CSS 的相鄰選擇器決定（main.css），每列只看自己，
// dirty-row 逐列 patch 的列獨立前提不破。
export function isBlankListRow(chars) {
  const line = chars || [];
  for (let i = 0; i < line.length; ++i) if (!isBlankCell(line[i])) return false;
  return true;
}

// 一行裡用到的全部 cell 範圍（測試檢查不重疊用）。
export function layoutSpans(line) {
  return [line.lead, ...line.main, ...line.end].filter(Boolean);
}

export function buildListCard({
  chars,
  row,
  kind,
  hideTitleBox,
  boardUnread,
  forceWidth,
  highlightClass,
  listAuthor,
  listTitle,
  listRead,
  listNewPush,
  listFollowed,
  endHint,
}) {
  const layout = CARD_LAYOUT[kind] || CARD_LAYOUT.article;
  // 游標記號（labelListCursor 的半形 `>`，舊 server 的全形 ● 佔兩格）蓋在 cell 0：
  // 它不是空白，cardSegment 剪不掉 ⇒ 連同後面 %7d 的補白一起留下，游標那張卡片整行
  // 右移。抽出來放進每張卡片都有的固定寬游標欄，欄位一律從記號之後切。
  const cursorCells = hasServerCursorMark(chars, 0)
    ? chars[0].isLeadByte
      ? 2
      : 1
    : 0;
  // 標題段從「□」之後切（剩下的前導空白 cardSegment 會剪掉）。
  const isBoard = layout === CARD_LAYOUT.board;
  const boardMode = !!boardUnread && isBoard && isBoardBulletMark(chars);
  const unreadBoard = boardMode && isBoardUnreadMark(chars);
  const titleFrom =
    hideTitleBox && layout === CARD_LAYOUT.article && isTitleBoxMark(chars)
      ? TITLE_MARK_COL + 2
      : boardMode
        ? BOARD_BULLET_COL + 2
        : 0;
  const part = ([a, b, cls]) =>
    cardSegment(
      chars,
      Math.max(a, cursorCells, cls === "listCardTitleText" ? titleFrom : 0),
      b,
      forceWidth,
      row,
      cls,
    );
  // 游標欄兩行都有（第二行空白）⇒ 左欄上下對齊。
  // 讀過之後多了幾分（new_comments.listNewPush）：標題行最前面一個小徽章。
  const badge =
    listNewPush && layout === CARD_LAYOUT.article
      ? listNewPushBadge(listNewPush)
      : null;
  const line = (spec, cls, cursor, lead) =>
    el("span", { class: cx("listCardLine", cls) }, [
      el("span", { class: "listCardCursor" }, cursor),
      el(
        "span",
        { class: "listCardLead" },
        spec.lead && boardMode && spec === layout.title
          ? unreadBoard
            ? el("span", { class: "listCardUnreadDot" })
            : null
          : spec.lead
            ? part(spec.lead)
            : null,
      ),
      el("span", { class: "listCardMain" }, [lead, ...spec.main.map(part)]),
      spec.end.length
        ? el(
            "span",
            { class: cx("listCardEnd", spec.endClass) },
            spec.end.map(part),
          )
        : null,
    ]);
  return {
    node: el(
      "span",
      {
        type: "bbsrow",
        srow: row,
        class: "listCard",
        "data-list-author": listAuthor,
        "data-list-title": listTitle,
        "data-list-read": listRead ? "" : undefined,
        "data-list-followed": listFollowed ? "" : undefined,
        "data-list-mark":
          layout === CARD_LAYOUT.article ? articleCardMark(chars) : undefined,
        // P85（pref mobileListEndHint）：值是提示字，CSS ::after 畫（不會被選取／複製）。
        "data-list-blank":
          endHint && isBlankListRow(chars)
            ? i18n("mobileListEndHint_text")
            : undefined,
        "data-board-unread": boardMode
          ? unreadBoard
            ? "new"
            : "none"
          : undefined,
      },
      el(
        "span",
        {
          class: cx("listCardBody", highlightClass),
          "data-type": "bbsline",
          "data-row": row,
        },
        [
          line(layout.title, "listCardTitle", cursorCells ? ">" : " ", badge),
          line(layout.meta, "listCardMeta", " "),
        ],
      ),
    ),
    slots: [],
  };
}

// 「+N」徽章：字放在 data-new-push，CSS ::after 畫（不會被選取／複製）。
export function listNewPushBadge(n) {
  return el("span", { class: "listNewPush", "data-new-push": "+" + n });
}

export default buildListCard;
