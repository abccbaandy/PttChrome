// 一列 → DOM。原 src/components/Row/index.jsx 的純 JS 版。
//
// 產出的外層 <span type="bbsrow" srow=…> 與內層 <span data-type="bbsline"
// data-row=…> 是**外部契約**（不是實作細節）：
//   data-type/data-row  term_view.getRowLineElement → countCol → getSelectionColRow
//                       （滑鼠選取／ANSI 複製的 row/col 反查）
//   type/srow           main.css 的合併塊排版與 #mainContainer > span 的 display:block
//   data-pusher(-col/-end/-date-end)  pttchrome 的點推文列高亮 + 推文可點區欄位判定
//   data-pusher-id-col  帳號起始欄（只有新格式推文；沒有＝舊格式固定的第 3 欄）→ 右鍵選單、可點區起點
//   data-list-author/-title  右鍵快速加黑名單
// 動它們之前先看 CLAUDE.md 與 tests/unit/fixtures/screen_golden/。
import cx from "classnames";
import { el } from "./dom";
import { i18n } from "../js/i18n";
import LinkSegmentBuilder from "./link_segment";
import { listNewPushBadge } from "./list_card";
import { shouldForceWidth } from "./color_segment";
import { forceWidthStyle } from "./word_segment";

// Render a plain notice string (blacklistNotice) into the same monospace grid the
// normal char path uses: ASCII and CJK-block chars flow as text, every other non-ASCII
// glyph (●, □, ‼ …, whose font advance is not reliably 1em) gets an explicit
// inline-block of `forceWidth` px so it occupies exactly two cells and lines up with
// every other row (shouldForceWidth). Text runs are grouped into one span to keep the
// node count small.
function noticeSegments(text, forceWidth) {
  const out = [];
  let run = "";
  const flush = () => {
    if (run) {
      out.push(el("span", null, run));
      run = "";
    }
  };
  for (let i = 0; i < text.length; ++i) {
    const ch = text[i];
    if (shouldForceWidth(ch)) {
      flush();
      out.push(
        el(
          "span",
          { class: "wpadding", style: forceWidthStyle(forceWidth) },
          ch,
        ),
      );
    } else {
      run += ch;
    }
  }
  flush();
  return out;
}

// floor: { seq, sub, type } | undefined  → render a floor badge before the line.
// hidden: true → blacklisted row; keep the bbsrow (so the fixed terminal grid
//   stays aligned) but hide its content. The easy-reading path drops the row
//   entirely instead of passing hidden, so there it occupies no space at all.
// pusher: lower-cased comment author id (when this row is a 推/噓/→ line) →
//   exposed as data-pusher so a click can highlight all rows by the same pusher.
// pusherIdCol: 帳號從第幾欄開始（新格式推文，annotateComment 的 idCol）→ data-pusher-id-col。
// pusherCont: 新留言系統一則多行推文的第二行以後 → data-pusher-cont="<帳號，畫面上的大小寫>"。點推文高亮、
//   右鍵選單照 data-pusher 走；帳號多半不在這一列上 ⇒ 選單從這裡讀寫法。推文間距（main.css
//   .commentSpacing）不算它：同一則的行之間不留空。
// pusherFloor: PTT 自己印在列尾的樓號（新留言系統）→ data-pusher-floor，「回覆這則」填 >>N 用。
// pusherContentCol / pusherContentEnd / pusherDateEnd: 該推文列內容文字的起始欄、
//   內容結尾欄、日期結尾欄 → data-pusher-col / -end / -date-end。滑鼠的推文可點區
//   （使用者自選起訖，js/mouse_regions.pusherClickRange）據此判斷，App.mouse_click
//   點擊與 App.onMouse_move 指標共用。合併推文塊的 -end 是逐行清單（"a,b,c"，每則一行），
//   見 mouse_regions.pusherLineContentEnd。
// highlightColStart: 底色從第幾欄畫起（0/undefined＝整列）。與可點區同源，見
//   js/mouse_regions.clickableColStart 與 LinkSegmentBuilder 的包裝邏輯。
// listAuthor / listTitle: board-list row's author id / raw-case title (see
//   js/screen_annotations#computeAnnotations) → exposed as data-list-author /
//   data-list-title so the right-click quick-add-blacklist menu can read the row
//   under the cursor.
// listRead: 已讀文章列（comment_parse#isListRowRead）→ data-list-read。低亮與否由
//   容器 class #mainContainer.dimReadList 決定（pref dimReadArticles），不在這裡。
// listFollowed: 關注名單命中的文章列（list_row_filter#followHit，P33）→ data-list-followed，
//   main.css 在左緣畫一條色條。
// pusherHighlight: true → this comment is by the currently selected pusher; tint
//   the WHOLE row via .pusherHighlight (char spans are b0/transparent, so the
//   tint shows through without overriding any ANSI colours).
// authorIdStart/authorIdEnd: cols [start, end) of the user id when this comment is
//   by the 原PO → wrap just the id in .commentByAuthor (see LinkSegmentBuilder).
// fnKeys: 這一列的可點功能鍵（`[d]刪除` / `(y)回應`），cols [startCol, endCol)
//   含括號，每筆帶 onClick（見 js/footer_keys.js 與 js/screen_annotations
//   #applyFunctionKeys）→ LinkSegmentBuilder 包成 <a class="fnKey">。
// blacklistNotice: native-list blacklisted row → render this deleted-style notice
//   「(本文已被黑名單) <作者>」instead of the original char cells. Bypasses
//   LinkSegmentBuilder (no links / colours), but still forces full-width glyphs to
//   two cells (noticeSegments) so it lines up with the rest of the grid, cursor row
//   included. Easy-reading list hides such rows instead, so this only fires natively.
//
// 回傳 { node, slots }：slots ＝ 這一列建立的延遲載入佔位盒，renderer 換掉這一列
// 時**必須**逐一 destroy()（React 卸載時自動做的事，純 JS 要自己做）。
export function buildRow({
  chars,
  row,
  enableLinkInlinePreview,
  forceWidth,
  highlightClass,
  highlightColStart,
  floor,
  hidden,
  pusher,
  pusherCont,
  pusherFloor,
  pusherIdCol,
  pusherContentCol,
  pusherContentEnd,
  pusherDateEnd,
  listAuthor,
  listTitle,
  listRead,
  listNewPush,
  listFollowed,
  pusherHighlight,
  authorIdStart,
  authorIdEnd,
  authorIdKind,
  mentionsSelf,
  newCommentsStart,
  justPushed,
  fixedUrls,
  mentions,
  aids,
  giveaways,
  bareDomains,
  wrapUrls,
  fnKeys,
  boardUnread,
  blacklistNotice,
  onHyperLinkMouseOver,
  onHyperLinkMouseOut,
  sizeMode,
}) {
  if (blacklistNotice) {
    return {
      node: el("span", { type: "bbsrow", srow: row }, [
        // keep the cursor highlight bar on this row too, same as every other
        // native list row (colour comes from the pref — see cursor_highlight.js)
        el(
          "span",
          {
            class: cx(highlightClass),
            "data-type": "bbsline",
            "data-row": row,
          },
          noticeSegments(blacklistNotice, forceWidth),
        ),
      ]),
      slots: [],
    };
  }

  const builder = new LinkSegmentBuilder(
    row,
    enableLinkInlinePreview,
    forceWidth,
    highlightClass,
    highlightColStart,
    onHyperLinkMouseOver,
    onHyperLinkMouseOut,
    floor,
    authorIdStart,
    authorIdEnd,
    fixedUrls,
    mentions,
    aids,
    giveaways,
    bareDomains,
    sizeMode,
    fnKeys,
    wrapUrls,
  );
  if (authorIdKind === "self") builder.authorIdClass = "commentBySelf";
  else if (authorIdKind === "follow") builder.authorIdClass = "commentByFollow";
  if (boardUnread)
    builder.cellWraps = boardUnreadWraps(boardUnread, !!highlightClass);
  for (let i = 0; i < chars.length; ++i) builder.readChar(chars[i], i);
  const content = builder.build();
  // 列表的「+N」（new_comments.listNewPush）：80 欄格線裡沒有空位，只在列尾留白夠
  // （標題沒寫到最後 NEW_PUSH_TAIL_CELLS 格）時疊在列尾；放不下就不顯示。
  if (listNewPush && tailIsBlank(chars, NEW_PUSH_TAIL_CELLS)) {
    const line = findBbsLine(content);
    if (line) {
      line.classList.add("listNewPushLine");
      line.appendChild(listNewPushBadge(listNewPush));
    }
  }

  return {
    node: el(
      "span",
      {
        type: "bbsrow",
        srow: row,
        "data-pusher": pusher,
        "data-pusher-cont": pusherCont,
        "data-pusher-floor": pusherFloor,
        "data-pusher-id-col": pusherIdCol,
        "data-pusher-col": pusherContentCol,
        "data-pusher-end": pusherContentEnd,
        "data-pusher-date-end": pusherDateEnd,
        "data-list-author": listAuthor,
        "data-list-title": listTitle,
        "data-list-read": listRead ? "" : undefined,
        "data-list-followed": listFollowed ? "" : undefined,
        class:
          cx({ pusherHighlight, mentionsSelf, newCommentsStart, justPushed }) ||
          undefined,
        // 新推文分隔線的小字（css .newCommentsStart::before 讀它）。
        "data-new-comments": newCommentsStart
          ? i18n("new_comments_divider")
          : undefined,
        style: hidden ? { visibility: "hidden" } : undefined,
      },
      content,
    ),
    slots: builder.slots,
  };
}

// 桌機看板列表的新文章標記（P54 電腦版，annotation boardUnread，判準見
// screen_annotations#applyBoardUnreadMarks）：欄位照 board.c#brdlist_renderer 固定 ——
// 未讀 ˇ [8,10)、板名 %-13s [10,23)。只包 class、不動任何一格的字（複製／選取照舊是原文），
// 欄位不位移。'new'：ˇ 那兩格畫成圓點、板名加粗變亮；'none'：板名調暗一階，但游標所在列不暗
// （同手機卡片）。
export const BOARD_UNREAD_DOT_COLS = [8, 10];
export const BOARD_NAME_COLS = [10, 23];
function boardUnreadWraps(kind, isCursorRow) {
  if (kind === "new") {
    return [
      {
        start: BOARD_UNREAD_DOT_COLS[0],
        end: BOARD_UNREAD_DOT_COLS[1],
        cls: "boardUnreadDot",
      },
      {
        start: BOARD_NAME_COLS[0],
        end: BOARD_NAME_COLS[1],
        cls: "boardNameNew",
      },
    ];
  }
  if (kind === "none" && !isCursorRow) {
    return [
      {
        start: BOARD_NAME_COLS[0],
        end: BOARD_NAME_COLS[1],
        cls: "boardNameDim",
      },
    ];
  }
  return null;
}

// 「+N」最多三個字（+99）＋左右各留一格。
export const NEW_PUSH_TAIL_CELLS = 5;

function tailIsBlank(chars, n) {
  if (!chars || chars.length < n) return false;
  for (let i = chars.length - n; i < chars.length; ++i) {
    const ch = chars[i];
    if (ch && ((ch.ch !== " " && ch.ch !== "") || ch.isLeadByte)) return false;
  }
  return true;
}

function findBbsLine(content) {
  const nodes = Array.isArray(content) ? content : [content];
  for (const n of nodes) {
    if (!n || typeof n.querySelector !== "function") continue;
    if (n.getAttribute && n.getAttribute("data-type") === "bbsline") return n;
    const hit = n.querySelector('[data-type="bbsline"]');
    if (hit) return hit;
  }
  return null;
}

export default buildRow;
