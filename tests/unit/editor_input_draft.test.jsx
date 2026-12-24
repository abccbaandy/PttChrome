// @unit-env browser
// 編輯器輸入框的草稿（components/EditorInput、js/text_draft.js、docs/editor-input.md 規則 6）。
//
// 鎖的症狀：
//   1. 關掉網頁再開 ⇒ 字還在，並講明是上次留下來的；清除鍵真的清掉。
//   2. 沒真的插入（斷線等）⇒ 草稿不清；插入成功才清。
//   3. 讀不到儲存（隱私模式）⇒ 不可以拿空字串蓋掉框裡還留著的字。
import { render, act, screen, fireEvent, cleanup } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { EditorInput } from "../../src/components/EditorInput";
import { editorInputDraft } from "../../src/js/editor_input";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(async () => {
  setupI18n();
  await loadBig5Tables();
});
beforeEach(() => {
  localStorage.clear();
  editorInputDraft.resetForTests();
});
afterEach(() => vi.restoreAllMocks());

function mount(insertResult) {
  let listener = null;
  const ctl = {
    state: { available: true, open: false, mobile: false, right: 0, bottom: 0 },
    onChange(fn) {
      listener = fn;
      fn(ctl.state);
      return () => {};
    },
    setOpen(open) {
      ctl.state = { ...ctl.state, open };
      act(() => listener(ctl.state));
    },
    close: () => ctl.setOpen(false),
    insert: vi.fn(() => insertResult),
  };
  render(
    <MantineProvider env="test">
      <EditorInput pttchrome={{ editorInput: ctl, setModalOpen() {} }} />
    </MantineProvider>,
  );
  return ctl;
}

const box = () => document.querySelector('textarea[name="editorInputText"]');
const note = () => screen.queryByTestId("editorInputDraftNote");
const type = (value) => fireEvent.change(box(), { target: { value } });
const submit = () => fireEvent.click(screen.getByRole("button", { name: i18n("editorInput_insert") }));

test("打到一半關掉網頁 ⇒ 再開帶回並註明；清除鍵清掉框與草稿", () => {
  mount({ ok: true }).setOpen(true);
  expect(note()).toBeNull();
  type("第一段\n第二段");
  expect(note()).toBeNull();
  cleanup();

  mount({ ok: true }).setOpen(true);
  expect(box().value).toBe("第一段\n第二段");
  expect(note()).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: i18n("longPushModal_draftClear") }));
  expect(box().value).toBe("");
  expect(note()).toBeNull();
  expect(editorInputDraft.read()).toBe("");
});

test("沒真的插入 ⇒ 草稿留著；插入成功 ⇒ 清掉", () => {
  const ctl = mount({ ok: false, reason: "disconnected" });
  ctl.setOpen(true);
  type("一大段文章");
  submit();
  expect(ctl.insert).toHaveBeenCalledWith("一大段文章");
  expect(editorInputDraft.read()).toBe("一大段文章");
  ctl.insert.mockReturnValue({ ok: true });
  submit();
  expect(editorInputDraft.read()).toBe("");
});

test("讀不到儲存 ⇒ 關框再開，框裡的字還在", () => {
  vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  const ctl = mount({ ok: true });
  ctl.setOpen(true);
  type("還沒插入");
  ctl.setOpen(false);
  ctl.setOpen(true);
  expect(box().value).toBe("還沒插入");
});
