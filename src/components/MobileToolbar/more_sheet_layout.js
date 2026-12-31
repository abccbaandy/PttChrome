// 手機「更多」的版面（P40，docs/mobile.md「更多」）：常用的排成最上面的圖示格（圖示＋短字，
// 跟長按推文那排 P37 同一種樣子，一排 4 格），不捲就點得到；少用的（文章導覽、上傳紀錄、
// 兩個小幫手、設定、登出）留在下面清單。純資料：哪些算常用、排序、什麼時候才收（MobileToolbar 畫）。
// 圖示格一格約 70px 高放 4 項、清單一列 48px 放 1 項 ⇒ 從長按選單搬過來的（稍後閱讀、長推文、貼上、
// 指令面板）進圖示格，「更多」才不會長過一屏。
// 項目本身（出現條件、handler）仍在 MobileToolbar —— 這裡只重新分組。

// 圖示格的項目與順序（只收這一刻看得到的）。
export const MORE_GRID_KEYS = [
  "__unreadJump",
  "__followOnly",
  "__markAllRead",
  "__share",
  "__readLater",
  "__longPush",
  "__editPost",
  "__rate",
  "__mailThread",
  "__select",
  "__selectText",
  "__findText",
  "__articleInfo",
  "__selectAll",
  "__uploadImage",
  "__paste",
  "__compose",
  "__commandPalette",
  "__help",
];

// 少於這個數就不收（主功能表只剩「選取模式」一兩顆，圖示反而比文字難懂）。
export const MORE_GRID_MIN = 3;

// 短字（完整的字放 aria-label／title）。
export const MORE_GRID_LABEL_KEYS = {
  __unreadJump: "mobileMoreShort_unreadJump",
  __followOnly: "mobileMoreShort_followOnly",
  __markAllRead: "mobileMoreShort_markAllRead",
  __share: "mobileMoreShort_share",
  __select: "mobileMoreShort_select",
  __selectText: "mobileMoreShort_selectText",
  __findText: "mobileMoreShort_findText",
  __articleInfo: "mobileMoreShort_articleInfo",
  __selectAll: "mobileMoreShort_selectAll",
  __uploadImage: "mobileMoreShort_uploadImage",
  __paste: "mobileMoreShort_paste",
  __commandPalette: "mobileMoreShort_commandPalette",
  __longPush: "mobileMoreShort_longPush",
  __editPost: "cmenu_editPost",
  __rate: "mobileToolbar_rate",
  __mailThread: "mobileMoreShort_mailThread",
  __compose: "mobileMoreShort_compose",
  // 「稍後閱讀」已收過時換成 mobileMoreShort_removeReadLater（項目自帶 short，MobileToolbar）。
  __readLater: "mobileMoreShort_readLater",
  __help: "mobileMoreShort_help",
};

// 文章畫面（opts.grouped）把圖示格拆兩組：上面是看文章用的（順序見 ARTICLE_GRID_ORDER），
// 打字／輸入才用的另成「輸入工具」一組放下面 —— 只換位置、加小標題，一項都不收。列表的「更多」
// 已經有「這個看板／這個列表」分組，不拆（grouped=false ⇒ tools 恆空、順序照 MORE_GRID_KEYS）。
export const MORE_INPUT_TOOL_KEYS = [
  "__selectAll",
  "__uploadImage",
  "__paste",
  "__compose",
  "__commandPalette",
];

// grouped 時兩組共用的排序（含 MORE_GRID_KEYS 每一項，各組照這個順序取自己的）。
export const ARTICLE_GRID_ORDER = [
  "__unreadJump",
  "__followOnly",
  "__markAllRead",
  "__share",
  "__readLater",
  "__longPush",
  "__editPost",
  "__rate",
  "__mailThread",
  "__findText",
  "__articleInfo",
  "__selectText",
  "__select",
  "__help",
  ...MORE_INPUT_TOOL_KEYS,
];

const gridOrder = (opts) =>
  opts && opts.grouped ? ARTICLE_GRID_ORDER : MORE_GRID_KEYS;
// 這個 key 本來該去哪一區（不看下限）。
const homeOf = (k, opts) =>
  !MORE_GRID_KEYS.includes(k)
    ? "list"
    : opts && opts.grouped && MORE_INPUT_TOOL_KEYS.includes(k)
      ? "tools"
      : "grid";

// visibleKeys（這一刻要出現的項目，照清單順序）→ { grid, tools, list }。不收時 grid／tools 是空的、
// list 原封不動。下限算兩組加起來。
export function splitMoreGrid(visibleKeys, opts) {
  const icons = gridOrder(opts).filter((k) => visibleKeys.includes(k));
  if (icons.length < MORE_GRID_MIN)
    return { grid: [], tools: [], list: visibleKeys.slice() };
  return {
    grid: icons.filter((k) => homeOf(k, opts) === "grid"),
    tools: icons.filter((k) => homeOf(k, opts) === "tools"),
    list: visibleKeys.filter((k) => !icons.includes(k)),
  };
}

// sheet 開著時畫面 context 變了（例：開機還沒第一次 screenSettled 就開了「更多」）：已經畫出來的
// 項目留在原本那一區（圖示格／輸入工具／清單），不搬家 —— 搬家＝按鈕節點換掉，手指按下到放開之間
// 被換掉 Chromium 就不發 click（同 #152）。新出現的：圖示格（兩組任一）已經有東西才進它該去的那組，
// 否則進清單；消失的照樣拿掉。prev＝這次開著時上一次的分組（剛打開傳 null ⇒ 等於 splitMoreGrid）。
export function stableMoreSplit(visibleKeys, prev, opts) {
  if (!prev) return splitMoreGrid(visibleKeys, opts);
  const prevTools = prev.tools || [];
  const hadIcons = prev.grid.length + prevTools.length > 0;
  const isNew = (k) =>
    !prev.grid.includes(k) && !prevTools.includes(k) && !prev.list.includes(k);
  const inArea = (area, was) => (k) =>
    visibleKeys.includes(k) &&
    (was.includes(k) || (isNew(k) && hadIcons && homeOf(k, opts) === area));
  const order = gridOrder(opts);
  const grid = order.filter(inArea("grid", prev.grid));
  const tools = order.filter(inArea("tools", prevTools));
  return {
    grid,
    tools,
    list: visibleKeys.filter((k) => !grid.includes(k) && !tools.includes(k)),
  };
}
