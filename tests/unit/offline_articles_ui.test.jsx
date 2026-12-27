// @unit-env browser
// real-input: tests/e2e/offline/mobile_saved_articles.offline.spec.js
// 離線文章清單頁的畫面（components/OfflineArticles）。鎖：開著＝modal；Esc 一次關一層；找得到、找不到、一篇都沒有。
import { render, act, fireEvent } from "@testing-library/react";
import { OfflineArticles as View } from "../../src/components/OfflineArticles";
import { OfflineArticles } from "../../src/js/offline_articles";
import { setupI18n, i18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const LIST = [
  { key: "stock/1g8znzQ3", board: "Stock", aid: "1g8znzQ3", title: "[新聞] 長標題", author: "abc", savedAt: Date.now() },
  { key: "test/1aaaaaaa", board: "Test", aid: "1aaaaaaa", title: "", author: "", savedAt: Date.now() },
];

const READ = [
  { key: "food/1bbbbbbb", board: "Food", aid: "1bbbbbbb", title: "[食記] 台南", at: Date.now() },
];

async function mount(list = LIST, read = []) {
  const saved = {
    enabled: () => true,
    refresh: () => Promise.resolve(list),
    reader: null,
    open: vi.fn((key) => (saved.reader = { key })),
    openRead: vi.fn(),
    closeReader: vi.fn(() => (saved.reader = null)),
  };
  const readArticles = {
    enabled: () => true,
    list: () => Promise.resolve(read),
    search: (q) =>
      Promise.resolve(q === "內文" ? [{ ...read[0], snippet: "這是內文<b>的字", ranges: [[2, 4]] }] : []),
  };
  const app = { savedArticles: saved, readArticles, setModalOpen: vi.fn(), registerSheetDismiss: vi.fn(() => () => {}) };
  app.offlineArticles = new OfflineArticles(app);
  render(<View pttchrome={app} />);
  await act(async () => void app.offlineArticles.open());
  return app;
}
const page = () => document.querySelector(".offlineArticles");
const rows = () => [...document.querySelectorAll("[data-offline-article]")].map((n) => n.textContent);
const type = async (value) => {
  fireEvent.change(document.querySelector('[name="offline_search"]'), { target: { value } });
  await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
};
afterEach(() => vi.useRealTimers());

test("列出標題、看板、作者、哪天存的；沒標題的寫文章代碼；打字過濾", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await mount();
  const d = new Date();
  const day = `${d.getMonth() + 1}/${d.getDate()}`;
  expect(rows()).toEqual([`[新聞] 長標題Stock　abc　${day}`, `#1aaaaaaaTest　${day}`]);
  await type("test");
  expect(rows()).toHaveLength(1);
  await type("沒有這篇");
  expect(document.querySelector(".offlineArticlesEmpty").textContent).toBe(i18n("offline_noMatch"));
});

test("看過的另外一組；內文符合的寫出那一行、標亮，別人寫的字只當文字", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const app = await mount(LIST, READ);
  const groups = () => [...document.querySelectorAll("[data-offline-group]")].map((n) => n.querySelector("h3").textContent);
  expect(groups()).toEqual([i18n("offline_saved") + "2", i18n("offline_read") + "1"]);
  await type("內文");
  expect(groups()).toEqual([i18n("offline_read") + "1"]);
  const snip = document.querySelector(".offlineArticlesSnippet");
  expect(snip.textContent).toBe("這是內文<b>的字");
  expect(snip.querySelector("mark").textContent).toBe("內文");
  expect(snip.querySelector("b")).toBeNull();
  fireEvent.click(document.querySelector('[data-offline-article="food/1bbbbbbb"]'));
  expect(app.savedArticles.openRead.mock.calls[0][0].key).toBe("food/1bbbbbbb");
  await type("");
  expect(rows()).toHaveLength(3);
});

test("一篇都沒有 ⇒ 寫明", async () => {
  await mount([]);
  expect(document.querySelector(".offlineArticlesEmpty").textContent).toBe(i18n("offline_empty"));
});

test("開著＝modal、焦點在頁面不在搜尋框；Esc 先關唯讀頁、再關清單", async () => {
  const app = await mount();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("offlineArticles", true);
  expect(document.activeElement).toBe(page());
  fireEvent.click(document.querySelector("[data-offline-article]"));
  expect(app.savedArticles.open).toHaveBeenCalledWith("stock/1g8znzQ3");
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(app.savedArticles.closeReader).toHaveBeenCalledTimes(1);
  expect(page()).not.toBeNull();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(page()).toBeNull();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("offlineArticles", false);
});
