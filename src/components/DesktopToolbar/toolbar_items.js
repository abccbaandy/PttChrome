import { MORE_GRID_LABEL_KEYS } from "../MobileToolbar/more_sheet_layout";

// 電腦版工具列有哪些項目、什麼順序（純函式，docs/desktop-toolbar.md）。tools＝這一刻各項目
// 做不做得了，由 ContextMenu 的 queryDesktopTools 用右鍵選單同一份判定算好，這裡只排。
//
// 回傳 [這個畫面的項目[], 共用組[]]，空的組不列。每一項：
//   key       按下時交給 desktopToolbar.run(key, sub)
//   action    圖示（action_icons.js 的 key）
//   shortKey  短字的 i18n key；labelKey 完整說明的 i18n key
//   detail    說明後面補的字（列表的稍後閱讀＝游標那一篇的標題）；shortcut 快捷鍵。沒有＝不給
//   chips     點下去開小選單：[{ key（＝sub）, labelKey, shortcut }]。沒有＝直接做

// 三種格式與順序同右鍵選單「複製本篇連結」那一列（context_menu_entries.js）。
const SHARE_CHIPS = [
  { key: "copyArticlePttUrl", labelKey: "cmenu_chipPttUrl" },
  { key: "copyArticleCode", labelKey: "cmenu_chipAid" },
  { key: "copyArticleLink", labelKey: "cmenu_chipShareLink" },
];

const short = (key) => MORE_GRID_LABEL_KEYS["__" + key];

export function desktopToolbarGroups(tools) {
  const t = tools || {};
  const screen = [];
  const common = [];
  if (t.markAllRead)
    screen.push({
      key: "markAllRead",
      action: "markAllRead",
      shortKey: short("markAllRead"),
      labelKey: "cmenu_markAllRead",
    });
  if (t.readLater) {
    const saved = !!t.readLater.saved;
    // current＝本篇；不是的話目標就是列表游標那一篇，說清楚是哪篇（不是滑鼠指的那列）。
    const row = !t.readLater.current;
    // 列表好讀給的標題帶著列首的「□」（主文記號），說明裡不用。
    const title = String(t.readLater.title || "").replace(/^□\s*/, "");
    screen.push({
      key: "readLater",
      action: saved ? "removeReadLater" : "readLater",
      shortKey: saved ? "mobileMoreShort_removeReadLater" : short("readLater"),
      labelKey: row
        ? "desktopToolbar_readLaterCursor"
        : saved
          ? "cmenu_removeReadLater"
          : "cmenu_readLater",
      ...(row && title ? { detail: title } : {}),
    });
  }
  if (t.share)
    screen.push({
      key: "share",
      action: "share",
      shortKey: short("share"),
      labelKey: t.share.chips
        ? "cmenu_copyArticleLinkRow"
        : "cmenu_copyArticleLink",
      // 快捷鍵複製的是「分享連結」那一種。
      ...(t.share.chips
        ? {
            chips: SHARE_CHIPS.map((c) =>
              c.key === "copyArticleLink" && t.share.shortcut
                ? { ...c, shortcut: t.share.shortcut }
                : c,
            ),
          }
        : t.share.shortcut
          ? { shortcut: t.share.shortcut }
          : {}),
    });
  if (t.saveLocal)
    screen.push({
      key: "saveLocal",
      action: "saveLocal",
      shortKey: "desktopToolbar_saveLocal",
      labelKey: "saved_action",
    });
  if (t.longPush)
    screen.push({
      key: "longPush",
      action: "longPush",
      shortKey: short("longPush"),
      labelKey: "cmenu_longPush",
    });
  if (t.uploadImage)
    common.push({
      key: "uploadImage",
      action: "uploadImage",
      shortKey: short("uploadImage"),
      labelKey: "cmenu_uploadImage",
    });
  if (t.commandPalette)
    common.push({
      key: "commandPalette",
      action: "commandPalette",
      shortKey: short("commandPalette"),
      labelKey: "cmenu_commandPalette",
      ...(t.commandPaletteKey ? { shortcut: t.commandPaletteKey } : {}),
    });
  common.push({
    key: "settings",
    action: "settings",
    shortKey: "mobileToolbar_settings",
    labelKey: "cmenu_settings",
  });
  return [screen, common].filter((g) => g.length);
}

// hover 的完整說明：「指令面板（F4）」「稍後閱讀游標所在的這一篇：標題」。
export function toolbarItemTip(item, i18n) {
  return (
    i18n(item.labelKey) +
    (item.detail ? "：" + item.detail : "") +
    (item.shortcut ? "（" + item.shortcut + "）" : "")
  );
}
