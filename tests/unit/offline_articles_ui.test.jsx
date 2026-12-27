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

async function mount(list = LIST) {
  const saved = {
    enabled: () => true,
    refresh: () => Promise.resolve(list),
    reader: null,
    open: vi.fn((key) => (saved.reader = { key })),
    closeReader: vi.fn(() => (saved.reader = null)),
  };
  const app = { savedArticles: saved, setModalOpen: vi.fn(), registerSheetDismiss: vi.fn(() => () => {}) };
  app.offlineArticles = new OfflineArticles(app);
  render(<View pttchrome={app} />);
  await act(async () => void app.offlineArticles.open());
  return app;
}
const page = () => document.querySelector(".offlineArticles");
const rows = () => [...document.querySelectorAll("[data-offline-article]")].map((n) => n.textContent);
const type = (value) => fireEvent.change(document.querySelector('[name="offline_search"]'), { target: { value } });

test("列出標題、看板、作者、哪天存的；沒標題的寫文章代碼；打字過濾", async () => {
  await mount();
  const d = new Date();
  const day = `${d.getMonth() + 1}/${d.getDate()}`;
  expect(rows()).toEqual([`[新聞] 長標題Stock　abc　${day}`, `#1aaaaaaaTest　${day}`]);
  type("test");
  expect(rows()).toHaveLength(1);
  type("沒有這篇");
  expect(document.querySelector(".offlineArticlesEmpty").textContent).toBe(i18n("offline_noMatch"));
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
