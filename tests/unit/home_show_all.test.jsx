// @unit-env browser
// real-input: tests/e2e/offline/mobile_home_dashboard.offline.spec.js
// 首頁文章三區的總篇數與「看全部」（components/HomeDashboard、js/home_dashboard.js）。鎖的症狀：
//   1. 存了 23 篇只看得到 8 篇、畫面沒說還有更多；
//   2. 離開首頁再回來展開狀態不見、或捲動位置跑掉（同一篇在兩區都有時跑到另一區）；
//   3. 長清單收起後人被丟到別區，看不到剛才那一區的標題；
//   4. 跟「復原」列一起時：篇數把刪掉的也算進去、按鈕先消失害下面的列跳動；
//   5. 點的是視窗頂端那顆「最近去過的看板」：它排到最前面，捲動位置跟著跳上去。
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { HomeDashboard } from "../../src/components/HomeDashboard";
import { applyHomeAnchor, homeAnchorOf } from "../../src/js/home_dashboard";
import { RecentArticles, READ_LATER_KEY, RECENT_ARTICLES_KEY } from "../../src/js/recent_articles";
import { REMOVED_ROW_MS } from "../../src/js/removed_rows";
import { i18n, setupI18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const aidOf = (i) => "1aaaaa" + String(i).padStart(2, "0");
const keyOf = (i) => "test/" + aidOf(i);
const SRC = ["later", "saved", "recent"];
const q = (sel) => document.querySelector(sel);
const root = () => document.getElementById("homeDashboard");
const rowsOf = (src) => document.querySelectorAll(`[data-home-articles="${src}"] .homeArticleRow`);
const button = (src) => q(`[data-home-show-all="${src}"]`);
const count = (src) => q(`[data-home-article-count="${src}"]`).textContent;
const text = (key, n) => i18n(key).replace("{n}", n);
const click = (el) => act(() => fireEvent.click(el));
const wait = (ms) => act(() => vi.advanceTimersByTime(ms));
const article = (src, i) => q(`[data-home-articles="${src}"] [data-home-article="${keyOf(i)}"]`);
const topOf = (el) => el.getBoundingClientRect().top - root().getBoundingClientRect().top;

// 三區各 n 篇（新的在前：第 0 篇最新），同樣的文章三區都有。
function mount({ later = 0, saved = 0, recent = 0, boards = [] }) {
  const items = (n) =>
    Array.from({ length: n }, (_, i) => ({ board: "Test", aid: aidOf(i), title: "第 " + i + " 篇", at: 1000 - i }));
  const store = new Map([
    [READ_LATER_KEY, JSON.stringify(Object.fromEntries(items(later).map((e) => ["test:" + e.aid, { ...e, mt: e.at }])))],
    [RECENT_ARTICLES_KEY, JSON.stringify({ recent: items(recent) })],
  ]);
  const articles = new RecentArticles(
    { buf: { addEventListener() {} }, view: {} },
    { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
  );
  const savedList = items(saved).map((e) => ({ ...e, key: "test/" + e.aid, savedAt: e.at }));
  const savedArticles = {
    state: savedList,
    enabled: () => true,
    onChange: () => () => {},
    refresh: () => {},
  };
  const listeners = new Set();
  let pending = null;
  const home = {
    state: { visible: true, fetching: false, boards: null, savedAt: null, recents: boards, newMail: false },
    onChange(fn) {
      listeners.add(fn);
      fn(home.state);
      return () => listeners.delete(fn);
    },
    applyPendingViewport(el) {
      if (pending) applyHomeAnchor(el, pending);
      pending = null;
    },
  };
  const show = (visible) =>
    act(() => {
      home.state = { ...home.state, visible };
      listeners.forEach((fn) => fn(home.state));
    });
  render(
    <HomeDashboard pttchrome={{ homeDashboard: home, recentArticles: articles, savedArticles, view: {}, mobile: true }} />,
  );
  // 離開首頁（期間發生 during）再回來，錨照閱讀紀錄交回。
  const leaveAndReturn = (during) => {
    pending = homeAnchorOf(root());
    show(false);
    expect(root()).toBeNull();
    if (during) act(during);
    show(true);
  };
  // 進了一個看板：它排到「最近去過的看板」最前面。
  const visitBoard = (name) => {
    home.state = { ...home.state, recents: [name, ...home.state.recents.filter((b) => b !== name)] };
  };
  return { articles, leaveAndReturn, visitBoard };
}

test("8 篇 ⇒ 有總數、沒有「看全部」；9 篇 ⇒ 列 8 篇＋「看全部 9 篇」", () => {
  mount({ later: 8, recent: 9 });
  expect(count("later")).toBe(text("home_articleCount", 8));
  expect(rowsOf("later").length).toBe(8);
  expect(button("later")).toBeNull();
  expect(count("recent")).toBe(text("home_articleCount", 9));
  expect(rowsOf("recent").length).toBe(8);
  expect(button("recent").textContent).toBe(text("home_showAllArticles", 9));
});

test("三區各自獨立：展開列出全部、同一位置變「收起」，再按收回 8 篇", () => {
  mount({ later: 23, saved: 12, recent: 30 });
  const total = { later: 23, saved: 12, recent: 30 };
  for (const src of SRC) {
    click(button(src));
    for (const s of SRC) expect(rowsOf(s).length).toBe(s === src ? total[s] : 8);
    expect(button(src).textContent).toBe(i18n("home_collapseArticles"));
    click(button(src));
    expect(rowsOf(src).length).toBe(8);
    expect(button(src).textContent).toBe(text("home_showAllArticles", total[src]));
  }
});

test("面板隱藏再出現 ⇒ 仍是展開的，停在原處；同一篇在別區也有時不會跑到別區", () => {
  const { leaveAndReturn } = mount({ later: 30, saved: 30, recent: 30 });
  SRC.forEach((s) => click(button(s)));
  for (const [src, el] of [
    ["later", () => article("later", 14)],
    ["saved", () => q(`[data-home-saved="${keyOf(14)}"]`)],
    ["recent", () => article("recent", 14)],
  ]) {
    root().scrollTop += topOf(el()) + 5;
    expect(topOf(el())).toBeCloseTo(-5, 0);
    leaveAndReturn();
    expect(rowsOf(src).length).toBe(30);
    expect(topOf(el())).toBeCloseTo(-5, 0);
  }
});

test("最近讀過：點的就是視窗頂端那一列（讀完排到最前面）⇒ 其餘各列停在原處，不跟著跳到清單開頭", () => {
  const { articles, leaveAndReturn } = mount({ later: 30, recent: 30 });
  click(button("recent"));
  root().scrollTop += topOf(article("recent", 10));
  const before = topOf(article("recent", 11));
  leaveAndReturn(() => articles.noteRead({ board: "Test", aid: aidOf(10), title: "第 10 篇" }));
  expect(rowsOf("recent")[0].textContent).toContain("第 10 篇");
  expect(topOf(article("recent", 11))).toBeCloseTo(before, 0);
});

test("最近讀過：讀了下面那一篇 ⇒ 視窗頂端那一列不動", () => {
  const { articles, leaveAndReturn } = mount({ recent: 30 });
  click(button("recent"));
  root().scrollTop += topOf(article("recent", 10));
  leaveAndReturn(() => articles.noteRead({ board: "Test", aid: aidOf(13), title: "第 13 篇" }));
  expect(topOf(article("recent", 10))).toBeCloseTo(0, 0);
});

describe("最近去過的看板：點的就是視窗頂端那一顆（回來時它排到最前面）", () => {
  const BOARDS = Array.from({ length: 12 }, (_, i) => "Board" + String(i).padStart(2, "0"));
  const chip = (name) => q(`[data-home-recent="${name}"]`);
  // 一列兩顆、下面有一長串文章 ⇒ 看板鈕那幾列捲得到視窗頂端。
  const setup = (boards) => {
    const m = mount({ later: 60, recent: 60, boards });
    click(button("later"));
    click(button("recent"));
    const style = document.createElement("style");
    style.textContent = "[data-home-recents]{display:grid!important;grid-template-columns:1fr 1fr}";
    root().parentNode.appendChild(style);
    return m;
  };

  test("其餘各顆停在原處，不跟著跳到清單開頭", () => {
    const { leaveAndReturn, visitBoard } = setup(BOARDS);
    root().scrollTop += topOf(chip("Board06"));
    expect(topOf(chip("Board08"))).toBeGreaterThan(0);
    const before = topOf(chip("Board08"));
    leaveAndReturn(() => visitBoard("Board06"));
    expect(topOf(chip("Board06"))).toBeLessThan(0);
    expect(topOf(chip("Board08"))).toBeCloseTo(before, 0);
  });

  test("是清單最後一顆 ⇒ 下面那一區停在原處", () => {
    const { leaveAndReturn, visitBoard } = setup(BOARDS.slice(0, 11));
    root().scrollTop += topOf(chip("Board10"));
    const before = topOf(article("later", 0));
    leaveAndReturn(() => visitBoard("Board10"));
    expect(topOf(chip("Board10"))).toBeLessThan(0);
    expect(topOf(article("later", 0))).toBeCloseTo(before, 0);
  });
});

test("收起：標題在視窗上面 ⇒ 捲回看得到；標題看得到 ⇒ 不動", () => {
  mount({ later: 50, recent: 30 });
  const head = () => q('[data-home-article-count="later"]').closest(".homeSectionHead");
  click(button("later"));
  root().scrollTop += topOf(button("later")) - 100;
  expect(topOf(head())).toBeLessThan(0);
  click(button("later"));
  expect(topOf(head())).toBeGreaterThanOrEqual(0);
  expect(topOf(head())).toBeLessThan(root().clientHeight / 2);

  root().scrollTop = 0;
  click(button("later"));
  const at = topOf(head());
  click(button("later"));
  expect(topOf(head())).toBe(at);
});

describe("跟「復原」列一起（稍後閱讀）", () => {
  const remove = (i) => click(q(`[data-home-article-remove="${keyOf(i)}"]`));
  const layout = () => [...rowsOf("later"), button("later"), rowsOf("recent")[0]].map((el) => Math.round(topOf(el)));

  test("9 篇移除 1 篇：總數馬上是 8，按鈕留到那一列收掉，等的期間版面不動", () => {
    mount({ later: 9, recent: 1 });
    const before = layout();
    remove(3);
    expect(count("later")).toBe(text("home_articleCount", 8));
    expect(button("later").textContent).toBe(text("home_showAllArticles", 8));
    expect(layout()).toEqual(before);
    wait(REMOVED_ROW_MS - 1);
    expect(layout()).toEqual(before);
    wait(1);
    // 第 9 篇補上來：還是 8 列，全部都看得到了。
    expect(rowsOf("later").length).toBe(8);
    expect(article("later", 8)).not.toBeNull();
    expect(button("later")).toBeNull();
  });

  test("展開時移除、復原：總數跟著變，列與按鈕都不動", () => {
    mount({ later: 12, recent: 1 });
    click(button("later"));
    const before = layout();
    remove(9);
    expect(count("later")).toBe(text("home_articleCount", 11));
    expect(layout()).toEqual(before);
    wait(1000);
    click(q(".homeArticleUndo"));
    expect(count("later")).toBe(text("home_articleCount", 12));
    expect(layout()).toEqual(before);
  });
});
