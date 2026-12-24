// @unit-env browser
// real-input: tests/e2e/offline/read_article_search.offline.spec.js
//   （真鍵盤；本檔手捏 click 只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 搜尋讀過的文章的畫面：指令面板的結果、首頁的入口、設定頁的「已記 N 篇｜清空」。
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { CommandPalette } from "../../src/components/ContextMenu/CommandPalette";
import { PrefModal } from "../../src/components/ContextMenu/PrefModal";
import { HomeDashboard } from "../../src/components/HomeDashboard";
import { setupI18n, i18n } from "../../src/js/i18n";
import { DEFAULT_PREFS } from "../../src/js/pref_storage";

vi.mock("../../src/js/pref_sync", () => ({
  savePrefs: vi.fn(),
  signIn: vi.fn(() => Promise.resolve()),
  signOut: vi.fn(() => Promise.resolve()),
  onAuthState: vi.fn(() => () => {}),
}));
vi.mock("../../src/js/prompt_api", () => ({
  promptApiAvailability: () => Promise.resolve("available"),
  ensurePromptApiModel: vi.fn(() => Promise.resolve("available")),
  destroyPromptApi: vi.fn(),
}));

beforeAll(() => setupI18n());
beforeEach(() => window.localStorage.clear());
const setPrefs = (prefs) =>
  window.localStorage.setItem("pttchrome.pref.v1", JSON.stringify({ values: { ...DEFAULT_PREFS, ...prefs } }));

const HIT = {
  key: "home-sale/1abcDEFG", board: "home-sale", aid: "1abcDEFG", title: "[問題] 新家第一個夏天",
  at: Date.now(), snippet: "主臥的冷氣一直滴水<b>", ranges: [[3, 5], [7, 9]],
};

test("指令面板：打字停一下才搜；列出標題、看板、哪天讀的、符合的那一行；點了交給 onRun", async () => {
  const search = vi.fn(async (q) => (q === "冷氣 滴水" ? [HIT] : []));
  const onRun = vi.fn();
  render(
    <MantineProvider>
      <CommandPalette show ctx={{ searchKinds: [] }} onHide={() => {}} onRun={onRun} pttchrome={{ readArticles: { search } }} />
    </MantineProvider>,
  );
  await waitFor(() => expect(document.querySelector('[name="commandPaletteQuery"]')).not.toBeNull());
  const input = document.querySelector('[name="commandPaletteQuery"]');
  for (const v of ["冷", "冷氣", "冷氣 滴水"]) fireEvent.change(input, { target: { value: v } });
  const item = await screen.findByRole("option", { name: /新家第一個夏天/ });
  expect(search.mock.calls).toEqual([["冷氣 滴水"]]);
  expect(item.textContent).toContain("home-sale · " + i18n("readSearch_today"));
  const snip = item.querySelector("[data-palette-snippet]");
  expect(snip.textContent).toBe(HIT.snippet);
  expect([...snip.querySelectorAll("mark")].map((m) => m.textContent)).toEqual(["冷氣", "滴水"]);
  fireEvent.click(item);
  expect(onRun).toHaveBeenCalledWith(expect.objectContaining({ source: "read", target: { board: "home-sale", aid: "1abcDEFG" } }));

  // 換了字 ⇒ 舊結果馬上收掉。
  fireEvent.change(input, { target: { value: "冷氣 滴水 別的" } });
  expect(screen.queryByRole("option", { name: /新家第一個夏天/ })).toBeNull();
});

describe("首頁「最近讀過」旁的入口", () => {
  const home = {
    state: { visible: true, fetching: false, boards: [], savedAt: null, recents: [], newMail: false },
    onChange: (fn) => (fn(home.state), () => {}),
    applyPendingViewport: () => {},
  };
  const state = { recent: [{ board: "Test", aid: "1aaaaaaa", title: "t", at: 1 }], later: [] };
  const mount = (enabled) => {
    const pttchrome = {
      homeDashboard: home,
      recentArticles: { state, enabled: () => true, onChange: () => () => {} },
      readArticles: { enabled: () => enabled },
      openCommandPalette: vi.fn(),
      view: {},
    };
    render(<HomeDashboard pttchrome={pttchrome} />);
    return pttchrome;
  };
  const button = () => document.querySelector("[data-home-search-read]");

  test("點了開指令面板", () => {
    const p = mount(true);
    fireEvent.click(button());
    expect(p.openCommandPalette).toHaveBeenCalledTimes(1);
  });

  test("功能關掉、或指令面板關掉 ⇒ 不出現", () => {
    mount(false);
    expect(button()).toBeNull();
    setPrefs({ enableCommandPalette: false });
    mount(true);
    expect(button()).toBeNull();
  });
});

test("設定頁：已記幾篇；清空要按兩下", async () => {
  let n = 12;
  const readArticles = { count: vi.fn(async () => n), clear: vi.fn(async () => { n = 0; return true; }) };
  render(
    <MantineProvider>
      <PrefModal show onSave={() => {}} onReset={() => {}} pttchrome={{ readArticles }} />
    </MantineProvider>,
  );
  const count = () => document.querySelector("[data-read-articles-count]").textContent;
  const btn = () => document.querySelector("[data-read-articles-clear]");
  await waitFor(() => expect(count()).toBe(i18n("readSearch_count").replace("{0}", "12")));
  await act(async () => btn().click());
  expect(readArticles.clear).not.toHaveBeenCalled();
  expect(btn().textContent).toBe(i18n("readSearch_clearConfirm"));
  await act(async () => btn().click());
  expect(readArticles.clear).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(count()).toBe(i18n("readSearch_count").replace("{0}", "0")));
  expect(btn().disabled).toBe(true);
});
