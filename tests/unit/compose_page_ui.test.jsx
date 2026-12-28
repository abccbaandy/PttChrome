// @unit-env browser
// real-input: tests/e2e/offline/compose_page.offline.spec.js
// 「寫文章」頁的畫面（components/ComposePage，docs/compose-page.md）。鎖：
//  1. 開著＝modal，關掉就放開；系統返回與 Esc 關頁。
//  2. 只有真的存進去才寫「已存在這台裝置」；存不進去寫明原因。
//  3. PTT 顯示不出來的字、會折行的行數有寫出來；複製的是內文。
//  4. 清單：開草稿、刪除、復原。
//  5. 圖片插在內文游標處、一張一行；目標認得是哪一篇，換篇、關頁、送出途中就不是目標。
//  6. 發文要先確認一次，寫明哪個板、哪個標題；送出途中欄位鎖住；結果寫出來。
import { render, act, screen, fireEvent } from "@testing-library/react";
import { ComposePage as ComposePageView } from "../../src/components/ComposePage";
import { ComposePage } from "../../src/js/compose_page";
import { newDraft, saveDraft } from "../../src/js/compose_drafts";
import { setupI18n, i18n } from "../../src/js/i18n";
import { loadBig5Tables } from "./helpers/load_big5_tables";

beforeAll(async () => {
  setupI18n();
  await loadBig5Tables();
});
beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

function mount() {
  const app = {
    buf: { cols: 80, getRowText: () => "" },
    setModalOpen: vi.fn(),
    dismissers: [],
    registerSheetDismiss(fn) {
      app.dismissers.push(fn);
      return () => app.dismissers.splice(app.dismissers.indexOf(fn), 1);
    },
    doCopy: vi.fn(() => Promise.resolve(true)),
  };
  app.composePage = new ComposePage(app);
  render(<ComposePageView pttchrome={app} />);
  act(() => void app.composePage.open());
  return app;
}
const page = () => document.querySelector(".composePage");
const field = (name) => document.querySelector(`[name="compose_${name}"]`);
const type = (name, value) => fireEvent.change(field(name), { target: { value } });
const status = () => document.querySelector(".composePageStatus").textContent;
const key = (k) => document.querySelector(`[data-key="__${k}"]`);

test("開著＝modal；Esc 與系統返回都關頁，字留在草稿", () => {
  const app = mount();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("composePage", true);
  expect(document.activeElement).toBe(field("board"));
  type("title", "標題");
  fireEvent.keyDown(field("title"), { key: "Escape" });
  expect(page()).toBeNull();
  expect(app.setModalOpen).toHaveBeenLastCalledWith("composePage", false);

  act(() => void app.composePage.open());
  expect(document.querySelectorAll("[data-compose-draft]")).toHaveLength(1);
  act(() => app.dismissers.at(-1)());
  expect(page()).toBeNull();
});

test("真的存進去才寫已存；存不進去寫明原因", () => {
  const app = mount();
  expect(status()).toBe(i18n("compose_localOnly"));
  type("body", "第一段");
  act(() => app.composePage.flush());
  expect(status()).toMatch(/\d\d:\d\d/);
  expect(document.querySelector('[role="alert"]')).toBeNull();

  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("blocked");
  });
  type("body", "第一段第二段");
  act(() => app.composePage.flush());
  expect(status()).toBe(i18n("compose_localOnly"));
  expect(document.querySelector('[role="alert"]').textContent).toBe(i18n("compose_saveFailed"));
});

test("行數、會折行的行、PTT 顯示不出來的字；複製的是內文原文", async () => {
  const app = mount();
  expect(key("composeCopy").disabled).toBe(true);
  const body = "好\n" + "寬".repeat(40) + "\n結尾😀";
  type("body", body);
  const stats = document.querySelector(".composePageStats").textContent;
  expect(stats).toContain("3 行");
  expect(stats).toContain("第 2 行");
  expect(stats).toContain("😀");
  await act(async () => fireEvent.click(key("composeCopy")));
  expect(app.doCopy).toHaveBeenCalledWith(body);
  expect(key("composeCopy").textContent).toBe(i18n("compose_copied"));
});

test("發文：確認框寫明看板與標題；送出途中鎖住；失敗的原因寫出來", () => {
  const app = mount();
  const start = (app.composePage._poster.start = vi.fn());
  type("board", "Test");
  type("kind", "心得");
  type("title", "洗冷氣");
  type("body", "內文");
  expect(key("composePost").textContent).toContain("Test");
  fireEvent.click(key("composePost"));
  const panel = () => document.querySelector("[data-post-phase]");
  expect(panel().textContent).toContain("[心得] 洗冷氣");
  expect(panel().textContent).toContain("Test");
  expect(document.querySelector(".composePagePostNote")).toBeNull();
  fireEvent.click(key("composePostNo"));
  expect(panel()).toBeNull();
  expect(start).not.toHaveBeenCalled();

  // 種類比看板清單放得下的長：先說發出去的標題可能不一樣。
  type("kind", "心得分享");
  fireEvent.click(key("composePost"));
  expect(panel().textContent).toContain("[心得分享] 洗冷氣");
  expect(document.querySelector(".composePagePostNote").textContent).toContain("[心得]");
  fireEvent.click(key("composePostNo"));
  type("kind", "心得");

  fireEvent.click(key("composePost"));
  fireEvent.click(key("composePostYes"));
  act(() => start.mock.calls[0][1]("compose_stepBody"));
  expect(panel().textContent).toBe(i18n("compose_stepBody"));
  expect(field("body").readOnly).toBe(true);
  expect(key("composePost").disabled).toBe(true);
  fireEvent.keyDown(field("body"), { key: "Escape" });
  expect(page()).not.toBeNull();

  act(() => start.mock.calls[0][2]({ ok: false, message: "未達看板發文限制" }));
  expect(panel().getAttribute("role")).toBe("alert");
  expect(panel().textContent).toContain("未達看板發文限制");
  expect(panel().textContent).toContain(i18n("compose_failKept"));
  expect(field("body").readOnly).toBe(false);
});

test("清單：開一份草稿、刪除、復原", () => {
  saveDraft({ ...newDraft(1), board: "Test", kind: "心得", title: "舊的一篇", body: "內容" });
  mount();
  const item = document.querySelector("[data-compose-draft]");
  expect(item.textContent).toContain("[心得] 舊的一篇");
  expect(item.textContent).toContain("Test");
  fireEvent.click(screen.getByRole("button", { name: i18n("compose_remove") }));
  expect(document.querySelector("[data-compose-draft]")).toBeNull();
  fireEvent.click(key("composeUndoRemove"));
  fireEvent.click(document.querySelector("[data-compose-draft]"));
  expect(field("title").value).toBe("舊的一篇");
  expect(field("body").value).toBe("內容");
  expect(document.activeElement).toBe(field("title"));
  fireEvent.click(key("composeDrafts"));
  fireEvent.click(key("composeNew"));
  expect(field("title").value).toBe("");
});

function mountWithUpload() {
  const app = mount();
  const upload = {
    target: null,
    enabled: () => true,
    openFilePicker: vi.fn(),
    tryClipboardImage: vi.fn(() => true),
    setInsertTarget: (t) => void (upload.target = t),
    clearInsertTarget: (t) => {
      if (upload.target === t) upload.target = null;
    },
  };
  app.imageUpload = upload;
  // 關掉重開，讓這一頁拿到上面的 imageUpload。
  act(() => app.composePage.close());
  act(() => void app.composePage.open());
  return { app, upload };
}

test("圖片：沒點過內文接在最後，點過就插在游標處，都自成一行", () => {
  const { upload } = mountWithUpload();
  fireEvent.click(key("composeImage"));
  expect(upload.openFilePicker).toHaveBeenCalledTimes(1);
  type("body", "第一段");
  act(() => upload.target.insert("https://a/1.png https://a/2.png"));
  expect(field("body").value).toBe("第一段\nhttps://a/1.png\nhttps://a/2.png\n");

  type("body", "前面\n後面");
  field("body").focus();
  field("body").setSelectionRange(3, 3);
  act(() => upload.target.insert("https://a/3.png"));
  expect(field("body").value).toBe("前面\nhttps://a/3.png\n後面");
  expect(field("body").selectionStart).toBe("前面\nhttps://a/3.png\n".length);
  fireEvent.paste(field("body"));
  expect(upload.tryClipboardImage).toHaveBeenCalledTimes(1);
});

test("圖片：目標認得是哪一篇；回清單、關頁就不是目標", () => {
  const { app, upload } = mountWithUpload();
  type("title", "一");
  const first = upload.target.key;
  expect(first).toBe("compose:" + app.composePage.state.draft.id);
  act(() => app.composePage.showList());
  expect(upload.target).toBeNull();
  act(() => void app.composePage.openDraft(app.composePage.state.drafts[0].id));
  expect(upload.target.key).toBe(first);
  act(() => app.composePage.close());
  expect(upload.target).toBeNull();
});

test("預覽：畫的是真的會送出去的字，切回來內文與游標都在", () => {
  mount();
  type("kind", "[心得]");
  type("title", "標題");
  type("body", "第一行\n\n看 https://example.com/a 這裡\n尾😀");
  field("body").focus();
  field("body").setSelectionRange(2, 2);
  fireEvent.click(key("composePreviewToggle"));
  expect(document.querySelector(".composePreviewTitle").textContent).toContain("[心得] 標題");
  expect([...document.querySelectorAll(".composePreviewLine")].map((n) => n.textContent)).toEqual([
    "第一行",
    "",
    "看 https://example.com/a 這裡",
    "尾",
  ]);
  expect(document.querySelector(".composePreviewUrl").textContent).toBe("https://example.com/a");
  expect(field("body").offsetParent).toBeNull();

  fireEvent.click(key("composePreviewToggle"));
  expect(document.querySelector(".composePreview")).toBeNull();
  expect(field("body").selectionStart).toBe(2);
});

test("回信：寫著收信人、標題鎖住，沒有看板和種類；按「寄給」先問一次", () => {
  const app = mount();
  act(() => app.composePage.close());
  const rows = [" 作者  bob (鮑伯)", " 標題  週末", " 時間  x", "─".repeat(39), "原文"];
  Object.assign(app.buf, { pageState: 3, cols: 80, pageLines: rows, getRowText: (r) => rows[r] || "", pagerContext: () => "mail" });
  act(() => void app.composePage.openMailReply());
  expect([field("to").value, field("to").readOnly]).toEqual(["bob", true]);
  expect([field("title").value, field("title").readOnly]).toEqual(["Re: 週末", true]);
  expect([field("board"), field("kind")]).toEqual([null, null]);
  expect(document.querySelector(".composePageTitle").textContent).toBe(i18n("compose_mailPage"));
  expect(document.activeElement).toBe(field("body"));

  type("body", "好啊");
  expect(key("composePost").textContent).toBe("寄給 bob");
  fireEvent.click(key("composePost"));
  const ask = document.querySelector('[data-post-phase="confirm"]').textContent;
  expect(ask).toContain("「Re: 週末」寄給 bob");
  expect(key("composePostYes").textContent).toBe(i18n("compose_confirmMailYes"));
  fireEvent.click(key("composeDrafts"));
  expect(document.querySelector(".composePageItemMeta").textContent).toContain("寄給 bob");
});

test("寫一封新的信：收信人、標題自己填，沒有看板與種類；沒填收信人按寄出當場說", () => {
  const app = mount();
  act(() => app.composePage.close());
  act(() => void app.composePage.openNewMail(""));
  expect(document.querySelector(".composePageTitle").textContent).toBe(i18n("compose_newMail"));
  expect([field("board"), field("kind"), key("composeQuote")]).toEqual([null, null, null]);
  expect([field("to").readOnly, field("title").readOnly]).toEqual([false, false]);
  expect(document.activeElement).toBe(field("to"));

  type("title", "週末");
  type("body", "一起去嗎");
  expect(key("composePost").textContent).toBe(i18n("compose_mailNoTo"));
  fireEvent.click(key("composePost"));
  expect(document.querySelector('[data-post-phase="failed"]').textContent).toContain(i18n("compose_needTo"));
  type("to", "bob");
  expect(field("to").value).toBe("bob");
  expect(key("composePost").textContent).toBe("寄給 bob");
  fireEvent.click(key("composePost"));
  expect(document.querySelector('[data-post-phase="confirm"]').textContent).toContain("「週末」寄給 bob");

  // 清單也開得了：先看草稿，再寫另一封。
  fireEvent.click(key("composeDrafts"));
  fireEvent.click(key("composeNewMail"));
  expect([field("to").value, field("body").value]).toEqual(["", ""]);
});

test("回文：看板與標題鎖住、沒有種類，游標停在引言後面，引言一鍵拿掉再放回", () => {
  const app = mount();
  act(() => app.composePage.close());
  const target = { board: "Test", aid: "1abcDEFG", title: "[心得] 洗冷氣" };
  const rows = [" 作者  a (b)      看板  Test", " 標題  [心得] 洗冷氣", " 時間  x", "─".repeat(39), "原文"];
  app.composePage._replyTarget = () => target;
  Object.assign(app.buf, { pageLines: rows, getRowText: (r) => rows[r] || "" });
  act(() => void app.composePage.open());
  expect(key("composeReply").textContent).toContain("[心得] 洗冷氣");
  fireEvent.click(key("composeReply"));

  const quote = "※ 引述《a (b)》之銘言：\n: 原文";
  expect(field("title").value).toBe("Re: [心得] 洗冷氣");
  expect([field("board").readOnly, field("title").readOnly, field("body").readOnly]).toEqual([true, true, false]);
  expect(field("kind")).toBeNull();
  expect(document.activeElement).toBe(field("body"));
  expect(field("body").selectionStart).toBe((quote + "\n\n").length);

  type("body", quote + "\n\n推");
  fireEvent.click(key("composeQuote"));
  expect(field("body").value).toBe("推");
  expect(key("composeQuote").textContent).toBe(i18n("compose_quoteOn"));
  fireEvent.click(key("composeQuote"));
  expect(field("body").value).toBe(quote + "\n\n推");
});
