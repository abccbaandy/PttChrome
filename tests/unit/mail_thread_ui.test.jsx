// @unit-env browser
// real-input: tests/e2e/test-site/mail_reply.spec.js
// 「跟某個人的信」頁的畫面（components/MailThread）。鎖：開著＝modal；Esc 關掉；沒打開過的是按鈕、內容只當文字放。
import { render, act, fireEvent } from "@testing-library/react";
import { MailThread as View } from "../../src/components/MailThread";
import { setupI18n, i18n } from "../../src/js/i18n";

beforeAll(() => setupI18n());

const at = new Date(2026, 11, 27, 20, 5).getTime();
const ITEMS = [
  { key: "a", mine: false, at, dayOnly: false, title: "週末", text: "一起去<b>海邊</b>嗎\n幾點都可以" },
  { key: "b", mine: true, at, dayOnly: false, title: "Re: 週末", text: "好啊" },
  { key: "c", mine: false, at, dayOnly: true, title: "海邊", text: null },
];

function mount(compose = true) {
  let set;
  const closed = { open: false, who: "", items: [] };
  const ctl = {
    state: closed,
    onChange: (fn) => ((set = fn), fn(ctl.state), () => {}),
    close: vi.fn(() => set(closed)),
    openMail: vi.fn(), find: vi.fn(), write: vi.fn(),
  };
  const app = { mailThread: ctl, composePage: { available: () => compose }, setModalOpen: vi.fn(), registerSheetDismiss: vi.fn(() => () => {}) };
  render(<View pttchrome={app} />);
  act(() => set({ open: true, who: "alice", items: ITEMS }));
  return { app, ctl };
}
const page = () => document.querySelector(".mailThread");

test("兩邊的信照順序列；內容裡的標籤只是字；日期不知道幾點就只寫哪一天", () => {
  const { app } = mount();
  expect(app.setModalOpen).toHaveBeenCalledWith("mailThread", true);
  expect(page().getAttribute("aria-label")).toBe(i18n("mailThread_title").replace("#who#", "alice"));
  const items = [...page().querySelectorAll("[data-mail-thread]")];
  expect(items.map((n) => n.dataset.mailThread)).toEqual(["theirs", "mine", "theirs"]);
  expect(items[0].querySelector(".mailThreadText").textContent).toBe(ITEMS[0].text);
  expect(page().querySelector("b")).toBe(null);
  expect([...page().querySelectorAll("time")].map((n) => n.textContent)).toEqual(["12/27 20:05", "12/27 20:05", "12/27"]);
});

test("沒打開過的點了才打開；在信箱找、寫信", () => {
  const { ctl } = mount();
  fireEvent.click(page().querySelector(".mailThreadUnread"));
  expect(ctl.openMail).toHaveBeenCalledWith("c");
  fireEvent.click(page().querySelector('[data-key="__mailThreadFind"]'));
  fireEvent.click(page().querySelector('[data-key="__mailThreadWrite"]'));
  expect(ctl.find).toHaveBeenCalledTimes(1);
  expect(ctl.write).toHaveBeenCalledTimes(1);
});

test("Esc 關掉；寫文章頁關著就沒有「寫信」", () => {
  const { app } = mount(false);
  expect(page().querySelector('[data-key="__mailThreadWrite"]')).toBe(null);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(page()).toBe(null);
  expect(app.setModalOpen).toHaveBeenLastCalledWith("mailThread", false);
});
