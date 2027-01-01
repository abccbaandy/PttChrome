// @unit-env browser
// real-input: tests/e2e/test-site/post_edit.spec.js
// 「修改這篇」頁的畫面（components/ComposePage/PostEditPage、docs/post-edit.md）。鎖：
//  1. 開著＝modal；Esc、系統返回關頁，改過的要先問。
//  2. 看板唯讀；存之前列出標題與哪幾行改了（舊／新），確認了才送。
//  3. 送的途中不能改、關不掉；沒存成的原因寫出來，字還在、可以複製。
//  4. 不接管的說明原因，可以的話給「用 PTT 的編輯器改」。
//  5. 有鎖住的行：內文分成幾段，鎖住的看得到、改不了；工具列作用在最後點過的那一段。
import { render, act, fireEvent } from "@testing-library/react";
import { PostEditPage } from "../../src/components/ComposePage/PostEditPage";
import { PostEdit } from "../../src/js/post_edit";
import { splitBody } from "../../src/js/post_edit_doc";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(async () => {
  setupI18n();
  await loadBig5Tables();
});
afterEach(() => vi.restoreAllMocks());

const HEAD = ["作者: e2ealice (愛麗絲) 看板: Test", "標題: [心得] 洗冷氣", "時間: Wed Dec 30 10:00:00 2026", ""];

// 讀完原文、使用者正在改的那一刻。locks：第幾行 → 鎖住的（post_edit_doc.js）。
function mount(state, { body = ["第一行", "第二行", "第三行"], locks = {}, extra, tail = false } = {}) {
  const app = {
    buf: { cols: 80, rows: 24, getRowText: () => "" },
    view: { flashListHint: vi.fn() },
    setModalOpen: vi.fn(),
    dismissers: [],
    registerSheetDismiss(fn) {
      app.dismissers.push(fn);
      return () => app.dismissers.splice(app.dismissers.indexOf(fn), 1);
    },
    doCopy: vi.fn(() => Promise.resolve(true)),
    ...extra,
  };
  const ctl = new PostEdit(app);
  const doc = { lines: [...HEAD, ...body, ""], locks: [...HEAD, ...body, ""].map((_, i) => locks[i - 4] ?? null), head: 4, end: 4 + body.length, board: "Test", title: "[心得] 洗冷氣", tail };
  ctl._doc = { ...doc, parts: splitBody(doc) };
  app.postEdit = ctl;
  render(<PostEditPage pttchrome={app} />);
  act(() => (state ? ctl._set(state) : ctl._show()));
  return { app, ctl };
}
const page = () => document.querySelector(".composePage");
const body = () => document.querySelector('[name="postEdit_body"]');
const key = (k) => document.querySelector(`[data-key="__${k}"]`);
const panel = () => document.querySelector("[data-post-phase]");
const title = () => document.querySelector('[name="postEdit_title"]');
const type = (value) => fireEvent.change(body(), { target: { value } });
const texts = (sel) => [...document.querySelectorAll(sel)].map((el) => el.textContent);

test("看板唯讀；存之前列出改了哪幾行，回去繼續改字還在，確認了才送", () => {
  const { app, ctl } = mount();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("postEdit", true);
  expect(document.activeElement).toBe(body());
  expect(document.querySelector('[name="postEdit_board"]').readOnly).toBe(true);
  expect(title().readOnly).toBe(false);
  const send = vi.spyOn(ctl, "confirmSave").mockImplementation(() => {});

  type("第一行\n第二行改過\n\n第三行");
  fireEvent.click(key("postEditSave"));
  expect(texts('[data-diff="del"] .postEditText')).toEqual(["第二行"]);
  expect(texts('[data-diff="ins"] .postEditText')).toEqual(["第二行改過", i18n("postEdit_blankLine")]);
  expect(document.querySelector(".postEditAt").textContent).toContain("2");
  expect(body().readOnly).toBe(true);
  fireEvent.click(key("postEditNo"));
  expect(panel()).toBeNull();
  expect(body().value).toBe("第一行\n第二行改過\n\n第三行");
  expect(send).not.toHaveBeenCalled();

  fireEvent.click(key("postEditSave"));
  fireEvent.click(key("postEditYes"));
  expect(send).toHaveBeenCalledTimes(1);
});

test("改標題：先列標題舊／新，再列內文；不能用的說明原因；關掉要先問", () => {
  const { ctl } = mount();
  fireEvent.change(title(), { target: { value: "[公告] 洗冷氣" } });
  fireEvent.click(key("postEditSave"));
  expect(panel().textContent).toBe(i18n("postEdit_titleAnnounce"));
  fireEvent.change(title(), { target: { value: "[心得] 洗冷氣😀" } });
  expect(panel()).toBeNull();
  expect(document.querySelector(".composePageStats").textContent).toContain("😀");

  fireEvent.change(title(), { target: { value: "[心得] 換冷氣" } });
  fireEvent.click(key("postEditSave"));
  expect(texts(".postEditAt")).toEqual([i18n("compose_title")]);
  fireEvent.click(key("postEditNo"));
  type("第一行\n第二行改過\n第三行");
  fireEvent.click(key("postEditSave"));
  expect(texts(".postEditText")).toEqual(["[心得] 洗冷氣", "[心得] 換冷氣", "第二行", "第二行改過"]);
  expect(title().readOnly).toBe(true);
  act(() => ctl._set({ ...ctl._page("editing"), error: "沒存成" }));
  expect(title().value).toBe("[心得] 換冷氣");

  type("第一行\n第二行\n第三行");
  fireEvent.keyDown(title(), { key: "Escape" });
  expect(panel().textContent).toContain(i18n("postEdit_leave"));
});

test("窄手機：確認框很高時，內文那邊的按鈕不疊到框上", () => {
  const { ctl } = mount(null, { body: Array.from({ length: 30 }, (_, i) => `第 ${i} 行`) });
  Object.assign(page().style, { width: "360px", height: "700px" });
  fireEvent.change(title(), { target: { value: "[心得] 換冷氣" } });
  type(Array.from({ length: 30 }, (_, i) => `第 ${i} 行${i % 2 ? "改過" : ""}`).join("\n"));
  act(() => ctl.askSave());
  const box = panel().getBoundingClientRect();
  expect(box.height).toBeGreaterThan(300);
  for (let y = box.top + 4; y < box.bottom - 4; y += 10)
    for (const x of [30, 120, 200]) expect(panel().contains(document.elementFromPoint(x, y))).toBe(true);
});

test("Esc、系統返回：改過的先問，選繼續改就留著；沒改的直接關", () => {
  const { app, ctl } = mount();
  type("第一行");
  fireEvent.keyDown(body(), { key: "Escape" });
  expect(panel().textContent).toContain(i18n("postEdit_leave"));
  fireEvent.click(key("postEditStay"));
  expect(panel()).toBeNull();
  act(() => app.dismissers.at(-1)());
  expect(panel().getAttribute("role")).toBe("alert");
  fireEvent.click(key("postEditDiscard"));
  expect(page()).toBeNull();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("postEdit", false);

  ctl._doc.tail = true;
  act(() => ctl._show());
  expect(page().textContent).toContain(i18n("postEdit_noteTail"));
  fireEvent.keyDown(body(), { key: "Escape" });
  expect(page()).toBeNull();
});

test("存的途中鎖住；沒存成的原因寫出來，複製的是使用者打的字", async () => {
  const { app, ctl } = mount();
  type("我改的😀");
  expect(document.querySelector(".composePageStats").textContent).toContain("😀");
  act(() => ctl._saving("postEdit_stepSave"));
  expect(panel().textContent).toBe(i18n("postEdit_stepSave"));
  expect(body().readOnly).toBe(true);
  expect(key("postEditSave").disabled).toBe(true);
  fireEvent.keyDown(body(), { key: "Escape" });
  expect(page()).not.toBeNull();

  act(() => ctl._set({ ...ctl._page("editing"), error: "有人改過" }));
  expect(panel().getAttribute("role")).toBe("alert");
  expect(panel().textContent).toBe("有人改過");
  expect(body().readOnly).toBe(false);
  await act(async () => fireEvent.click(key("composeCopy")));
  expect(app.doCopy).toHaveBeenCalledWith("我改的😀");
});

describe("有鎖住的行", () => {
  const locked = { body: ["黃字的原樣", "", "z".repeat(79), "後面"], locks: { 0: "黃字", 2: 120 } };
  const fields = () => [...document.querySelectorAll('[name="postEdit_body"]')];

  test("沒有鎖住的 ⇒ 一個欄位，沒有多的東西", () => {
    mount();
    expect(fields()).toHaveLength(1);
    expect(fields()[0].parentElement.className).toContain("composePageEditor");
    expect(document.querySelector(".postEditLocked")).toBeNull();
    expect(key("postEditNative")).toBeNull();
    expect(page().textContent).not.toContain(i18n("postEdit_noteLocked"));
  });

  test("照順序排、鎖住的不是輸入框、空欄位有提示；確認框列的是整篇的第幾行", () => {
    const { ctl } = mount(null, locked);
    expect([...document.querySelector(".postEditParts").children].map((el) => (el.tagName === "TEXTAREA" ? el.value : "L:" + el.textContent))).toEqual(["", "L:黃字", "", "L:" + "z".repeat(79) + "…", "後面"]);
    expect(fields().map((el) => el.placeholder)).toEqual([i18n("postEdit_hintAdd"), i18n("postEdit_hintBlank"), i18n("postEdit_hintAdd")]);
    for (const el of fields()) expect(el.getBoundingClientRect().height).toBeGreaterThanOrEqual(48);
    expect(page().textContent).toContain(i18n("postEdit_noteLocked"));
    expect(document.activeElement).toBe(fields()[0]);

    fireEvent.change(fields()[0], { target: { value: "已解決" } });
    fireEvent.change(fields()[2], { target: { value: "後面改了" } });
    fireEvent.click(key("postEditSave"));
    expect(texts(".postEditAt").map((s) => s.match(/\d+/)[0])).toEqual(["1", "4"]);
    expect(texts(".postEditText")).toEqual(["已解決", "後面", "後面改了"]);
    expect(fields().every((el) => el.readOnly)).toBe(true);
    expect(ctl.state.text).toBe(["已解決", "黃字", "", "z".repeat(79) + "…", "後面改了"].join("\n"));
  });

  test("複製、預覽是整篇；圖片插在最後點過的那一段，沒點過就接在最後", async () => {
    const imageUpload = { enabled: () => true, setInsertTarget: vi.fn(), clearInsertTarget: vi.fn(), tryClipboardImage: vi.fn(), openFilePicker: vi.fn() };
    const { app } = mount(null, { ...locked, extra: { imageUpload, mobile: true } });
    const insert = (url) => act(() => imageUpload.setInsertTarget.mock.calls.at(-1)[0].insert(url));
    insert("https://i.example/1.jpg");
    expect(fields().map((el) => el.value)).toEqual(["", "", "後面\nhttps://i.example/1.jpg\n"]);
    act(() => fields()[1].focus());
    insert("https://i.example/2.jpg");
    expect(fields()[1].value).toBe("https://i.example/2.jpg\n");
    await act(async () => fireEvent.click(key("composeCopy")));
    expect(app.doCopy).toHaveBeenCalledWith(["黃字", "https://i.example/2.jpg", "", "z".repeat(79) + "…", "後面", "https://i.example/1.jpg", ""].join("\n"));

    fireEvent.click(key("composePreviewToggle"));
    expect(document.querySelector(".composePreview").textContent).toContain("黃字");
    expect(document.querySelector(".postEditParts").getBoundingClientRect().height).toBe(0);
  });

  test("用 PTT 的編輯器改：改過的先問，選不存才過去", () => {
    const { ctl } = mount(null, locked);
    fireEvent.change(fields()[0], { target: { value: "改了" } });
    fireEvent.click(key("postEditNative"));
    expect(panel().textContent).toContain(i18n("postEdit_leaveNative"));
    expect(key("postEditDiscard").textContent).toBe(i18n("postEdit_discardNative"));
    fireEvent.click(key("postEditStay"));
    expect(fields()[0].value).toBe("改了");
    fireEvent.click(key("postEditNative"));
    const native = vi.spyOn(ctl, "useNative").mockImplementation(() => {});
    fireEvent.click(key("postEditDiscard"));
    expect(native).toHaveBeenCalledTimes(1);
  });
});

test("不接管：說明原因；PTT 的編輯器改得了的才給那顆鈕", () => {
  const { ctl } = mount({ phase: "opening", message: "正在讀" });
  expect(panel().textContent).toBe("正在讀");
  expect(key("postEditClose")).toBeNull();
  act(() => ctl._set({ phase: "refused", message: "網頁格式", native: true }));
  expect(panel().getAttribute("role")).toBe("alert");
  const native = vi.spyOn(ctl, "useNative").mockImplementation(() => {});
  fireEvent.click(key("postEditNative"));
  expect(native).toHaveBeenCalled();
  act(() => ctl._set({ phase: "refused", message: "PTT 說不行", native: false }));
  expect(key("postEditNative")).toBeNull();
  fireEvent.click(key("postEditClose"));
  expect(page()).toBeNull();
});
