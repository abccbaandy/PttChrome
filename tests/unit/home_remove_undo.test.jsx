// @unit-env browser
// real-input: tests/e2e/offline/recent_articles.offline.spec.js
// 首頁按 ✕ 之後可以「復原」（js/removed_rows.js、components/HomeDashboard）。鎖的症狀：
//   1. ✕ 一按那列就不見、救不回來 ⇒ 原地換成「已移除…　復原」，按了回到原來的位置；
//   2. 下面的列立刻往上跳，連點第二下刪到下一篇 ⇒ 列的位置不動、第二下不算；
//   3. 離線文章復原後內容要一模一樣；寫不回去不可以裝作成功；
//   4. 稍後閱讀復原後別台裝置也要恢復（mt 比墓碑新），加入時間照舊；
//   5. 我發過的文章（js/my_posts.js）：一筆都沒有時首頁跟沒有這個功能一樣；開不了要說。
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { HomeDashboard } from "../../src/components/HomeDashboard";
import { RecentArticles, READ_LATER_KEY } from "../../src/js/recent_articles";
import { SavedArticles } from "../../src/js/saved_articles";
import { MyPosts } from "../../src/js/my_posts";
import { REMOVED_ROW_MS, UNDO_GUARD_MS } from "../../src/js/removed_rows";
import { i18n, setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const home = {
  state: { visible: true, fetching: false, boards: null, savedAt: null, recents: [], newMail: false },
  onChange: (fn) => {
    fn(home.state);
    return () => {};
  },
  applyPendingViewport: () => {},
};
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const rowsOf = (src) =>
  [...document.querySelectorAll(`[data-home-articles="${src}"] .homeArticleRow`)].map((row) => ({
    text: row.textContent,
    top: Math.round(row.getBoundingClientRect().top),
    height: Math.round(row.getBoundingClientRect().height),
  }));
const undoButtons = () => [...document.querySelectorAll(".homeArticleUndo")];

describe("稍後閱讀", () => {
  const AIDS = ["1aaaaaaa", "1bbbbbbb", "1ccccccc"];
  // 新的在前：a（at 300）、b（200）、c（100）。
  const seed = () =>
    Object.fromEntries(
      AIDS.map((aid, i) => ["test:" + aid, { board: "Test", aid, title: "第 " + aid, at: 300 - i * 100, mt: 300 }]),
    );
  let store;
  let recent;
  const map = () => JSON.parse(store.get(READ_LATER_KEY));
  const live = () => recent.state.later.map((e) => e.aid);
  const remove = (aid) =>
    act(() => fireEvent.click(document.querySelector(`[data-home-article-remove="test/${aid}"]`)));

  beforeEach(() => {
    store = new Map([[READ_LATER_KEY, JSON.stringify(seed())]]);
    recent = new RecentArticles(
      { buf: { addEventListener() {} }, view: {} },
      { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    );
    render(<HomeDashboard pttchrome={{ homeDashboard: home, recentArticles: recent, view: {} }} />);
  });

  test("✕ ⇒ 馬上刪，那一列原地換成「復原」、其他列一像素都不動；時間到才收掉", () => {
    const before = rowsOf("later");
    remove(AIDS[1]);
    expect(live()).toEqual([AIDS[0], AIDS[2]]);
    const after = rowsOf("later");
    expect(after.map((r) => [r.top, r.height])).toEqual(before.map((r) => [r.top, r.height]));
    expect(after[1].text).toBe(i18n("removedRow").replace("{title}", "第 " + AIDS[1]) + i18n("undo"));
    wait(REMOVED_ROW_MS);
    expect(rowsOf("later").length).toBe(2);
    expect(live()).toEqual([AIDS[0], AIDS[2]]);
  });

  test("復原 ⇒ 回到原來的位置、加入時間照舊，mt 比墓碑新（別台才會一起恢復）", () => {
    const before = rowsOf("later");
    remove(AIDS[1]);
    const grave = map()["test:" + AIDS[1]];
    expect(grave.del).toBe(true);
    wait(1000);
    act(() => fireEvent.click(undoButtons()[0]));
    expect(rowsOf("later")).toEqual(before);
    const back = map()["test:" + AIDS[1]];
    expect(back).toMatchObject({ at: 200, title: "第 " + AIDS[1] });
    expect(back.del).toBeUndefined();
    expect(back.mt).toBeGreaterThan(grave.mt);
  });

  test("連點：第二下落在「復原」上不算，也不會刪到下一篇", () => {
    remove(AIDS[1]);
    act(() => fireEvent.click(undoButtons()[0]));
    expect(live()).toEqual([AIDS[0], AIDS[2]]);
    wait(UNDO_GUARD_MS);
    act(() => fireEvent.click(undoButtons()[0]));
    expect(live()).toEqual(AIDS);
  });

  test("連續刪光：每一列各有自己的「復原」，只救按的那一篇", () => {
    AIDS.forEach(remove);
    expect(live()).toEqual([]);
    expect(undoButtons().length).toBe(3);
    wait(1000);
    act(() => fireEvent.click(undoButtons()[2]));
    expect(live()).toEqual([AIDS[2]]);
    wait(REMOVED_ROW_MS);
    expect(rowsOf("later").length).toBe(1);
  });

  test("這段時間內又被加回來 ⇒ 復原不蓋掉新的那一筆", () => {
    remove(AIDS[1]);
    act(() => void recent.toggleLater({ board: "Test", aid: AIDS[1], title: "新標題" }));
    const readded = map()["test:" + AIDS[1]];
    wait(1000);
    act(() => fireEvent.click(undoButtons()[0]));
    expect(map()["test:" + AIDS[1]]).toEqual(readded);
  });
});

describe("我發過的文章", () => {
  const AID = "1gU3xHKD"; // 2026/8/09
  let view;
  let recent;
  let posts;
  const html = () => document.getElementById("homeDashboard").innerHTML;
  const meta = () => [...document.querySelectorAll(".homeArticleMeta")].map((el) => el.textContent);

  beforeEach(() => {
    const store = new Map();
    view = { _selfId: "alice", flashListHint: vi.fn() };
    recent = { state: { later: [], recent: [] }, enabled: () => true, onChange: () => () => {}, open: vi.fn(() => false) };
    posts = new MyPosts(
      { buf: { addEventListener() {} }, view, recentArticles: recent },
      { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    );
    posts.restore({ owner: "bob", board: "Test", aid: "1gU3xHKE", title: "別的帳號發的", at: 1 });
  });

  test("這個帳號一筆都沒有 ⇒ 首頁跟沒有這個功能時一樣；有了才多一區", () => {
    const app = { homeDashboard: home, recentArticles: recent, view };
    const { rerender } = render(<HomeDashboard pttchrome={app} />);
    const without = html();
    rerender(<HomeDashboard pttchrome={{ ...app, myPosts: posts }} />);
    expect(html()).toBe(without);
    act(() => posts.notePosted("Test", "[心得] 剛發的"));
    act(() => posts.restore({ owner: "alice", board: "Food", aid: AID, title: "[食記] 巷口的麵" }));
    expect(rowsOf("mine").length).toBe(2);
    expect(meta()[0]).toMatch(new RegExp("^Test · .+ · " + i18n("myPosts_pending") + "$"));
    expect(meta()[1]).toMatch(/^Food · (2026\/)?8\/09$/);
  });

  test("✕ ⇒ 換成一樣高的「復原」，復原後一模一樣；開不了會說", () => {
    render(<HomeDashboard pttchrome={{ homeDashboard: home, recentArticles: recent, myPosts: posts, view }} />);
    act(() => posts.notePosted("Test", "[心得] 剛發的"));
    act(() => posts.restore({ owner: "alice", board: "Food", aid: AID, title: "[食記] 巷口的麵" }));
    const before = rowsOf("mine");
    act(() => fireEvent.click(document.querySelector("[data-home-article-remove]")));
    expect(posts.list().map((e) => e.aid)).toEqual([AID]);
    expect(rowsOf("mine").map((r) => [r.top, r.height])).toEqual(before.map((r) => [r.top, r.height]));
    wait(UNDO_GUARD_MS);
    act(() => fireEvent.click(undoButtons()[0]));
    expect(rowsOf("mine")).toEqual(before);
    act(() => fireEvent.click(document.querySelector(`[data-home-article="food/${AID}"]`)));
    expect(recent.open.mock.calls[0][0]).toMatchObject({ board: "Food", aid: AID });
    expect(view.flashListHint.mock.calls[0][0]).toBe(i18n("recent_failed"));
  });
});

describe("離線文章", () => {
  const rec = (aid, savedAt) => ({ key: "test/" + aid, board: "Test", aid, title: "存 " + aid, savedAt, body: { rows: [aid] } });
  let data;
  let putResult;
  let view;
  const remove = (aid) =>
    act(async () => fireEvent.click(document.querySelector(`[data-home-saved-remove="test/${aid}"]`)));
  const undo = () => act(async () => fireEvent.click(undoButtons()[0]));

  beforeEach(async () => {
    data = new Map([rec("1aaaaaaa", 300), rec("1bbbbbbb", 200), rec("1ccccccc", 100)].map((r) => [r.key, r]));
    putResult = null;
    view = { flashListHint: vi.fn() };
    const saved = new SavedArticles(
      { view },
      {
        list: async () => [...data.values()].map(({ body: _b, ...m }) => m).sort((a, b) => b.savedAt - a.savedAt),
        get: async (k) => data.get(k) || null,
        has: async (k) => data.has(k),
        remove: async (k) => (data.delete(k), { ok: true }),
        put: async (r) => putResult || (data.set(r.key, r), { ok: true, replaced: false }),
      },
    );
    await act(async () => {
      render(<HomeDashboard pttchrome={{ homeDashboard: home, savedArticles: saved, view }} />);
    });
  });

  test("✕ 刪掉、列不跳；復原後整篇一模一樣、位置照舊", async () => {
    const original = data.get("test/1bbbbbbb");
    const before = rowsOf("saved");
    expect(before.length).toBe(3);
    await remove("1bbbbbbb");
    expect(data.has("test/1bbbbbbb")).toBe(false);
    expect(rowsOf("saved").map((r) => [r.top, r.height])).toEqual(before.map((r) => [r.top, r.height]));
    wait(1000);
    await undo();
    expect(data.get("test/1bbbbbbb")).toEqual(original);
    expect(rowsOf("saved")).toEqual(before);
    expect(view.flashListHint).not.toHaveBeenCalled();
  });

  test("寫不回去 ⇒ 照存檔失敗提示，那一列留著可以再試", async () => {
    await remove("1bbbbbbb");
    wait(1000);
    putResult = { ok: false, reason: "quota" };
    await undo();
    expect(view.flashListHint.mock.calls[0][0]).toBe(i18n("saved_failed_quota"));
    expect(undoButtons().length).toBe(1);
    putResult = null;
    wait(REMOVED_ROW_MS - 1000);
    await undo();
    expect(data.has("test/1bbbbbbb")).toBe(true);
    expect(undoButtons().length).toBe(0);
  });

  test("這段時間內又存了一次 ⇒ 復原留新的那份", async () => {
    await remove("1bbbbbbb");
    const newer = { ...rec("1bbbbbbb", 900), body: { rows: ["新版"] } };
    data.set(newer.key, newer);
    wait(1000);
    await undo();
    expect(data.get(newer.key)).toBe(newer);
  });
});
