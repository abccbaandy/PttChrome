// 讀過的文章：什麼時候記、記什麼（src/js/read_articles.js、docs/read-article-search.md）。
//   - 好讀文章、讀得到文末網址列才記；離開文章馬上寫，停在文章裡就等閒下來才寫；
//   - 內容變多才再寫；只把新的列轉成文字；關掉開關不記也不搜。
// 儲存層用假的（真 IndexedDB 見 read_articles_store.test.js）。
const pref = vi.hoisted(() => ({ enableReadArticleSearch: true }));
vi.mock("../../src/js/pref_storage", async (importOriginal) => {
  const real = await importOriginal();
  return { ...real, readEffectivePrefs: () => ({ ...real.readEffectivePrefs(), ...pref }) };
});
import { ReadArticles, READ_SEARCH_LIMIT, READ_TEXT_MAX, WRITE_IDLE_MS } from "../../src/js/read_articles";
import { buildPaletteItems } from "../../src/js/command_palette";
import { DEFAULT_PREFS, NATIVE_SAFE_MODE_KEYS } from "../../src/js/pref_storage";
import { PAGE_STATE } from "../../src/js/screen_model";

const row = (text) => ({ text });
let core, store, ra, storage;

function setup() {
  const listeners = [];
  core = {
    buf: {
      pageState: PAGE_STATE.READING,
      cols: 80,
      pageLines: [],
      getRowText: vi.fn((i, _a, _b, rows) => rows[i].text + "   "),
      addEventListener: (_t, fn) => listeners.push(fn),
    },
    view: { useEasyReadingMode: true, _articleTitle: "[問題] 標題", _articleInstanceId: 1 },
    hit: null,
    aidNavigation: { findLocalPostAid: () => core.hit },
  };
  store = { put: vi.fn(async () => true), search: vi.fn(async () => []), clear: vi.fn(async () => true), count: vi.fn(async () => 3) };
  storage = new Map();
  ra = new ReadArticles(core, store, () => 777, {
    getItem: (k) => storage.get(k) ?? null,
    setItem: (k, v) => storage.set(k, v),
  });
  core.settle = () => listeners.forEach((fn) => fn());
}
const HIT = { board: "Home-Sale", aid: "1abcDEFG" };
const readTo = (rows, hit = core.hit) => {
  core.buf.pageLines = rows;
  core.hit = hit;
  core.settle();
};
const leave = () => {
  core.buf.pageState = PAGE_STATE.LIST;
  core.buf.pageLines = [];
  core.settle();
};

beforeEach(() => {
  vi.useFakeTimers();
  pref.enableReadArticleSearch = true;
  setup();
});
afterEach(() => vi.useRealTimers());

test("預設開、不受安全模式管（不送鍵）", () => {
  expect(DEFAULT_PREFS.enableReadArticleSearch).toBe(true);
  expect(NATIVE_SAFE_MODE_KEYS).not.toContain("enableReadArticleSearch");
});

test("讀到網址列之後，閒下來才寫一次；內容沒變不再寫", () => {
  const a = row("第一行"), b = row("第二行"), url = row("※ 文章網址");
  readTo([a, b], null);
  vi.advanceTimersByTime(WRITE_IDLE_MS * 2);
  expect(store.put).not.toHaveBeenCalled();

  readTo([a, b, url], HIT);
  vi.advanceTimersByTime(WRITE_IDLE_MS - 1);
  expect(store.put).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(store.put).toHaveBeenCalledExactlyOnceWith({
    key: "home-sale/1abcDEFG",
    board: "Home-Sale",
    aid: "1abcDEFG",
    title: "[問題] 標題",
    at: 777,
    text: "第一行\n第二行\n※ 文章網址",
    lines: 3,
    owner: "",
  }, "");
  core.settle();
  core.settle();
  vi.advanceTimersByTime(WRITE_IDLE_MS * 2);
  leave();
  expect(store.put).toHaveBeenCalledTimes(1);
});

test("一直有新內容 ⇒ 等停下來才寫；離開文章就馬上寫，不丟最後一頁", () => {
  const rows = [row("內文"), row("※ 文章網址")];
  readTo(rows, HIT);
  for (let i = 0; i < 5; ++i) {
    vi.advanceTimersByTime(WRITE_IDLE_MS - 1);
    readTo(core.buf.pageLines.concat(row("推文" + i)));
  }
  expect(store.put).not.toHaveBeenCalled();
  leave();
  expect(store.put).toHaveBeenCalledTimes(1);
  expect(store.put.mock.calls[0][0].text).toMatch(/推文4$/);
});

test("只把新的列轉成文字；中段換掉的列會更新", () => {
  const rows = Array.from({ length: 50 }, (_, i) => row("列" + i));
  readTo(rows, HIT);
  core.buf.getRowText.mockClear();
  const next = rows.concat(row("新的一列"));
  next[10] = row("改過");
  readTo(next);
  expect(core.buf.getRowText.mock.calls.map((c) => c[0])).toEqual([10, 50]);
  leave();
  expect(store.put.mock.calls[0][0].text.split("\n")[10]).toBe("改過");
});

test("直接換到下一篇 ⇒ 前一篇寫掉，兩篇不混在一起", () => {
  readTo([row("甲"), row("網址")], HIT);
  core.view._articleInstanceId = 2;
  core.view._articleTitle = "乙的標題";
  readTo([row("乙")], null);
  expect(store.put).toHaveBeenCalledTimes(1);
  readTo([row("乙"), row("網址")], { board: "Test", aid: "1zzzYYYY" });
  leave();
  expect(store.put.mock.calls.map(([r]) => [r.key, r.title, r.text])).toEqual([
    ["home-sale/1abcDEFG", "[問題] 標題", "甲\n網址"],
    ["test/1zzzYYYY", "乙的標題", "乙\n網址"],
  ]);
});

test.each([
  ["開關關掉", () => (pref.enableReadArticleSearch = false)],
  ["沒開好讀", () => (core.view.useEasyReadingMode = false)],
  ["在列表", () => (core.buf.pageState = PAGE_STATE.LIST)],
])("%s ⇒ 不記", (_n, off) => {
  off();
  readTo([row("內文")], HIT);
  vi.advanceTimersByTime(WRITE_IDLE_MS * 2);
  leave();
  expect(store.put).not.toHaveBeenCalled();
});

test("超長文只記前面", () => {
  readTo(Array.from({ length: 10 }, () => row("字".repeat(READ_TEXT_MAX / 5))), HIT);
  leave();
  expect(store.put.mock.calls[0][0].text).toHaveLength(READ_TEXT_MAX);
});

test("清空：正在讀的這篇不會馬上又寫回去", async () => {
  readTo([row("內文")], HIT);
  await ra.clear();
  expect(store.clear).toHaveBeenCalled();
  vi.advanceTimersByTime(WRITE_IDLE_MS * 2);
  leave();
  expect(store.put).not.toHaveBeenCalled();
});

describe("搜尋", () => {
  test("交給儲存層；又打了字 ⇒ 前一次知道自己過期了", async () => {
    ra.search("冷氣 滴水");
    expect(store.search).toHaveBeenCalledWith(["冷氣", "滴水"], READ_SEARCH_LIMIT, expect.any(Function), expect.any(Function));
    const stale = store.search.mock.calls[0][2];
    expect(stale()).toBe(false);
    ra.search("冷氣");
    expect(stale()).toBe(true);
    ra.search("");
    expect(store.search.mock.calls[1][2]()).toBe(true);
  });

  test("太短、開關關掉 ⇒ 空清單，不碰儲存", async () => {
    expect(await ra.search("a")).toEqual([]);
    pref.enableReadArticleSearch = false;
    expect(await ra.search("冷氣")).toEqual([]);
    expect(store.search).not.toHaveBeenCalled();
  });

  test("面板：排在最後面；標題就符合、已經列出的那篇不重複列；貼網址時不列", () => {
    const hit = (board, aid) => ({ key: board.toLowerCase() + "/" + aid, board, aid, title: "t" + aid, at: 1, snippet: "s", ranges: [] });
    const readHits = [hit("Test", "1aaaaaaa"), hit("Test", "1bbbbbbb")];
    const ctx = {
      searchKinds: ["title"],
      recentArticles: { recent: [{ board: "Test", aid: "1aaaaaaa", title: "冷氣", at: 1 }], later: [] },
      readHits,
    };
    const items = buildPaletteItems("冷氣", ctx);
    expect(items.map((i) => i.id)).toEqual(["recent:test/1aaaaaaa", "search:title", "read:test/1bbbbbbb"]);
    expect(items[2]).toMatchObject({ kind: "article", source: "read", target: { board: "Test", aid: "1bbbbbbb" }, snippet: "s" });
    expect(buildPaletteItems("", ctx).some((i) => i.source === "read")).toBe(false);
    expect(buildPaletteItems("Test #1cccDDDD", ctx).map((i) => i.id)).toEqual(["article"]);
  });
});

test("記著是哪個帳號讀的；換帳號後搜尋只給現在這個帳號的", async () => {
  core.view._selfId = "Amy";
  readTo([row("一")], HIT);
  core.view._selfId = "bob"; // 讀完才換帳號：這篇還是 amy 讀的
  leave();
  expect(store.put).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ owner: "amy" }), "amy");
  await ra.search("冷氣");
  const when = store.search.mock.calls[0][3];
  expect(when({ at: 9, owners: { amy: 3, bob: 4 } })).toBe(4);
  expect(when({ at: 9, owners: { amy: 3 } })).toBeNull();
  expect(when({ at: 9 })).toBeNull(); // 以前存的算第一個登入的 amy
});

test("還沒登入 ⇒ 用最近讀過認得的上一個帳號", async () => {
  core.recentArticles = { account: () => "bob" };
  await ra.search("冷氣");
  const when = store.search.mock.calls[0][3];
  expect(when({ at: 9, owners: { amy: 3 } })).toBeNull();
  expect(when({ at: 9, owners: { bob: 4 } })).toBe(4);
});
