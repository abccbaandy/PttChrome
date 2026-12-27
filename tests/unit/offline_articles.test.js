// 離線文章清單頁的控制器（src/js/offline_articles.js，docs/saved-articles.md「連不上時的入口」）。
import { OfflineArticles, filterOfflineArticles } from "../../src/js/offline_articles";
import { SavedArticles, savedReaderKeyFrom, READ_QUERY_KEY } from "../../src/js/saved_articles";

const SAVED = [
  { key: "stock/1g8znzQ3", board: "Stock", aid: "1g8znzQ3", title: "[新聞] 黃仁勳來台", author: "abc", savedAt: 2 },
  { key: "test/1aaaaaaa", board: "Test", aid: "1aaaaaaa", title: "[測試] 第一篇", author: "bob", savedAt: 1 },
];
const READ = [
  { key: "stock/1g8znzQ3", board: "Stock", aid: "1g8znzQ3", title: "[新聞] 黃仁勳來台", at: 9 },
  { key: "food/1bbbbbbb", board: "Food", aid: "1bbbbbbb", title: "[食記] 台南", at: 8 },
  { key: "cat/1ccccccc", board: "Cat", aid: "1ccccccc", title: "[討論] 貓", at: 7 },
];

function make({ saved = true, read = true, hits = [] } = {}) {
  const core = {};
  core.savedArticles = new SavedArticles(core, { list: () => Promise.resolve(SAVED) });
  core.savedArticles.enabled = () => saved;
  core.readArticles = {
    enabled: () => read,
    list: (n = 99) => Promise.resolve(READ.slice(0, n)),
    count: () => Promise.resolve(READ.length),
    search: vi.fn(() => Promise.resolve(hits)),
  };
  core.offlineArticles = new OfflineArticles(core);
  return core;
}
const boards = (list) => list.map((e) => e.board);
const opened = async (core) => {
  core.offlineArticles.open();
  await vi.waitFor(() => expect(core.offlineArticles.state.items).not.toBeNull());
  return core.offlineArticles;
};

test("過濾：每個詞都要在標題、看板或作者裡，不分大小寫", () => {
  const keys = (q) => boards(filterOfflineArticles(SAVED, q));
  expect(keys("")).toEqual(["Stock", "Test"]);
  expect(keys("stock 黃仁勳")).toEqual(["Stock"]);
  expect(keys("BOB")).toEqual(["Test"]);
  expect(keys("stock bob")).toEqual([]);
});

test("打開 ⇒ 先是還沒讀到，再來兩組；存過的那篇不在看過的再列一次；關掉以後才讀到的不會又打開", async () => {
  const off = make().offlineArticles;
  const seen = [];
  off.onChange((s) => seen.push([s.open, s.items && [boards(s.items.saved), boards(s.items.read)]]));
  expect(off.open()).toBe(true);
  await vi.waitFor(() => expect(off.state.items).not.toBeNull());
  off.close();
  expect(seen).toEqual([
    [false, null],
    [true, null],
    [true, [["Stock", "Test"], ["Food", "Cat"]]],
    [false, null],
  ]);
  off.open();
  off.close();
  await new Promise((r) => setTimeout(r));
  expect(off.state).toEqual({ open: false, items: null });
});

test("兩組各看自己的開關；都關 ⇒ 沒有篇數、打不開", async () => {
  expect(await make().offlineArticles.summary()).toEqual({ count: 5, last: READ[0] });
  const onlyRead = make({ saved: false }).offlineArticles;
  expect((await onlyRead.summary()).count).toBe(3);
  onlyRead.open();
  await vi.waitFor(() => expect(boards(onlyRead.state.items.read)).toEqual(["Stock", "Food", "Cat"]));
  expect(onlyRead.state.items.saved).toEqual([]);
  expect(await make({ read: false }).offlineArticles.summary()).toEqual({ count: 2, last: null });
  const off = make({ saved: false, read: false }).offlineArticles;
  expect(await off.summary()).toEqual({ count: 0, last: null });
  expect(off.open()).toBe(false);
});

test("打字：標題符合的在前，內文符合的帶那一行；已經列在存過的、已經列出的不重複", async () => {
  const hit = (e) => ({ ...e, snippet: "有台南兩個字", ranges: [[1, 3]] });
  const core = make({ hits: [hit(READ[0]), hit(READ[1]), hit(READ[2])] });
  const off = await opened(core);
  const got = await off.search("台南");
  expect(core.readArticles.search).toHaveBeenCalledWith("台南", 50);
  expect(got.saved).toEqual([]);
  expect(boards(got.read)).toEqual(["Food", "Cat"]);
  expect(got.read[0].snippet).toBeUndefined();
  expect(got.read[1].snippet).toBe("有台南兩個字");
});

test("點一篇：存過的、看過的開各自的唯讀頁", async () => {
  const core = make();
  const off = await opened(core);
  const win = { location: { href: "https://example.com/app/?x=1#Stock" } };
  const openRead = core.savedArticles.openRead.bind(core.savedArticles);
  core.savedArticles.openRead = (item) => openRead(item, win);
  off.read("read", READ[1]);
  const { reader } = core.savedArticles;
  expect(reader).toMatchObject({ key: "food/1bbbbbbb", board: "Food", aid: "1bbbbbbb", title: "[食記] 台南" });
  const search = new URL(reader.url).search;
  expect(savedReaderKeyFrom(search, READ_QUERY_KEY)).toBe("food/1bbbbbbb");
  expect(savedReaderKeyFrom(search)).toBeNull();
  core.savedArticles.open = vi.fn();
  off.read("saved", SAVED[0]);
  expect(core.savedArticles.open).toHaveBeenCalledWith("stock/1g8znzQ3");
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
