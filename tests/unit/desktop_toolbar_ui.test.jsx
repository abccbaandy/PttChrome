// @unit-env browser
// real-input: tests/e2e/offline/desktop_toolbar.offline.spec.js
//   （page.mouse；本檔手捏事件只測分支邏輯，見 tests/unit/e2e_real_input.test.js）
// 電腦版工具列：右側直欄（components/DesktopToolbar）＋與右鍵選單的接線（ContextMenu）。鎖：
//  1. 真 CSS 版面：直欄完全在終端機右緣之外、字不溢出；鈴鐺與「⋯」不重疊；
//  2. mousedown 不搶焦點、滑鼠事件不外洩、#desktopToolbar 被 App 的滑鼠入口認得；
//  3. 按下走的是右鍵選單同一個處理函式（全部已讀、稍後閱讀、分享三種、存離線、上傳、設定、面板）；
//  4. 分享小選單：點外面／Esc 收起，Esc 不送進 PTT。
import { render, act, fireEvent, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import mainCss from "../../src/css/main.css?raw";
import ContextMenu from "../../src/components/ContextMenu";
import "./helpers/preload_context_menu_lazy";
import { DesktopToolbar as DesktopToolbarColumn } from "../../src/components/DesktopToolbar";
import { desktopToolbarGroups } from "../../src/components/DesktopToolbar/toolbar_items";
import { MESSAGE_INBOX_ID } from "../../src/js/message_inbox";
import { DesktopToolbar, isDesktopToolbarTarget } from "../../src/js/desktop_toolbar";
import { setupI18n, i18n } from "../../src/js/i18n";
import { DEFAULT_PREFS } from "../../src/js/pref_storage";

vi.mock("../../src/js/pref_sync", () => ({
  savePrefs: vi.fn(),
  signIn: vi.fn(() => Promise.resolve()),
  signOut: vi.fn(() => Promise.resolve()),
  onAuthState: vi.fn(() => () => {}),
}));

const root = () => document.getElementById("desktopToolbar");
const item = (key) => document.querySelector(`[data-toolbar-item="${key}"]`);
const keys = () =>
  [...document.querySelectorAll("[data-toolbar-item]")].map((n) =>
    n.getAttribute("data-toolbar-item"),
  );

let style;
beforeAll(() => {
  setupI18n();
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());

// space：終端機右邊留多少空白（終端機是一個真的 DOM 框，位置由瀏覽器排）。
async function mountApp({ space = 155, prefs = {}, over = {} } = {}) {
  document.body.innerHTML =
    '<div id="BBSWindow"></div><div id="term" style="position:fixed;top:0;bottom:0;left:0"></div><input id="t">';
  const term = document.getElementById("term");
  term.style.width = window.innerWidth - space + "px";
  window.localStorage.setItem(
    "pttchrome.pref.v1",
    JSON.stringify({ values: { ...DEFAULT_PREFS, ...prefs } }),
  );
  const app = {
    buf: {
      pageState: 2,
      rows: 24,
      cols: 80,
      cur_y: 5,
      getRowText: () => "",
      addEventListener: () => {},
    },
    view: { flashListHint: vi.fn(), useEasyReadingMode: false, mainDisplay: term },
    aidNavigation: { findLocalPostAid: () => null },
    deepLinkController: { copyCurrentPostLink: vi.fn() },
    markAllRead: { available: () => app.buf.pageState === 2, start: vi.fn() },
    savedArticles: { canSave: () => false, saveCurrent: vi.fn(), onChange: () => () => {} },
    longPush: { cancel: vi.fn(), disarm: vi.fn() },
    imageUpload: { setInsertTarget: vi.fn(), clearInsertTarget: vi.fn(), openFilePicker: vi.fn() },
    setModalOpen: vi.fn(),
    onValuesPrefChange: vi.fn(),
    onDebugRecordDownloaded: () => () => {},
    contextMenuShown: false,
    ...over,
  };
  app.desktopToolbar = new DesktopToolbar(app);
  let view;
  // lazy 對話框（已預先載好）在 act 裡一次解開。
  await act(async () => {
    view = render(
      <MantineProvider>
        <ContextMenu pttchrome={app} />
      </MantineProvider>,
    );
  });
  return { app, term, ...view };
}

const AID = { board: "Test", aid: "1abcDEFG" };
const listOver = () => {
  const ls = {
    markReadTargetAtRow: () => null,
    readLaterTargetAtRow: (row) => (row === 7 ? { num: 105 } : null),
    readLaterAt: vi.fn(() => true),
    cursorRenderRow: () => 7,
    getListView: () => ({ cursorAbs: 0 }),
  };
  return { listSession: ls, recentArticles: { onChange: () => () => {}, isLater: () => false } };
};
const articleOver = (saved) => ({
  buf: {
    pageState: 3,
    rows: 24,
    cols: 80,
    cur_y: 23,
    getRowText: () => "",
    addEventListener: () => {},
  },
  aidNavigation: { findLocalPostAid: () => AID },
  recentArticles: {
    onChange: () => () => {},
    isLater: () => saved,
    toggleLater: vi.fn(() => !saved),
  },
  savedArticles: { canSave: () => true, saveCurrent: vi.fn(), onChange: () => () => {} },
});

describe("版面（真 CSS）", () => {
  test.each([
    [155, "wide"],
    [76, "wide"],
    [75, "narrow"],
    [32, "narrow"],
  ])("右側空白 %ipx ⇒ %s，整欄在終端機與視窗右緣之間、字不溢出", async (space, mode) => {
    const { term } = await mountApp({ space, over: articleOver(false) });
    expect(root().dataset.mode).toBe(mode);
    const edge = term.getBoundingClientRect().right;
    for (const el of [root(), ...root().querySelectorAll("*")]) {
      const r = el.getBoundingClientRect();
      expect(r.left).toBeGreaterThanOrEqual(edge);
      expect(r.right).toBeLessThanOrEqual(window.innerWidth);
    }
    expect(!!root().querySelector(".desktopToolbarShort")).toBe(mode === "wide");
    const list = root().querySelector(".desktopToolbarList");
    expect(list.scrollWidth).toBeLessThanOrEqual(list.clientWidth);
  });

  test("空白不到 32px ⇒ 直欄不畫（控制器給 dot 與同一份項目，「⋯」照它畫：toolbar_in_dot.test.js）", async () => {
    const { app } = await mountApp({ space: 31 });
    expect(root()).toBeNull();
    expect(app.desktopToolbar.state.mode).toBe("dot");
    expect(app.desktopToolbar.state.groups.flat().map((i) => i.key)).toContain("settings");
  });

  test("開關關掉 ⇒ 什麼都不畫", async () => {
    await mountApp({ prefs: { enableDesktopToolbar: false } });
    expect(root()).toBeNull();
  });

  test("窄欄遇到水球鈴鐺 ⇒ 從它下面開始", async () => {
    const state = { items: [{ id: 1, type: "system", text: "x", at: 1 }], unread: 1, open: false };
    await mountApp({
      space: 35,
      over: { messageInbox: { state, onChange: (fn) => (fn(state), () => {}) } },
    });
    const bell = document.querySelector("#" + MESSAGE_INBOX_ID + " .inboxBell").getBoundingClientRect();
    expect(bell.height).toBeGreaterThan(0);
    expect(root().getBoundingClientRect().top).toBeGreaterThanOrEqual(bell.bottom);
  });

  test("「⋯」出現 ⇒ 直欄下緣停在它的預設位置上方，放不下的自己捲", async () => {
    await mountApp({ space: 35, over: articleOver(false) });
    const dot = document.createElement("div");
    dot.className = "floatTools";
    document.body.appendChild(dot);
    // 「⋯」預設離底 64、直徑 36。視窗壓到裝不下整欄才看得出上限。
    root().style.setProperty("--toolbar-top", window.innerHeight - 220 + "px");
    const list = root().querySelector(".desktopToolbarList");
    expect(list.getBoundingClientRect().height).toBe(220 - 108);
    expect(list.scrollHeight).toBeGreaterThan(list.clientHeight);
  });
});

describe("滑鼠", () => {
  test("mousedown 不搶焦點、滑鼠事件不外洩到 window；App 的滑鼠入口認得", async () => {
    await mountApp();
    const t = document.getElementById("t");
    t.focus();
    const leaked = vi.fn();
    ["mousedown", "mouseup", "click"].forEach((n) => window.addEventListener(n, leaked));
    try {
      expect(fireEvent.mouseDown(item("markAllRead"))).toBe(false);
      fireEvent.mouseUp(item("markAllRead"));
      fireEvent.click(item("markAllRead"));
    } finally {
      ["mousedown", "mouseup", "click"].forEach((n) => window.removeEventListener(n, leaked));
    }
    expect(leaked).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(t);
    expect(isDesktopToolbarTarget(item("markAllRead").querySelector("svg"))).toBe(true);
    expect(isDesktopToolbarTarget(document.getElementById("term"))).toBe(false);
  });

  test("滑鼠停留 ⇒ 完整說明（含快捷鍵）；移開就收", async () => {
    await mountApp();
    fireEvent.mouseEnter(item("commandPalette"));
    const tip = root().querySelector(".desktopToolbarTip");
    expect(tip.textContent).toBe(i18n("cmenu_commandPalette") + "（F4）");
    fireEvent.mouseLeave(item("commandPalette"));
    expect(root().querySelector(".desktopToolbarTip")).toBeNull();
  });
});

describe("按下＝右鍵選單同一個處理函式", () => {
  test("列表：全部已讀 → markAllRead.start；稍後閱讀 → 游標那一篇的 readLaterAt", async () => {
    const over = listOver();
    const { app } = await mountApp({
      over: {
        ...over,
        buf: {
          pageState: 2,
          rows: 24,
          cols: 80,
          cur_y: 3,
          getRowText: () => "",
          addEventListener: () => {},
          listLines: [
            [..."   105 + 1 9/01 user4        □ [閒聊] 晚餐吃什麼"].map((ch) => ({ ch })),
          ],
        },
      },
    });
    expect(keys()).toEqual(["markAllRead", "readLater", "uploadImage", "commandPalette", "settings"]);
    fireEvent.click(item("markAllRead"));
    expect(app.markAllRead.start).toHaveBeenCalledTimes(1);
    fireEvent.click(item("readLater"));
    expect(over.listSession.readLaterAt).toHaveBeenCalledTimes(1);
    expect(over.listSession.readLaterAt.mock.calls[0][0]).toBe(105);
  });

  test("按下時游標那一列已經不能收（畫面換了）⇒ 給提示、不送", async () => {
    const over = listOver();
    const { app } = await mountApp({ over: { ...over, buf: { ...articleOver().buf, pageState: 2, listLines: [[]] } } });
    over.listSession.readLaterTargetAtRow = () => null;
    fireEvent.click(item("readLater"));
    expect(over.listSession.readLaterAt).not.toHaveBeenCalled();
    expect(app.view.flashListHint.mock.calls[0][0]).toBe(i18n("recent_list_busy"));
  });

  test("文章：稍後閱讀 → toggleLater（本篇）；存到本機 → saveCurrent", async () => {
    const { app } = await mountApp({ over: articleOver(false) });
    expect(keys()).toEqual([
      "readLater",
      "share",
      "saveLocal",
      "longPush",
      "uploadImage",
      "commandPalette",
      "settings",
    ]);
    fireEvent.click(item("readLater"));
    expect(app.recentArticles.toggleLater.mock.calls[0][0]).toMatchObject(AID);
    fireEvent.click(item("saveLocal"));
    expect(app.savedArticles.saveCurrent).toHaveBeenCalledTimes(1);
  });

  test("分享：小選單三種各走右鍵那一列的格式；關掉一列三顆 ⇒ 直接複製分享連結", async () => {
    const { app, unmount } = await mountApp({ over: articleOver(false) });
    const copy = app.deepLinkController.copyCurrentPostLink;
    for (const key of ["copyArticlePttUrl", "copyArticleCode", "copyArticleLink"]) {
      fireEvent.click(item("share"));
      expect(item("share").getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(document.querySelector(`[data-toolbar-chip="${key}"]`));
      expect(document.querySelector(".desktopToolbarMenu")).toBeNull();
    }
    expect(copy.mock.calls).toEqual([["ptt"], ["aid"], []]);
    unmount();
    const b = await mountApp({ over: articleOver(false), prefs: { articleCopyLinkRow: false } });
    fireEvent.click(item("share"));
    expect(document.querySelector(".desktopToolbarMenu")).toBeNull();
    expect(b.app.deepLinkController.copyCurrentPostLink.mock.calls).toEqual([[]]);
  });

  test("分享小選單：點外面收起；Esc 收起而且不送進 PTT，其他鍵照常送", async () => {
    await mountApp({ over: articleOver(false) });
    const menu = () => document.querySelector(".desktopToolbarMenu");
    const got = [];
    const onKey = (e) => got.push(e.key);
    const t = document.getElementById("t");
    t.addEventListener("keydown", onKey);
    fireEvent.click(item("share"));
    fireEvent.mouseDown(document.getElementById("term"));
    expect(menu()).toBeNull();
    fireEvent.click(item("share"));
    fireEvent.keyDown(t, { key: "Escape" });
    expect(menu()).toBeNull();
    fireEvent.click(item("share"));
    fireEvent.keyDown(t, { key: "ArrowDown" });
    expect(menu()).toBeNull();
    expect(got).toEqual(["ArrowDown"]);
  });

  test("分享小選單開著時文章自己消失（斷線、瀏覽器上一頁）⇒ 下一個 Esc 照常送；回到文章時是收起的", () => {
    const st = (tools) => ({
      mode: "wide", sidePanel: false, left: 0, top: 0, width: 64, groups: desktopToolbarGroups(tools),
    });
    let push;
    const toolbar = {
      state: st({ share: { chips: true } }),
      run() {},
      onChange(fn) {
        push = fn;
        return () => {};
      },
    };
    render(<DesktopToolbarColumn pttchrome={{ desktopToolbar: toolbar }} />);
    const menu = () => document.querySelector(".desktopToolbarMenu");
    fireEvent.click(item("share"));
    expect(menu()).not.toBeNull();
    act(() => push(st({ markAllRead: true })));
    expect(menu()).toBeNull();
    const got = [];
    const onKey = (e) => got.push(e.key);
    document.body.addEventListener("keydown", onKey);
    fireEvent.keyDown(document.body, { key: "Escape" });
    document.body.removeEventListener("keydown", onKey);
    expect(got).toEqual(["Escape"]);
    act(() => push(st({ share: { chips: true } })));
    expect(menu()).toBeNull();
  });

  test("上傳圖片（開了才有）→ openFilePicker；指令面板、設定開對應的對話框", async () => {
    const off = await mountApp({ prefs: { enableImageUpload: false, enableCommandPalette: false } });
    expect(keys()).toEqual(["markAllRead", "settings"]);
    off.unmount();
    const { app } = await mountApp();
    fireEvent.click(item("uploadImage"));
    expect(app.imageUpload.openFilePicker).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(item("commandPalette"));
    });
    expect(app.setModalOpen).toHaveBeenLastCalledWith("contextMenu", true);
    await act(async () => {
      fireEvent.click(item("settings"));
    });
    await waitFor(() => expect(document.querySelector('[name="enableDesktopToolbar"]')).not.toBeNull());
  });
});
