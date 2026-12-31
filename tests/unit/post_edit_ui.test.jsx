// @unit-env browser
// real-input: tests/e2e/test-site/post_edit.spec.js
// 「修改這篇」頁的畫面（components/ComposePage/PostEditPage、docs/post-edit.md）。鎖：
//  1. 開著＝modal；Esc、系統返回關頁，改過的要先問。
//  2. 看板唯讀；存之前列出標題與哪幾行改了（舊／新），確認了才送。
//  3. 送的途中不能改、關不掉；沒存成的原因寫出來，字還在、可以複製。
//  4. 不接管的說明原因，可以的話給「用 PTT 的編輯器改」。
import { render, act, fireEvent } from "@testing-library/react";
import { PostEditPage } from "../../src/components/ComposePage/PostEditPage";
import { PostEdit } from "../../src/js/post_edit";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(async () => {
  setupI18n();
  await loadBig5Tables();
});
afterEach(() => vi.restoreAllMocks());

const HEAD = ["作者: e2ealice (愛麗絲) 看板: Test", "標題: [心得] 洗冷氣", "時間: Wed Dec 30 10:00:00 2026", ""];

// 讀完原文、使用者正在改的那一刻。
function mount(state) {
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
  };
  const ctl = new PostEdit(app);
  ctl._doc = { lines: [...HEAD, "第一行", "第二行", "第三行", ""], head: 4, end: 7, title: "[心得] 洗冷氣" };
  app.postEdit = ctl;
  render(<PostEditPage pttchrome={app} />);
  act(() =>
    ctl._set(state || { phase: "editing", board: "Test", title: "[心得] 洗冷氣", tail: false, text: "第一行\n第二行\n第三行" }),
  );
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

  act(() => ctl._set({ phase: "editing", board: "Test", title: "[心得] 洗冷氣", tail: true, text: "第一行\n第二行\n第三行" }));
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

test("不接管：說明原因；PTT 的編輯器改得了的才給那顆鈕", () => {
  const { ctl } = mount({ phase: "opening", message: "正在讀" });
  expect(panel().textContent).toBe("正在讀");
  expect(key("postEditClose")).toBeNull();
  act(() => ctl._set({ phase: "refused", message: "有顏色", native: true }));
  expect(panel().getAttribute("role")).toBe("alert");
  const native = vi.spyOn(ctl, "useNative").mockImplementation(() => {});
  fireEvent.click(key("postEditNative"));
  expect(native).toHaveBeenCalled();
  act(() => ctl._set({ phase: "refused", message: "PTT 說不行", native: false }));
  expect(key("postEditNative")).toBeNull();
  fireEvent.click(key("postEditClose"));
  expect(page()).toBeNull();
});
