// 電腦版工具列逐畫面有哪些項目、什麼順序（components/DesktopToolbar/toolbar_items.js、
// docs/desktop-toolbar.md 的表）。每一項的條件由 ContextMenu 用右鍵選單同一份判定算好傳進來。
import {
  desktopToolbarGroups,
  toolbarItemTip,
} from "../../src/components/DesktopToolbar/toolbar_items";
import { ACTION_ICONS } from "../../src/components/action_icons";
import { zh_TW } from "../../src/js/zh_TW_messages";

const keys = (tools) => desktopToolbarGroups(tools).map((g) => g.map((it) => it.key));
const text = (k) => zh_TW[k].message;
const find = (tools, key) => desktopToolbarGroups(tools).flat().find((it) => it.key === key);

const COMMON = { commandPalette: true, commandPaletteKey: "F4" };
const ARTICLE = {
  ...COMMON,
  readLater: { board: "Test", aid: "1abcDEFG", saved: false, current: true },
  share: { chips: true, shortcut: "F2" },
  saveLocal: true,
  longPush: true,
};

test("文章列表：全部已讀、稍後閱讀｜指令面板、設定", () => {
  expect(keys({ ...COMMON, markAllRead: true, readLater: { listNum: 5, title: "[閒聊] 晚餐" } })).toEqual([
    ["markAllRead", "readLater"],
    ["commandPalette", "settings"],
  ]);
});

test("文章：稍後閱讀、分享、存到本機、長推文；原生 pmore 沒有存到本機", () => {
  expect(keys(ARTICLE)[0]).toEqual(["readLater", "share", "saveLocal", "longPush"]);
  expect(keys({ ...ARTICLE, saveLocal: false })[0]).toEqual(["readLater", "share", "longPush"]);
});

test("沒有專屬項目的畫面只剩共用組；上傳圖片開著時排共用組第一個；指令面板關掉就不列", () => {
  expect(keys(COMMON)).toEqual([["commandPalette", "settings"]]);
  expect(keys({ ...COMMON, uploadImage: true })).toEqual([["uploadImage", "commandPalette", "settings"]]);
  expect(keys({})).toEqual([["settings"]]);
});

test("本篇已收過 ⇒ 換成移出稍後（圖示、短字、說明都換）", () => {
  const add = find(ARTICLE, "readLater");
  const saved = find({ ...ARTICLE, readLater: { ...ARTICLE.readLater, saved: true } }, "readLater");
  expect([add.action, text(add.shortKey)]).toEqual(["readLater", "稍後閱讀"]);
  expect([saved.action, text(saved.shortKey)]).toEqual(["removeReadLater", "移出稍後"]);
  expect(toolbarItemTip(saved, text)).toBe(text("cmenu_removeReadLater"));
});

test("列表的稍後閱讀說清楚是游標那一篇的標題；快捷鍵寫在說明裡", () => {
  const it = find({ readLater: { listNum: 5, title: "□ [閒聊] 晚餐" } }, "readLater");
  expect(toolbarItemTip(it, text)).toBe("稍後閱讀游標所在的這一篇：[閒聊] 晚餐");
  expect(toolbarItemTip(find(COMMON, "commandPalette"), text)).toBe("指令面板（F4）");
});

test("分享：開關開著＝三種格式的小選單，關著＝直接複製分享連結", () => {
  const share = find(ARTICLE, "share");
  expect(share.chips.map((c) => [c.key, c.shortcut])).toEqual([
    ["copyArticlePttUrl", undefined],
    ["copyArticleCode", undefined],
    ["copyArticleLink", "F2"],
  ]);
  const single = find({ ...ARTICLE, share: { chips: false, shortcut: "F2" } }, "share");
  expect(single.chips).toBeUndefined();
  expect(single.shortcut).toBe("F2");
});

test("每一項都有圖示與兩種字", () => {
  const all = desktopToolbarGroups({ ...ARTICLE, markAllRead: true, uploadImage: true }).flat();
  expect(all.length).toBe(8);
  for (const it of all) {
    expect(ACTION_ICONS[it.action], it.key).toBeTruthy();
    expect(text(it.shortKey), it.key).toBeTruthy();
    expect(text(it.labelKey), it.key).toBeTruthy();
  }
});
