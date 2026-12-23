// @unit-env browser
// 電腦版工具列收進「⋯」（render/toolbar_tools.js、render/screen.js#_withToolbarTools，
// docs/desktop-toolbar.md）。鎖：
//   - state.mode 'dot' ⇒ 每個畫面都有「⋯」；拉寬／關掉就回到「⋯」自己的規則；
//   - 由上往下＝畫面項目、共用組、圓點原有的（順序不變），組間一條細線；往下展開整個對調；
//   - 工具列的項目不影響錄製紅／作用中綠；按下走 desktopToolbar.run；
//   - 重畫不換按鈕節點（按到一半的那一下才算點擊）；
//   - 「分享」原地換成三種：選完留著，收合、點外面、Esc 換回來；
//   - 手機收進「更多」（sheetTools）時不混進這些項目；項目太多時面板不超出視窗。
// real-input: tests/e2e/offline/desktop_toolbar.offline.spec.js
import mainCss from "../../src/css/main.css?raw";
import { userEvent } from "vitest/browser";
import { mountScreen, unmountAll } from "./helpers/mount_screen";
import { desktopToolbarGroups } from "../../src/components/DesktopToolbar/toolbar_items";
import { isDesktopToolbarTarget } from "../../src/js/desktop_toolbar";
import { setupI18n, i18n } from "../../src/js/i18n";
import { FLOAT_TOOLS_POS_STORAGE_KEY } from "../../src/js/mobile_layout";

let style;
beforeAll(() => {
  setupI18n();
  style = document.createElement("style");
  style.textContent = mainCss;
  document.head.appendChild(style);
});
afterAll(() => style.remove());
afterEach(() => {
  unmountAll();
  localStorage.removeItem(FLOAT_TOOLS_POS_STORAGE_KEY);
});

const LIST = desktopToolbarGroups({ markAllRead: true, readLater: { title: "晚餐" }, commandPalette: true });
const ARTICLE = desktopToolbarGroups({
  readLater: { current: true },
  share: { chips: true },
  saveLocal: true,
  longPush: true,
  uploadImage: true,
  commandPalette: true,
});

function mount(state, enhance) {
  const toolbar = { state: { mode: "dot", groups: LIST, ...state }, run: vi.fn() };
  const props = { lines: [], enhance: { pageState: 1, desktopToolbar: toolbar, ...enhance } };
  const s = mountScreen(props);
  return {
    s,
    toolbar,
    redraw: (patch) => s.update({ ...props, enhance: { ...props.enhance, ...patch } }),
    set(patch) {
      toolbar.state = { ...toolbar.state, ...patch };
      s.controller.syncToolbarTools();
    },
  };
}
const dot = () => document.querySelector("#floatTools");
const fab = () => document.querySelector(".floatTools__fab");
const panel = () => document.querySelector(".floatTools__panel");
const item = (key) => document.querySelector(`[data-toolbar-item="${key}"]`);
const chip = (key) => document.querySelector(`[data-toolbar-chip="${key}"]`);
// 看到的順序（由上往下）。
const order = () =>
  [...panel().children]
    .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
    .map((n) => n.getAttribute("data-toolbar-item") || n.getAttribute("data-toolbar-chip") || n.id || "-");

test("放不下直欄 ⇒ 沒有別的工具也有「⋯」；拉寬、關掉就不見，變窄又回來（不必等重畫）", () => {
  const { set } = mount();
  expect(dot()).not.toBeNull();
  set({ mode: "wide" });
  expect(dot()).toBeNull();
  set({ mode: "dot" });
  expect(dot()).not.toBeNull();
  set({ mode: "off", groups: [] });
  expect(dot()).toBeNull();
});

test("拉寬之後圓點原有的工具照自己的規則留著，工具列的項目拿掉", () => {
  const { set } = mount({}, { debugRecordButton: true });
  set({ mode: "wide" });
  expect([...panel().children].map((n) => n.id)).toEqual(["debugRecordBtn"]);
  expect(dot().hasAttribute("data-toolbar")).toBe(false);
});

const DEBUG = { debugRecordButton: true, debugSaveButton: true, onDebugSave: () => {} };
const TOP_DOWN = [
  "markAllRead",
  "readLater",
  "-",
  "commandPalette",
  "settings",
  "-",
  "debugSaveBtn",
  "debugRecordBtn",
];
test("順序：畫面項目、共用組、圓點原有的；細線只在兩組之間", () => {
  mount({}, DEBUG);
  fab().click();
  expect(dot().getAttribute("data-vdir")).toBe("up");
  expect(order()).toEqual(TOP_DOWN);
});

test("圓點拖到上半 ⇒ 往下展開，整個順序上下對調", () => {
  localStorage.setItem(
    FLOAT_TOOLS_POS_STORAGE_KEY,
    JSON.stringify({ right: 16, bottom: window.innerHeight - 60 }),
  );
  mount({}, DEBUG);
  fab().click();
  expect(dot().getAttribute("data-vdir")).toBe("down");
  expect(order()).toEqual(TOP_DOWN.slice().reverse());
});

test("沒有圓點原有的工具 ⇒ 最靠近圓點的是設定，底下沒有多一條線", () => {
  mount();
  fab().click();
  expect(order()).toEqual(TOP_DOWN.slice(0, 5));
});

test("錄製紅只看錄製，工具列的項目不讓圓點變色", () => {
  let recording = false;
  const { redraw } = mount({}, { ...DEBUG, isDebugRecording: () => recording });
  expect(dot().hasAttribute("data-active")).toBe(false);
  expect(dot().hasAttribute("data-recording")).toBe(false);
  recording = true;
  redraw();
  expect(dot().hasAttribute("data-recording")).toBe(true);
  expect(dot().hasAttribute("data-active")).toBe(false);
});

test("按下走 desktopToolbar.run；說明寫出是哪一篇；重畫、換字都是同一顆按鈕", () => {
  const { toolbar, redraw, set } = mount();
  const btn = item("readLater");
  expect(btn.textContent).toBe(i18n("mobileMoreShort_readLater"));
  expect(btn.title).toContain("晚餐");
  redraw();
  set({ groups: desktopToolbarGroups({ markAllRead: true, readLater: { saved: true, current: true } }) });
  expect(item("readLater")).toBe(btn);
  expect(btn.textContent).toBe(i18n("mobileMoreShort_removeReadLater"));
  btn.click();
  expect(toolbar.run.mock.calls).toEqual([["readLater"]]);
});

test("分享：原地換成三種、面板不收；選了走 run，收合、點外面、Esc 換回來，Esc 不送進 PTT", () => {
  const { toolbar } = mount({ groups: ARTICLE });
  const open = () => {
    if (!dot().hasAttribute("data-open")) fab().click();
    item("share").click();
  };
  open();
  expect(dot().hasAttribute("data-open")).toBe(true);
  expect(toolbar.run).not.toHaveBeenCalled();
  expect(order().slice(0, 6)).toEqual([
    "readLater",
    "copyArticlePttUrl",
    "copyArticleCode",
    "copyArticleLink",
    "saveLocal",
    "longPush",
  ]);
  chip("copyArticleCode").click();
  expect(toolbar.run.mock.calls).toEqual([["share", "copyArticleCode"]]);
  // 觸控：選完面板收合，三顆也收。
  expect(dot().hasAttribute("data-open")).toBe(false);
  expect(item("share")).not.toBeNull();

  open();
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  expect(item("share")).not.toBeNull();
  open();
  const leaked = vi.fn();
  document.body.addEventListener("keydown", leaked);
  const esc = () => document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  esc();
  expect(item("share")).not.toBeNull();
  expect(leaked).not.toHaveBeenCalled();
  esc();
  document.body.removeEventListener("keydown", leaked);
  expect(leaked).toHaveBeenCalledTimes(1);
});

test("分享展開著就換到列表 ⇒ 三顆不留到下一篇，Esc 也還給 PTT", () => {
  const { set } = mount({ groups: ARTICLE });
  item("share").click();
  set({ groups: LIST });
  const leaked = vi.fn();
  document.body.addEventListener("keydown", leaked);
  document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  document.body.removeEventListener("keydown", leaked);
  expect(leaked).toHaveBeenCalledTimes(1);
  set({ groups: ARTICLE });
  expect(item("share")).not.toBeNull();
  expect(chip("copyArticleCode")).toBeNull();
});

test("滑鼠停著時選完三顆留著（連點不會按到別顆），離開才收；點圓鈕釘開的也收", async () => {
  mount({ groups: ARTICLE });
  await userEvent.click(fab());
  await userEvent.click(item("share"));
  await userEvent.click(chip("copyArticlePttUrl"));
  expect(chip("copyArticlePttUrl")).not.toBeNull();
  await userEvent.unhover(dot());
  expect(chip("copyArticlePttUrl")).toBeNull();
  await userEvent.click(fab());
  await userEvent.unhover(dot());
  expect(getComputedStyle(panel()).display).toBe("none");
});

test("圓點拖到中間、項目排不下 ⇒ 面板停在視窗裡自己捲，滾輪歸它", () => {
  localStorage.setItem(FLOAT_TOOLS_POS_STORAGE_KEY, JSON.stringify({ right: 16, bottom: window.innerHeight - 200 }));
  mount({ groups: [...ARTICLE, ...ARTICLE.map((g) => g.map((it) => ({ ...it, key: it.key + "2" })))] }, DEBUG);
  fab().click();
  const r = panel().getBoundingClientRect();
  expect(r.top).toBeGreaterThanOrEqual(0);
  expect(r.bottom).toBeLessThanOrEqual(window.innerHeight);
  expect(isDesktopToolbarTarget(item("settings"))).toBe(true);
  expect(isDesktopToolbarTarget(fab())).toBe(false);
});

test("手機收進「更多」⇒ sheetTools 只有圓點原有的工具，也不畫「⋯」", () => {
  const { s, redraw } = mount({}, { ...DEBUG, floatToolsInSheet: true });
  expect(s.controller.sheetTools().map((t) => t.id)).toEqual(["debugRecordBtn", "debugSaveBtn"]);
  redraw({ floatToolsInSheet: false });
  expect(s.controller.sheetTools()).toEqual([]);
});
