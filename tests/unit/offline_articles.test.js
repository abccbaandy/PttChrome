// 離線文章清單頁的控制器（src/js/offline_articles.js，docs/saved-articles.md「連不上時的入口」）。
import { OfflineArticles, filterOfflineArticles } from "../../src/js/offline_articles";
import { SavedArticles } from "../../src/js/saved_articles";

const LIST = [
  { key: "stock/1g8znzQ3", board: "Stock", aid: "1g8znzQ3", title: "[新聞] 黃仁勳來台", author: "abc", savedAt: 2 },
  { key: "test/1aaaaaaa", board: "Test", aid: "1aaaaaaa", title: "[測試] 第一篇", author: "bob", savedAt: 1 },
];

function make({ enabled = true, list = LIST } = {}) {
  const core = {};
  core.savedArticles = new SavedArticles(core, { list: () => Promise.resolve(list) });
  core.savedArticles.enabled = () => enabled;
  core.offlineArticles = new OfflineArticles(core);
  return core;
}

test("過濾：每個詞都要在標題、看板或作者裡，不分大小寫", () => {
  const keys = (q) => filterOfflineArticles(LIST, q).map((e) => e.board);
  expect(keys("")).toEqual(["Stock", "Test"]);
  expect(keys("stock 黃仁勳")).toEqual(["Stock"]);
  expect(keys("BOB")).toEqual(["Test"]);
  expect(keys("stock bob")).toEqual([]);
});

test("打開 ⇒ 先是還沒讀到，再來是整份清單；關掉以後才讀到的不會又打開", async () => {
  const off = make().offlineArticles;
  const seen = [];
  off.onChange((s) => seen.push([s.open, s.items && s.items.length]));
  expect(off.open()).toBe(true);
  await vi.waitFor(() => expect(off.state.items).toEqual(LIST));
  off.close();
  expect(seen).toEqual([[false, null], [true, null], [true, 2], [false, null]]);
  off.open();
  off.close();
  await Promise.resolve();
  await Promise.resolve();
  expect(off.state).toEqual({ open: false, items: null });
});

test("開關關著 ⇒ 沒有篇數、打不開", async () => {
  const off = make({ enabled: false }).offlineArticles;
  expect(await off.count()).toBe(0);
  expect(off.open()).toBe(false);
  expect(off.state.open).toBe(false);
  expect(await make().offlineArticles.count()).toBe(2);
});

test("唯讀頁按「前往線上版本」開成功 ⇒ 清單也收掉；開不了 ⇒ 兩層都留著", () => {
  const core = make();
  core.offlineArticles.open();
  core.savedArticles._setReader({ board: "Stock", aid: "1g8znzQ3" });
  core.deepLinkController = { request: () => false };
  expect(core.savedArticles.openOnline()).toBe(false);
  expect(core.offlineArticles.state.open).toBe(true);
  core.deepLinkController.request = () => true;
  expect(core.savedArticles.openOnline()).toBe(true);
  expect(core.savedArticles.reader).toBeNull();
  expect(core.offlineArticles.state.open).toBe(false);
});
