// 手機主功能表的大按鈕（docs/mobile.md「Phase 5」）。只在 enhance.menuCards（手機＋
// 主功能表，term_view.menuCards）時由 render/screen.js#_renderRow 取代 buildRow；
// 桌機零改動（golden 快照不經過這裡）。
//
// 只換**選單項列**（menu_items.parseMenuItemRow，依據 mbbsd/menu.c#menu_renderer）：
// 上半的 ANSI 圖／心情點播、標題列、狀態列照舊是縮小的 80 欄格線（使用者定案：
// 保留縮小在上方）。按鈕高 MENU_CARD_PX（CSS `.menuCard` 同值，unit 守），字級固定
// MOBILE_ROW_FONT_PX —— 不跟著 .main 的 font-size（＝塞滿寬的 chh，約 10px）走。
//
// 版面（P68）：左邊大字中文名稱、右邊小字灰色英文名稱，拿掉【】；英文名稱前的快捷鍵
// 照原生畫成青色粗體「(A)nnounce」（原生畫面看得到的資訊不藏）。
// 拆不出中文的項目照原樣畫「(X)desc」。送的鍵不變（點擊取列，見下）。
//
// 文字刻意**不走 LinkSegmentBuilder**：它的全形字盒（`.wpadding`）寬度被
// term_view.fixedResize 直接改成 chh px，放進 16px 的按鈕會疊字。選單項只有
// `(X)desc` 一種內容，沒有連結可言。
//
// 保留的外部契約（同 row.js 檔頭）：外層 span[type=bbsrow][srow]、內層
// [data-type=bbsline][data-row]（游標底色 screen.js#_toggleRowClass 靠它，class 下在
// 按鈕本體 ⇒ 整顆按鈕上色）。另加 data-menu-row：點擊由 DOM 目標取列
// （mobile_layout.menuCardTargetRow），不經 clientToPos（按鈕高 ≠ chh）。
import cx from "classnames";
import { el } from "./dom";
import { rowToText } from "../js/comment_parse";
import { menuLabelParts, parseMenuItemRow } from "../js/menu_items";
import { buildCollapsedRow } from "./collapsed_row";
import { i18n } from "../js/i18n";

export const MENU_CARD_PX = 44;

// 選單項 → { key, desc, label }；不是選單項回 null。desc ＝ `(X)` 之後的整段（保留中間的
// 對齊空白：拆不出中文時按鈕照原樣畫，white-space: pre，各項 (X) 起點一致）。
// label ＝ menu_items.menuLabelParts（{ name: 中文名稱, en: 英文名稱 }，拆不出回 null）。
// row（列號）有給時，動態看板區的列一律不是（見 menu_items.MENU_BANNER_LAST_ROW）。
export function menuCardParts(chars, row) {
  const text = rowToText(chars).replace(/\s+$/, "");
  const item = parseMenuItemRow(text, row);
  if (!item) return null;
  const open = text.indexOf("(" + item.key + ")");
  const desc = text.slice(open + 3);
  return { key: item.key, desc, label: menuLabelParts(item.key, desc) };
}

// 這一列是不是整列空白（menuCards 模式下收起來，讓出高度給按鈕）。
export function isBlankRow(chars) {
  return !rowToText(chars).trim();
}

// 英文名稱照原生畫面補回快捷鍵：`Favorite` → `(F)avorite`，`(F)` 青色粗體（.menuCardKey）。
// menuLabelParts 的 en 是從 key 起算的（key + desc 開頭的 ASCII 字詞），一定以 key 開頭；
// 防禦起見不是的話整段當其餘字、key 單獨放前面（`(2)FA` 這類數字快捷鍵也走同一條）。
function enWithKey(key, en) {
  const rest = en.indexOf(key) === 0 ? en.slice(key.length) : en;
  return [el("span", { class: "menuCardKey" }, "(" + key + ")"), rest];
}

export function buildMenuCard({ chars, row, highlightClass }) {
  const parts = menuCardParts(chars, row);
  if (!parts) return null;
  return {
    node: el(
      "span",
      {
        type: "bbsrow",
        srow: row,
        class: "menuCard",
        "data-menu-row": row,
      },
      el(
        "span",
        {
          class: cx("menuCardBody", highlightClass),
          "data-type": "bbsline",
          "data-row": row,
        },
        parts.label
          ? [
              el("span", { class: "menuCardName" }, parts.label.name),
              el(
                "span",
                { class: "menuCardEn" },
                enWithKey(parts.key, parts.label.en),
              ),
            ]
          : [
              el("span", { class: "menuCardKey" }, "(" + parts.key + ")"),
              el("span", { class: "menuCardDesc" }, parts.desc),
            ],
      ),
    ),
  };
}

// menuCards 模式的空白列：保留 bbsrow／data-row 契約，但不佔高度（共用 collapsed_row.js）。
export function buildMenuBlankRow(row) {
  return buildCollapsedRow(row, "menuBlankRow");
}

// 動態看板收起／展開的那一條（P87，js/menu_banner.js）。
//   kind 'summary'：收起時，動態看板區有字的列各畫一條（CSS 只留第一條），text ＝這一列的字。
//   kind 'head'：展開時，標題列（row 0）改畫「收起」。
// 是 <button>（pttchrome.jsx#isOwnControlTarget 認得 ⇒ 不會被當成點選單列送鍵）；按下去呼叫
// onToggle（App 指派的穩定 callback：切換本機狀態＋重畫），本身不送鍵。
// 契約：外層 span[type=bbsrow][srow]、裡面一個空的 [data-type=bbsline][data-row]。
export function buildMenuBannerBar({ row, kind, text, artOnly, onToggle }) {
  const expanded = kind === "head";
  const button = el(
    "button",
    {
      type: "button",
      class: "menuBannerToggle",
      "data-own-control": "",
      "aria-expanded": expanded ? "true" : "false",
    },
    [
      el("span", { class: "menuBannerLabel" }, i18n("menuBanner_label")),
      expanded ? null : el("span", { class: "menuBannerText" }, text || ""),
      el(
        "span",
        { class: "menuBannerAction" },
        i18n(expanded ? "menuBanner_collapse" : "menuBanner_expand"),
      ),
    ],
  );
  button.addEventListener("click", (e) => {
    e.preventDefault();
    if (typeof onToggle === "function") onToggle();
  });
  return el(
    "span",
    {
      type: "bbsrow",
      srow: row,
      class: cx(
        "menuBannerBar",
        expanded ? "menuBannerHead" : "menuBannerSummary",
        !expanded && artOnly && "menuBannerArtOnly",
      ),
    },
    [el("span", { "data-type": "bbsline", "data-row": row }), button],
  );
}
